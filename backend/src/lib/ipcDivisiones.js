// IPC de INDEC para los indicadores del P&L (Trello #374): nivel general nacional y las divisiones COICOP que le
// corresponden a cada tipo de local. Base dic 2016, nacionales, mensuales (de dónde salen: fuenteIpc.js).
// Decidido con el usuario el 24/11/2026: Gastronomía → 01, 02 y 11; Indumentaria → 03; otro tipo → solo nivel general.

import { traerIpc } from './fuenteIpc.js'

export const SERIES_IPC = {
  general: { nombre: 'Nivel general' },
  '01': { nombre: 'Alimentos y bebidas no alcohólicas' },
  '02': { nombre: 'Bebidas alcohólicas y tabaco' },
  '03': { nombre: 'Prendas de vestir y calzado' },
  11: { nombre: 'Restaurantes y hoteles' },
}

export const DIVISIONES_POR_TIPO = {
  Gastronomía: ['01', '02', '11'],
  Indumentaria: ['03'],
}

const CODIGOS = ['general', '01', '02', '03', '11']

export function divisionesDe (tiposLocal = []) {
  const out = []
  for (const t of tiposLocal) for (const c of DIVISIONES_POR_TIPO[t] || []) if (!out.includes(c)) out.push(c)
  return out.sort()
}

const r1 = (x) => Math.round(x * 10) / 10
const pct = (a, b) => (a > 0 && b > 0 ? r1((a / b - 1) * 100) : null)
function mesMenos (mes, n) {
  let [y, m] = mes.split('-').map(Number)
  m -= n
  while (m < 1) { m += 12; y-- }
  return `${y}-${String(m).padStart(2, '0')}`
}

// filas: [['2026-10-01', v_general, v_01, ...]] en el orden de CODIGOS. Devuelve el último mes con dato <= `mes`
// y, por serie: índice, variación mensual e interanual, y las del mes anterior (para los puntos de diferencia).
export function armarIpc (filas, mes, codigos = CODIGOS) {
  const porMes = new Map()
  for (const f of filas || []) if (Array.isArray(f) && typeof f[0] === 'string') porMes.set(f[0].slice(0, 7), f.slice(1))
  const meses = [...porMes.keys()].filter((m) => m <= mes).sort()
  const ultimo = meses.at(-1)
  if (!ultimo) return null
  const valor = (m, i) => { const v = porMes.get(m)?.[i]; return Number.isFinite(v) ? v : null }
  const serie = (i) => {
    const v = valor(ultimo, i)
    const ant = mesMenos(ultimo, 1)
    return {
      indice: v,
      mensual: pct(v, valor(ant, i)),
      interanual: pct(v, valor(mesMenos(ultimo, 12), i)),
      mensual_previo: pct(valor(ant, i), valor(mesMenos(ultimo, 2), i)),
      interanual_previo: pct(valor(ant, i), valor(mesMenos(ultimo, 13), i)),
    }
  }
  const general = { codigo: 'general', nombre: SERIES_IPC.general.nombre, ...serie(0) }
  const divisiones = codigos.slice(1).map((c, k) => {
    const s = { codigo: c, nombre: SERIES_IPC[c].nombre, ...serie(k + 1) }
    // Contra el nivel general, comparando como se muestra (un decimal).
    s.vs_general = s.mensual == null || general.mensual == null ? null
      : s.mensual > general.mensual ? 'sobre' : s.mensual < general.mensual ? 'bajo' : 'promedio'
    return s
  })
  return { mes_dato: ultimo, general, divisiones }
}

// traer(codigos, desde) → filas del índice. Cachea la respuesta 6 horas (INDEC publica una vez por mes).
export function crearIpcDivisiones ({ traer = traerIpc, ahora = () => Date.now() } = {}) {
  let cache = null
  return async function leer (mes, tiposLocal = []) {
    if (!cache || ahora() - cache.at > 6 * 60 * 60 * 1000) {
      const desde = mesMenos(new Date().toISOString().slice(0, 7), 30)
      cache = { at: ahora(), filas: await traer(CODIGOS.map((c) => (c === 'general' ? '0' : c)), desde) }
    }
    const ipc = armarIpc(cache.filas, mes)
    if (!ipc) return null
    const quiero = divisionesDe(tiposLocal)
    return { ...ipc, divisiones: ipc.divisiones.filter((d) => quiero.includes(d.codigo)) }
  }
}
