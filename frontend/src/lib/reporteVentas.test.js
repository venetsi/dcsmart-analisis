import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseNumeroAR, fmtAR, canalesAuto, canalDeMetodo, armarLocal, armarReporte, snapshotDe, ticketsAuto, autoDeLocal, armarPorLocal, mediosDePago, turnosDe, modalidadesDe, hojasRv, paginasRv, mediosSinDiferencia } from './reporteVentas.js'

test('parseNumeroAR lee los formatos de los decks', () => {
  assert.equal(parseNumeroAR('55.114.440'), 55114440)
  assert.equal(parseNumeroAR('(14.352.110)'), -14352110)
  assert.equal(parseNumeroAR('-4,34%'), -4.34)
  assert.equal(parseNumeroAR('81,26%'), 81.26)
  assert.equal(parseNumeroAR('2.026'), 2026)
  assert.equal(parseNumeroAR('N/A'), null)
  assert.equal(parseNumeroAR(''), null)
  assert.equal(parseNumeroAR(' 1.490 '), 1490)
  assert.equal(parseNumeroAR(316106840), 316106840)
  assert.equal(parseNumeroAR('(-5)'), null)
  assert.equal(parseNumeroAR('abc'), null)
  assert.equal(parseNumeroAR('-'), null)
})

test('fmtAR', () => {
  assert.equal(fmtAR(316106840), '316.106.840')
  assert.equal(fmtAR(-14352110), '(14.352.110)')
  assert.equal(fmtAR(-4.34, 2), '-4,34')
  assert.equal(fmtAR(null), '—')
})

const HOY = new Date('2026-10-20T12:00:00')

const pizzaAuto = { meses: { '2026-08': { venta: 330458950 }, '2026-09': { venta: 316106840 }, '2025-09': { venta: 242799580 } },
  canales: { '2026-09': canalesAuto({ detalles: [{ metodo: 'Rappi', monto: 55114440 }, { metodo: 'PedidosYa', monto: 39544560 }, { metodo: 'MP QR', monto: 77167295 }], cajasOrigen: [], reglas: [] }) } }

test('Togni\'s Pizza sep-26 reproduce el deck al peso', () => {
  const l = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', auto: pizzaAuto, valores: [], cierres: [] })
  const c = Object.fromEntries(l.canales.map((x) => [x.nombre, x]))
  assert.equal(c['Local'].valor, 221447840); assert.equal(c['Local'].fuente, 'calc')
  assert.equal(c['Rappi'].valor, 55114440); assert.equal(c['Rappi'].inc, 17.44)
  assert.equal(c['Pedidos Ya'].valor, 39544560); assert.equal(c['Pedidos Ya'].inc, 12.51)
  assert.equal(c['Local'].inc, 70.05)
  assert.equal(l.canales[l.canales.length - 1].nombre, 'Local')
  assert.equal(c['MP QR'], undefined)
  const sep = l.historico.find((h) => h.mes === '2026-09')
  assert.equal(sep.varPesos, -14352110); assert.equal(sep.varPct, -4.34); assert.equal(sep.varAnual, 30.19)
  assert.equal(sep.anterior, 242799580)
  assert.deepEqual(l.historico.map((h) => h.mes), ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'])
  // Enero sin datos: falta, sin variaciones
  const ene = l.historico[0]
  assert.deepEqual([ene.venta.valor, ene.venta.fuente, ene.varPesos, ene.varPct, ene.varAnual], [null, 'falta', null, null, null])
})
test('Togni\'s Café: las cajas manuales van al canal de la regla', () => {
  const canales = canalesAuto({ detalles: [{ metodo: 'Rappi', monto: 6946500 }], cajasOrigen: [{ origin: 'DCSMART', total: 1504016 }],
    reglas: [{ match: 'origen', valor: 'DCSMART', canal: 'Cheaf', delivery: true }] })
  const l = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-09', auto: { meses: { '2026-09': { venta: 80003001 } }, canales: { '2026-09': canales } }, valores: [], cierres: [] })
  assert.equal(l.canales.find((x) => x.nombre === 'Local').valor, 71552485)
})
test('canalesAuto: nombres normalizados, efectivo suma a la app, la regla manda', () => {
  const c = canalesAuto({ detalles: [{ metodo: 'PedidosYa', monto: 100 }, { metodo: 'peya', monto: 50 }, { metodo: 'Pedidos Ya Efectivo', monto: 25 },
    { metodo: 'rappi', monto: 10 }, { metodo: 'MP Delivery', monto: 7 }, { metodo: 'Uber Eats', monto: 3 }, { metodo: 'Efectivo', monto: 999 },
    { metodo: 'BigBox', monto: 40 }], cajasOrigen: [{ origin: 'FUDO', total: 5000 }],
  reglas: [{ match: 'metodo', valor: 'bigbox', canal: 'BigBox', delivery: false }, { match: 'metodo', valor: 'MP Delivery', canal: 'Ecommerce', delivery: false }] })
  assert.deepEqual(c, [
    { nombre: 'Pedidos Ya', valor: 175, delivery: true },
    { nombre: 'Rappi', valor: 10, delivery: true },
    { nombre: 'Ecommerce', valor: 7, delivery: false },
    { nombre: 'Uber Eats', valor: 3, delivery: true },
    { nombre: 'BigBox', valor: 40, delivery: false },
  ])
})
test('canalesAuto: \'Pedido Ya\' de Fudo (singular) es Pedidos Ya y no queda en Local', () => {
  const c = canalesAuto({ detalles: [{ metodo: 'Pedido Ya', monto: 100 }, { metodo: 'Pedido Ya Efectivo', monto: 20 }, { metodo: 'PedidosYa', monto: 5 }], cajasOrigen: [], reglas: [] })
  assert.deepEqual(c, [{ nombre: 'Pedidos Ya', valor: 125, delivery: true }])
  const l = armarLocal({ local: 'F', mes: '2026-09', auto: { meses: { '2026-09': { venta: 1000 } }, canales: { '2026-09': c } }, valores: [], cierres: [] })
  assert.equal(l.canales.find((x) => x.nombre === 'Local').valor, 875)
})
test('canalesAuto: \'Online Rappi\' de Fudo es Rappi (delivery) y suma con el Rappi cargado a mano', () => {
  const c = canalesAuto({ detalles: [{ metodo: 'Online Rappi', monto: 14362480 }, { metodo: 'Rappi', monto: 100 },
    { metodo: 'online pedidos ya efectivo', monto: 30 }, { metodo: 'Online', monto: 50 }], cajasOrigen: [], reglas: [] })
  assert.deepEqual(c, [{ nombre: 'Rappi', valor: 14362580, delivery: true }, { nombre: 'Pedidos Ya', valor: 30, delivery: true }])
  // La regla manda también sobre el nombre de Fudo.
  const r = canalesAuto({ detalles: [{ metodo: 'Online Rappi', monto: 10 }], cajasOrigen: [],
    reglas: [{ match: 'metodo', valor: 'online rappi', canal: 'Ecommerce', delivery: false }] })
  assert.deepEqual(r, [{ nombre: 'Ecommerce', valor: 10, delivery: false }])
  const t = ticketsAuto({ cantidades: [{ metodo: 'Online Rappi', cantidad: 36, filas: 36, conCantidad: 36, montoConCantidad: 14362480 }] })
  assert.deepEqual(t.tickets, { Rappi: 36 })
})
test('mes cerrado con un canal a mano: Local se recalcula', () => {
  const l = armarLocal({ local: 'P', mes: '2026-09', auto: { meses: {}, canales: {} },
    valores: [{ local: 'P', mes: '2026-09', dato: 'canal:Eventos', valor: 20 }],
    cierres: [{ mes: '2026-09', origen: 'reporte', snapshot: { locales: { P: { venta: 100, canales: { Rappi: 30, Local: 70 } } } } }] })
  const c = Object.fromEntries(l.canales.map((x) => [x.nombre, x]))
  assert.deepEqual([c['Local'].valor, c['Local'].fuente], [50, 'calc'])
  assert.equal(l.canales.reduce((t, x) => t + x.inc, 0), 100)
})
test('un canal sin valor deja Local en falta, no lo cuenta como 0', () => {
  const l = armarLocal({ local: 'P', mes: '2026-09', auto: { meses: { '2026-09': { venta: 100 } }, canales: {} },
    valores: [{ local: 'P', mes: '2026-09', dato: 'canal:Eventos', valor: null }], cierres: [] })
  const c = Object.fromEntries(l.canales.map((x) => [x.nombre, x]))
  assert.deepEqual([c['Eventos'].valor, c['Eventos'].fuente], [null, 'mano'])
  assert.deepEqual([c['Local'].valor, c['Local'].fuente, c['Local'].inc], [null, 'falta', null])
})
test('Danzon: Eventos a mano baja Local, el total no se mueve', () => {
  const l = armarLocal({ local: 'GRAN-DANZON', mes: '2026-09', auto: { meses: { '2026-09': { venta: 144913430 } }, canales: { '2026-09': [] } },
    valores: [{ local: 'GRAN-DANZON', mes: '2026-09', dato: 'canal:Eventos', valor: 22358161 }, { local: 'GRAN-DANZON', mes: '2026-09', dato: 'canal:Rappi/PY', valor: 232608 }], cierres: [] })
  assert.equal(l.venta.valor, 144913430)
  assert.equal(l.canales.find((x) => x.nombre === 'Local').valor, 122322661)
  assert.equal(l.canales.find((x) => x.nombre === 'Eventos').fuente, 'mano')
})
test('Evelia: cubiertos corregidos guardan el original', () => {
  const l = armarLocal({ local: 'EVELIA', mes: '2026-09', auto: { meses: { '2026-09': { venta: 396160370, cubiertos: 6274 } }, canales: {} },
    valores: [{ local: 'EVELIA', mes: '2026-09', dato: 'cubiertos', valor: 6125, original: 6274, actualizado_por: 'x@dcsmart.app' }], cierres: [] })
  assert.deepEqual([l.cubiertos.valor, l.cubiertos.fuente, l.cubiertos.original], [6125, 'mano', 6274])
  assert.equal(l.cubiertos.por, 'x@dcsmart.app')
  assert.equal(Math.round(l.promCubierto), 64679)
})
test('un mes cerrado manda sobre lo automático', () => {
  const l = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', auto: { meses: { '2026-08': { venta: 1 }, '2026-09': { venta: 316106840 } }, canales: {} },
    valores: [], cierres: [{ mes: '2026-08', origen: 'deck', snapshot: { locales: { 'TOGNIS-PIZZA': { venta: 330458950 } } } }] })
  const ago = l.historico.find((h) => h.mes === '2026-08')
  assert.deepEqual([ago.venta.valor, ago.venta.fuente], [330458950, 'cerrado'])
})
test('el año anterior sale del cierre si existe', () => {
  const l = armarLocal({ local: 'P', mes: '2026-09', auto: { meses: { '2025-09': { venta: 1 }, '2026-09': { venta: 200 } }, canales: {} },
    valores: [], cierres: [{ mes: '2025-09', origen: 'deck', snapshot: { locales: { P: { venta: 100 } } } }] })
  const sep = l.historico.find((h) => h.mes === '2026-09')
  assert.equal(sep.anterior, 100); assert.equal(sep.varAnual, 100)
})
test('sin cajas es falta, no cero; sin cubiertos no hay promedio', () => {
  const l = armarLocal({ local: 'X', mes: '2026-09', auto: { meses: {}, canales: {} }, valores: [], cierres: [] })
  assert.deepEqual([l.venta.valor, l.venta.fuente], [null, 'falta'])
  assert.equal(l.promCubierto, null)
  assert.equal(l.canales.find((x) => x.nombre === 'Local').valor, null)
  const l2 = armarLocal({ local: 'X', mes: '2026-09', auto: { meses: { '2026-09': { venta: 100, cubiertos: 0 } }, canales: {} }, valores: [], cierres: [] })
  assert.equal(l2.promCubierto, null)
})
test('Local negativo bloquea el cierre', () => {
  const l = armarLocal({ local: 'X', mes: '2026-09', auto: { meses: { '2026-09': { venta: 100 } }, canales: {} },
    valores: [{ local: 'X', mes: '2026-09', dato: 'canal:Eventos', valor: 150 }], cierres: [] })
  const r = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-09', porLocal: { X: l }, cierres: [], hoy: HOY })
  assert.equal(r.puedeCerrar, false); assert.match(r.motivos[0], /X: Local queda negativo/)
})
test('el mes en curso se puede cerrar y queda marcado; uno futuro no', () => {
  const l = armarLocal({ local: 'X', mes: '2026-10', auto: { meses: { '2026-10': { venta: 100 } }, canales: {} }, valores: [], cierres: [] })
  const r = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-10', porLocal: { X: l }, cierres: [], hoy: HOY })
  assert.equal(r.puedeCerrar, true); assert.equal(r.enCurso, true); assert.deepEqual(r.motivos, [])
  const futuro = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-11', porLocal: { X: l }, cierres: [], hoy: HOY })
  assert.equal(futuro.puedeCerrar, false); assert.equal(futuro.enCurso, false)
  assert.equal(futuro.motivos.length, 1); assert.match(futuro.motivos[0], /no terminó/)
  assert.equal(r.consolidado, null)
  // Todas las hojas por local salen siempre, con o sin datos (pedido del usuario, 27/11).
  assert.deepEqual(r.paginas.map((p) => p.tipo),
    ['portada', 'sintesis', 'mes', 'canales', 'comparativo', 'historico', 'delivery', 'deliveryHist', 'medios', 'turnos', 'modalidades', 'acumulado', 'contraportada'])
})
test('consolidado de Grupo Perros sep-26', () => {
  // Setup: Togni's Café con Rappi (delivery), Togni's Pizza con Rappi y Pedidos Ya (delivery),
  // Evelia sin canales. Esperado: página delivery solo en Café y Pizza.
  const cafe = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-09', auto: { meses: { '2026-09': { venta: 80003001 } },
    canales: { '2026-09': canalesAuto({ detalles: [{ metodo: 'Rappi', monto: 6946500 }], cajasOrigen: [], reglas: [] }) } }, valores: [], cierres: [] })
  const pizza = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', auto: pizzaAuto, valores: [], cierres: [] })
  const evelia = armarLocal({ local: 'EVELIA', mes: '2026-09', auto: { meses: { '2026-09': { venta: 396160370 } }, canales: {} }, valores: [], cierres: [] })
  const r = armarReporte({ cliente: { nombre: 'Grupo Perros', locales: ['TOGNIS-CAFE', 'TOGNIS-PIZZA', 'EVELIA'] }, mes: '2026-09',
    porLocal: { 'TOGNIS-CAFE': cafe, 'TOGNIS-PIZZA': pizza, EVELIA: evelia }, cierres: [], hoy: HOY })
  assert.equal(r.consolidado.total, 792270211)
  assert.deepEqual(r.consolidado.filas.map((f) => [f.local, f.valor, f.inc]),
    [['TOGNIS-CAFE', 80003001, 10.10], ['TOGNIS-PIZZA', 316106840, 39.90], ['EVELIA', 396160370, 50.00]])
  assert.deepEqual(r.paginas.map((p) => [p.tipo, p.local]), [
    ['portada', undefined], ['sintesis', undefined], ['consolidado', undefined], ['consolidadoHist', undefined],
    ['mes', 'TOGNIS-CAFE'], ['canales', 'TOGNIS-CAFE'], ['comparativo', 'TOGNIS-CAFE'], ['historico', 'TOGNIS-CAFE'], ['delivery', 'TOGNIS-CAFE'], ['deliveryHist', 'TOGNIS-CAFE'], ['medios', 'TOGNIS-CAFE'], ['turnos', 'TOGNIS-CAFE'], ['modalidades', 'TOGNIS-CAFE'],
    ['mes', 'TOGNIS-PIZZA'], ['canales', 'TOGNIS-PIZZA'], ['comparativo', 'TOGNIS-PIZZA'], ['historico', 'TOGNIS-PIZZA'], ['delivery', 'TOGNIS-PIZZA'], ['deliveryHist', 'TOGNIS-PIZZA'], ['medios', 'TOGNIS-PIZZA'], ['turnos', 'TOGNIS-PIZZA'], ['modalidades', 'TOGNIS-PIZZA'],
    ['mes', 'EVELIA'], ['canales', 'EVELIA'], ['comparativo', 'EVELIA'], ['historico', 'EVELIA'], ['delivery', 'EVELIA'], ['deliveryHist', 'EVELIA'], ['medios', 'EVELIA'], ['turnos', 'EVELIA'], ['modalidades', 'EVELIA'],
    ['acumulado', undefined], ['contraportada', undefined]])
  assert.equal(new Set(r.paginas.map((p) => p.id)).size, r.paginas.length)
  assert.equal(r.puedeCerrar, true); assert.equal(r.enCurso, false); assert.deepEqual(r.motivos, [])
  assert.equal(r.consolidado.historico.find((h) => h.mes === '2026-09').total, 792270211)
  // Agosto falta en Café y Evelia: el total no se inventa
  assert.equal(r.consolidado.historico.find((h) => h.mes === '2026-08').total, null)
})
test('delivery por app con tickets a mano, y snapshotDe', () => {
  const l = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', auto: pizzaAuto,
    valores: [{ local: 'TOGNIS-PIZZA', mes: '2026-09', dato: 'tickets:Rappi', valor: 1000 }, { local: 'TOGNIS-PIZZA', mes: '2026-09', dato: 'ordenes', valor: '2000' }], cierres: [] })
  const sep = l.delivery.find((d) => d.mes === '2026-09')
  const sinDato = ({ ticketsDato, ...x }) => x
  assert.deepEqual(sinDato(sep.apps['Rappi']), { venta: 55114440, tickets: 1000, prom: 55114.44 })
  assert.deepEqual(sinDato(sep.apps['Pedidos Ya']), { venta: 39544560, tickets: null, prom: null })
  assert.deepEqual([sep.apps['Rappi'].ticketsDato.valor, sep.apps['Rappi'].ticketsDato.fuente], [1000, 'mano'])
  assert.deepEqual(sep.apps['Pedidos Ya'].ticketsDato, { valor: null, fuente: 'falta' })
  assert.equal(sep.total, 94659000)
  assert.equal(l.ordenes.valor, 2000)
  const r = armarReporte({ cliente: { nombre: 'P', locales: ['TOGNIS-PIZZA'] }, mes: '2026-09', porLocal: { 'TOGNIS-PIZZA': l }, cierres: [], hoy: HOY })
  assert.deepEqual(snapshotDe(r), { locales: { 'TOGNIS-PIZZA': { venta: 316106840, cubiertos: null, ordenes: 2000,
    canales: { Rappi: 55114440, 'Pedidos Ya': 39544560, Local: 221447840 }, tickets: { Rappi: 1000 }, delivery: ['Rappi', 'Pedidos Ya'] } } })
})
test('un cierre armado con snapshotDe se relee igual', () => {
  const l = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', auto: pizzaAuto, valores: [], cierres: [] })
  const r = armarReporte({ cliente: { nombre: 'P', locales: ['TOGNIS-PIZZA'] }, mes: '2026-09', porLocal: { 'TOGNIS-PIZZA': l }, cierres: [], hoy: HOY })
  const cierre = { mes: '2026-09', origen: 'reporte', snapshot: snapshotDe(r) }
  const l2 = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', auto: { meses: {}, canales: {} }, valores: [], cierres: [cierre] })
  assert.deepEqual(l2.canales.map((c) => [c.nombre, c.valor, c.fuente, c.inc, c.delivery]), [
    ['Rappi', 55114440, 'cerrado', 17.44, true], ['Pedidos Ya', 39544560, 'cerrado', 12.51, true], ['Local', 221447840, 'cerrado', 70.05, false]])
  assert.deepEqual([l2.venta.valor, l2.venta.fuente], [316106840, 'cerrado'])
})

// ---- cubiertos / órdenes parciales (Ruling 21) ----
test('Pizza: cubiertos que suman 0 con venta son falta, no 0', () => {
  const l = armarLocal({ local: 'TOGNIS-PIZZA', mes: '2026-09', valores: [], cierres: [],
    auto: { meses: { '2026-09': { venta: 316106840, cubiertos: 0, ordenes: 0, cajas: 60, sinCubiertos: 60, sinOrdenes: 60 } }, canales: {} } })
  assert.deepEqual([l.cubiertos.valor, l.cubiertos.fuente], [null, 'falta'])
  assert.deepEqual(l.cubiertos.parcial, { valor: 0, cajas: 60, sin: 60 })
  assert.deepEqual([l.ordenes.valor, l.ordenes.fuente], [null, 'falta'])
  assert.equal(l.promCubierto, null)
  // Sin el conteo de cajas, la regla de suma 0 con venta alcanza.
  const l2 = armarLocal({ local: 'P', mes: '2026-09', valores: [], cierres: [], auto: { meses: { '2026-09': { venta: 100, cubiertos: 0 } }, canales: {} } })
  assert.deepEqual([l2.cubiertos.valor, l2.cubiertos.fuente], [null, 'falta'])
})
test('Café: 3 cubiertos con 59 de 66 cajas sin dato es falta, con el parcial como pista', () => {
  const l = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-09', valores: [], cierres: [],
    auto: { meses: { '2026-09': { venta: 80003001, cubiertos: 3, ordenes: 1500, cajas: 66, sinCubiertos: 59, sinOrdenes: 0 } }, canales: {} } })
  assert.deepEqual(l.cubiertos, { valor: null, fuente: 'falta', parcial: { valor: 3, cajas: 66, sin: 59 } })
  assert.equal(l.promCubierto, null)
  assert.deepEqual(l.ordenes, { valor: 1500, fuente: 'auto' })
  // Cargado a mano, manda la mano y no queda pista.
  const l2 = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-09', cierres: [],
    valores: [{ local: 'TOGNIS-CAFE', mes: '2026-09', dato: 'cubiertos', valor: 2900, original: null }],
    auto: { meses: { '2026-09': { venta: 80003001, cubiertos: 3, cajas: 66, sinCubiertos: 59 } }, canales: {} } })
  assert.deepEqual([l2.cubiertos.valor, l2.cubiertos.fuente, l2.cubiertos.parcial], [2900, 'mano', undefined])
})
test('datos completos de todas las cajas son automáticos', () => {
  const l = armarLocal({ local: 'EVELIA', mes: '2026-09', valores: [], cierres: [],
    auto: { meses: { '2026-09': { venta: 396160370, cubiertos: 6274, ordenes: 100, cajas: 60, sinCubiertos: 0, sinOrdenes: 0 } }, canales: {} } })
  assert.deepEqual(l.cubiertos, { valor: 6274, fuente: 'auto' })
  assert.deepEqual(l.ordenes, { valor: 100, fuente: 'auto' })
})
test('venta automática en 0 con cajas es falta', () => {
  const l = armarLocal({ local: 'X', mes: '2026-09', valores: [], cierres: [], auto: { meses: { '2026-09': { venta: 0, cajas: 3 } }, canales: {} } })
  assert.deepEqual([l.venta.valor, l.venta.fuente], [null, 'falta'])
})
test('un parcial no toca un mes cerrado: el valor del deck queda', () => {
  const l = armarLocal({ local: 'P', mes: '2026-09', valores: [],
    cierres: [{ mes: '2026-09', origen: 'deck', snapshot: { locales: { P: { venta: 100, cubiertos: 7 } } } }],
    auto: { meses: { '2026-09': { venta: 100, cubiertos: 3, cajas: 5, sinCubiertos: 2 } }, canales: {} } })
  assert.deepEqual(l.cubiertos, { valor: 7, fuente: 'cerrado' })
})

// ---- delivery de un mes cerrado (Ruling 23) ----
test('mes cerrado: la foto dice qué canales son delivery (Ecommerce incluido)', () => {
  const cierres = [{ mes: '2026-08', origen: 'deck', snapshot: { locales: { 'TOGNIS-CAFE': {
    venta: 80000000, canales: { Rappi: 6000000, Cheaf: 1500000, Ecommerce: 500000 }, tickets: { Rappi: 300 },
    delivery: ['Rappi', 'Cheaf', 'Ecommerce'] } } } }]
  const l = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-08', auto: { meses: {}, canales: {} }, valores: [], cierres })
  const ago = l.delivery.find((d) => d.mes === '2026-08')
  assert.deepEqual(Object.keys(ago.apps).sort(), ['Cheaf', 'Ecommerce', 'Rappi'])
  assert.equal(ago.total, 8000000)
  assert.deepEqual([ago.apps.Rappi.ticketsDato.valor, ago.apps.Rappi.ticketsDato.fuente], [300, 'cerrado'])
  // Una foto vieja sin lista: solo las apps conocidas.
  const viejo = [{ ...cierres[0], snapshot: { locales: { 'TOGNIS-CAFE': { ...cierres[0].snapshot.locales['TOGNIS-CAFE'], delivery: undefined } } } }]
  const l2 = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-08', auto: { meses: {}, canales: {} }, valores: [], cierres: viejo })
  assert.deepEqual(Object.keys(l2.delivery.find((d) => d.mes === '2026-08').apps), ['Rappi'])
  // Un canal de la foto que no está en la lista no es delivery aunque sea app.
  const noDel = [{ ...cierres[0], snapshot: { locales: { 'TOGNIS-CAFE': { ...cierres[0].snapshot.locales['TOGNIS-CAFE'], delivery: ['Cheaf'] } } } }]
  const l3 = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-08', auto: { meses: {}, canales: {} }, valores: [], cierres: noDel })
  assert.deepEqual(Object.keys(l3.delivery.find((d) => d.mes === '2026-08').apps), ['Cheaf'])
})
test('cada local tiene su hoja de evolución mes a mes antes del histórico', () => {
  const l = armarLocal({ local: 'P', mes: '2026-09', auto: { meses: { '2025-09': { venta: 1 }, '2026-09': { venta: 200 } }, canales: {} },
    valores: [], cierres: [{ mes: '2025-09', origen: 'deck', snapshot: { locales: { P: { venta: 100 } } } }] })
  const r = armarReporte({ cliente: { nombre: 'P', locales: ['P'] }, mes: '2026-09', porLocal: { P: l }, cierres: [], hoy: HOY })
  // Todas las hojas por local salen siempre, con o sin datos (pedido del usuario, 27/11).
  assert.deepEqual(r.paginas.map((p) => p.tipo),
    ['portada', 'sintesis', 'mes', 'canales', 'comparativo', 'historico', 'delivery', 'deliveryHist', 'medios', 'turnos', 'modalidades', 'acumulado', 'contraportada'])
  assert.equal(new Set(r.paginas.map((p) => p.id)).size, r.paginas.length)
})
test('sin ninguna venta en el año la hoja de evolución sale igual (el local existe); en enero no hay acumulado', () => {
  const l = armarLocal({ local: 'P', mes: '2026-09', auto: { meses: {}, canales: {} }, valores: [], cierres: [] })
  const r = armarReporte({ cliente: { nombre: 'P', locales: ['P'] }, mes: '2026-09', porLocal: { P: l }, cierres: [], hoy: HOY })
  assert.ok(r.paginas.some((p) => p.tipo === 'comparativo'))
  const e = armarLocal({ local: 'P', mes: '2026-01', auto: { meses: { '2026-01': { venta: 5 } }, canales: {} }, valores: [], cierres: [] })
  const re = armarReporte({ cliente: { nombre: 'P', locales: ['P'] }, mes: '2026-01', porLocal: { P: e }, cierres: [], hoy: HOY })
  assert.ok(!re.paginas.some((p) => p.tipo === 'acumulado'))
})
test('acumulado del año: sumas estrictas, promedios y variación contra el año anterior', () => {
  const cierres = [
    { mes: '2025-01', origen: 'deck', snapshot: { locales: { P: { venta: 100 } } } },
    { mes: '2025-02', origen: 'deck', snapshot: { locales: { P: { venta: 100 } } } },
  ]
  const l = armarLocal({ local: 'P', mes: '2026-02', cierres, valores: [], auto: { canales: {}, meses: {
    '2026-01': { venta: 150, cubiertos: 10, ordenes: 5 }, '2026-02': { venta: 150, cubiertos: 20 } } } })
  assert.deepEqual(l.acumulado, { venta: 300, anterior: 200, varAnual: 50, cubiertos: 30, ordenes: null,
    baseCubiertos: 300, baseOrdenes: 300, promCubierto: 10, promOrden: null })
  const q = armarLocal({ local: 'Q', mes: '2026-02', cierres: [], valores: [], auto: { canales: {}, meses: {
    '2026-01': { venta: 50, cubiertos: 5 }, '2026-02': { venta: 50, cubiertos: 5 } } } })
  const r = armarReporte({ cliente: { nombre: 'G', locales: ['P', 'Q'] }, mes: '2026-02', porLocal: { P: l, Q: q }, hoy: HOY })
  assert.equal(r.consolidado.acumulado.venta, 400)
  assert.equal(r.consolidado.acumulado.cubiertos, 40)
  assert.equal(r.consolidado.acumulado.anterior, null) // Q no tiene 2025: no se inventa
  assert.equal(r.consolidado.historico[1].varPesos, 0)
})

test('acumulado de un local que empezó a mitad de año: suma desde su primera venta (Café Rivas, 31/12)', () => {
  const armar = (meses, local = 'P') => armarLocal({ local, mes: '2026-04', cierres: [], valores: [], auto: { canales: {}, meses } })
  const nuevo = armar({ '2026-03': { venta: 100, cubiertos: 10, ordenes: 5 }, '2026-04': { venta: 200, cubiertos: 20, ordenes: 5 } })
  assert.equal(nuevo.desde, '2026-03')
  assert.deepEqual([nuevo.acumulado.venta, nuevo.acumulado.cubiertos, nuevo.acumulado.ordenes], [300, 30, 10])
  assert.deepEqual([nuevo.acumulado.promCubierto, nuevo.acumulado.promOrden, nuevo.acumulado.anterior], [10, 30, null])
  assert.equal(nuevo.historico.length, 4) // la tabla sigue mostrando enero a abril
  // Un mes sin venta después de empezar sí falta: no se inventa el total.
  assert.equal(armar({ '2026-02': { venta: 100 }, '2026-04': { venta: 200 } }).acumulado.venta, null)
  // Con ventas del año anterior el local ya existía: los meses vacíos faltan.
  const viejo = armar({ '2025-12': { venta: 50 }, '2026-03': { venta: 100 }, '2026-04': { venta: 200 } })
  assert.deepEqual([viejo.desde, viejo.acumulado.venta], ['2026-01', null])
  assert.equal(armar({}).acumulado.venta, null)
  // El total del grupo es de enero al mes: con un local nuevo sigue faltando.
  const q = armar({ '2026-01': { venta: 1 }, '2026-02': { venta: 1 }, '2026-03': { venta: 1 }, '2026-04': { venta: 1 } }, 'Q')
  const r = armarReporte({ cliente: { nombre: 'G', locales: ['Q', 'P'] }, mes: '2026-04', porLocal: { Q: q, P: nuevo }, hoy: HOY })
  assert.equal(r.consolidado.acumulado.venta, null)
})

test("canales: hoja propia con cualquier canal además de Local, apps incluidas (Togni's Café y Pizza, 27/11)", () => {
  const conApps = armarLocal({ local: 'X', mes: '2026-09', valores: [], cierres: [], auto: { meses: { '2026-09': { venta: 1000 } },
    canales: { '2026-09': canalesAuto({ detalles: [{ metodo: 'Rappi', monto: 100 }], cajasOrigen: [], reglas: [] }) } } })
  const r1 = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-09', porLocal: { X: conApps }, hoy: HOY })
  assert.ok(r1.paginas.some((p) => p.tipo === 'canales'))
  assert.ok(r1.paginas.some((p) => p.tipo === 'delivery'))
  assert.ok(r1.paginas.some((p) => p.tipo === 'deliveryHist'))
  const soloLocal = armarLocal({ local: 'X', mes: '2026-09', valores: [], cierres: [], auto: { meses: { '2026-09': { venta: 1000 } }, canales: {} } })
  const r0 = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-09', porLocal: { X: soloLocal }, hoy: HOY })
  // Un local 100% salón también tiene sus hojas (pedido del usuario, 27/11): dicen que no hubo apps.
  assert.ok(['canales', 'delivery', 'deliveryHist'].every((t) => r0.paginas.some((p) => p.tipo === t)))
  const conBigBox = armarLocal({ local: 'X', mes: '2026-09', cierres: [], auto: { meses: { '2026-09': { venta: 1000 } }, canales: {} },
    valores: [{ local: 'X', mes: '2026-09', dato: 'canal:Big Box', valor: 50 }] })
  const r2 = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-09', porLocal: { X: conBigBox }, hoy: HOY })
  assert.ok(r2.paginas.some((p) => p.tipo === 'canales'))
})
test('cubiertos, órdenes y tickets libres: lo cargado a mano le gana al mes cerrado; la venta no', () => {
  const cierres = [{ mes: '2026-08', origen: 'deck', snapshot: { locales: { X: { venta: 500, cubiertos: 40, tickets: { Rappi: 3 }, canales: { Rappi: 100 }, delivery: ['Rappi'] } } } }]
  const valores = [
    { local: 'X', mes: '2026-08', dato: 'cubiertos', valor: 45, actualizado_por: 'yo' },
    { local: 'X', mes: '2026-08', dato: 'tickets:Rappi', valor: 7 },
    { local: 'X', mes: '2026-08', dato: 'venta', valor: 999 },
  ]
  const l = armarLocal({ local: 'X', mes: '2026-08', auto: { meses: {}, canales: {} }, valores, cierres })
  assert.deepEqual([l.cubiertos.valor, l.cubiertos.fuente, l.cubiertos.original], [45, 'mano', 40])
  assert.equal(l.venta.valor, 500)
  assert.equal(l.venta.fuente, 'cerrado')
  const ago = l.delivery.find((d) => d.mes === '2026-08')
  assert.deepEqual([ago.apps.Rappi.tickets, ago.apps.Rappi.ticketsDato.fuente], [7, 'mano'])
})

test('histórico: cubiertos y órdenes del mismo mes del año anterior', () => {
  const cierres = [{ mes: '2025-09', origen: 'deck', snapshot: { locales: { X: { venta: 100, cubiertos: 40, ordenes: 20 } } } }]
  const l = armarLocal({ local: 'X', mes: '2026-09', valores: [], cierres, auto: { canales: {}, meses: { '2026-09': { venta: 150, cubiertos: 50, ordenes: 18 } } } })
  const sep = l.historico.find((h) => h.mes === '2026-09')
  assert.deepEqual([sep.cubiertosAnt, sep.ordenesAnt], [40, 20])
  assert.equal(l.historico.find((h) => h.mes === '2026-01').cubiertosAnt, null)
})

test('cubiertos: suma de las cajas que informan; el promedio va con la venta del canal Local (878 sep-26)', () => {
  const auto = { canales: {}, meses: { '2026-09': {
    venta: 77298668, cubiertos: 1520, ordenes: 868, cajas: 32, sinCubiertos: 6, sinOrdenes: 6,
    ventaConCubiertos: 46018668, ventaConOrdenes: 46018668 } } }
  const l = armarLocal({ local: 'X', mes: '2026-09', auto, valores: [], cierres: [] })
  assert.deepEqual([l.cubiertos.valor, l.cubiertos.fuente, l.cubiertos.sinInformar], [1520, 'auto', 6])
  // Sin otros canales, Local es la venta entera.
  assert.equal(Math.round(l.promCubierto), Math.round(77298668 / 1520))
  assert.equal(Math.round(l.promOrden), Math.round(46018668 / 868))
  // Mes cerrado sin cubiertos en la foto: los toma de lo automático.
  const cierres = [{ mes: '2026-09', origen: 'reporte', snapshot: { locales: { X: { venta: 77298668, cubiertos: null } } } }]
  const c = armarLocal({ local: 'X', mes: '2026-09', auto, valores: [], cierres })
  assert.deepEqual([c.venta.fuente, c.cubiertos.valor, c.cubiertos.fuente], ['cerrado', 1520, 'auto'])
  // La foto de un cierre nuevo guarda la venta de los promedios.
  const r = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-09', porLocal: { X: l }, hoy: HOY })
  assert.equal(snapshotDe(r).locales.X.ventaConCubiertos, 46018668)
})
test('cubiertos: si informó menos de la mitad de las cajas queda falta', () => {
  const auto = { canales: {}, meses: { '2026-09': { venta: 1000, cubiertos: 3, cajas: 66, sinCubiertos: 59 } } }
  const l = armarLocal({ local: 'X', mes: '2026-09', auto, valores: [], cierres: [] })
  assert.equal(l.cubiertos.fuente, 'falta')
})
test('tickets de cada app desde la cantidad de cobros; las líneas sin cantidad, si son minoría, quedan afuera', () => {
  const t = ticketsAuto({ cantidades: [
    { metodo: 'PedidosYa', cantidad: 12, filas: 7, conCantidad: 7, montoConCantidad: 600 },
    { metodo: 'PEDIDO YA', cantidad: 2, filas: 3, conCantidad: 2, montoConCantidad: 100 },
    { metodo: 'Rappi', cantidad: 1, filas: 1, conCantidad: 1, montoConCantidad: 50 },
    { metodo: 'RAPPI', cantidad: 0, filas: 2, conCantidad: 0, montoConCantidad: 0 },
    { metodo: 'MpDelivery', cantidad: 6, filas: 4, conCantidad: 4, montoConCantidad: 264 },
    { metodo: 'Credito', cantidad: 390, filas: 40, conCantidad: 40, montoConCantidad: 9 },
  ] })
  assert.deepEqual(t.tickets, { 'Pedidos Ya': 14, 'MP Delivery': 6 })
  assert.deepEqual(t.base, { 'Pedidos Ya': 700 }) // MP Delivery tiene todas: usa su venta entera
})

test('mes cerrado: el promedio por cubierto va con la venta Local; el de órdenes, con la venta de las cajas si coinciden', () => {
  const auto = { canales: {}, meses: { '2026-09': {
    venta: 77298668, cubiertos: 1520, ordenes: 868, cajas: 32, sinCubiertos: 6, sinOrdenes: 6,
    ventaConCubiertos: 46013668, ventaConOrdenes: 46013668 } } }
  const foto = (cub, ord) => [{ mes: '2026-09', origen: 'deck', snapshot: { locales: { X: { venta: 77298668, cubiertos: cub, ordenes: ord } } } }]
  const l = armarLocal({ local: 'X', mes: '2026-09', auto, valores: [], cierres: foto(1520, 886) })
  assert.equal(l.cubiertos.fuente, 'cerrado')
  assert.equal(Math.round(l.promCubierto), Math.round(77298668 / 1520))
  // Órdenes distintas a las automáticas: no se sabe qué cajas son, va con la venta entera.
  assert.equal(Math.round(l.promOrden), Math.round(77298668 / 886))
})

const dataMin = () => ({
  cliente: { locales: ['L1', 'SIN-DATOS'] }, mes: '2026-09', reglas: [], valores: [], cierres: [],
  auto: { L1: {
    meses: { '2026-09': { venta: 1000 } },
    detalles: { '2026-09': [{ metodo: 'Rappi', monto: 300 }] },
    cajasOrigen: {},
    cantidades: { '2026-09': [] },
  } },
})

test('autoDeLocal arma meses y canales; null si el local no tiene datos', () => {
  const a = autoDeLocal(dataMin(), 'L1')
  assert.equal(a.meses['2026-09'].venta, 1000)
  assert.ok(Array.isArray(a.canales['2026-09']))
  assert.equal(autoDeLocal(dataMin(), 'SIN-DATOS'), null)
})

test('armarPorLocal devuelve un LocalMes por local con datos', () => {
  const p = armarPorLocal(dataMin())
  assert.deepEqual(Object.keys(p), ['L1'])
  assert.equal(p.L1.venta.valor, 1000)
})

// ── porMes: la serie resuelta que usa el Informe mensual ─────────────────────

test('porMes: de enero del año anterior al mes, con venta, cubiertos y canales resueltos', () => {
  const auto = {
    meses: {
      '2025-12': { venta: 900 },
      '2026-09': { venta: 23850828, cubiertos: 3, cajas: 20, sinCubiertos: 19, ventaConCubiertos: 50000 },
    },
    canales: { '2025-12': [{ nombre: 'Rappi', valor: 100, delivery: true }], '2026-09': [] },
  }
  const l = armarLocal({ local: 'TOGNIS-CAFE', mes: '2026-09', auto, valores: [], cierres: [] })
  const meses = Object.keys(l.porMes)
  assert.equal(meses[0], '2025-01')
  assert.equal(meses.at(-1), '2026-09')
  assert.equal(meses.length, 21)
  // Togni's Café sep-26: 1 de 20 cajas informó cubiertos → falta (no 3), con la pista.
  const sep = l.porMes['2026-09']
  assert.equal(sep.cubiertos.valor, null)
  assert.equal(sep.cubiertos.fuente, 'falta')
  assert.deepEqual(sep.cubiertos.parcial, { valor: 3, cajas: 20, sin: 19 })
  assert.equal(sep.venta.valor, 23850828)
  // Igual que lo que muestra el Reporte de Ventas para su mes.
  assert.deepEqual(sep.cubiertos, l.cubiertos)
  assert.deepEqual(sep.canales, l.canales)
  // Diciembre del año anterior: venta y canales resueltos, Local calculado.
  const dic = l.porMes['2025-12']
  assert.equal(dic.venta.valor, 900)
  assert.deepEqual(dic.canales.map((c) => [c.nombre, c.valor]), [['Rappi', 100], ['Local', 800]])
  // Un mes sin nada: falta, no 0.
  assert.equal(l.porMes['2025-05'].venta.valor, null)
  assert.equal(l.porMes['2025-05'].cubiertos.valor, null)
})

test('porMes: cubiertos y venta cargados a mano (mano > auto) y mes cerrado (cerrado > auto)', () => {
  const auto = { meses: { '2026-09': { venta: 1000, cubiertos: 3, cajas: 20, sinCubiertos: 19 }, '2025-12': { venta: 900 } }, canales: {} }
  const valores = [
    { local: 'X', mes: '2026-09', dato: 'cubiertos', valor: 410, original: null, actualizado_por: 'ana@dcsmart.app' },
    { local: 'X', mes: '2025-12', dato: 'venta', valor: 950, original: 900 },
  ]
  const cierres = [{ mes: '2026-08', origen: 'reporte', snapshot: { locales: { X: { venta: 700, cubiertos: 70, canales: { Rappi: 100, Local: 600 } } } } }]
  const l = armarLocal({ local: 'X', mes: '2026-09', auto, valores, cierres })
  assert.deepEqual([l.porMes['2026-09'].cubiertos.valor, l.porMes['2026-09'].cubiertos.fuente], [410, 'mano'])
  assert.equal(l.porMes['2026-09'].cubiertos.por, 'ana@dcsmart.app')
  assert.deepEqual([l.porMes['2025-12'].venta.valor, l.porMes['2025-12'].venta.fuente], [950, 'mano'])
  const ago = l.porMes['2026-08']
  assert.deepEqual([ago.venta.valor, ago.venta.fuente, ago.cubiertos.valor, ago.cubiertos.fuente], [700, 'cerrado', 70, 'cerrado'])
  assert.deepEqual(ago.canales.map((c) => [c.nombre, c.valor, c.fuente]), [['Rappi', 100, 'cerrado'], ['Local', 600, 'cerrado']])
})

test('porMes no entra en la foto del cierre del Reporte de Ventas', () => {
  const l = armarLocal({ local: 'X', mes: '2026-09', auto: { meses: { '2026-09': { venta: 100, cubiertos: 10 } }, canales: {} }, valores: [], cierres: [] })
  const r = armarReporte({ cliente: { nombre: 'X', locales: ['X'] }, mes: '2026-09', porLocal: { X: l }, hoy: HOY })
  assert.deepEqual(Object.keys(snapshotDe(r).locales.X).sort(), ['canales', 'cubiertos', 'delivery', 'ordenes', 'tickets', 'venta'])
})

test('promedio por cubierto: venta Local (sin apps ni eventos) / cubiertos, también el del año anterior y el acumulado', () => {
  const auto = {
    meses: {
      '2025-02': { venta: 500, cubiertos: 10, cajas: 2, sinCubiertos: 0 },
      '2026-01': { venta: 1000, cubiertos: 20, cajas: 4, sinCubiertos: 0 },
      '2026-02': { venta: 1200, cubiertos: 30, cajas: 5, sinCubiertos: 1 },
    },
    canales: {
      '2025-02': [{ nombre: 'Rappi', valor: 100, delivery: true }],
      '2026-01': [{ nombre: 'Rappi', valor: 200, delivery: true }],
      '2026-02': [{ nombre: 'Rappi', valor: 150, delivery: true }, { nombre: 'Eventos', valor: 450, delivery: false }],
    },
  }
  const l = armarLocal({ local: 'X', mes: '2026-02', auto, valores: [], cierres: [] })
  assert.equal(l.promCubierto, (1200 - 150 - 450) / 30)
  const feb = l.historico.find((h) => h.mes === '2026-02')
  assert.equal(feb.local, 600)
  assert.equal(feb.promCubiertoAnt, 400 / 10)
  assert.equal(l.acumulado.promCubierto, (800 + 600) / 50)
})

test('canal Eventos: la venta de las cajas de turno Evento', () => {
  const c = canalesAuto({ detalles: [{ metodo: 'Rappi', monto: 100 }], turnos: [
    { turno: 'Noche', venta: 1000 }, { turno: 'Evento', venta: 300 }, { turno: ' evento ', venta: 50 }, { turno: null, venta: 70 },
  ] })
  assert.deepEqual(c, [{ nombre: 'Rappi', valor: 100, delivery: true }, { nombre: 'Eventos', valor: 350, delivery: false }])
})

test('turnos a mano del local (No Show, Cheaf…): cada uno es un canal; los demás turnos quedan en Local', () => {
  const c = canalesAuto({ turnosCanal: ['No Show', 'E-commerce'], turnos: [
    { turno: 'Noche', venta: 1000 }, { turno: 'No Show', venta: 30 }, { turno: 'NO SHOW', venta: 20 }, { turno: 'e-commerce', venta: 5 },
    { turno: 'Otros', venta: 7 }, { turno: 'Evento', venta: 300 },
  ] })
  assert.deepEqual(c, [
    { nombre: 'No Show', valor: 50, delivery: false }, { nombre: 'E-commerce', valor: 5, delivery: false }, { nombre: 'Eventos', valor: 300, delivery: false },
  ])
  // Con el nombre y la marca de delivery que tenía en los meses cerrados (decks de Perros).
  const p = canalesAuto({ turnosCanal: ['E-commerce', 'No Show'], previos: [{ nombre: 'Ecommerce', delivery: true }, { nombre: 'NoShow', delivery: false }],
    turnos: [{ turno: 'E-commerce', venta: 10 }, { turno: 'No Show', venta: 20 }] })
  assert.deepEqual(p, [{ nombre: 'Ecommerce', valor: 10, delivery: true }, { nombre: 'NoShow', valor: 20, delivery: false }])
  // Sin turnos a mano configurados, nada cambia.
  assert.deepEqual(canalesAuto({ turnos: [{ turno: 'No Show', venta: 30 }] }), [])
})

test('medios de pago: efectivo + cada medio, grafías juntas, y lo que no suma la venta en su fila', () => {
  const m = mediosDePago({
    detalles: [
      { metodo: 'MP POINT CREDITO', monto: 300 }, { metodo: 'MP Point Crédito', monto: 100 }, { metodo: 'Mp Point Credito', monto: 50 },
      { metodo: 'Online Rappi', monto: 150 }, { metodo: null, monto: 20 }, { metodo: 'Credito', monto: 0 },
    ],
    efectivo: 200, venta: 1000,
  })
  assert.deepEqual(m.filas.map((f) => [f.nombre, f.valor]), [
    ['MP POINT CREDITO', 450], ['Efectivo', 200], ['Online Rappi', 150], ['Sin nombre', 20], ['Sin detalle del medio de pago', 180],
  ])
  assert.equal(m.filas.find((f) => f.nombre === 'Online Rappi').app, true)
  assert.equal(m.total, 1000)
  assert.equal(m.filas[0].inc, 45)
  // Si los medios suman más que la venta, la diferencia resta.
  const d = mediosDePago({ detalles: [{ metodo: 'Debito', monto: 120 }], efectivo: 0, venta: 100 })
  assert.deepEqual(d.filas.at(-1), { nombre: 'Diferencia con la venta', valor: -20, resto: true, inc: -20 })
  assert.deepEqual(mediosDePago({}), { filas: [], total: null })
  // Diferencia oculta: el total y los % son sobre lo cobrado y las filas siguen sumando.
  const g = mediosDePago({ detalles: [{ metodo: 'Debito', monto: 90 }], efectivo: 30, venta: 100 })
  assert.equal(g.total, 100)
  assert.deepEqual(mediosSinDiferencia(g), { filas: [{ nombre: 'Debito', valor: 90, inc: 75 }, { nombre: 'Efectivo', valor: 30, inc: 25 }], total: 120 })
  assert.deepEqual(mediosSinDiferencia(undefined), { filas: [], total: null })
  // La opción viaja en la hoja de medios; sin guardar nada, la fila se muestra.
  const medios = (config) => hojasRv({ mes: '2026-12', config }).find((h) => h.clave === 'medios')
  assert.equal(medios([]).sinDiferencia, undefined)
  assert.equal(medios([{ clave: 'medios', visible: true, orden: 0, sinDiferencia: true }]).sinDiferencia, true)
})

test('turnos: grafías juntas, mayúsculas prolijas y "Sin turno" al final', () => {
  const t = turnosDe([
    { turno: 'Noche', venta: 500, cajas: 5 }, { turno: 'NOCHE', venta: 100, cajas: 1 }, { turno: null, venta: 900, cajas: 9 },
    { turno: 'MATINEE', venta: 200, cajas: 2 }, { turno: 'Evento', venta: 300, cajas: 1 },
  ])
  assert.deepEqual(t.filas.map((f) => [f.turno, f.venta, f.cajas]), [
    ['Noche', 600, 6], ['Evento', 300, 1], ['Matinee', 200, 2], ['Sin turno', 900, 9],
  ])
  assert.equal(t.total, 2000)
  assert.equal(t.filas[0].inc, 30)
})

test('hojas: se apagan y se ordenan por cliente; las de cada local salen juntas por local', () => {
  const loc = (local) => ({
    local, venta: { valor: 100 }, cubiertos: { valor: null }, ordenes: { valor: null },
    canales: [{ nombre: 'Local', valor: 100, delivery: false }],
    historico: [{ venta: { valor: 100 } }], delivery: [],
    medios: { filas: [{ nombre: 'Efectivo', valor: 100 }] }, turnos: { filas: [] },
  })
  const locales = [loc('A'), loc('B')]
  const consolidado = {}
  const ids = (config) => paginasRv({ locales, consolidado, mes: '2026-10', config }).map((p) => p.id)
  assert.deepEqual(ids([]), ['portada', 'sintesis', 'consolidado', 'consolidadoHist',
    'mes:A', 'canales:A', 'comparativo:A', 'historico:A', 'delivery:A', 'deliveryHist:A', 'medios:A', 'turnos:A', 'modalidades:A',
    'mes:B', 'canales:B', 'comparativo:B', 'historico:B', 'delivery:B', 'deliveryHist:B', 'medios:B', 'turnos:B', 'modalidades:B', 'acumulado', 'contraportada'])
  // Apagar el histórico del grupo y llevar Medios de pago antes de los indicadores.
  const orden = hojasRv({ locales, mes: '2026-10' }).map((h) => h.clave).filter((c) => c !== 'medios')
  orden.splice(orden.indexOf('mes'), 0, 'medios')
  const config = orden.map((clave, i) => ({ clave, visible: clave !== 'consolidadoHist', orden: i }))
  assert.deepEqual(ids(config).slice(0, 6), ['portada', 'sintesis', 'consolidado', 'medios:A', 'mes:A', 'canales:A'])
  // Las hojas por local aplican siempre, aunque no tengan datos; el consolidado con un local no.
  const h = hojasRv({ locales: [loc('A')], mes: '2026-01' })
  assert.equal(h.find((x) => x.clave === 'turnos').aplica, true)
  assert.equal(h.find((x) => x.clave === 'consolidado').motivo, 'Solo para clientes con más de un local.')
  assert.equal(h.find((x) => x.clave === 'acumulado').aplica, false)
})

test('ROMA nov-26: las ventas cargadas en gestión suman a la venta como canales (30/11)', () => {
  const data = {
    mes: '2026-11', cliente: { locales: ['ROMA'] }, reglas: [], cierres: [], valores: [],
    auto: {
      ROMA: {
        meses: { '2026-11': { venta: 1000, efectivo: 300, cubiertos: 50, ordenes: 40, cajas: 2, sinCubiertos: 0, sinOrdenes: 0, ventaConCubiertos: 1000, ventaConOrdenes: 1000 } },
        detalles: { '2026-11': [{ metodo: 'Rappi', monto: 200 }, { metodo: 'Tarjeta', monto: 500 }] },
        cajasOrigen: {}, turnos: { '2026-11': [{ turno: 'Noche', venta: 600, cajas: 1 }, { turno: 'Evento', venta: 400, cajas: 1 }] }, turnosCanal: [],
        gestion: { '2026-11': [
          { rubro: 'Eventos', categoria: 'Evento', metodo: 'Transferencia', monto: 300 }, // carga vieja
          { rubro: 'Ventas', categoria: 'Eventos', metodo: 'Efectivo', monto: 100 }, // la nueva
          { rubro: 'Ventas', categoria: 'Producto', metodo: 'Transferencia', monto: 50 },
          { rubro: 'Ventas', categoria: 'Ventas', metodo: '', monto: 20 },
        ] },
      },
    },
  }
  const l = armarPorLocal(data).ROMA
  assert.equal(l.venta.valor, 1470)
  const canal = (n) => l.canales.find((c) => c.nombre === n)?.valor
  assert.equal(canal('Eventos'), 800) // caja Evento 400 + gestión 300 + 100
  assert.equal(canal('Producto'), 50)
  assert.equal(canal('Otras ventas'), 20)
  assert.equal(canal('Rappi'), 200)
  assert.equal(canal('Local'), 400) // las cajas sin apps ni eventos: no cambia
  assert.equal(l.promCubierto, 8) // 400 / 50: sigue siendo del salón
  assert.equal(l.promOrden, 25) // 1000 / 40: la venta de las cajas, no la de gestión
  // medios de pago: el efectivo de gestión suma al de las cajas, el resto por su medio
  const medio = (n) => l.medios.filas.find((f) => f.nombre === n)?.valor
  assert.equal(medio('Efectivo'), 400)
  assert.equal(medio('Transferencia'), 350)
  assert.equal(medio('Sin medio de pago'), 20)
  assert.equal(l.medios.total, 1470)
  // turnos: una fila por categoría de gestión, con el nombre de su canal (01/12)
  const turno = (n) => l.turnos.filas.find((f) => f.turno === n)?.venta
  assert.equal(turno('Eventos'), 400) // los 300 viejos + los 100 nuevos
  assert.equal(turno('Evento'), 400) // las cajas de turno Evento, aparte
  assert.equal(turno('Producto'), 50)
  assert.equal(turno('Otras ventas'), 20)
  assert.equal(turno('Cargado en gestión'), undefined)
  assert.equal(l.turnos.total, 1470)
})

test('un local con ventas solo en gestión (sin cajas) tiene venta', () => {
  const data = {
    mes: '2026-11', cliente: { locales: ['MAYORISTA'] }, reglas: [], cierres: [], valores: [],
    auto: { MAYORISTA: { meses: {}, detalles: {}, cajasOrigen: {}, turnos: {}, turnosCanal: [],
      gestion: { '2026-11': [{ rubro: 'Ventas', categoria: 'Producto', metodo: 'Transferencia', monto: 30 }] } } },
  }
  const l = armarPorLocal(data).MAYORISTA
  assert.equal(l.venta.valor, 30)
  assert.equal(l.canales.find((c) => c.nombre === 'Producto').valor, 30)
  assert.equal(l.canales.find((c) => c.nombre === 'Local').valor, 0)
})

test('modalidades: del informativo de las cajas, sin los ceros y con las grafías juntas (01/12)', () => {
  const r = modalidadesDe([
    { nombre: 'Salón', monto: 700, cajas: 10 }, { nombre: 'SALON', monto: 100, cajas: 2 },
    { nombre: 'Mostrador', monto: 200, cajas: 10 }, { nombre: 'Online', monto: 0, cajas: 12 },
    { nombre: 'Delivery', monto: null, cajas: 3 },
  ])
  assert.deepEqual(r.filas.map((f) => [f.nombre, f.venta, f.cajas]), [['Salón', 800, 12], ['Mostrador', 200, 10]])
  assert.equal(r.total, 1000)
  assert.equal(r.filas[0].inc, 80)
  assert.deepEqual(modalidadesDe([]), { filas: [], total: null })
})

test('modalidades: llegan de la API a la hoja del local (01/12)', () => {
  const data = {
    mes: '2026-11', cliente: { locales: ['ROA'] }, reglas: [], cierres: [], valores: [],
    auto: { ROA: { meses: { '2026-11': { venta: 100, cajas: 2 } }, detalles: {}, cajasOrigen: {}, turnos: {}, turnosCanal: [],
      modalidades: { '2026-11': [{ nombre: 'Salón', monto: 90, cajas: 2 }, { nombre: 'Mostrador', monto: 10, cajas: 1 }, { nombre: 'Online', monto: 0, cajas: 2 }] } } },
  }
  const l = armarPorLocal(data).ROA
  assert.deepEqual(l.modalidades.filas.map((f) => [f.nombre, f.venta, f.inc]), [['Salón', 90, 90], ['Mostrador', 10, 10]])
})

test('canalesAuto: Morfy es app (delivery) y sale de Local; una regla la sigue mandando', () => {
  const c = canalesAuto({ detalles: [{ metodo: 'Morfy', monto: 115250 }, { metodo: 'MORFY', monto: 50 }, { metodo: 'Efectivo', monto: 999 }], cajasOrigen: [], reglas: [] })
  assert.deepEqual(c, [{ nombre: 'Morfy', valor: 115300, delivery: true }])
  assert.deepEqual(canalDeMetodo('morfy'), { nombre: 'Morfy', delivery: true })
  const r = canalesAuto({ detalles: [{ metodo: 'Morfy', monto: 10 }], reglas: [{ match: 'metodo', valor: 'Morfy', canal: 'Descuentos', delivery: false }] })
  assert.deepEqual(r, [{ nombre: 'Descuentos', valor: 10, delivery: false }])
})
