// Tablero ejecutivo: los números macro de toda la plataforma para presentar.
// Pedido de Max (14/12/2026): solo locales de Gastronomía y solo super_admin.
//
// Lo que se mide (fórmulas acordadas con Max):
//   A  ingresos = cajas (por fecha de inicio) + OPs de ingreso del rubro Ventas
//      (por fecha de factura), abierto por medio de cobro.
//   B  egresos = OPs de egreso sin CM ni STK, por fecha de factura; las NC restan.
//   C  avión % = (A − comprobantes EMITIDOS en ARCA) / A, con Mis comprobantes,
//      solo en los días y CUITs que tienen archivo subido.
//   D  deuda con proveedores: lo facturado y no pagado al cierre de cada mes, y
//      los días entre factura y pago.
//   I  inflación mensual (INDEC, nivel general).
//   X  CMV / ventas = (CMV Alimentos + CMV Bebidas) / (ventas de caja + OPs del
//      rubro Ventas), por PERÍODO.
//   G  inflación de alimentos (01) y bebidas (02) ponderada por el CMV del mes.
//
// Las consultas no crean nada en BigQuery: son SELECT con CTE. Corte en 2025
// (los datos anteriores no se midieron ni corrigieron).

export const DESDE = '2025-01-01'
export const TIPO_LOCAL = 'Gastronomía'

// Solo super_admin ACTIVO. Se vuelve a mirar en cada pedido: sacarle el rol a
// alguien corta el acceso sin esperar a que venza su sesión de 12 horas.
export function esSuperAdmin (usuario) {
  return Boolean(usuario?.activo) && (usuario.roles ?? []).includes('super_admin')
}

const ID_OK = /^[A-Za-z0-9_-]+$/
const CONEXION_OK = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
function id (v, nombre) {
  if (!ID_OK.test(String(v ?? ''))) throw new Error(`${nombre} inválido`)
  return v
}

// Las apps de delivery: misma regla que Total ingresos (lib/totalIngresos.js, ES_APP_CANAL).
const RE_APP = String.raw`^(online\s+)?(rappi|pedidos?\s*ya|peya|mp\s*delivery|uber\s*eats)(\s+efectivo)?$`
const RE_APP_EFECTIVO = String.raw`^(online\s+)?(rappi|pedidos?\s*ya|peya|mp\s*delivery|uber\s*eats)\s+efectivo$`

// Clasifica un medio de pago por su nombre (detalle de caja o método de la OP).
// El banco de una transferencia NO está en los datos (medido 14/12): los cobros
// dicen "Transferencia", "Transf Inmediata"...
export const FN_MEDIO = `
CREATE TEMP FUNCTION medio_de(nombre STRING) AS (
  CASE
    WHEN TRIM(IFNULL(nombre, '')) = '' THEN 'Sin medio'
    WHEN REGEXP_CONTAINS(LOWER(TRIM(nombre)), r'${RE_APP}') THEN 'Aplicaciones'
    WHEN REGEXP_CONTAINS(LOWER(TRIM(nombre)), r'^(mp|mercado)') THEN 'Mercado Pago'
    WHEN REGEXP_CONTAINS(LOWER(TRIM(nombre)), r'transf') THEN 'Transferencia'
    WHEN REGEXP_CONTAINS(LOWER(TRIM(nombre)), r'efectivo|\\bef$|^d.lar|^euro') THEN 'Efectivo'
    WHEN REGEXP_CONTAINS(LOWER(TRIM(nombre)), r'autom|nota de cr') THEN 'Otros medios'
    WHEN REGEXP_CONTAINS(LOWER(TRIM(nombre)),
           r'cr.dito|d.bito|tarjeta|lapos|payway|posnet|fiserv|clover|^nave|visa|master|amex|cabal') THEN 'Tarjetas'
    ELSE 'Otros medios'
  END
);
CREATE TEMP FUNCTION app_de(nombre STRING) AS (
  CASE
    WHEN REGEXP_CONTAINS(LOWER(nombre), r'rappi') THEN 'Rappi'
    WHEN REGEXP_CONTAINS(LOWER(nombre), r'pedidos?\\s*ya|peya') THEN 'PedidosYa'
    WHEN REGEXP_CONTAINS(LOWER(nombre), r'mp\\s*delivery') THEN 'MP Delivery'
    ELSE 'Uber Eats'
  END
);`

// Arma las cuatro consultas. `cdc` es la réplica en vivo de gestión (Datastream).
export function consultas ({ proyecto, cdc, conexion }) {
  const T = (t) => `\`${id(proyecto, 'proyecto')}.${id(cdc, 'dataset')}.${t}\``
  if (!CONEXION_OK.test(String(conexion ?? ''))) throw new Error('conexión inválida')

  // Locales de Gastronomía (la misma regla que el tablero de la TV), con el CUIT
  // del proveedor asignado al local (Facturación → proveedor del local).
  const locales = `
locales AS (
  SELECT pl.id AS id_local, pl.id_app, IFNULL(pl.activo, FALSE) AS activo,
         NULLIF(REGEXP_REPLACE(IFNULL(pr.cuit, ''), r'[^0-9]', ''), '') AS cuit
  FROM ${T('public_locales')} pl
  LEFT JOIN ${T('dim_proveedores')} pr ON pr.id = pl.id_proveedor
  WHERE pl.tipo_local = @tipo
)`

  // OPs partidas por el reparto de rubro (pago_rubcats, como pagosConReparto).
  // Un pago repartido sale en varias filas: para contar o promediar por OP, agrupar por id.
  const pagos = `
pagos AS (
  SELECT p.id, p.fecha_dia, DATE(p.periodo) AS periodo_dia, p.id_local,
         IFNULL(p.id_tipo, '') AS tipo,
         IFNULL(p.ingresa_egreso, FALSE) AS es_ingreso,
         p.importe * COALESCE(pr.porcentaje / 100, 1) AS importe,
         UPPER(TRIM(rc.rubro)) AS rubro,
         mp.nombre AS metodo,
         IFNULL(p.pagado, FALSE) AS pagado,
         -- Hay fechas de pago basura (año 0001): antes del 2000 se toman como "sin fecha"
         IF(p.pagado, COALESCE(IF(DATE(p.fecha_pago) >= DATE '2000-01-01', DATE(p.fecha_pago), NULL),
                               IF(DATE(p.cashflow)   >= DATE '2000-01-01', DATE(p.cashflow),   NULL)), NULL) AS fecha_pagado
  FROM ${T('raw_pagos')} p
  JOIN locales l ON l.id_local = p.id_local
  LEFT JOIN ${T('public_pago_rubcats')} pr ON pr.id_pago = p.id
  LEFT JOIN ${T('dim_rubcat')} rc ON rc.id = COALESCE(pr.id_rubcat, p.id_rubcat)
  LEFT JOIN ${T('dim_metodos_pago')} mp ON mp.id = p.id_metodo
  WHERE p.fecha_dia >= DATE '${DESDE}'
)`

  const cajas = `
cajas AS (
  SELECT c.id, c.fecha_dia, c.id_local, IFNULL(c.total, 0) AS total, IFNULL(c.efectivo, 0) AS efectivo, c.origin
  FROM ${T('raw_cajas')} c
  JOIN locales l ON l.id_local = c.id_local
  WHERE c.fecha_dia >= DATE '${DESDE}'
)`

  // Lo que entra como venta por OP: ingreso del rubro Ventas que no es NC
  // (en gestión una NCA/NCB es ingreso siempre y es de compras).
  const ES_VENTA_OP = `es_ingreso AND rubro = 'VENTAS' AND NOT STARTS_WITH(tipo, 'NC')`
  // Egreso neto: los egresos suman y las NC (ingreso con tipo NC*) restan.
  const GASTO_O_NC = `(NOT es_ingreso OR STARTS_WITH(tipo, 'NC'))`
  const ES_EGRESO = `tipo NOT IN ('CM', 'STK') AND ${GASTO_O_NC}`

  // ── Una fila por mes: A, B, D y el CMV ──────────────────────────────────────
  const mensual = `
WITH ${locales}, ${pagos}, ${cajas},
a_cajas AS (SELECT DATE_TRUNC(fecha_dia, MONTH) AS mes, SUM(total) AS a_cajas FROM cajas GROUP BY mes),
a_ops AS (SELECT DATE_TRUNC(fecha_dia, MONTH) AS mes, SUM(importe) AS a_ops_ventas FROM pagos WHERE ${ES_VENTA_OP} GROUP BY mes),
b AS (SELECT DATE_TRUNC(fecha_dia, MONTH) AS mes, SUM(IF(es_ingreso, -importe, importe)) AS b_total FROM pagos WHERE ${ES_EGRESO} GROUP BY mes),
-- D: una fila por OP de egreso (el reparto la parte en varias)
ops_deuda AS (
  SELECT id, ANY_VALUE(fecha_dia) AS fecha_dia, ANY_VALUE(pagado) AS pagado,
         ANY_VALUE(fecha_pagado) AS fecha_pagado, SUM(importe) AS importe
  FROM pagos
  WHERE NOT es_ingreso AND tipo NOT IN ('CM', 'STK')
  GROUP BY id
),
hoy AS (SELECT DATE_TRUNC(CURRENT_DATE('America/Argentina/Buenos_Aires'), MONTH) AS mes_actual),
-- Deuda al cierre del mes M: facturada hasta fin de M y no pagada a esa fecha. Cuenta
-- desde el mes de la factura hasta el anterior al del pago. Pagada sin fecha: no cuenta.
d_saldo AS (
  SELECT mes, SUM(o.importe) AS d_saldo, COUNT(*) AS d_ops_impagas
  FROM ops_deuda o, hoy,
  UNNEST(GENERATE_DATE_ARRAY(
    DATE_TRUNC(o.fecha_dia, MONTH),
    CASE
      WHEN NOT o.pagado THEN hoy.mes_actual
      WHEN o.fecha_pagado IS NULL THEN DATE_SUB(DATE_TRUNC(o.fecha_dia, MONTH), INTERVAL 1 MONTH)
      ELSE LEAST(hoy.mes_actual, DATE_SUB(DATE_TRUNC(o.fecha_pagado, MONTH), INTERVAL 1 MONTH))
    END,
    INTERVAL 1 MONTH)) AS mes
  GROUP BY mes
),
-- Días entre factura y pago, de las OPs pagadas en el mes. Fuera de -60..365 días son
-- fechas mal cargadas (medido 14/12: 2.946 pagadas más de 60 días antes de la factura).
d_dias AS (
  SELECT DATE_TRUNC(fecha_pagado, MONTH) AS mes,
         AVG(IF(dias BETWEEN -60 AND 365, dias, NULL)) AS d_dias,
         SAFE_DIVIDE(SUM(IF(dias BETWEEN -60 AND 365, dias * importe, 0)),
                     SUM(IF(dias BETWEEN -60 AND 365, importe, 0))) AS d_dias_ponderado,
         COUNTIF(dias BETWEEN -60 AND 365) AS d_ops_pagadas
  FROM (SELECT *, DATE_DIFF(fecha_pagado, fecha_dia, DAY) AS dias FROM ops_deuda WHERE pagado AND fecha_pagado IS NOT NULL)
  GROUP BY mes
),
-- X: CMV por PERÍODO (si la OP no tiene, su fecha de factura), neto de NC. Acá CM y STK
-- sí entran (como en la consulta probada el 14/12): es costo de mercadería igual.
cmv AS (
  SELECT DATE_TRUNC(COALESCE(periodo_dia, fecha_dia), MONTH) AS mes,
         SUM(IF(rubro = 'CMV ALIMENTOS' AND ${GASTO_O_NC}, IF(es_ingreso, -importe, importe), 0)) AS cmv_alimentos,
         SUM(IF(rubro = 'CMV BEBIDAS'   AND ${GASTO_O_NC}, IF(es_ingreso, -importe, importe), 0)) AS cmv_bebidas,
         SUM(IF(${ES_VENTA_OP}, importe, 0)) AS ventas_ops_periodo
  FROM pagos
  WHERE rubro IN ('CMV ALIMENTOS', 'CMV BEBIDAS', 'VENTAS')
  GROUP BY mes
),
meses AS (SELECT mes FROM hoy, UNNEST(GENERATE_DATE_ARRAY(DATE '${DESDE}', hoy.mes_actual, INTERVAL 1 MONTH)) AS mes)
SELECT FORMAT_DATE('%Y-%m', m.mes) AS mes,
       IFNULL(ac.a_cajas, 0) AS a_cajas, IFNULL(ao.a_ops_ventas, 0) AS a_ops_ventas,
       IFNULL(b.b_total, 0) AS b_total,
       ds.d_saldo, ds.d_ops_impagas, dd.d_dias, dd.d_dias_ponderado, dd.d_ops_pagadas,
       IFNULL(c.cmv_alimentos, 0) AS cmv_alimentos, IFNULL(c.cmv_bebidas, 0) AS cmv_bebidas,
       IFNULL(ac.a_cajas, 0) + IFNULL(c.ventas_ops_periodo, 0) AS ventas_x
FROM meses m
LEFT JOIN a_cajas ac USING (mes)
LEFT JOIN a_ops ao USING (mes)
LEFT JOIN b USING (mes)
LEFT JOIN d_saldo ds USING (mes)
LEFT JOIN d_dias dd USING (mes)
LEFT JOIN cmv c USING (mes)
ORDER BY mes`

  // ── A y B abiertos por medio, una fila por mes, lado, medio y detalle ───────
  // En cada caja: el efectivo del cajón (menos lo de apps cobrado en efectivo, que ya
  // cuenta en Aplicaciones), los cobros por medio, y la diferencia de cuadre
  // (total − efectivo − cobros) para que el desglose sume el total.
  const medios = `${FN_MEDIO}
WITH ${locales}, ${pagos}, ${cajas},
cobros AS (
  SELECT d.id_caja, IFNULL(d.monto, 0) AS monto, d.nombre
  FROM ${T('raw_caja_detalles')} d
  JOIN cajas c ON c.id = d.id_caja
  WHERE d.tipo = 'cobro'
),
por_caja AS (
  SELECT c.id, c.fecha_dia, c.total,
         IFNULL(x.cobros, 0) AS cobros,
         GREATEST(0, c.efectivo - IFNULL(x.apps_en_efectivo, 0)) AS efectivo_neto
  FROM cajas c
  LEFT JOIN (
    SELECT id_caja, SUM(monto) AS cobros,
           SUM(IF(REGEXP_CONTAINS(LOWER(TRIM(IFNULL(nombre, ''))), r'${RE_APP_EFECTIVO}'), monto, 0)) AS apps_en_efectivo
    FROM cobros GROUP BY id_caja
  ) x ON x.id_caja = c.id
),
filas AS (
  SELECT fecha_dia, 'A' AS lado, 'Efectivo' AS medio, 'Efectivo del cajón' AS detalle, efectivo_neto AS monto FROM por_caja
  UNION ALL
  SELECT c.fecha_dia, 'A', medio_de(k.nombre),
         IF(medio_de(k.nombre) = 'Aplicaciones', app_de(k.nombre), TRIM(IFNULL(k.nombre, ''))), k.monto
  FROM cobros k JOIN cajas c ON c.id = k.id_caja
  UNION ALL
  SELECT fecha_dia, 'A', 'Diferencia de cuadre', 'Total de la caja − efectivo − cobros', total - efectivo_neto - cobros
  FROM por_caja WHERE ROUND(total - efectivo_neto - cobros, 2) <> 0
  UNION ALL
  SELECT fecha_dia, 'A', medio_de(metodo),
         IF(medio_de(metodo) = 'Aplicaciones', app_de(metodo), TRIM(IFNULL(metodo, ''))), importe
  FROM pagos WHERE ${ES_VENTA_OP}
  UNION ALL
  SELECT fecha_dia, 'B', medio_de(metodo), TRIM(IFNULL(metodo, '')), IF(es_ingreso, -importe, importe)
  FROM pagos WHERE ${ES_EGRESO}
)
SELECT * FROM (
  SELECT FORMAT_DATE('%Y-%m', DATE_TRUNC(fecha_dia, MONTH)) AS mes, lado, medio, detalle, SUM(monto) AS monto
  FROM filas
  GROUP BY mes, lado, medio, detalle
)
WHERE ROUND(monto, 2) <> 0
ORDER BY mes, lado, medio, detalle`

  // ── C: avión, contra Mis comprobantes (módulo Contador de la 2.0) ───────────
  // Esas tablas no están en la réplica (solo copia `public`): se leen en vivo por
  // la conexión de solo lectura. A se toma solo de los locales cuyo CUIT tiene un
  // archivo de emitidos que cubre ese día; si no, el avión daría 100 % sin serlo.
  // Las NC de ARCA vienen en positivo y restan; otra moneda se pasa a pesos.
  const avion = `
WITH ${locales}, ${pagos}, ${cajas},
ingresos_dia AS (
  SELECT fecha_dia, id_local, SUM(total) AS monto FROM cajas GROUP BY fecha_dia, id_local
  UNION ALL
  SELECT fecha_dia, id_local, SUM(importe) FROM pagos WHERE ${ES_VENTA_OP} GROUP BY fecha_dia, id_local
),
cuits AS (SELECT DISTINCT cuit FROM locales WHERE cuit IS NOT NULL),
importaciones AS (
  SELECT * FROM EXTERNAL_QUERY('${conexion}', '''
    SELECT cuit, desde, hasta FROM m_gestion_contador.importaciones
    WHERE clase = 'emitidos' AND hasta >= DATE '${DESDE}'
  ''')
),
emitidos_dia AS (
  SELECT * FROM EXTERNAL_QUERY('${conexion}', '''
    SELECT cuit, fecha,
           SUM(CASE WHEN tipo IN (3, 8, 13, 53, 203, 208, 213) THEN -1 ELSE 1 END
               * total
               * CASE WHEN COALESCE(moneda, '$') NOT IN ('$', 'PES') AND COALESCE(tipo_cambio, 0) > 0
                      THEN tipo_cambio ELSE 1 END)::numeric(18, 2) AS emitidos
    FROM m_gestion_contador.comprobantes_arca
    WHERE clase = 'emitidos' AND fecha >= DATE '${DESDE}'
    GROUP BY cuit, fecha
  ''')
),
dias_cubiertos AS (
  SELECT DISTINCT i.cuit, dia
  FROM importaciones i JOIN cuits USING (cuit),
  UNNEST(GENERATE_DATE_ARRAY(GREATEST(i.desde, DATE '${DESDE}'), i.hasta)) AS dia
),
emitidos AS (
  SELECT DATE_TRUNC(e.fecha, MONTH) AS mes, SUM(e.emitidos) AS emitidos_arca, COUNT(DISTINCT e.cuit) AS cuits_con_archivo
  FROM emitidos_dia e JOIN cuits USING (cuit)
  GROUP BY mes
),
a_cubierto AS (
  SELECT DATE_TRUNC(i.fecha_dia, MONTH) AS mes, SUM(i.monto) AS a_cubierto
  FROM ingresos_dia i
  JOIN locales l USING (id_local)
  JOIN dias_cubiertos d ON d.cuit = l.cuit AND d.dia = i.fecha_dia
  GROUP BY mes
)
SELECT FORMAT_DATE('%Y-%m', COALESCE(a.mes, e.mes)) AS mes, a.a_cubierto, e.emitidos_arca, e.cuits_con_archivo
FROM a_cubierto a FULL OUTER JOIN emitidos e USING (mes)
ORDER BY mes`

  // ── Plataforma: tamaño y uso ────────────────────────────────────────────────
  // Personas que cargan: quien creó cajas u OPs ese mes; el equipo DC aparte
  // (dim_user_dc_flag). Las cajas que llegan por integración son las de Fudo y TapTap.
  const plataforma = `
WITH ${locales}, ${cajas},
ops AS (
  SELECT p.id, p.fecha_dia, p.id_local, IFNULL(p.cargado_con_ia, FALSE) AS con_ia, pp.created_by
  FROM ${T('raw_pagos')} p
  JOIN locales l ON l.id_local = p.id_local
  LEFT JOIN ${T('public_pagos')} pp ON pp.id = p.id
  WHERE p.fecha_dia >= DATE '${DESDE}'
),
quien AS (
  SELECT DATE_TRUNC(c.fecha_dia, MONTH) AS mes, pc.created_by FROM cajas c JOIN ${T('public_cajas')} pc ON pc.id = c.id
  UNION ALL
  SELECT DATE_TRUNC(fecha_dia, MONTH), created_by FROM ops
),
personas AS (
  SELECT q.mes,
         COUNT(DISTINCT IF(IFNULL(f.es_dc, FALSE), NULL, q.created_by)) AS personas_cliente,
         COUNT(DISTINCT IF(IFNULL(f.es_dc, FALSE), q.created_by, NULL)) AS personas_dc
  FROM quien q LEFT JOIN ${T('dim_user_dc_flag')} f ON f.id_user = q.created_by
  WHERE q.created_by IS NOT NULL
  GROUP BY q.mes
),
c AS (
  SELECT DATE_TRUNC(c.fecha_dia, MONTH) AS mes,
         COUNT(*) AS cajas,
         COUNTIF(UPPER(IFNULL(c.origin, '')) IN ('FFUDO', 'FUDO', 'TAPTAP')) AS cajas_integracion,
         COUNT(DISTINCT c.id_local) AS locales_operando,
         COUNT(DISTINCT l.id_app) AS grupos_operando
  FROM cajas c JOIN locales l USING (id_local)
  GROUP BY mes
),
o AS (
  SELECT DATE_TRUNC(fecha_dia, MONTH) AS mes, COUNT(*) AS ops, COUNTIF(con_ia) AS ops_ia
  FROM ops GROUP BY mes
)
SELECT FORMAT_DATE('%Y-%m', mes) AS mes,
       IFNULL(c.cajas, 0) AS cajas, IFNULL(c.cajas_integracion, 0) AS cajas_integracion,
       IFNULL(c.locales_operando, 0) AS locales_operando, IFNULL(c.grupos_operando, 0) AS grupos_operando,
       IFNULL(o.ops, 0) AS ops, IFNULL(o.ops_ia, 0) AS ops_ia,
       IFNULL(p.personas_cliente, 0) AS personas_cliente, IFNULL(p.personas_dc, 0) AS personas_dc,
       (SELECT COUNTIF(activo) FROM locales) AS locales_activos,
       (SELECT COUNT(DISTINCT id_app) FROM locales WHERE activo) AS grupos_activos
FROM c FULL OUTER JOIN o USING (mes) FULL OUTER JOIN personas p USING (mes)
-- Hay OPs con fecha de factura a futuro: no son meses del tablero
WHERE mes <= DATE_TRUNC(CURRENT_DATE('America/Argentina/Buenos_Aires'), MONTH)
ORDER BY mes`

  return { mensual, medios, avion, plataforma }
}

// ── Armado: todo lo que se calcula sobre las filas ya traídas ─────────────────

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v))
const div = (a, b) => (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) || b === 0 ? null : a / b)
const resta = (a, b) => (a == null || b == null ? null : a - b)

// filas de la API de series de INDEC: [['2026-10-01', general, 01, 02], ...] (índices).
// Devuelve { 'AAAA-MM': { general, a01, a02 } } con la variación mensual como fracción.
export function variacionesIpc (filas) {
  const porMes = new Map()
  for (const f of filas || []) {
    if (Array.isArray(f) && typeof f[0] === 'string') porMes.set(f[0].slice(0, 7), f.slice(1).map(num))
  }
  const out = {}
  for (const mes of [...porMes.keys()].sort()) {
    const ant = porMes.get(mesAnterior(mes))
    if (!ant) continue
    const act = porMes.get(mes)
    const v = (i) => (act[i] > 0 && ant[i] > 0 ? act[i] / ant[i] - 1 : null)
    out[mes] = { general: v(0), a01: v(1), a02: v(2) }
  }
  return out
}

export function mesAnterior (mes) {
  let [y, m] = mes.split('-').map(Number)
  m -= 1
  if (m < 1) { m = 12; y -= 1 }
  return `${y}-${String(m).padStart(2, '0')}`
}

// Une las cuatro consultas y el IPC en lo que muestra el tablero.
// `mesActual` ('AAAA-MM'): el mes en curso, que se marca como parcial.
export function armarTablero ({ mensual = [], medios = [], avion = null, plataforma = [], ipc = {}, mesActual }) {
  const avionPorMes = new Map((avion || []).map((r) => [r.mes, r]))
  const platPorMes = new Map(plataforma.map((r) => [r.mes, r]))

  const meses = []
  let prev = null
  for (const r of mensual) {
    const a = num(r.a_cajas) + num(r.a_ops_ventas)
    const b = num(r.b_total)
    const cmvA = num(r.cmv_alimentos)
    const cmvB = num(r.cmv_bebidas)
    const ventasX = num(r.ventas_x)
    const inf = ipc[r.mes] || {}
    const x = div(cmvA + cmvB, ventasX)
    const g = inf.a01 != null && inf.a02 != null && cmvA + cmvB > 0 ? (inf.a01 * cmvA + inf.a02 * cmvB) / (cmvA + cmvB) : null
    const av = avionPorMes.get(r.mes)
    const aCub = av ? num(av.a_cubierto) : null
    const emit = av ? num(av.emitidos_arca) : null
    const p = platPorMes.get(r.mes) || {}

    const fila = {
      mes: r.mes,
      parcial: r.mes === mesActual,
      a, a_cajas: num(r.a_cajas), a_ops_ventas: num(r.a_ops_ventas),
      b,
      resultado: a - b,
      margen: div(a - b, a),
      ipc: inf.general ?? null,
      ipc_01: inf.a01 ?? null,
      ipc_02: inf.a02 ?? null,
      // C
      avion: aCub != null && aCub > 0 ? (aCub - (emit ?? 0)) / aCub : null,
      a_cubierto: aCub, emitidos: emit, cuits_con_archivo: av ? num(av.cuits_con_archivo) : null,
      // D
      d_saldo: num(r.d_saldo), d_ops_impagas: num(r.d_ops_impagas),
      d_dias: num(r.d_dias), d_dias_ponderado: num(r.d_dias_ponderado), d_ops_pagadas: num(r.d_ops_pagadas),
      // X y G
      cmv_alimentos: cmvA, cmv_bebidas: cmvB, ventas_x: ventasX,
      x, x_alimentos: div(cmvA, ventasX), x_bebidas: div(cmvB, ventasX), g,
      // Plataforma
      cajas: num(p.cajas) ?? 0, cajas_integracion: num(p.cajas_integracion) ?? 0,
      locales_operando: num(p.locales_operando) ?? 0, grupos_operando: num(p.grupos_operando) ?? 0,
      ops: num(p.ops) ?? 0, ops_ia: num(p.ops_ia) ?? 0,
      personas_cliente: num(p.personas_cliente) ?? 0, personas_dc: num(p.personas_dc) ?? 0,
    }

    // Variaciones contra el mes anterior
    fila.a_var = prev ? resta(div(fila.a, prev.a), 1) : null
    fila.b_var = prev ? resta(div(fila.b, prev.b), 1) : null
    // Crecimiento real: la suba de los ingresos descontada la inflación del mes
    fila.a_var_real = fila.a_var != null && fila.ipc != null ? (1 + fila.a_var) / (1 + fila.ipc) - 1 : null
    // Lectura 1, en puntos: X − X anterior contra G − G anterior; ×12 al año
    fila.x_var_pp = prev ? resta(fila.x, prev.x) : null
    fila.g_var_pp = prev ? resta(fila.g, prev.g) : null
    // Lectura 2, suba: X / X anterior − 1 contra G; compuesta al año
    fila.x_var_rel = prev ? resta(div(fila.x, prev.x), 1) : null
    fila.brecha = fila.x_var_rel != null && fila.g != null ? fila.x_var_rel - fila.g : null
    fila.x_var_anual = fila.x_var_rel != null ? (1 + fila.x_var_rel) ** 12 - 1 : null
    fila.g_anual = fila.g != null ? (1 + fila.g) ** 12 - 1 : null

    meses.push(fila)
    prev = fila
  }

  // Desglose por medio: { 'AAAA-MM': { A: [{ medio, monto, detalles: [{ detalle, monto }] }], B: [...] } }
  const porMedio = {}
  for (const r of medios) {
    const lado = ((porMedio[r.mes] ||= { A: [], B: [] })[r.lado] ||= [])
    let m = lado.find((x) => x.medio === r.medio)
    if (!m) lado.push(m = { medio: r.medio, monto: 0, detalles: [] })
    m.monto += num(r.monto)
    m.detalles.push({ detalle: r.detalle, monto: num(r.monto) })
  }
  for (const mes of Object.values(porMedio)) {
    for (const lado of [mes.A, mes.B]) {
      lado.sort((p, q) => q.monto - p.monto)
      for (const m of lado) m.detalles.sort((p, q) => q.monto - p.monto)
    }
  }

  const ult = plataforma.at(-1) || {}
  return {
    meses,
    medios: porMedio,
    plataforma: { locales_activos: num(ult.locales_activos), grupos_activos: num(ult.grupos_activos) },
  }
}

// Último mes cerrado con datos (el que se presenta por defecto).
export function mesPorDefecto (meses) {
  const cerrados = meses.filter((m) => !m.parcial && m.a > 0)
  return (cerrados.at(-1) || meses.at(-1))?.mes ?? null
}
