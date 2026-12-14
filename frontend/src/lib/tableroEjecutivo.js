// Ayudas del Tablero ejecutivo (pages/TableroEjecutivoPage.jsx). Los números
// llegan armados del servidor (backend/src/lib/tableroEjecutivo.js) como
// fracciones (0,073 = 7,3 %); acá solo se ordenan y se les da formato.

// Colores de las series, validados para el fondo oscuro de las tarjetas (#232c38)
// con el validador de paletas (daltonismo y contraste, 14/12/2026). Los del
// Dashboard viejo (#6BA6E0 / #C9B086 / #B5A7EA) no pasan: azul y violeta se confunden.
export const COLOR = {
  ingresos: '#338ced',
  egresos: '#e76624',
  deuda: '#00a888',
  // La inflación es la vara contra la que se compara: siempre gris, en todos los gráficos.
  inflacion: '#9aa4ae',
}

// Medios de cobro y pago: un color fijo por medio (el color sigue al medio, no
// a su posición). El orden es el de la pila del gráfico, validado de a pares vecinos.
export const MEDIOS = ['Mercado Pago', 'Tarjetas', 'Efectivo', 'Transferencia', 'Aplicaciones']
export const COLOR_MEDIO = {
  'Mercado Pago': '#338ced',
  Tarjetas: '#e76624',
  Efectivo: '#00a888',
  Transferencia: '#d28e05',
  Aplicaciones: '#e24d8b',
  Otros: '#6b7682',
}
// Lo que no es uno de los cinco va a "Otros": otros medios, sin medio y la
// diferencia de cuadre de las cajas (para que el desglose sume el total).
export const nombreMedio = (m) => (MEDIOS.includes(m) ? m : 'Otros')

const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']
const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

// '2026-12' -> 'Dic 26'
export function mesCorto (mes) {
  const [y, m] = String(mes).split('-')
  return `${MESES_CORTOS[Number(m) - 1]} ${y.slice(2)}`
}

// '2026-12' -> 'diciembre'
export function nombreDelMes (mes) {
  return MESES_LARGOS[Number(String(mes).split('-')[1]) - 1] || ''
}

// Los últimos `n` meses hasta `mes` inclusive.
export function ventana (meses, mes, n = 12) {
  const i = meses.findIndex((m) => m.mes === mes)
  if (i < 0) return []
  return meses.slice(Math.max(0, i - n + 1), i + 1)
}

// Fracción -> '7,3 %'. Con signo: '+19,9 %'.
export function pct (v, dec = 1, { signo = false } = {}) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—'
  const n = Number(v) * 100
  const txt = Math.abs(n).toLocaleString('es-AR', { minimumFractionDigits: dec, maximumFractionDigits: dec })
  const s = n < 0 && txt.replace(/[0,]/g, '') !== '' ? '−' : signo && n > 0 ? '+' : ''
  return `${s}${txt} %`
}

// Diferencia de dos fracciones en puntos: 0,0235 -> '+2,35 pp'.
export function puntos (v, dec = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—'
  const n = Number(v) * 100
  const txt = Math.abs(n).toLocaleString('es-AR', { minimumFractionDigits: dec, maximumFractionDigits: dec })
  return `${n < 0 && txt.replace(/[0,]/g, '') !== '' ? '−' : n > 0 ? '+' : ''}${txt} pp`
}

export const fmtEntero = (v) => (v === null || v === undefined ? '—' : Math.round(Number(v)).toLocaleString('es-AR'))
export const fmtDias = (v) => (v === null || v === undefined ? '—' : `${Math.round(Number(v)).toLocaleString('es-AR')} días`)

// Un lado (A o B) de un mes, agrupado en los cinco medios + Otros, de mayor a menor.
// [{ medio, monto, parte, color, detalles: [{ detalle, monto }] }]
export function mezcla (lado = []) {
  const por = new Map()
  for (const m of lado) {
    const nombre = nombreMedio(m.medio)
    const g = por.get(nombre) || { medio: nombre, monto: 0, color: COLOR_MEDIO[nombre], detalles: [] }
    g.monto += Number(m.monto) || 0
    // En "Otros" se ve de qué medio vino cada línea
    for (const d of m.detalles || []) g.detalles.push({ detalle: nombre === 'Otros' && d.detalle !== m.medio ? `${m.medio}: ${d.detalle || 'sin nombre'}` : (d.detalle || 'sin nombre'), monto: d.monto })
    por.set(nombre, g)
  }
  const total = [...por.values()].reduce((s, g) => s + g.monto, 0)
  return [...por.values()]
    .map((g) => ({ ...g, parte: total ? g.monto / total : null, detalles: g.detalles.sort((p, q) => q.monto - p.monto) }))
    .sort((p, q) => q.monto - p.monto)
}

// Para el gráfico de barras apiladas: la parte de cada medio en cada mes (0..100).
export function mezclaPorMes (medios, meses, lado = 'A') {
  const orden = [...MEDIOS, 'Otros']
  return orden.map((medio) => ({
    medio,
    color: COLOR_MEDIO[medio],
    datos: meses.map((mes) => {
      const g = mezcla(medios?.[mes]?.[lado]).find((x) => x.medio === medio)
      return g?.parte != null ? g.parte * 100 : 0
    }),
  }))
}
