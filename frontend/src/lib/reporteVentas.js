// Reporte de Ventas mensual. Lógica pura (sin React ni DOM), testeable con node:test.

// Lee un número como lo escriben los decks: '55.114.440', '(14.352.110)' (negativo),
// '-4,34%', '81,26%'. El punto es separador de miles y la coma el decimal.
// Devuelve null si no es un número ('N/A', vacío).
export function parseNumeroAR(s) {
  if (typeof s === 'number') return Number.isFinite(s) ? s : null
  if (typeof s !== 'string') return null
  let t = s.trim().replace(/%$/, '').trim()
  if (!t) return null
  let neg = false
  const par = t.match(/^\((.*)\)$/)
  if (par) {
    neg = true; t = par[1].trim()
    if (t.startsWith('-')) return null // '(-5)': dos signos, no se adivina
  }
  if (!/^-?\d+(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(t)) return null
  const n = Number(t.replace(/\./g, '').replace(',', '.'))
  if (!Number.isFinite(n)) return null
  return neg ? -n : n
}

// Formato de los decks: miles con punto, decimal con coma. Los importes enteros
// negativos van entre paréntesis; con decimales (porcentajes) llevan signo '-'.
export function fmtAR(n, decimales = 0) {
  if (n == null || !Number.isFinite(n)) return '—'
  const abs = Math.abs(n).toLocaleString('de-DE', { minimumFractionDigits: decimales, maximumFractionDigits: decimales })
  if (n < 0 && Number(abs.replace(/\./g, '').replace(',', '.')) !== 0) return decimales > 0 ? `-${abs}` : `(${abs})`
  return abs
}

// ---------------------------------------------------------------------------
// Motor del reporte. Regla de oro: un dato que no está es null con fuente
// 'falta', nunca 0. Los porcentajes van en unidades de % con 2 decimales
// (17.44 = 17,44%).

// Métodos de cobro que son apps de delivery (misma lista que gestión).
export const ES_APP_RE = /^(rappi|pedidos\s*ya|peya|mp\s*delivery|uber\s*eats)(\s+efectivo)?$/i

const LOCAL = 'Local'

// Fudo escribe 'Pedido Ya' (singular) y antepone 'Online' a lo cobrado por la app
// ('Online Rappi'): ES_APP_RE (igual a gestión) no toma ninguno de los dos.
// Morfy (02/12/2026, pedido del usuario): app automática solo en el Reporte de Ventas;
// gestión y el cuadro Total ingresos no la tienen en su lista.
const ALIAS_APP_RE = /^(online\s+)?(rappi|pedidos?\s*ya|peya|mp\s*delivery|uber\s*eats|morfy)(\s+efectivo)?$/i

// ¿El método de cobro es una app de delivery?
export function esApp(metodo) {
  return ES_APP_RE.test(metodo) || ALIAS_APP_RE.test(metodo)
}

// Número que viene de la base o de BigQuery (number o string '123.45').
// Los textos con formato AR van por parseNumeroAR; acá no.
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v)
  return null
}

// Redondeo simétrico a 2 decimales (el -0 se devuelve como 0).
function r2(x) {
  if (x == null || !Number.isFinite(x)) return null
  const r = (Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-9)) / 100
  return r === 0 ? 0 : r
}

// a / b en %, o null si falta alguno o el divisor es 0.
function pct(a, b) {
  if (a == null || b == null || b === 0) return null
  return r2((a / b) * 100)
}

// Variación de a respecto de b en %, o null.
function variacion(a, b) {
  if (a == null || b == null || b === 0) return null
  return r2(((a - b) / b) * 100)
}

function dividir(a, b) {
  if (a == null || b == null || b === 0) return null
  return a / b
}

function nombreApp(metodo) {
  const base = metodo.trim().replace(/^online\s+/i, '').replace(/\s+efectivo$/i, '').toLowerCase().replace(/\s+/g, '')
  if (base === 'rappi') return 'Rappi'
  if (base === 'pedidosya' || base === 'pedidoya' || base === 'peya') return 'Pedidos Ya'
  if (base === 'mpdelivery') return 'MP Delivery'
  if (base === 'ubereats') return 'Uber Eats'
  if (base === 'morfy') return 'Morfy'
  return metodo.trim()
}

function mismoTexto(a, b) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
}

// Canal de la venta de las cajas de turno Evento.
export const EVENTOS = 'Eventos'
export const esTurnoEvento = (turno) => String(turno ?? '').trim().toLowerCase() === 'evento'

// Ventas cargadas en gestión sin caja (30/11/2026). Desde ahora los eventos se cargan solo
// en caja (turno Evento) o en gestión con rubro Ventas y categoría Eventos; los que se
// cargaron antes con otro rubro (Eventos/Evento, Evento/Gastos, Ventas/Evento…) también
// van al canal Eventos. Las demás categorías de Ventas son un canal con su nombre.
const ES_EVENTO = /^eventos?$/i
export const OTRAS_VENTAS = 'Otras ventas'
export function canalDeGestion({ rubro, categoria } = {}) {
  const r = String(rubro ?? '').trim()
  const c = String(categoria ?? '').trim()
  if (ES_EVENTO.test(r) || ES_EVENTO.test(c)) return EVENTOS
  return !c || /^ventas?$/i.test(c) ? OTRAS_VENTAS : c
}

// Canales automáticos del mes a partir de los cobros y de las cajas.
// Lo que no tiene regla ni es app queda dentro de "Local" (no se lista).
//   turnos: [{ turno, venta }]: las cajas de turno Evento van al canal Eventos.
//   turnosCanal: los turnos a mano del local en gestión (No Show, Cheaf…): sus cajas van a un
//   canal con el nombre del turno (pedido del usuario, 27/11).
//   previos: [{ nombre, delivery }] canales del local en los meses cerrados. Si un turno a mano
//   es uno de ellos escrito distinto ('E-commerce' = 'Ecommerce', 'No Show' = 'NoShow'), toma
//   ese nombre y su marca de delivery, para que la serie del año no se parta en dos.
//   gestion: [{ rubro, categoria, monto }]: ventas cargadas en gestión (ver canalDeGestion).
export function canalesAuto({ detalles = [], cajasOrigen = [], reglas = [], turnos = [], turnosCanal = [], previos = [], gestion = [] }) {
  const out = new Map()
  const sumar = (nombre, valor, delivery) => {
    const v = num(valor)
    if (v == null) return
    const c = out.get(nombre)
    if (c) c.valor = r2(c.valor + v)
    else out.set(nombre, { nombre, valor: r2(v), delivery: !!delivery })
  }
  for (const d of detalles) {
    const metodo = String(d.metodo ?? '').trim()
    const regla = reglas.find((r) => r.match === 'metodo' && mismoTexto(r.valor, metodo))
    if (regla) sumar(regla.canal, d.monto, regla.delivery)
    else if (esApp(metodo)) sumar(nombreApp(metodo), d.monto, true)
  }
  for (const c of cajasOrigen) {
    const regla = reglas.find((r) => r.match === 'origen' && mismoTexto(r.valor, c.origin))
    if (regla) sumar(regla.canal, c.total, regla.delivery)
  }
  const aMano = new Map(turnosCanal.map((n) => {
    const previo = previos.find((p) => soloLetras(p.nombre) === soloLetras(n))
    return [soloLetras(n), previo ? { nombre: previo.nombre, delivery: !!previo.delivery } : { nombre: n, delivery: false }]
  }))
  for (const t of turnos) {
    const canal = aMano.get(soloLetras(t.turno))
    if (esTurnoEvento(t.turno)) sumar(EVENTOS, t.venta, false)
    else if (canal) sumar(canal.nombre, t.venta, canal.delivery)
  }
  for (const g of gestion) sumar(canalDeGestion(g), g.monto, false)
  return [...out.values()]
}

// Canal al que va un método de cobro: el de su regla, o la app si es una. null = Local.
export function canalDeMetodo(metodo, reglas = []) {
  const m = String(metodo ?? '').trim()
  const regla = reglas.find((r) => r.match === 'metodo' && mismoTexto(r.valor, m))
  if (regla) return { nombre: regla.canal, delivery: !!regla.delivery }
  if (esApp(m)) return { nombre: nombreApp(m), delivery: true }
  return null
}

// Tickets de cada canal de delivery en el mes, sumando la cantidad de cobros que trae
// gestión (caja_detalles.cantidad). Las líneas sin cantidad (cargas a mano) quedan afuera
// si son minoría; si son la mitad o más, el canal queda para cargar a mano.
//   cantidades: [{ metodo, cantidad, filas, conCantidad, montoConCantidad }]
//   → { tickets: { canal: n }, base: { canal: venta de las líneas con cantidad } }
export function ticketsAuto({ cantidades = [], reglas = [] }) {
  const acum = {}
  for (const c of cantidades) {
    const canal = canalDeMetodo(c.metodo, reglas)
    if (!canal || !canal.delivery) continue
    const a = (acum[canal.nombre] ||= { tickets: 0, filas: 0, con: 0, base: 0 })
    a.tickets += num(c.cantidad) ?? 0
    a.filas += num(c.filas) ?? 0
    a.con += num(c.conCantidad) ?? 0
    a.base += num(c.montoConCantidad) ?? 0
  }
  const tickets = {}
  const base = {}
  for (const [canal, a] of Object.entries(acum)) {
    if (a.con * 2 <= a.filas) continue
    tickets[canal] = a.tickets
    if (a.con < a.filas) base[canal] = r2(a.base)
  }
  return { tickets, base }
}

// Datos que se corrigen aunque el mes esté cerrado (igual que en la API).
export const datoLibre = (dato) => dato === 'cubiertos' || dato === 'ordenes' || String(dato).startsWith('tickets:')

function mesDe(anio, m) { return `${anio}-${String(m).padStart(2, '0')}` }
function mesPrevio(mes) {
  const [a, m] = mes.split('-').map(Number)
  return m === 1 ? mesDe(a - 1, 12) : mesDe(a, m - 1)
}
function mesSiguiente(mes) {
  const [a, m] = mes.split('-').map(Number)
  return m === 12 ? mesDe(a + 1, 1) : mesDe(a, m + 1)
}
function mesAnioAnterior(mes) {
  const [a, m] = mes.split('-').map(Number)
  return mesDe(a - 1, m)
}

// Clave para juntar grafías del mismo medio ('MP Point Crédito' = 'MP POINT CREDITO').
const claveTexto = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
// Solo letras y números: 'No Show' = 'NoShow', 'E-commerce' = 'Ecommerce'.
const soloLetras = (t) => claveTexto(t).replace(/[^a-z0-9]/g, '')

// Medios de pago del mes: el efectivo de las cajas y cada medio de cobro (las grafías
// distintas del mismo medio van juntas, con el nombre de la que más vendió). Si los
// medios no suman la venta, la diferencia va en su propia fila. Mayor a menor.
//   detalles: [{ metodo, monto }]; efectivo y venta: de las cajas.
//   → { filas: [{ nombre, valor, inc, app?, resto? }], total }
export function mediosDePago({ detalles = [], efectivo = null, venta = null }) {
  const grupos = new Map()
  for (const d of detalles) {
    const v = num(d.monto)
    if (v == null || v === 0) continue
    const nombre = String(d.metodo ?? '').trim() || 'Sin nombre'
    const k = claveTexto(nombre)
    const g = grupos.get(k) || { valor: 0, grafias: new Map() }
    g.valor += v
    g.grafias.set(nombre, (g.grafias.get(nombre) || 0) + v)
    grupos.set(k, g)
  }
  const filas = [...grupos.values()].map((g) => {
    const nombre = [...g.grafias.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]
    return { nombre, valor: r2(g.valor), ...(esApp(nombre) ? { app: true } : {}) }
  })
  const efvo = num(efectivo)
  if (efvo != null && efvo !== 0) filas.push({ nombre: 'Efectivo', valor: r2(efvo) })
  filas.sort((a, b) => b.valor - a.valor || a.nombre.localeCompare(b.nombre))
  const sumados = filas.reduce((t, f) => t + f.valor, 0)
  const vta = num(venta)
  const resto = vta != null && filas.length ? r2(vta - sumados) : null
  if (resto != null && Math.abs(resto) >= 1) {
    filas.push({ nombre: resto > 0 ? 'Sin detalle del medio de pago' : 'Diferencia con la venta', valor: resto, resto: true })
  }
  const total = filas.length ? r2(filas.reduce((t, f) => t + f.valor, 0)) : null
  return { filas: filas.map((f) => ({ ...f, inc: pct(f.valor, total) })), total }
}

// Los medios sin la fila de lo que no suman contra la venta: el total y los % pasan a ser
// sobre lo cobrado, para que las filas sigan sumando el total.
export function mediosSinDiferencia({ filas = [], total = null } = {}) {
  if (!filas.some((f) => f.resto)) return { filas, total }
  const quedan = filas.filter((f) => !f.resto)
  const cobrado = r2(quedan.reduce((t, f) => t + f.valor, 0))
  return { filas: quedan.map((f) => ({ ...f, inc: pct(f.valor, cobrado) })), total: cobrado }
}

// Venta por turno de caja (Mañana, Noche, Evento…). Las grafías del mismo turno van
// juntas ('NOCHE' = 'Noche'); las cajas sin turno cargado, en "Sin turno", al final.
//   lista: [{ turno, venta, cajas }] → { filas: [{ turno, venta, cajas, inc }], total }
export const SIN_TURNO = 'Sin turno'
export function turnosDe(lista = []) {
  const grupos = new Map()
  for (const t of lista) {
    const nombre = String(t.turno ?? '').trim()
    const k = nombre ? claveTexto(nombre) : ''
    const g = grupos.get(k) || { venta: 0, cajas: 0, grafias: new Map() }
    g.venta += num(t.venta) ?? 0
    g.cajas += num(t.cajas) ?? 0
    if (nombre) g.grafias.set(nombre, (g.grafias.get(nombre) || 0) + (num(t.cajas) ?? 0))
    grupos.set(k, g)
  }
  // Nombre: la grafía más usada; si está toda en mayúsculas, con mayúscula inicial.
  const lindo = (n) => (n === n.toUpperCase() ? n.charAt(0) + n.slice(1).toLowerCase() : n)
  const filas = [...grupos.entries()]
    .filter(([, g]) => g.cajas > 0 || g.venta !== 0)
    .map(([k, g]) => ({
      turno: k ? lindo([...g.grafias.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]) : SIN_TURNO,
      venta: r2(g.venta), cajas: g.cajas,
    }))
    .sort((a, b) => (a.turno === SIN_TURNO) - (b.turno === SIN_TURNO) || b.venta - a.venta || a.turno.localeCompare(b.turno))
  const total = filas.length ? r2(filas.reduce((t, f) => t + f.venta, 0)) : null
  return { filas: filas.map((f) => ({ ...f, inc: pct(f.venta, total) })), total }
}

// Venta por modalidad (Salón, Mostrador, Takeaway, Delivery…), del informativo de las cajas.
// Lo que vino en cero no se lista (muchos POS mandan Online o Mostrador en 0 todos los días).
//   lista: [{ nombre, monto, cajas }] → { filas: [{ nombre, venta, cajas, inc }], total }
export function modalidadesDe(lista = []) {
  const t = turnosDe(lista.filter((x) => (num(x.monto) ?? 0) !== 0 && String(x.nombre ?? '').trim())
    .map((x) => ({ turno: x.nombre, venta: x.monto, cajas: x.cajas })))
  return { filas: t.filas.map(({ turno, ...f }) => ({ nombre: turno, ...f })), total: t.total }
}

// Arma un local para el mes: venta, cubiertos, órdenes, canales con incidencia,
// histórico del año y delivery por app. Ver la forma de LocalMes en el plan.
//   auto: { meses: { 'YYYY-MM': { venta, cubiertos, ordenes, tickets? } }, canales: { 'YYYY-MM': [{ nombre, valor, delivery }] } }
//   `tickets` (opcional) es { [app]: n }: tickets de delivery por app, para el
//   ticket promedio de cada app. NO es un alias de `ordenes` (órdenes del local).
//   Hoy no hay fuente automática (caja_detalles.cantidad no se expone): se
//   cargan a mano como dato `tickets:<app>`; el campo queda para cuando exista.
export function armarLocal({ local, mes, auto = {}, valores = [], cierres = [] }) {
  const autoMeses = auto.meses || {}
  const autoCanales = auto.canales || {}

  const snap = (m) => {
    const c = cierres.find((x) => x.mes === m)
    return c ? (c.snapshot?.locales?.[local] ?? null) : undefined // undefined = mes sin cerrar
  }
  const mano = (m, dato) => valores.find((v) => v.local === local && v.mes === m && v.dato === dato)
  const datoMano = (row, autoValor) => {
    const d = { valor: num(row.valor), fuente: 'mano' }
    const original = row.original != null ? num(row.original) : autoValor
    if (original != null) d.original = original
    if (row.actualizado_por) d.por = row.actualizado_por
    if (row.actualizado_at) d.at = row.actualizado_at
    return d
  }

  // Resuelve un dato: cerrado > mano > auto > falta. En un mes cerrado, lo que
  // la foto no trae se puede cargar a mano; si no, falta (no se toma lo de hoy).
  // Cubiertos, órdenes y tickets son libres: lo cargado a mano le gana a la foto.
  // `parcial` (opcional): suma automática incompleta, solo como pista en el panel.
  const resolver = (m, dato, valorCerrado, autoValor, parcial) => {
    const s = snap(m)
    const cerrado = s !== undefined ? num(valorCerrado) : null
    if (datoLibre(dato) && cerrado != null) {
      const row = mano(m, dato)
      return row ? datoMano(row, cerrado) : { valor: cerrado, fuente: 'cerrado' }
    }
    if (cerrado != null) return { valor: cerrado, fuente: 'cerrado' }
    const row = mano(m, dato)
    if (row) return datoMano(row, s !== undefined ? null : autoValor)
    // Cubiertos, órdenes y tickets que la foto del cierre no trae se toman de lo automático.
    const usaAuto = s === undefined || datoLibre(dato)
    if (usaAuto && autoValor != null) return { valor: autoValor, fuente: 'auto' }
    if (usaAuto && parcial) return { valor: null, fuente: 'falta', parcial }
    return { valor: null, fuente: 'falta' }
  }

  // Lo automático de venta, cubiertos u órdenes.
  //   venta 0 con cajas → falta (una caja abierta no vende 0).
  //   cubiertos/órdenes: la suma de las cajas que los informan; las que no (eventos,
  //   Big Box, cargas a mano) quedan afuera, y `base` es la venta de las que sí, para
  //   que el promedio no las mezcle. Suma 0 con venta > 0 es falta (TapTap manda 0
  //   cuando no informa).
  const SIN = { cubiertos: 'sinCubiertos', ordenes: 'sinOrdenes' }
  const BASE = { cubiertos: 'ventaConCubiertos', ordenes: 'ventaConOrdenes' }
  const autoDe = (m, campo) => {
    const a = autoMeses[m]
    const v = num(a?.[campo])
    if (!a || v == null) return { valor: null }
    const cajas = num(a.cajas)
    if (campo === 'venta') return { valor: v === 0 && cajas > 0 ? null : v }
    if (!SIN[campo]) return { valor: v }
    const sin = num(a[SIN[campo]])
    const venta = num(a.venta)
    if (v === 0 && venta != null && venta > 0) return { valor: null, parcial: { valor: v, cajas, sin } }
    // Si informó menos de la mitad de las cajas, la suma no representa el mes: queda a mano.
    if (sin != null && cajas != null && (cajas - sin) * 2 < cajas) return { valor: null, parcial: { valor: v, cajas, sin } }
    // Con ventas cargadas en gestión (sin cajas, sin cubiertos ni órdenes), el promedio
    // va sobre la venta de las cajas que informaron, no sobre la venta total.
    if ((sin != null && sin > 0) || (num(a.ventaGestion) ?? 0) !== 0) return { valor: v, base: num(a[BASE[campo]]), sin }
    return { valor: v }
  }

  const datoBase = (m, campo) => {
    const a = autoDe(m, campo)
    const d = resolver(m, campo, snap(m)?.[campo], a.valor, a.parcial)
    if (!SIN[campo]) return d
    // Venta sobre la que se calcula el promedio: la de las cajas que informaron (si no
    // informaron todas) o, en un mes cerrado, la que quedó guardada en la foto.
    if (d.fuente === 'auto' && a.base != null) return { ...d, base: a.base, sinInformar: a.sin }
    const baseFoto = num(snap(m)?.[BASE[campo]])
    if (d.fuente === 'cerrado' && baseFoto != null) return { ...d, base: baseFoto }
    // Foto vieja sin esa venta: si el número guardado es el mismo que suma hoy lo
    // automático, son las mismas cajas y vale su venta.
    if (d.fuente === 'cerrado' && a.base != null && a.valor === d.valor) return { ...d, base: a.base }
    return d
  }

  // Delivery de un canal sin bandera propia: el de algún mes automático, o si es app.
  const deliveryDe = (nombre) => {
    for (const lista of Object.values(autoCanales)) {
      const c = (lista || []).find((x) => x.nombre === nombre)
      if (c) return !!c.delivery
    }
    return esApp(nombre)
  }

  // Canales del mes, con "Local" último.
  const canalesDe = (m, venta) => {
    const s = snap(m)
    const auto = s === undefined ? (autoCanales[m] || []) : []
    const nombres = []
    const agregar = (n) => { if (n && n !== LOCAL && !nombres.includes(n)) nombres.push(n) }
    if (s) Object.keys(s.canales || {}).forEach(agregar)
    auto.forEach((c) => agregar(c.nombre))
    valores.filter((v) => v.local === local && v.mes === m && String(v.dato).startsWith('canal:'))
      .forEach((v) => agregar(v.dato.slice('canal:'.length)))

    // En un mes cerrado, la foto dice qué canales eran delivery (si lo guardó).
    const deliveryCerrado = (nombre) => {
      if (!s || !Array.isArray(s.delivery)) return null
      if (s.delivery.includes(nombre)) return true
      return s.canales && nombre in s.canales ? false : null
    }
    const lista = nombres.map((nombre) => {
      const a = auto.find((c) => c.nombre === nombre)
      const d = resolver(m, `canal:${nombre}`, s?.canales?.[nombre], a ? num(a.valor) : null)
      return { nombre, ...d, delivery: a ? !!a.delivery : (deliveryCerrado(nombre) ?? deliveryDe(nombre)) }
    })

    // "Local" de la foto vale solo si nada se cargó a mano después del cierre;
    // si hay un canal a mano, Local lo absorbe y se recalcula. Un canal sin
    // valor no cuenta como 0: Local queda en falta.
    let localDato
    const localCerrado = num(s?.canales?.[LOCAL])
    const hayMano = lista.some((c) => c.fuente === 'mano')
    if (localCerrado != null && !hayMano) localDato = { valor: localCerrado, fuente: 'cerrado' }
    else if (venta.valor == null || lista.some((c) => c.valor == null)) localDato = { valor: null, fuente: 'falta' }
    else {
      const otros = lista.reduce((t, c) => t + (c.valor ?? 0), 0)
      localDato = { valor: r2(venta.valor - otros), fuente: 'calc' }
    }
    lista.push({ nombre: LOCAL, ...localDato, delivery: false })
    return lista.map((c) => ({ ...c, inc: pct(c.valor, venta.valor) }))
  }

  const ticketsDe = (m, app) => resolver(m, `tickets:${app}`, snap(m)?.tickets?.[app], num(autoMeses[m]?.tickets?.[app]))

  const anio = Number(mes.slice(0, 4))
  const hasta = Number(mes.slice(5, 7))
  const meses = Array.from({ length: hasta }, (_, i) => mesDe(anio, i + 1))

  // Venta del canal Local (sin apps, eventos ni otros canales): la base del promedio por
  // cubierto, porque los cubiertos son del salón (pedido del usuario, 26/11/2026).
  const ventaLocal = (m, venta = datoBase(m, 'venta')) => canalesDe(m, venta).find((c) => c.nombre === LOCAL)?.valor ?? null

  const historico = meses.map((m) => {
    const venta = datoBase(m, 'venta')
    const cubiertos = datoBase(m, 'cubiertos')
    const ordenes = datoBase(m, 'ordenes')
    const previo = datoBase(mesPrevio(m), 'venta').valor
    const anterior = datoBase(mesAnioAnterior(m), 'venta').valor
    // Cubiertos y órdenes del mismo mes del año anterior, para las flechas de la hoja histórico.
    const cubiertosAnt = datoBase(mesAnioAnterior(m), 'cubiertos').valor
    const ordenesAnt = datoBase(mesAnioAnterior(m), 'ordenes').valor
    const local = ventaLocal(m, venta)
    const localAnt = ventaLocal(mesAnioAnterior(m))
    return {
      mes: m, venta, anterior, previo, cubiertosAnt, ordenesAnt, local, localAnt,
      varPesos: venta.valor != null && previo != null ? r2(venta.valor - previo) : null,
      varPct: variacion(venta.valor, previo),
      varAnual: variacion(venta.valor, anterior),
      cubiertos, ordenes,
      promCubierto: dividir(local, cubiertos.valor),
      promCubiertoAnt: dividir(localAnt, cubiertosAnt),
      promOrden: dividir(ordenes.base ?? venta.valor, ordenes.valor),
    }
  })
  const actual = historico[historico.length - 1]

  const deliveryMes = (m) => {
    const venta = datoBase(m, 'venta')
    const apps = {}
    let total = null
    for (const c of canalesDe(m, venta)) {
      if (!c.delivery || c.valor == null) continue
      const ticketsDato = ticketsDe(m, c.nombre)
      const tickets = ticketsDato.valor
      // Con tickets automáticos de una parte de las líneas, el promedio usa la venta de esas líneas.
      const base = ticketsDato.fuente === 'auto' ? num(autoMeses[m]?.ticketsBase?.[c.nombre]) : null
      apps[c.nombre] = { venta: c.valor, tickets, prom: dividir(base ?? c.valor, tickets), ticketsDato }
      total = r2((total ?? 0) + c.valor)
    }
    return { mes: m, apps, total }
  }
  let prevDelivery = deliveryMes(mesPrevio(meses[0])).total
  const delivery = meses.map((m) => {
    const d = deliveryMes(m)
    const fila = { ...d, varPct: variacion(d.total, prevDelivery) }
    prevDelivery = d.total
    return fila
  })

  const canales = canalesDe(mes, actual.venta)
  // Local que empezó a mitad de año: los meses anteriores a su primera venta no son un dato que
  // falta y no frenan el total. Si tiene ventas del año anterior ya existía: ahí sí faltan.
  const vendio = (v) => v != null && v !== 0
  const primera = historico.findIndex((h) => vendio(h.venta.valor))
  const existia = Array.from({ length: 12 }, (_, i) => mesDe(anio - 1, i + 1)).some((m) => vendio(datoBase(m, 'venta').valor))
  const activos = primera > 0 && !existia ? historico.slice(primera) : historico
  const desde = activos[0].mes
  const acumulado = acumuladoDe(activos.map((h) => ({
    venta: h.venta.valor, anterior: h.anterior, cubiertos: h.cubiertos.valor, ordenes: h.ordenes.valor,
    baseCubiertos: h.local, baseOrdenes: h.ordenes.base ?? h.venta.valor,
  })))
  const alertas = []
  if (actual.venta.valor == null) alertas.push(`${local}: falta la venta del mes`)
  const localCanal = canales[canales.length - 1]
  if (localCanal.valor != null && localCanal.valor < 0) alertas.push(`${local}: Local queda negativo`)

  // Serie resuelta mes a mes (enero del año anterior .. mes, el rango que trae la API)
  // con las mismas reglas que el reporte: cerrado > mano > auto > falta, y cubiertos
  // en falta si los informó menos de la mitad de las cajas. La usa el Informe mensual
  // para que los dos reportes muestren el mismo número. No entra en la foto del cierre.
  const porMes = {}
  for (let m = mesDe(anio - 1, 1); m <= mes; m = mesSiguiente(m)) {
    const venta = datoBase(m, 'venta')
    porMes[m] = { mes: m, venta, cubiertos: datoBase(m, 'cubiertos'), canales: m === mes ? canales : canalesDe(m, venta) }
  }

  // Medios de pago y turnos del mes: de gestión al día (no entran en la foto del cierre).
  const medios = mediosDePago({ detalles: auto.detalles?.[mes] || [], efectivo: autoMeses[mes]?.efectivo, venta: autoMeses[mes]?.venta })
  const turnos = turnosDe(auto.turnos?.[mes] || [])
  const modalidades = modalidadesDe(auto.modalidades?.[mes] || [])

  return {
    local,
    venta: actual.venta, cubiertos: actual.cubiertos, ordenes: actual.ordenes,
    promCubierto: actual.promCubierto, promOrden: actual.promOrden,
    canales, historico, delivery, acumulado, desde, alertas, porMes, medios, turnos, modalidades,
  }
}

// Acumulado de los meses que recibe: sumas estrictas (si falta un mes, el total falta).
//   filas: [{ venta, anterior, cubiertos, ordenes }]
//   baseCubiertos / baseOrdenes (opcionales): la venta sobre la que va cada promedio.
export function acumuladoDe(filas) {
  const venta = sumaEstricta(filas.map((f) => f.venta))
  const anterior = sumaEstricta(filas.map((f) => f.anterior))
  const cubiertos = sumaEstricta(filas.map((f) => f.cubiertos))
  const ordenes = sumaEstricta(filas.map((f) => f.ordenes))
  const baseCubiertos = sumaEstricta(filas.map((f) => f.baseCubiertos ?? f.venta))
  const baseOrdenes = sumaEstricta(filas.map((f) => f.baseOrdenes ?? f.venta))
  return {
    venta, anterior, varAnual: variacion(venta, anterior), cubiertos, ordenes, baseCubiertos, baseOrdenes,
    promCubierto: dividir(baseCubiertos, cubiertos), promOrden: dividir(baseOrdenes, ordenes),
  }
}

function mesDeFecha(d) {
  return mesDe(d.getFullYear(), d.getMonth() + 1)
}

// Suma que no inventa: si falta un sumando, el total falta.
function sumaEstricta(vals) {
  return vals.length && vals.every((v) => v != null) ? r2(vals.reduce((t, v) => t + v, 0)) : null
}

// Arma el reporte del cliente: locales, consolidado (si hay más de uno),
// páginas y si se puede cerrar el mes. `hoy` decide si el mes terminó: el mes en curso se
// puede cerrar (enCurso: la pantalla pide confirmar), uno futuro no.
// También acepta `cierres` (parte de la interfaz), pero no lo usa: los cierres
// ya entran en cada LocalMes por armarLocal.
export function armarReporte({ cliente, mes, porLocal, hoy = new Date(), ipc = {}, observaciones = {}, hojas = [] }) {
  const nombres = (cliente?.locales?.length ? cliente.locales : Object.keys(porLocal)).filter((l) => porLocal[l])
  const locales = nombres.map((l) => porLocal[l])

  let consolidado = null
  if (locales.length > 1) {
    const total = sumaEstricta(locales.map((l) => l.venta.valor))
    const filas = locales.map((l) => ({ local: l.local, valor: l.venta.valor, inc: pct(l.venta.valor, total) }))
    const historico = locales[0].historico.map((h0, i) => {
      const filasMes = locales.map((l) => l.historico[i])
      const totalMes = sumaEstricta(filasMes.map((h) => h.venta.valor))
      const previo = sumaEstricta(filasMes.map((h) => h.previo))
      const anterior = sumaEstricta(filasMes.map((h) => h.anterior))
      return {
        mes: h0.mes,
        porLocal: Object.fromEntries(locales.map((l) => [l.local, l.historico[i].venta.valor])),
        total: totalMes, anterior, previo,
        varPesos: totalMes != null && previo != null ? r2(totalMes - previo) : null,
        varPct: variacion(totalMes, previo), varAnual: variacion(totalMes, anterior),
      }
    })
    // El total del grupo es de enero al mes: con un local que empezó después, falta.
    const acumulado = acumuladoDe(locales.map((l) => (l.desde === l.historico[0].mes ? l.acumulado : {})))
    consolidado = { filas, total, historico, acumulado }
  }

  const paginas = paginasRv({ locales, consolidado, mes, config: hojas })

  const motivos = []
  const enCurso = mes === mesDeFecha(hoy)
  if (mes > mesDeFecha(hoy)) motivos.push(`El mes ${mes} todavía no terminó`)
  for (const l of locales) {
    const c = l.canales.find((x) => x.nombre === LOCAL)
    if (c && c.valor != null && c.valor < 0) motivos.push(`${l.local}: Local queda negativo`)
  }

  return {
    cliente, mes, locales, consolidado, paginas, hojas: hojasRv({ locales, mes, config: hojas }),
    ipc, observaciones, puedeCerrar: motivos.length === 0, motivos, enCurso,
  }
}

// Hojas del reporte, en el orden por defecto (diseño de oct-26). alcance: 'cliente' (una
// vez), 'grupo' (una vez, con más de un local) o 'local' (una por local).
// Las de cada local salen SIEMPRE para todos los locales del cliente, tengan o no datos (pedido
// del usuario, 27/11: "si el local existe y está activo debería tener su pantalla"); sin datos,
// la hoja lo dice. Se apagan por cliente desde la lista de hojas.
export const HOJAS_RV = [
  { clave: 'portada', titulo: 'Portada', alcance: 'cliente' },
  { clave: 'sintesis', titulo: 'Síntesis', alcance: 'cliente' },
  { clave: 'consolidado', titulo: 'Venta por local', alcance: 'grupo' },
  { clave: 'consolidadoHist', titulo: 'Histórico del grupo', alcance: 'grupo' },
  { clave: 'mes', titulo: 'Indicadores del mes', alcance: 'local' },
  { clave: 'canales', titulo: 'Canales', alcance: 'local' },
  { clave: 'comparativo', titulo: 'Mes a mes', alcance: 'local' },
  { clave: 'historico', titulo: 'Histórico', alcance: 'local' },
  { clave: 'delivery', titulo: 'Delivery', alcance: 'local' },
  { clave: 'deliveryHist', titulo: 'Histórico de apps', alcance: 'local' },
  { clave: 'medios', titulo: 'Medios de pago', alcance: 'local' },
  { clave: 'turnos', titulo: 'Turnos', alcance: 'local' },
  { clave: 'modalidades', titulo: 'Modalidades', alcance: 'local' },
  { clave: 'acumulado', titulo: 'Acumulado del año', alcance: 'cliente' },
  { clave: 'contraportada', titulo: 'Contraportada', alcance: 'cliente' },
]

// Lista de hojas con lo que eligió el cliente: [{ clave, titulo, alcance, visible, aplica, motivo }]
// en su orden. config: [{ clave, visible, orden }] (lo que no está va prendido y en su lugar).
export function hojasRv({ locales = [], mes, config = [] }) {
  const guardada = new Map((Array.isArray(config) ? config : []).filter((h) => h?.clave).map((h) => [h.clave, h]))
  const varios = locales.length > 1
  return HOJAS_RV
    .map((h, i) => {
      const g = guardada.get(h.clave) || {}
      let motivo = null
      if (h.alcance === 'grupo' && !varios) motivo = 'Solo para clientes con más de un local.'
      else if (h.clave === 'acumulado' && Number(String(mes).slice(5, 7)) === 1) motivo = 'En enero sería el mismo mes otra vez.'
      return {
        clave: h.clave, titulo: h.titulo, alcance: h.alcance,
        visible: typeof g.visible === 'boolean' ? g.visible : true,
        orden: Number.isInteger(g.orden) ? g.orden : i,
        aplica: !motivo, motivo, i,
        ...(h.clave === 'medios' && g.sinDiferencia === true ? { sinDiferencia: true } : {}),
      }
    })
    .sort((a, b) => a.orden - b.orden || a.i - b.i)
    .map(({ i, ...h }) => h)
}

// Páginas del PDF en orden. Las hojas por local que quedan seguidas en la lista salen
// juntas para cada local (local 1: indicadores, canales…; local 2: indicadores…).
export function paginasRv({ locales = [], consolidado = null, mes, config = [] }) {
  const lista = hojasRv({ locales, mes, config }).filter((h) => h.visible && h.aplica)
  const paginas = []
  for (let i = 0; i < lista.length; i++) {
    const h = lista[i]
    if (h.alcance !== 'local') {
      if (h.alcance === 'grupo' && !consolidado) continue
      paginas.push({ id: h.clave, tipo: h.clave, clave: h.clave })
      continue
    }
    let j = i
    while (j + 1 < lista.length && lista[j + 1].alcance === 'local') j++
    const tramo = lista.slice(i, j + 1)
    for (const l of locales) {
      for (const t of tramo) {
        paginas.push({ id: `${t.clave}:${l.local}`, tipo: t.clave, clave: t.clave, local: l.local })
      }
    }
    i = j
  }
  return paginas
}

// Foto del mes para guardar al cerrar: solo valores, sin fuentes.
export function snapshotDe(reporte) {
  const locales = {}
  for (const l of reporte.locales) {
    const del = l.delivery.find((d) => d.mes === reporte.mes)
    const tickets = {}
    for (const [app, a] of Object.entries(del?.apps || {})) if (a.tickets != null) tickets[app] = a.tickets
    const conValor = l.canales.filter((c) => c.valor != null)
    locales[l.local] = {
      venta: l.venta.valor, cubiertos: l.cubiertos.valor, ordenes: l.ordenes.valor,
      ...(l.cubiertos.base != null ? { ventaConCubiertos: l.cubiertos.base } : {}),
      ...(l.ordenes.base != null ? { ventaConOrdenes: l.ordenes.base } : {}),
      canales: Object.fromEntries(conValor.map((c) => [c.nombre, c.valor])),
      tickets,
      // Qué canales eran delivery al cerrar (la hoja de delivery de un mes cerrado sale de acá).
      delivery: conValor.filter((c) => c.delivery && c.nombre !== LOCAL).map((c) => c.nombre),
    }
  }
  return { locales }
}

// Tickets de cada app y la venta de las líneas que los traen, como los espera armarLocal.
export function ticketsDelMes(cantidades, reglas) {
  const t = ticketsAuto({ cantidades, reglas })
  return { tickets: t.tickets, ticketsBase: t.base }
}

// Datos de la API de un local → { meses, canales } con los canales automáticos de cada mes.
// null si la API no trajo datos de ese local.
export function autoDeLocal(data, local) {
  const a = data.auto[local]
  if (!a) return null
  const reglas = data.reglas.filter((r) => r.local === local)
  const turnos = a.turnos || {}
  // Canales de los meses cerrados (el último cierre manda), para los turnos a mano.
  const porNombre = new Map()
  for (const c of [...(data.cierres || [])].sort((x, y) => x.mes.localeCompare(y.mes))) {
    const s = c.snapshot?.locales?.[local]
    for (const nombre of Object.keys(s?.canales || {})) {
      if (nombre !== LOCAL) porNombre.set(nombre, { nombre, delivery: Array.isArray(s.delivery) && s.delivery.includes(nombre) })
    }
  }
  const previos = [...porNombre.values()]
  const gestion = a.gestion || {}
  const meses = new Set([...Object.keys(a.detalles), ...Object.keys(a.cajasOrigen), ...Object.keys(turnos), ...Object.keys(gestion)])
  const canales = {}
  // Mayor a menor: el orden de BigQuery no es estable entre consultas.
  for (const m of meses) {
    canales[m] = canalesAuto({ detalles: a.detalles[m], cajasOrigen: a.cajasOrigen[m], reglas, turnos: turnos[m], turnosCanal: a.turnosCanal, previos, gestion: gestion[m] })
      .sort((x, y) => (y.valor ?? 0) - (x.valor ?? 0) || x.nombre.localeCompare(y.nombre))
  }
  // Tickets de cada app: la cantidad de cobros que trae gestión, por mes.
  const mesesAuto = { ...a.meses }
  for (const [m, cantidades] of Object.entries(a.cantidades || {})) {
    mesesAuto[m] = { ...mesesAuto[m], ...ticketsDelMes(cantidades, reglas) }
  }
  // Las ventas de gestión no están en las cajas: suman a la venta del mes, a los medios de
  // pago (por su medio; el efectivo, al de las cajas) y a los turnos, una fila por categoría
  // con el mismo nombre que su canal (Desayunos, Eventos, Otras ventas…; pedido del usuario, 01/12).
  const detalles = { ...a.detalles }
  const turnosMes = { ...turnos }
  for (const [m, lista] of Object.entries(gestion)) {
    let total = 0
    let efectivo = 0
    const medios = []
    const porCanal = new Map()
    for (const g of lista || []) {
      const v = num(g.monto)
      if (v == null || v === 0) continue
      total += v
      const canal = canalDeGestion(g)
      porCanal.set(canal, (porCanal.get(canal) || 0) + v)
      if (/^efectivo$/i.test(String(g.metodo ?? '').trim())) efectivo += v
      else medios.push({ metodo: String(g.metodo ?? '').trim() || 'Sin medio de pago', monto: v })
    }
    if (total === 0) continue
    const prev = mesesAuto[m] || {}
    mesesAuto[m] = {
      ...prev,
      venta: r2((num(prev.venta) ?? 0) + total),
      efectivo: efectivo || num(prev.efectivo) != null ? r2((num(prev.efectivo) ?? 0) + efectivo) : prev.efectivo ?? null,
      ventaGestion: r2(total),
    }
    detalles[m] = [...(detalles[m] || []), ...medios]
    turnosMes[m] = [...(turnosMes[m] || []), ...[...porCanal].map(([turno, v]) => ({ turno, venta: r2(v), cajas: 0 }))]
  }
  return { meses: mesesAuto, canales, detalles, turnos: turnosMes, modalidades: a.modalidades || {} }
}

// Datos de la API → un LocalMes por local.
export function armarPorLocal(data) {
  const porLocal = {}
  for (const local of data.cliente.locales) {
    const auto = autoDeLocal(data, local)
    if (!auto) continue
    porLocal[local] = armarLocal({ local, mes: data.mes, auto, valores: data.valores, cierres: data.cierres })
  }
  return porLocal
}
