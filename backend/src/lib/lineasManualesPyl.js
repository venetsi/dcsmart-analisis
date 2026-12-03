// Líneas agregadas a mano en el P&L del Informe Mensual (im_linea) → filas de gastos del P&L (03/12/2026).
// Van en la Clasificación P&L que eligió quien las cargó, bajo un rubro propio, una categoría por concepto.
// Columna 1 del informe (con factura) = fiscal; columna 2 (sin factura) = efectivo. Las que no tienen
// clasificación no suman: se cuentan para avisarlo en la pantalla.

export const RUBRO_MANUAL = 'Cargado a mano (Informe Mensual)'

// Líneas a mano del mes, sumadas por clasificación y concepto. local/grupo por NOMBRE, como el resto del P&L.
export const SQL_LINEAS_MANUALES = `
  SELECT l.clasificacion_pyl, l.concepto,
         sum(coalesce(l.monto, 0))::float8 AS fiscal, sum(coalesce(l.monto2, 0))::float8 AS efectivo, count(*)::int AS n
    FROM im_linea l JOIN rv_cliente c ON c.id = l.cliente_id
   WHERE l.hoja = 'pyl' AND l.corrige IS NULL AND NOT l.oculta AND l.mes = $1
     AND ($2::text IS NULL OR l.local = $2) AND ($3::text IS NULL OR c.grupo = $3)
   GROUP BY 1, 2`

const r2 = (x) => Math.round(x * 100) / 100

export function lineasManualesAGastos(rows = []) {
  const gastos = []
  let sinClasificar = 0
  for (const r of rows) {
    if (!r.clasificacion_pyl) { sinClasificar += Number(r.n || 0); continue }
    const fiscal = r2(Number(r.fiscal || 0))
    const efectivo = r2(Number(r.efectivo || 0))
    const total = r2(fiscal + efectivo)
    if (!total && !fiscal && !efectivo) continue
    gastos.push({
      clasificacion: r.clasificacion_pyl, rubro: RUBRO_MANUAL, categoria: r.concepto || '(sin concepto)',
      total, fiscal, efectivo, provisorio: 0, manual: total,
    })
  }
  return { gastos, sinClasificar }
}

// Lee las líneas a mano; si la base propia no responde, el P&L sale igual sin ellas.
export async function leerLineasManuales(db, { mes, local, grupo }, log) {
  try {
    const { rows } = await db.query(SQL_LINEAS_MANUALES, [mes, local || null, local ? null : (grupo || null)])
    return lineasManualesAGastos(rows)
  } catch (err) {
    log?.warn({ err }, 'pyl: no se pudieron leer las líneas a mano del Informe Mensual')
    return { gastos: [], sinClasificar: 0, error: true }
  }
}
