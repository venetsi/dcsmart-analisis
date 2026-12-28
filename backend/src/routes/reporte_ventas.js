// Reporte de Ventas mensual por cliente (conjunto de locales de un grupo).
//
// Lee de BigQuery lo que viene de gestión y guarda lo que se corrige a mano en
// la base propia (rv_*; ver infra/00e_reporte_ventas.sql). Nunca escribe en la
// base de gestión. El armado de los números vive en el frontend
// (lib/reporteVentas.js); acá solo se juntan las piezas.

import { Storage } from '@google-cloud/storage'
import { crearLogosLocales } from '../lib/logosLocales.js'
import { crearIpc } from '../lib/ipc.js'
import {
  okMes, rangoReporte, esInterno, normalizarDato, mesCerrableVentas, nombresOk, logosOk, snapshotOk, datoEnSnapshot, okOrigenRegla,
  datoLibre, datoRestaurable, obsOk, paginaOk, ipcOk, OBS_MAX, hojasRvOk,
} from '../lib/reporteVentas.js'

const txt = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function plain (v) {
  if (v === null || v === undefined) return v
  if (typeof v !== 'object') return v
  if (v instanceof Date) return v.toISOString()
  if ('value' in v) return v.value
  return Number(v.toString())
}
const plainRows = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])))
// numeric de pg llega como string; los NULL se respetan.
const numOrNull = (v) => (v === null || v === undefined ? null : Number(v))
const numOk = (v) => typeof v === 'number' && Number.isFinite(v)
const numONull = (v) => v === null || numOk(v)
const MSG_INTERNO = 'Solo el equipo DC puede editar el reporte.'
const MSG_CERRADO = 'El mes está cerrado. Reabrilo para hacer cambios.'
const MSG_LOGO = 'Cada logo debe ser una imagen PNG, JPG o WEBP de hasta 400 KB.'
const BODY_CLIENTE = 4 * 1024 * 1024
const MSG_EN_CIERRE = 'Ese dato quedó guardado en el cierre del mes. Reabrilo para cambiarlo.'

// Nombre de 1 a 80 caracteres, recortado (null si no sirve).
const nombreOk = (v) => { const t = txt(v, 81); return t && t.length <= 80 ? t : null }
// Lista de locales: textos no vacíos, sin repetidos (null si queda vacía o es inválida).
function localesOk (v) {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return null
  const l = [...new Set(v.map((x) => x.trim()).filter(Boolean))]
  return l.length ? l : null
}

export default async function (fastify) {
  const DS = fastify.bqDataset
  const db = fastify.analyticsDb

  // Logo que cada local tiene en gestión: el de respaldo cuando el cliente no subió uno propio.
  const storage = new Storage()
  const logosDe = crearLogosLocales({
    consultar: async (grupo, locales) => (await fastify.dcsmartRo.query(
      `SELECT l.nombre, l.logo_url FROM locales l JOIN apps a ON a.id = l.id_app
        WHERE a.nombre = $1 AND l.nombre = ANY($2) AND l.logo_url IS NOT NULL`, [grupo, locales])).rows,
    descargar: async ({ bucket, archivo }) => (await storage.bucket(bucket).file(archivo).download())[0],
    log: fastify.log,
  })
  const conLogosLocal = async (cli) => (cli ? { ...cli, logosLocal: await logosDe(cli.grupo, cli.locales) } : cli)

  // { local: { 'YYYY-MM': [{ metodo, cantidad, filas, conCantidad, montoConCantidad }] } } con
  // la cantidad de cobros de cada método (caja_detalles.cantidad en gestión). filas/conCantidad
  // dicen cuántas líneas la traen y montoConCantidad cuánto vendieron esas líneas.
  const cantidadesDe = async (cajas) => {
    if (!cajas.length) return {}
    const deCaja = new Map(cajas.map((c) => [c.id, c]))
    try {
      const { rows } = await fastify.dcsmartRo.query(
        `SELECT id_caja::text AS id_caja, nombre AS metodo, SUM(cantidad)::int AS cantidad,
                COUNT(*)::int AS filas, COUNT(cantidad)::int AS con,
                COALESCE(SUM(monto) FILTER (WHERE cantidad IS NOT NULL), 0)::float AS monto_con
           FROM caja_detalles
          WHERE id_caja::text = ANY($1::text[]) AND tipo = 'cobro' AND monto <> 0
          GROUP BY 1, 2`, [[...deCaja.keys()]])
      const out = {}
      for (const r of rows) {
        const c = deCaja.get(r.id_caja)
        if (!c) continue
        const lista = ((out[c.local] ||= {})[c.mes] ||= [])
        const metodo = String(r.metodo ?? '').trim()
        const prev = lista.find((x) => x.metodo === metodo)
        if (prev) { prev.cantidad += r.cantidad ?? 0; prev.filas += r.filas; prev.conCantidad += r.con; prev.montoConCantidad += r.monto_con }
        else lista.push({ metodo, cantidad: r.cantidad ?? 0, filas: r.filas, conCantidad: r.con, montoConCantidad: r.monto_con })
      }
      return out
    } catch (err) {
      fastify.log.warn({ err }, 'reporte-ventas: no se pudo leer la cantidad de cobros de gestión')
      return {}
    }
  }
  // { local: ['No Show', 'Cheaf'] }: los turnos a mano de cada local en gestión (tabla local_turnos_a_mano de la 2.0,
  // 27/11). Las cajas con esos turnos son un canal propio, como las de Evento. Sin la tabla, el reporte sale igual.
  const turnosCanalDe = async (grupo, locales) => {
    if (!locales.length) return {}
    try {
      const { rows } = await fastify.dcsmartRo.query(
        `SELECT l.nombre AS local, t.nombre FROM local_turnos_a_mano t
           JOIN locales l ON l.id = t.id_local JOIN apps a ON a.id = l.id_app
          WHERE a.nombre = $1 AND l.nombre = ANY($2) ORDER BY t.orden, t.nombre`, [grupo, locales])
      const out = {}
      for (const r of rows) (out[r.local] ||= []).push(r.nombre)
      return out
    } catch (err) {
      fastify.log.warn({ err }, 'reporte-ventas: no se pudieron leer los turnos a mano de gestión')
      return {}
    }
  }
  // Inflación mensual (IPC de INDEC) para el acumulado; si falla, el reporte sale igual sin ella.
  const ipc = crearIpc({ db, log: fastify.log })
  const ipcDe = async (desde, hasta) => {
    try { return await ipc.leer(desde, hasta) } catch (err) {
      fastify.log.warn({ err }, 'reporte-ventas: no se pudo leer el IPC')
      return {}
    }
  }

  // GET /api/reporte-ventas/clientes?grupo= — los clientes definidos.
  fastify.get('/clientes', { preHandler: [fastify.authenticate] }, async (req) => {
    const grupo = txt(req.query.grupo)
    const { rows } = await db.query(
      `SELECT id, grupo, nombre, locales, nombres, logos FROM rv_cliente
        WHERE ($1 = '' OR grupo = $1) ORDER BY grupo, nombre`, [grupo])
    return Promise.all(rows.map(conLogosLocal))
  })

  // GET /api/reporte-ventas/:id?mes=YYYY-MM — todo lo que la pantalla necesita,
  // desde enero del año anterior hasta `mes`.
  fastify.get('/:id', { preHandler: [fastify.authenticate] }, async (req, reply) => {
    const id = Number(req.params.id)
    const mes = req.query.mes
    if (!Number.isInteger(id) || id <= 0 || !okMes(mes)) return reply.code(400).send({ error: 'id y mes (YYYY-MM) requeridos' })

    const cli = (await db.query('SELECT id, grupo, nombre, locales, nombres, logos FROM rv_cliente WHERE id = $1', [id])).rows[0]
    if (!cli) return reply.code(404).send({ error: 'Cliente no encontrado' })

    const { desde, hasta } = rangoReporte(mes)
    const params = { grupo: cli.grupo, locales: cli.locales, desde, hasta }
    const where = 'grupo = @grupo AND local IN UNNEST(@locales) AND fecha_dia BETWEEN @desde AND @hasta'

    // BigQuery no acepta un arreglo vacío como parámetro: sin locales no hay nada que consultar.
    const bq = cli.locales.length ? (q) => fastify.bq.query(q) : async () => [[]]
    const [[ventasRows], [detRows], [origRows], [idsRows], [turnoRows], [gestionRows], [modalidadRows], valores, cierres, reglas, historial, observaciones, inflacion, hojas, turnosCanal] = await Promise.all([
      // SUM sin COALESCE: si todo es NULL el dato no existe (null, no 0).
      // cajas / sinCubiertos / sinOrdenes: cuántas cajas hubo y cuántas no informaron
      // (NULL o 0). ventaConCubiertos / ventaConOrdenes: la venta de las cajas que sí
      // informaron, para que el promedio no mezcle ventas sin cubiertos (eventos, Big Box).
      bq({
        query: `SELECT local, FORMAT_DATE('%Y-%m', fecha_dia) mes,
                       CAST(ROUND(SUM(total)) AS INT64) venta, SUM(comensales) cubiertos, SUM(tickets) ordenes,
                       CAST(ROUND(SUM(efectivo)) AS INT64) efectivo,
                       CAST(ROUND(SUM(IF(comensales > 0, total, 0))) AS INT64) ventaConCubiertos,
                       CAST(ROUND(SUM(IF(tickets > 0, total, 0))) AS INT64) ventaConOrdenes,
                       COUNT(*) cajas,
                       COUNTIF(comensales IS NULL OR comensales = 0) sinCubiertos,
                       COUNTIF(tickets IS NULL OR tickets = 0) sinOrdenes
                  FROM ${DS}.vw_cajas WHERE ${where} GROUP BY 1, 2`,
        params
      }),
      // Cobros por método de pago (los gastos y otros tipos no son venta).
      bq({
        query: `SELECT local, FORMAT_DATE('%Y-%m', fecha_dia) mes, metodo, SUM(monto) monto
                  FROM ${DS}.vw_caja_detalles WHERE ${where} AND tipo = 'cobro' GROUP BY 1, 2, 3`,
        params
      }),
      bq({
        query: `SELECT local, FORMAT_DATE('%Y-%m', fecha_dia) mes, origin, SUM(total) total
                  FROM ${DS}.vw_cajas WHERE ${where} GROUP BY 1, 2, 3`,
        params
      }),
      bq({
        query: `SELECT id, local, FORMAT_DATE('%Y-%m', fecha_dia) mes FROM ${DS}.vw_cajas WHERE ${where}`,
        params
      }),
      // Venta por tipo de turno de la caja (Mañana, Noche, Evento…): las cajas de turno
      // Evento son el canal Eventos. vw_cajas no trae el turno: sale de la réplica de gestión.
      bq({
        query: `SELECT c.local, FORMAT_DATE('%Y-%m', c.fecha_dia) mes, TRIM(pc.tipo_turno) turno,
                       CAST(ROUND(SUM(c.total)) AS INT64) venta, SUM(c.comensales) cubiertos, SUM(c.tickets) ordenes,
                       COUNT(*) cajas
                  FROM (SELECT id, local, fecha_dia, total, comensales, tickets FROM ${DS}.vw_cajas WHERE ${where}) c
                  LEFT JOIN (SELECT id, tipo_turno FROM ${fastify.bqDatasetCdc}.public_cajas) pc ON pc.id = c.id
                 GROUP BY 1, 2, 3`,
        params
      }),
      // Ventas cargadas en gestión como ingreso, sin caja (30/11/2026): rubro Ventas
      // (Ventas/Eventos es el canal Eventos; las demás categorías, un canal con su nombre)
      // y los eventos cargados antes con otros rubros (Eventos/Evento, Evento/Gastos…),
      // con la misma regla que el cuadro Total ingresos. Mes = período (si no tiene, fecha).
      bq({
        query: `SELECT local, FORMAT_DATE('%Y-%m', COALESCE(periodo_dia, fecha_dia)) mes,
                       TRIM(rubro) rubro, TRIM(categoria) categoria, TRIM(metodo) metodo,
                       SUM(importe) monto, COUNT(*) cantidad
                  FROM ${DS}.vw_pagos
                 WHERE grupo = @grupo AND local IN UNNEST(@locales) AND ingresa_egreso = 'INGRESO'
                   AND COALESCE(periodo_dia, fecha_dia) BETWEEN @desde AND @hasta
                   AND (LOWER(TRIM(rubro)) = 'ventas'
                        OR REGEXP_CONTAINS(LOWER(TRIM(rubro)), r'^eventos?$')
                        OR REGEXP_CONTAINS(LOWER(TRIM(categoria)), r'^eventos?$'))
                 GROUP BY 1, 2, 3, 4, 5`,
        params
      }),
      // Venta por modalidad (Salón, Mostrador, Takeaway, Delivery, Web, Online, Fuera de turno):
      // los renglones "informativo" de cada caja que dicen dónde se vendió (01/12/2026). Los
      // demás informativos (Tarjetas, Vaciados, Retiros, Fondo inicial…) son plata, no venta.
      bq({
        query: `SELECT local, FORMAT_DATE('%Y-%m', fecha_dia) mes, TRIM(metodo) nombre,
                       SUM(monto) monto, COUNT(DISTINCT id_caja) cajas
                  FROM ${DS}.vw_caja_detalles
                 WHERE ${where} AND tipo = 'informativo'
                   AND REGEXP_CONTAINS(LOWER(TRIM(metodo)), r'^(sal[oó]n|mostrador|take ?away|delivery|web|online|fuera de turno)$')
                 GROUP BY 1, 2, 3`,
        params
      }),
      db.query(`SELECT local, mes, dato, valor, original, actualizado_por, actualizado_at
                  FROM rv_valor WHERE cliente_id = $1 AND mes >= $2 AND mes <= $3
                 ORDER BY local, mes, dato`, [id, desde.slice(0, 7), mes]),
      // Solo meses cerrados: son los que reemplazan al cálculo.
      db.query(`SELECT mes, origen, snapshot, cerrado, cerrado_por, cerrado_at
                  FROM rv_cierre WHERE cliente_id = $1 AND cerrado AND mes >= $2 AND mes <= $3
                 ORDER BY mes`, [id, desde.slice(0, 7), mes]),
      db.query(`SELECT local, match, valor, canal, delivery FROM rv_regla_canal
                 WHERE cliente_id = $1 ORDER BY local, match, valor`, [id]),
      db.query(`SELECT local, mes, dato, antes, despues, por, at FROM rv_valor_historial
                 WHERE cliente_id = $1 AND mes = $2 ORDER BY at DESC, id DESC LIMIT 200`, [id, mes]),
      db.query(`SELECT pagina, texto, actualizado_por, actualizado_at FROM rv_observacion
                 WHERE cliente_id = $1 AND mes = $2 AND reporte = 'ventas'`, [id, mes]),
      ipcDe(desde.slice(0, 7), mes),
      db.query(`SELECT hojas FROM reporte_hojas WHERE cliente_id = $1 AND reporte = 'ventas'`, [id]),
      turnosCanalDe(cli.grupo, cli.locales),
    ])

    const auto = Object.fromEntries(cli.locales.map((l) => [l, { meses: {}, detalles: {}, cajasOrigen: {}, turnos: {}, turnosCanal: turnosCanal[l] || [] }]))
    for (const r of plainRows(turnoRows)) {
      if (!auto[r.local]) continue
      ;(auto[r.local].turnos[r.mes] ||= []).push({
        turno: r.turno || null, venta: numOrNull(r.venta), cubiertos: numOrNull(r.cubiertos),
        ordenes: numOrNull(r.ordenes), cajas: numOrNull(r.cajas),
      })
    }
    for (const r of plainRows(modalidadRows)) {
      if (!auto[r.local]) continue
      ;((auto[r.local].modalidades ||= {})[r.mes] ||= []).push({ nombre: r.nombre, monto: numOrNull(r.monto), cajas: numOrNull(r.cajas) })
    }
    for (const r of plainRows(gestionRows)) {
      if (!auto[r.local]) continue
      ;((auto[r.local].gestion ||= {})[r.mes] ||= []).push({
        rubro: r.rubro || '', categoria: r.categoria || '', metodo: r.metodo || '',
        monto: numOrNull(r.monto), cantidad: numOrNull(r.cantidad),
      })
    }
    for (const r of plainRows(ventasRows)) {
      if (!auto[r.local]) continue
      auto[r.local].meses[r.mes] = {
        venta: numOrNull(r.venta), cubiertos: numOrNull(r.cubiertos), ordenes: numOrNull(r.ordenes),
        efectivo: numOrNull(r.efectivo),
        ventaConCubiertos: numOrNull(r.ventaConCubiertos), ventaConOrdenes: numOrNull(r.ventaConOrdenes),
        cajas: numOrNull(r.cajas), sinCubiertos: numOrNull(r.sinCubiertos), sinOrdenes: numOrNull(r.sinOrdenes),
      }
    }
    for (const r of plainRows(detRows)) {
      if (!auto[r.local]) continue
      ;(auto[r.local].detalles[r.mes] ||= []).push({ metodo: r.metodo, monto: numOrNull(r.monto) })
    }
    for (const r of plainRows(origRows)) {
      if (!auto[r.local]) continue
      ;(auto[r.local].cajasOrigen[r.mes] ||= []).push({ origin: r.origin, total: numOrNull(r.total) })
    }
    // Cantidad de cobros por método y mes (los tickets de cada app). No está en BigQuery:
    // se lee de gestión por id de caja. Si no se puede, el reporte sale igual sin ellos.
    for (const [local, porMes] of Object.entries(await cantidadesDe(plainRows(idsRows)))) {
      if (auto[local]) auto[local].cantidades = porMes
    }

    return {
      cliente: await conLogosLocal(cli), mes, auto,
      valores: valores.rows.map((v) => ({ ...v, valor: numOrNull(v.valor), original: numOrNull(v.original) })),
      cierres: cierres.rows,
      reglas: reglas.rows,
      historial: historial.rows.map((h) => ({ ...h, antes: numOrNull(h.antes), despues: numOrNull(h.despues) })),
      observaciones: Object.fromEntries(observaciones.rows.map((o) => [o.pagina, o])),
      ipc: inflacion,
      hojas: hojas.rows[0]?.hojas ?? [],
    }
  })

  // ---- Escritura: solo el equipo DC ----
  const interno = async (req, reply) => {
    if (!esInterno(req.user)) return reply.code(403).send({ error: MSG_INTERNO })
  }
  const pre = { preHandler: [fastify.authenticate, interno] }
  const quien = (req) => req.user.email || req.user.nombre || String(req.user.id)
  const idDe = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 ? n : null }
  const getCli = async (id) => (await db.query('SELECT id, grupo, nombre, locales, nombres, logos FROM rv_cliente WHERE id = $1', [id])).rows[0]
  const mesCerrado = async (c, id, mes) =>
    (await c.query('SELECT 1 FROM rv_cierre WHERE cliente_id = $1 AND mes = $2 AND cerrado', [id, mes])).rowCount > 0
  // Foto del mes si está cerrado (null si está abierto), bloqueada hasta el fin de la transacción.
  const cierreDe = async (c, id, mes) =>
    (await c.query('SELECT snapshot FROM rv_cierre WHERE cliente_id = $1 AND mes = $2 AND cerrado FOR UPDATE', [id, mes])).rows[0] || null

  // Corrige (o borra la corrección de) un dato. valor null = restaurar.
  // En un mes cerrado solo se completa lo que la foto no trae (Ruling 24), salvo
  // cubiertos, órdenes y tickets, que se corrigen siempre (datoLibre).
  fastify.put('/:id/valor', pre, async (req, reply) => {
    const id = idDe(req)
    const b = req.body || {}
    const dato = normalizarDato(b.dato)
    const local = typeof b.local === 'string' ? b.local.trim() : ''
    if (!id || !okMes(b.mes) || !dato || !local) return reply.code(400).send({ error: 'Faltan datos o son inválidos (local, mes, dato).' })
    if (!numONull(b.valor) || b.valor === undefined || !numONull(b.original) || b.original === undefined) {
      return reply.code(400).send({ error: 'valor y original deben ser números o null.' })
    }
    const cli = await getCli(id)
    if (!cli) return reply.code(404).send({ error: 'Cliente no encontrado' })
    if (!cli.locales.includes(local)) return reply.code(400).send({ error: 'El local no pertenece al cliente.' })

    const c = await db.connect()
    try {
      await c.query('BEGIN')
      const cierre = await cierreDe(c, id, b.mes)
      if (cierre && !datoLibre(dato) && datoEnSnapshot(cierre.snapshot, local, dato)) { await c.query('ROLLBACK'); return reply.code(409).send({ error: MSG_EN_CIERRE }) }
      const prev = (await c.query(
        'SELECT valor FROM rv_valor WHERE cliente_id = $1 AND local = $2 AND mes = $3 AND dato = $4 FOR UPDATE',
        [id, local, b.mes, dato])).rows[0]
      const antes = prev ? Number(prev.valor) : b.original
      if (b.valor === null) {
        await c.query('DELETE FROM rv_valor WHERE cliente_id = $1 AND local = $2 AND mes = $3 AND dato = $4', [id, local, b.mes, dato])
      } else {
        await c.query(
          `INSERT INTO rv_valor (cliente_id, local, mes, dato, valor, original, actualizado_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (cliente_id, local, mes, dato)
           DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, actualizado_at = now()`,
          [id, local, b.mes, dato, b.valor, b.original, quien(req)])
      }
      await c.query(
        `INSERT INTO rv_valor_historial (cliente_id, local, mes, dato, antes, despues, por)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, local, b.mes, dato, antes, b.valor, quien(req)])
      await c.query('COMMIT')
      return { ok: true }
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally { c.release() }
  })

  // Observación opcional de una hoja. texto vacío = borrarla. Se puede escribir aunque
  // el mes esté cerrado: es un comentario, no cambia ningún número.
  fastify.put('/:id/observacion', pre, async (req, reply) => {
    const id = idDe(req)
    const b = req.body || {}
    const texto = obsOk(b.texto)
    if (!id || !okMes(b.mes) || !paginaOk(b.pagina)) return reply.code(400).send({ error: 'Faltan datos o son inválidos (mes, hoja).' })
    if (texto === null) return reply.code(400).send({ error: `La observación puede tener hasta ${OBS_MAX} caracteres.` })
    if (!(await getCli(id))) return reply.code(404).send({ error: 'Cliente no encontrado' })
    if (!texto) {
      await db.query(`DELETE FROM rv_observacion WHERE cliente_id = $1 AND mes = $2 AND pagina = $3 AND reporte = 'ventas'`, [id, b.mes, b.pagina])
    } else {
      await db.query(
        `INSERT INTO rv_observacion (cliente_id, mes, pagina, reporte, texto, actualizado_por) VALUES ($1,$2,$3,'ventas',$4,$5)
         ON CONFLICT (cliente_id, mes, pagina, reporte)
         DO UPDATE SET texto = EXCLUDED.texto, actualizado_por = EXCLUDED.actualizado_por, actualizado_at = now()`,
        [id, b.mes, b.pagina, texto, quien(req)])
    }
    return { ok: true }
  })

  // Inflación de un mes cargada a mano (vale para todos los clientes). null = volver
  // a la de INDEC: se borra lo cargado y se vuelve a consultar.
  fastify.put('/ipc', pre, async (req, reply) => {
    const b = req.body || {}
    if (!okMes(b.mes) || b.variacion === undefined || !ipcOk(b.variacion)) {
      return reply.code(400).send({ error: 'mes (YYYY-MM) y variacion (un % entre -50 y 100, o null) requeridos.' })
    }
    if (b.variacion === null) {
      await db.query(`DELETE FROM rv_ipc WHERE mes = $1 AND fuente = 'mano'`, [b.mes])
      try { await ipc.actualizar(b.mes) } catch (err) { fastify.log.warn({ err }, 'reporte-ventas: no se pudo consultar el IPC de INDEC') }
    } else {
      await db.query(
        `INSERT INTO rv_ipc (mes, variacion, fuente, actualizado_por) VALUES ($1, $2, 'mano', $3)
         ON CONFLICT (mes) DO UPDATE SET variacion = EXCLUDED.variacion, fuente = 'mano',
           actualizado_por = EXCLUDED.actualizado_por, actualizado_at = now()`, [b.mes, b.variacion, quien(req)])
    }
    return { ok: true }
  })

  // Borra las correcciones del mes que son del Reporte de Ventas (quedan en el historial).
  // Los datos del Informe mensual que viven en rv_valor (días, indicadores 'ind:*') no se tocan.
  fastify.post('/:id/restaurar', pre, async (req, reply) => {
    const id = idDe(req)
    const mes = req.body?.mes
    if (!id || !okMes(mes)) return reply.code(400).send({ error: 'mes (YYYY-MM) requerido' })
    if (!(await getCli(id))) return reply.code(404).send({ error: 'Cliente no encontrado' })
    const c = await db.connect()
    try {
      await c.query('BEGIN')
      if (await mesCerrado(c, id, mes)) { await c.query('ROLLBACK'); return reply.code(409).send({ error: MSG_CERRADO }) }
      const datos = (await c.query('SELECT DISTINCT dato FROM rv_valor WHERE cliente_id = $1 AND mes = $2', [id, mes]))
        .rows.map((r) => r.dato).filter(datoRestaurable)
      const del = await c.query(
        'DELETE FROM rv_valor WHERE cliente_id = $1 AND mes = $2 AND dato = ANY($3::text[]) RETURNING local, dato, valor', [id, mes, datos])
      for (const r of del.rows) {
        await c.query(
          `INSERT INTO rv_valor_historial (cliente_id, local, mes, dato, antes, despues, por)
           VALUES ($1,$2,$3,$4,$5,NULL,$6)`, [id, r.local, mes, r.dato, r.valor, quien(req)])
      }
      await c.query('COMMIT')
      return { ok: true, restaurados: del.rowCount }
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally { c.release() }
  })

  fastify.post('/:id/cerrar', pre, async (req, reply) => {
    const id = idDe(req)
    const { mes, snapshot, anticipado } = req.body || {}
    if (!id || !okMes(mes)) return reply.code(400).send({ error: 'mes (YYYY-MM) requerido' })
    if (!mesCerrableVentas(mes, anticipado)) return reply.code(400).send({ error: 'El mes todavía no terminó: hay que confirmar el cierre anticipado.' })
    if (!snapshotOk(snapshot)) return reply.code(400).send({ error: 'Falta la foto del mes (snapshot con sus locales).' })
    if (!(await getCli(id))) return reply.code(404).send({ error: 'Cliente no encontrado' })
    // Inserta, o vuelve a cerrar si había quedado abierto (la foto que se reemplaza
    // queda en snapshot_anterior); si ya estaba cerrado no toca nada.
    const { rowCount } = await db.query(
      `INSERT INTO rv_cierre (cliente_id, mes, origen, snapshot, cerrado, cerrado_por)
       VALUES ($1,$2,'reporte',$3,true,$4)
       ON CONFLICT (cliente_id, mes) DO UPDATE
         SET origen = 'reporte', snapshot_anterior = rv_cierre.snapshot, snapshot = EXCLUDED.snapshot, cerrado = true,
             cerrado_por = EXCLUDED.cerrado_por, cerrado_at = now()
       WHERE NOT rv_cierre.cerrado`, [id, mes, JSON.stringify(snapshot), quien(req)])
    if (!rowCount) return reply.code(409).send({ error: 'El mes ya estaba cerrado.' })
    return { ok: true }
  })

  // El snapshot queda como referencia; el mes vuelve a calcularse.
  fastify.post('/:id/reabrir', pre, async (req, reply) => {
    const id = idDe(req)
    const mes = req.body?.mes
    if (!id || !okMes(mes)) return reply.code(400).send({ error: 'mes (YYYY-MM) requerido' })
    const { rowCount } = await db.query(
      'UPDATE rv_cierre SET cerrado = false WHERE cliente_id = $1 AND mes = $2 AND cerrado', [id, mes])
    if (!rowCount) return reply.code(404).send({ error: 'El mes no estaba cerrado.' })
    return { ok: true }
  })

  // ---- Clientes ----
  fastify.post('/clientes', { ...pre, bodyLimit: BODY_CLIENTE }, async (req, reply) => {
    const grupo = txt(req.body?.grupo)
    const nombre = nombreOk(req.body?.nombre)
    const locales = localesOk(req.body?.locales)
    if (!grupo || !nombre || !locales) return reply.code(400).send({ error: 'Faltan el grupo, el nombre (hasta 80 caracteres) o los locales.' })
    const nombres = nombresOk(req.body?.nombres, locales)
    if (nombres === null) return reply.code(400).send({ error: 'Los nombres de los locales deben ser texto de hasta 60 caracteres.' })
    const logos = logosOk(req.body?.logos, locales)
    if (logos === null) return reply.code(400).send({ error: MSG_LOGO })
    try {
      const { rows } = await db.query(
        `INSERT INTO rv_cliente (grupo, nombre, locales, nombres, logos, creado_por) VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id, grupo, nombre, locales, nombres, logos`,
        [grupo, nombre, locales, JSON.stringify(nombres ?? {}), JSON.stringify(logos ?? {}), quien(req)])
      return conLogosLocal(rows[0])
    } catch (e) {
      if (e.code === '23505') return reply.code(409).send({ error: 'Ya existe un cliente con ese nombre en el grupo.' })
      throw e
    }
  })

  fastify.put('/clientes/:id', { ...pre, bodyLimit: BODY_CLIENTE }, async (req, reply) => {
    const id = idDe(req)
    const nombre = nombreOk(req.body?.nombre)
    const locales = localesOk(req.body?.locales)
    if (!id || !nombre || !locales) return reply.code(400).send({ error: 'Faltan el nombre (hasta 80 caracteres) o los locales.' })
    const nombres = nombresOk(req.body?.nombres, locales)
    if (nombres === null) return reply.code(400).send({ error: 'Los nombres de los locales deben ser texto de hasta 60 caracteres.' })
    const logos = logosOk(req.body?.logos, locales)
    if (logos === null) return reply.code(400).send({ error: MSG_LOGO })
    try {
      // Sin `nombres` o `logos` en el pedido se conservan los que había (solo de los locales que siguen).
      const { rows } = await db.query(
        `UPDATE rv_cliente SET nombre = $2, locales = $3,
                nombres = COALESCE($4::jsonb, (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
                                                 FROM jsonb_each(nombres) AS e(k, v) WHERE k = ANY($3))),
                logos = COALESCE($5::jsonb, (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
                                               FROM jsonb_each(logos) AS e(k, v) WHERE k = ANY($3)))
          WHERE id = $1
         RETURNING id, grupo, nombre, locales, nombres, logos`,
        [id, nombre, locales, nombres === undefined ? null : JSON.stringify(nombres), logos === undefined ? null : JSON.stringify(logos)])
      if (!rows[0]) return reply.code(404).send({ error: 'Cliente no encontrado' })
      return conLogosLocal(rows[0])
    } catch (e) {
      if (e.code === '23505') return reply.code(409).send({ error: 'Ya existe un cliente con ese nombre en el grupo.' })
      throw e
    }
  })

  // ---- Reglas de canal ----
  // Qué hojas lleva el reporte del cliente y en qué orden (como en el Informe mensual).
  fastify.put('/:id/hojas', pre, async (req, reply) => {
    const id = idDe(req)
    if (!id) return reply.code(400).send({ error: 'El cliente no es válido.' })
    if (!(await getCli(id))) return reply.code(404).send({ error: 'Cliente no encontrado' })
    const hojas = hojasRvOk(req.body?.hojas)
    if (!hojas) return reply.code(400).send({ error: 'La lista de hojas no es válida.' })
    await db.query(
      `INSERT INTO reporte_hojas (cliente_id, reporte, hojas, actualizado_por) VALUES ($1,'ventas',$2,$3)
       ON CONFLICT (cliente_id, reporte)
       DO UPDATE SET hojas = EXCLUDED.hojas, actualizado_por = EXCLUDED.actualizado_por, actualizado_at = now()`,
      [id, JSON.stringify(hojas), quien(req)])
    return { ok: true }
  })

  fastify.put('/:id/regla', pre, async (req, reply) => {
    const id = idDe(req)
    const b = req.body || {}
    const local = txt(b.local)
    const valor = nombreOk(b.valor)
    const canal = nombreOk(b.canal)
    if (!id || !local || !['metodo', 'origen'].includes(b.match) || !valor || !canal || typeof b.delivery !== 'boolean') {
      return reply.code(400).send({ error: 'Faltan datos o son inválidos (local, match, valor, canal, delivery).' })
    }
    if (canal === 'Local') return reply.code(400).send({ error: '"Local" es un canal calculado: no se le asignan reglas.' })
    if (b.match === 'origen' && !okOrigenRegla(valor)) {
      return reply.code(400).send({ error: 'Por origen de caja solo se asignan las cajas cargadas a mano (DCSMART). Las de TapTap o Fudo se asignan por método de cobro.' })
    }
    const cli = await getCli(id)
    if (!cli) return reply.code(404).send({ error: 'Cliente no encontrado' })
    if (!cli.locales.includes(local)) return reply.code(400).send({ error: 'El local no pertenece al cliente.' })
    await db.query(
      `INSERT INTO rv_regla_canal (cliente_id, local, match, valor, canal, delivery, actualizado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (cliente_id, local, match, valor)
       DO UPDATE SET canal = EXCLUDED.canal, delivery = EXCLUDED.delivery,
                     actualizado_por = EXCLUDED.actualizado_por, actualizado_at = now()`,
      [id, local, b.match, valor, canal, b.delivery, quien(req)])
    return { ok: true }
  })

  fastify.delete('/:id/regla', pre, async (req, reply) => {
    const id = idDe(req)
    const b = req.body || {}
    const local = txt(b.local)
    const valor = txt(b.valor, 80)
    if (!id || !local || !['metodo', 'origen'].includes(b.match) || !valor) return reply.code(400).send({ error: 'Faltan local, match o valor.' })
    const { rowCount } = await db.query(
      'DELETE FROM rv_regla_canal WHERE cliente_id = $1 AND local = $2 AND match = $3 AND valor = $4', [id, local, b.match, valor])
    if (!rowCount) return reply.code(404).send({ error: 'La regla no existe.' })
    return { ok: true }
  })
}
