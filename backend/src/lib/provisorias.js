// Provisorias de gestión 2.0 en los informes (pedido del usuario, 27/11 y 30/11): las facturas de Fijos/Variables que
// todavía no llegaron, estimadas con la del mes anterior (módulo Provisorias, schema m_gestion_provisorias de la base de
// gestión). Suman al total del mes y se muestran marcadas: "$X · $Y provisorio".
//
// Solo las ABIERTAS: una reemplazada ya está en pagos con su factura real y una descartada no corresponde. Van al mes de
// su período, igual que los gastos (FECHA_PERIODO).
//
// No están en BigQuery (Datastream replica solo public): se leen de la base de gestión con la lectura de solo lectura
// (fastify.gestionLectura). Si no se puede (sin el schema o sin permiso), los informes salen sin provisorias.

export const SQL_PROVISORIAS = `
  SELECT r.clasificacion_pyl, ru.nombre AS rubro, c.nombre AS categoria, SUM(p.importe)::float8 AS total
    FROM m_gestion_provisorias.provisorias p
    JOIN public.locales l ON l.id = p.id_local
    JOIN public.apps a ON a.id = l.id_app
    JOIN public.rubcat r ON r.id = p.id_rubcat
    JOIN public.rubros ru ON ru.id = r.id_rub
    JOIN public.categorias c ON c.id = r.id_cat
   WHERE p.estado = 'abierta' AND p.periodo BETWEEN $1::date AND $2::date
     AND ($3::text IS NULL OR l.nombre = $3) AND ($4::text IS NULL OR a.nombre = $4)
   GROUP BY 1, 2, 3`

// Las provisorias abiertas del rango, por clasificación + rubro + categoría. Nunca tira: sin provisorias, [].
export async function leerProvisorias(db, { desde, hasta, local = null, grupo = null }, log) {
  try {
    const { rows } = await db.query(SQL_PROVISORIAS, [desde, hasta, local, local ? null : grupo])
    return rows.map((r) => ({
      clasificacion_pyl: r.clasificacion_pyl ?? null, rubro: r.rubro, categoria: r.categoria, total: Math.round(Number(r.total) || 0),
    })).filter((r) => r.total)
  } catch (err) {
    log?.warn?.({ err }, 'informes: no se pudieron leer las provisorias; salen sin ellas')
    return []
  }
}

const clave = (g) => `${g.clasificacion ?? ''}|${g.rubro}|${g.categoria}`

// Suma las provisorias a los gastos del P&L. Cada línea lleva `provisorio` (lo que de su total es provisorio). Sin
// método de pago, la provisoria cuenta como fiscal, igual que un pago sin método.
export function sumarAGastos(gastos = [], provisorias = []) {
  const out = gastos.map((g) => ({ ...g, provisorio: 0 }))
  const por = new Map(out.map((g) => [clave(g), g]))
  for (const p of provisorias) {
    const g0 = { clasificacion: p.clasificacion_pyl || null, rubro: p.rubro || '(sin rubro)', categoria: p.categoria || '(sin categoría)' }
    let g = por.get(clave(g0))
    if (!g) {
      g = { ...g0, total: 0, fiscal: 0, efectivo: 0, provisorio: 0 }
      out.push(g)
      por.set(clave(g), g)
    }
    g.total += p.total
    g.fiscal += p.total
    g.provisorio += p.total
  }
  return out
}

export const totalProvisorio = (provisorias = []) => provisorias.reduce((t, p) => t + p.total, 0)

// Para el Informe Mensual: por local y mes, si gestión ya generó provisorias para ese mes (`generadas`, en cualquier
// estado) y las que siguen abiertas, con el tipo de la factura en que se basan. Si el mes tiene provisorias, el informe
// usa las abiertas como estimado de los Fijos/Variables sin factura; si no (meses de antes del módulo), estima como
// antes, con el mes anterior. null si no se pudieron leer.
export const SQL_PROVISORIAS_IM = `
  SELECT l.nombre AS local, to_char(p.periodo, 'YYYY-MM') AS mes, ru.nombre AS rubro, c.nombre AS categoria,
         coalesce(pb.id_tipo::text, '') AS tipo, p.estado, SUM(p.importe)::float8 AS total, count(*)::int AS n
    FROM m_gestion_provisorias.provisorias p
    JOIN public.locales l ON l.id = p.id_local
    JOIN public.apps a ON a.id = l.id_app
    JOIN public.rubcat r ON r.id = p.id_rubcat
    JOIN public.rubros ru ON ru.id = r.id_rub
    JOIN public.categorias c ON c.id = r.id_cat
    LEFT JOIN public.pagos pb ON pb.id = p.id_pago_base
   WHERE a.nombre = $1 AND l.nombre = ANY($2::text[]) AND p.periodo BETWEEN $3::date AND $4::date
   GROUP BY 1, 2, 3, 4, 5, 6`

export function armarPorLocalMes(rows = []) {
  const out = {}
  for (const r of rows) {
    const m = ((out[r.local] ??= {})[r.mes] ??= { generadas: 0, abiertas: [] })
    m.generadas += Number(r.n) || 0
    if (r.estado === 'abierta' && Math.round(Number(r.total) || 0)) {
      m.abiertas.push({ rubro: r.rubro, categoria: r.categoria, tipo: r.tipo || '', total: Math.round(Number(r.total)) })
    }
  }
  return out
}

export async function provisoriasPorLocalMes(db, { grupo, locales, desde, hasta }, log) {
  try {
    const { rows } = await db.query(SQL_PROVISORIAS_IM, [grupo, locales, desde, hasta])
    return armarPorLocalMes(rows)
  } catch (err) {
    log?.warn?.({ err }, 'informe-mensual: no se pudieron leer las provisorias; estima con el mes anterior')
    return null
  }
}
