// Consulta las vistas de BigQuery con filtros PARAMETRIZADOS.
// Los filtros del UI se traducen acá con whitelist (nunca SQL armado afuera).
// Todas las consultas filtran por fecha → escanean solo particiones necesarias (FinOps).
import { armarFrescura, SIN_DATO } from '../lib/frescura.js'
// Trello #374: el cuadro de ingresos (espejo de gestión 2.0) y el IPC por división para el P&L.
import { armarTotalIngresos, ES_APP_CANAL } from '../lib/totalIngresos.js'
import { crearIpcDivisiones } from '../lib/ipcDivisiones.js'
// Las provisorias de gestión 2.0 (fijos y variables sin factura todavía) suman marcadas (pedido del usuario, 30/11).
import { leerProvisorias, sumarAGastos, totalProvisorio } from '../lib/provisorias.js'
import { leerLineasManuales } from '../lib/lineasManualesPyl.js'
import { pagosConReparto } from '../lib/pagosReparto.js'

const leerIpcDivisiones = crearIpcDivisiones()

// Vistas que alimentan los desplegables (locales, rubros, etc.) de las pantallas.
// Las pantallas Pagos, Ventas y Cashflow, que traían las filas crudas de estas
// vistas, se sacaron el 26/10: queda solo /options.
const DATASETS = {
  pagos: { view: 'vw_pagos', dateCol: 'fecha_dia', dims: ['local', 'rubro', 'proveedor', 'metodo', 'estado'] },
  cajas: { view: 'vw_cajas', dateCol: 'fecha_dia', dims: ['local', 'cajero', 'origin'] },
  flujo: { view: 'vw_flujo_caja', dateCol: 'fecha_dia', dims: ['local'] },
  caja_detalles: { view: 'vw_caja_detalles', dateCol: 'fecha_dia', dims: ['metodo', 'local', 'cajero'] }
}

// El cliente de BigQuery envuelve DATE/TIMESTAMP en objetos {value} y NUMERIC en Big —
// se aplanan a primitivos para que el frontend reciba JSON simple (string/number).
function plain (v) {
  if (v === null || typeof v !== 'object') return v
  if ('value' in v) return v.value
  return v.toString()
}
function plainRows (rows) {
  return rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])))
}

// Gastos NETOS de vw_pagos: los egresos suman y las notas de crédito (vienen como
// INGRESO con tipo NC*) restan, igual que el Informe Mensual y que gestión (Trello #367).
const ES_GASTO = `(ingresa_egreso = 'EGRESO' OR STARTS_WITH(tipo, 'NC'))`
const GASTO_NETO = `(CASE WHEN ingresa_egreso = 'EGRESO' THEN importe WHEN STARTS_WITH(tipo, 'NC') THEN -importe ELSE 0 END)`
// El mes al que se imputa el gasto: el PERÍODO; si no tiene, la fecha de factura (Trello #361/#367).
const FECHA_PERIODO = 'COALESCE(periodo_dia, fecha_dia)'

export default async function (fastify) {
  const DS = fastify.bqDataset
  // Pagos con el reparto de gestión: el CMV y cada rubro suman solo su parte (07/12).
  const PAGOS = pagosConReparto(DS, fastify.bqDatasetCdc)

  // GET /api/data/grupos — lista de grupos (apps) para la pantalla de selección
  //
  // Sale de la réplica en vivo (Datastream), la MISMA de la que las vistas
  // vw_* sacan la columna grupo. ${DS}.dim_apps la llenaba el ETL casero, que
  // dejó de correr el 2026-08-07: cuando gestión renombró "GRUPO 3MONOS" a
  // "GRUPO MONOS", el selector siguió ofreciendo el nombre viejo, todas las
  // consultas filtraban por un grupo que ya no existía y el Informe Mensual
  // quedaba en "Cargando…" sin locales (Trello #273). Los grupos creados
  // después de esa fecha directamente no aparecían.
  fastify.get('/grupos', { preHandler: [fastify.authenticate] }, async () => {
    const [rows] = await fastify.bq.query({
      query: `SELECT nombre FROM dcsmart_analytics_cdc.dim_apps WHERE activo IS NOT FALSE ORDER BY nombre`
    })
    return rows.map(r => r.nombre)
  })

  // GET /api/data/dashboard?grupo=&desde=&hasta= — KPIs + serie semanal + proyección 60 días.
  // Ventas por fecha inicio (fecha_dia de vw_cajas). Los totales de pagos van por PERÍODO;
  // la serie semanal, por fecha de factura (el período es un mes entero: por período todo
  // caería en la primera semana). En los dos las NC restan (Trello #367).
  fastify.get('/dashboard', { preHandler: [fastify.authenticate] }, async (req) => {
    const hoy = new Date().toISOString().slice(0, 10)
    const desde = req.query.desde || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)
    const hasta = req.query.hasta || hoy
    const grupo = req.query.grupo ? String(req.query.grupo) : null
    const gCond = grupo ? ' AND grupo = @grupo' : ''
    // lookback fijo de 26 semanas para ajustar el modelo de proyección
    const desdeLb = new Date(Math.min(Date.parse(desde), Date.parse(hasta) - 182 * 864e5))
      .toISOString().slice(0, 10)
    const base = { desde, hasta, desdeLb, ...(grupo ? { grupo } : {}) }

    const provisoriasP = leerProvisorias(fastify.gestionLectura, { desde, hasta, grupo }, req.log)
    const [[kpiVentas], [kpiPagos], [semVentas], [semPagos]] = await Promise.all([
      fastify.bq.query({
        query: `SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS total FROM ${DS}.vw_cajas
                WHERE fecha_dia BETWEEN @desde AND @hasta${gCond}`,
        params: base
      }),
      fastify.bq.query({
        query: `SELECT COUNT(DISTINCT IF(ingresa_egreso = 'EGRESO', id, NULL)) AS n, COALESCE(SUM(${GASTO_NETO}),0) AS total,
                       COALESCE(SUM(IF(STARTS_WITH(UPPER(rubro),'CMV'), ${GASTO_NETO}, 0)),0) AS cmv
                FROM ${PAGOS}
                WHERE ${ES_GASTO} AND ${FECHA_PERIODO} BETWEEN @desde AND @hasta${gCond}`,
        params: base
      }),
      fastify.bq.query({
        query: `SELECT DATE_TRUNC(fecha_dia, WEEK(MONDAY)) AS semana, SUM(total) AS ventas
                FROM ${DS}.vw_cajas
                WHERE fecha_dia BETWEEN @desdeLb AND @hasta${gCond} GROUP BY 1 ORDER BY 1`,
        params: base
      }),
      fastify.bq.query({
        query: `SELECT DATE_TRUNC(fecha_dia, WEEK(MONDAY)) AS semana, SUM(${GASTO_NETO}) AS pagos,
                       SUM(IF(STARTS_WITH(UPPER(rubro),'CMV'), ${GASTO_NETO}, 0)) AS cmv
                FROM ${PAGOS}
                WHERE ${ES_GASTO} AND fecha_dia BETWEEN @desdeLb AND @hasta${gCond}
                GROUP BY 1 ORDER BY 1`,
        params: base
      })
    ])

    // Eje semanal continuo del lookback (lunes a lunes), 0 donde no hubo actividad
    const monday = (iso) => {
      const d = new Date(iso + 'T00:00:00Z')
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
      return d
    }
    const vMap = new Map(plainRows(semVentas).map(r => [r.semana, Number(r.ventas)]))
    const pRows = plainRows(semPagos)
    const pMap = new Map(pRows.map(r => [r.semana, Number(r.pagos)]))
    const cMap = new Map(pRows.map(r => [r.semana, Number(r.cmv)]))

    const weeks = []
    for (let d = monday(desdeLb); d <= monday(hasta); d.setUTCDate(d.getUTCDate() + 7)) {
      weeks.push(new Date(d))
    }
    const iso = (d) => d.toISOString().slice(0, 10)
    const serie = (map) => weeks.map(w => map.get(iso(w)) || 0)
    const ventasArr = serie(vMap), pagosArr = serie(pMap), cmvArr = serie(cMap)

    // Proyección: tendencia lineal (mínimos cuadrados) × índice estacional por semana-del-mes
    const womOf = (d) => Math.min(4, Math.floor((d.getUTCDate() - 1) / 7))
    function project (values, futureWeeks) {
      const pts = values.map((v, i) => [i, v])
      const n = pts.length
      if (n < 4) return futureWeeks.map(() => null)
      const sx = pts.reduce((s, [x]) => s + x, 0)
      const sy = pts.reduce((s, [, y]) => s + y, 0)
      const sxx = pts.reduce((s, [x]) => s + x * x, 0)
      const sxy = pts.reduce((s, [x, y]) => s + x * y, 0)
      const b = (n * sxy - sx * sy) / Math.max(1e-9, n * sxx - sx * sx)
      const a = (sy - b * sx) / n
      const mean = sy / n || 1
      const buckets = [[], [], [], [], []]
      pts.forEach(([i, v]) => buckets[womOf(weeks[i])].push(v))
      const idx = buckets.map(arr => arr.length ? (arr.reduce((s, v) => s + v, 0) / arr.length) / mean : 1)
      return futureWeeks.map((d, k) =>
        Math.max(0, Math.round((a + b * (n + k)) * (idx[womOf(d)] || 1))))
    }

    const futureWeeks = []
    {
      const start = monday(hasta)
      start.setUTCDate(start.getUTCDate() + 7)
      const end = new Date(Date.parse(hasta) + 60 * 864e5)
      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 7)) {
        futureWeeks.push(new Date(d))
      }
    }
    const proyV = project(ventasArr, futureWeeks)
    const proyP = project(pagosArr, futureWeeks)
    const proyC = project(cmvArr, futureWeeks)

    // Al frontend solo van las semanas del rango filtrado (el lookback es para el modelo)
    const desdeMonday = monday(desde)
    const semanal = weeks
      .map((w, i) => ({ semana: iso(w), ventas: ventasArr[i], pagos: pagosArr[i], cmv: cmvArr[i] }))
      .filter(r => r.semana >= iso(desdeMonday))
    const proyeccion = futureWeeks.map((w, k) => ({
      semana: iso(w), ventas: proyV[k], pagos: proyP[k], cmv: proyC[k]
    }))

    const kv = plainRows(kpiVentas)[0] || {}
    const kp = plainRows(kpiPagos)[0] || {}
    const ventasTot = Number(kv.total || 0)
    const cmvTot = Number(kp.cmv || 0)
    // Las provisorias suman al total de pagos (por período, como el total); el gráfico semanal es por fecha de
    // factura y una provisoria no tiene, así que no entra ahí.
    const pagosProvisorio = totalProvisorio(await provisoriasP)
    return {
      rango: { desde, hasta },
      kpis: {
        ventas: ventasTot, n_turnos: Number(kv.n || 0),
        pagos: Number(kp.total || 0) + pagosProvisorio, pagos_provisorio: pagosProvisorio, n_pagos: Number(kp.n || 0),
        cmv: cmvTot, cmv_pct: ventasTot ? +(cmvTot / ventasTot * 100).toFixed(1) : null
      },
      semanal, proyeccion
    }
  })

  // GET /api/data/pyl?mes=YYYY-MM&grupo=&local= — Estado de Resultados (P&L) mensual.
  // Ventas de vw_cajas (con split efectivo/fiscal nativo). Gastos = pagos EGRESO por
  // rubro+categoria, split fiscal (metodo != Efectivo) vs efectivo. Los gastos van al mes
  // del PERÍODO del pago; si no tiene, al de la fecha de factura (igual que Costo
  // impositivo; Trello #361). Las notas de crédito restan (Trello #367). El frontend arma
  // la estructura de secciones del P&L; el backend devuelve los agregados.
  fastify.get('/pyl', { preHandler: [fastify.authenticate] }, async (req, reply) => {
    const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : null
    if (!mes) return reply.code(400).send({ error: 'mes (YYYY-MM) requerido' })
    const [y, m] = mes.split('-').map(Number)
    const desde = `${mes}-01`
    const hasta = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) // último día del mes
    const local = req.query.local ? String(req.query.local) : null
    const grupo = req.query.grupo ? String(req.query.grupo) : null
    const scopeCond = local ? ' AND local = @local' : (grupo ? ' AND grupo = @grupo' : '')
    const params = { desde, hasta }
    if (local) params.local = local
    else if (grupo) params.grupo = grupo

    const CDC = fastify.bqDatasetCdc
    // Mismo alcance que vw_*: el local o el grupo por NOMBRE (dim_locales / dim_apps).
    const scopeLA = local ? ' AND l.nombre = @local' : (grupo ? ' AND a.nombre = @grupo' : '')
    const JOIN_LA = `JOIN ${CDC}.dim_locales l ON l.id = c.id_local JOIN ${CDC}.dim_apps a ON a.id = l.id_app`
    // El gasto con su Clasificación P&L (rubcat.clasificacion_pyl, Trello #372), con el
    // reparto de gestión: una factura repartida suma en cada rubro solo su parte (07/12).
    const PAGOS_CLASIF = pagosConReparto(DS, CDC)
    const APP_RE = ES_APP_CANAL.source // la misma regex sirve en BigQuery (RE2); el nombre va en minúsculas

    const provisoriasP = leerProvisorias(fastify.gestionLectura, { desde, hasta, local, grupo }, req.log)
    // Líneas agregadas a mano en el Informe Mensual, en la Clasificación P&L que se les eligió (03/12).
    const manualesP = leerLineasManuales(fastify.analyticsDb, { mes, local, grupo }, req.log)
    const [[ventasRows], [origenRows], [gastosRows], [cajasRows], [cobrosRows], [ingresosRows], [tiposRows]] = await Promise.all([
      fastify.bq.query({
        query: `SELECT CAST(ROUND(SUM(total)) AS INT64) total,
                       CAST(ROUND(SUM(efectivo)) AS INT64) efectivo,
                       CAST(ROUND(SUM(fiscal)) AS INT64) fiscal,
                       SUM(comensales) AS comensales, SUM(tickets) AS tickets
                FROM ${DS}.vw_cajas WHERE fecha_dia BETWEEN @desde AND @hasta${scopeCond}`,
        params
      }),
      fastify.bq.query({
        query: `SELECT origin AS origen, CAST(ROUND(SUM(total)) AS INT64) total,
                       CAST(ROUND(SUM(efectivo)) AS INT64) efectivo, CAST(ROUND(SUM(fiscal)) AS INT64) fiscal
                FROM ${DS}.vw_cajas WHERE fecha_dia BETWEEN @desde AND @hasta${scopeCond}
                GROUP BY 1 ORDER BY total DESC`,
        params
      }),
      fastify.bq.query({
        query: `SELECT clasificacion_pyl, rubro, categoria,
                       CAST(ROUND(SUM(${GASTO_NETO})) AS INT64) total,
                       CAST(ROUND(SUM(IF(metodo != 'Efectivo' OR metodo IS NULL, ${GASTO_NETO}, 0))) AS INT64) fiscal,
                       CAST(ROUND(SUM(IF(metodo = 'Efectivo', ${GASTO_NETO}, 0))) AS INT64) efectivo
                FROM ${PAGOS_CLASIF}
                WHERE ${ES_GASTO} AND ${FECHA_PERIODO} BETWEEN @desde AND @hasta${scopeCond}
                GROUP BY 1, 2, 3 HAVING total != 0 ORDER BY total DESC`,
        params
      }),
      // Trello #374: el cuadro de ingresos. Cajas una por una (turno Evento o no) ...
      fastify.bq.query({
        query: `SELECT c.id, pc.tipo_turno, c.total, c.efectivo, c.fiscal
                FROM ${CDC}.raw_cajas c LEFT JOIN ${CDC}.public_cajas pc ON pc.id = c.id ${JOIN_LA}
                WHERE c.fecha_dia BETWEEN @desde AND @hasta${scopeLA}`,
        params
      }),
      // ... lo cobrado por apps en esas cajas ...
      fastify.bq.query({
        query: `SELECT d.id_caja, TRIM(d.nombre) AS nombre, SUM(d.monto) AS monto
                FROM ${CDC}.raw_caja_detalles d JOIN ${CDC}.raw_cajas c ON c.id = d.id_caja ${JOIN_LA}
                WHERE c.fecha_dia BETWEEN @desde AND @hasta${scopeLA} AND d.tipo = 'cobro'
                  AND REGEXP_CONTAINS(LOWER(TRIM(d.nombre)), @appRe)
                GROUP BY 1, 2`,
        params: { ...params, appRe: APP_RE }
      }),
      // ... y los ingresos cargados en gestión, por período (si no tiene, fecha), con su clasificación.
      fastify.bq.query({
        query: `SELECT importe, tipo AS id_tipo, metodo, rubro, categoria, clasificacion_pyl
                FROM ${PAGOS_CLASIF}
                WHERE ingresa_egreso = 'INGRESO' AND ${FECHA_PERIODO} BETWEEN @desde AND @hasta${scopeCond}`,
        params
      }),
      // Tipo de local (Gastronomía, Indumentaria…) para elegir las divisiones del IPC.
      fastify.bq.query({
        query: `SELECT DISTINCT pl.tipo_local FROM ${CDC}.public_locales pl
                JOIN ${CDC}.dim_locales l ON l.id = pl.id JOIN ${CDC}.dim_apps a ON a.id = l.id_app
                WHERE pl.tipo_local IS NOT NULL${scopeLA}`,
        params
      })
    ])

    const v = plainRows(ventasRows)[0] || {}
    const manuales = await manualesP
    const tiposLocal = plainRows(tiposRows).map((r) => r.tipo_local)
    const cajas = plainRows(cajasRows).map((r) => ({ ...r, total: Number(r.total || 0), efectivo: Number(r.efectivo || 0), fiscal: Number(r.fiscal || 0) }))
    const ingresos = armarTotalIngresos({
      cajas,
      cobros: plainRows(cobrosRows).map((r) => ({ ...r, monto: Number(r.monto || 0) })),
      partes: plainRows(ingresosRows).map((r) => ({ ...r, importe: Number(r.importe || 0) })),
    })
    // IPC de INDEC: si no responde, el P&L sale igual sin los indicadores.
    let ipc = null
    try { ipc = await leerIpcDivisiones(mes, tiposLocal) } catch (err) { req.log.warn({ err }, 'pyl: no se pudo leer el IPC de INDEC') }
    return {
      mes, scope: { grupo, local },
      ventas: {
        total: Number(v.total || 0), fiscal: Number(v.fiscal || 0), efectivo: Number(v.efectivo || 0),
        comensales: Number(v.comensales || 0), tickets: Number(v.tickets || 0),
        por_origen: plainRows(origenRows).map(r => ({
          origen: r.origen || '(sin origen)', total: Number(r.total || 0),
          fiscal: Number(r.fiscal || 0), efectivo: Number(r.efectivo || 0)
        }))
      },
      ingresos,
      tipos_local: tiposLocal,
      ipc,
      // Cada línea lleva `provisorio`: lo que de su total son provisorias abiertas (fijos y variables sin factura).
      // Las cargadas a mano en el Informe Mensual llevan `manual` (su total) bajo un rubro propio.
      gastos: [...sumarAGastos(plainRows(gastosRows).map(r => ({
        clasificacion: r.clasificacion_pyl || null,
        rubro: r.rubro || '(sin rubro)', categoria: r.categoria || '(sin categoría)',
        total: Number(r.total || 0), fiscal: Number(r.fiscal || 0), efectivo: Number(r.efectivo || 0)
      })), await provisoriasP), ...manuales.gastos],
      manuales_sin_clasificar: manuales.sinClasificar
    }
  })

  // GET /api/data/reporte-mensual?mes=YYYY-MM&grupo=&local= — Reporte de Ventas Mensuales.
  // Ventas de vw_cajas (total/comensales/tickets + split por origen). Gastos = pagos EGRESO
  // agregados por rubro+categoria+tipo de comprobante (vw_pagos.tipo = id_tipo), para que el
  // frontend reparta cada línea en columnas por tipo de comprobante.
  fastify.get('/reporte-mensual', { preHandler: [fastify.authenticate] }, async (req, reply) => {
    const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : null
    if (!mes) return reply.code(400).send({ error: 'mes (YYYY-MM) requerido' })
    const [y, m] = mes.split('-').map(Number)
    const desde = `${mes}-01`
    const hasta = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) // último día del mes
    const local = req.query.local ? String(req.query.local) : null
    const grupo = req.query.grupo ? String(req.query.grupo) : null
    const scopeCond = local ? ' AND local = @local' : (grupo ? ' AND grupo = @grupo' : '')
    const params = { desde, hasta }
    if (local) params.local = local
    else if (grupo) params.grupo = grupo

    const [[ventasRows], [origenRows], [gastosRows]] = await Promise.all([
      fastify.bq.query({
        query: `SELECT CAST(ROUND(SUM(total)) AS INT64) total,
                       SUM(comensales) AS comensales, SUM(tickets) AS tickets
                FROM ${DS}.vw_cajas WHERE fecha_dia BETWEEN @desde AND @hasta${scopeCond}`,
        params
      }),
      fastify.bq.query({
        query: `SELECT origin, CAST(ROUND(SUM(total)) AS INT64) total
                FROM ${DS}.vw_cajas WHERE fecha_dia BETWEEN @desde AND @hasta${scopeCond}
                GROUP BY 1 ORDER BY total DESC`,
        params
      }),
      fastify.bq.query({
        query: `SELECT rubro, categoria, tipo,
                       CAST(ROUND(SUM(importe)) AS INT64) total
                FROM ${pagosConReparto(DS, fastify.bqDatasetCdc)}
                WHERE ingresa_egreso = 'EGRESO' AND fecha_dia BETWEEN @desde AND @hasta${scopeCond}
                GROUP BY 1, 2, 3 ORDER BY total DESC`,
        params
      })
    ])

    const v = plainRows(ventasRows)[0] || {}
    return {
      mes, scope: { grupo, local },
      ventas: {
        total: Number(v.total || 0), comensales: Number(v.comensales || 0), tickets: Number(v.tickets || 0),
        por_origen: plainRows(origenRows).map(r => ({
          origin: r.origin || '(sin origen)', total: Number(r.total || 0)
        }))
      },
      gastos: plainRows(gastosRows).map(r => ({
        rubro: r.rubro || '(sin rubro)', categoria: r.categoria || '(sin categoría)',
        tipo: r.tipo || '(sin tipo)', total: Number(r.total || 0)
      }))
    }
  })

  // GET /api/data/:dataset/options — valores para poblar los dropdowns (acotados por grupo)
  fastify.get('/:dataset/options', { preHandler: [fastify.authenticate] }, async (req, reply) => {
    const def = DATASETS[req.params.dataset]
    if (!def) return reply.code(404).send({ error: 'Dataset inválido' })
    const grupo = req.query.grupo
    const grupoCond = grupo ? ' AND grupo = @grupo' : ''
    const params = grupo ? { grupo: String(grupo) } : {}
    // Una consulta por dimensión, todas en paralelo (en serie multiplicaba la latencia)
    const results = await Promise.all(def.dims.map(dim =>
      fastify.bq.query({
        query: `SELECT DISTINCT ${dim} AS v FROM ${DS}.${def.view}
                WHERE ${dim} IS NOT NULL${grupoCond} AND ${def.dateCol} >= DATE_SUB(CURRENT_DATE(), INTERVAL 365 DAY)
                ORDER BY 1 LIMIT 300`,
        params
      })
    ))
    const out = {}
    def.dims.forEach((dim, i) => { out[dim] = results[i][0].map(r => r.v) })
    return out
  })

  // GET /api/data/frescura — hora del último movimiento de gestión que ya está
  // en la réplica en vivo (Datastream, la misma de la que leen las vistas vw_*).
  //
  // Antes (/etl/status) se informaba el último corte del Job dcsmart-etl, que
  // corre cada hora y ya no alimenta ninguna pantalla: la barra decía "se
  // actualiza cada 1 hora" y los usuarios creían que los datos tenían una hora
  // de atraso cuando en realidad llegan en ~5 minutos (Trello #301).
  // source_timestamp es INT64 en milisegundos (hora del cambio en Postgres).
  fastify.get('/frescura', { preHandler: [fastify.authenticate] }, async (req) => {
    const CDC = fastify.bqDatasetCdc
    try {
      const [rows] = await fastify.bq.query({
        query: `SELECT TIMESTAMP_MILLIS(MAX(ts)) AS ultimo_dato FROM (
                  SELECT MAX(datastream_metadata.source_timestamp) AS ts FROM ${CDC}.public_pagos
                  UNION ALL
                  SELECT MAX(datastream_metadata.source_timestamp) AS ts FROM ${CDC}.public_cajas
                )`
      })
      return armarFrescura(plain(rows[0]?.ultimo_dato))
    } catch (err) {
      // El badge es informativo: si BigQuery no responde, la barra simplemente no lo muestra.
      req.log.warn({ err }, 'frescura: no se pudo consultar la réplica')
      return { ...SIN_DATO }
    }
  })
}
