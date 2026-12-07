import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  construirInforme, armarResumen, sumarValores, seccionPorDefecto, columnaDeTipo, subCmv,
  claveLinea, mesCorto, nombreMes, fmtPct, EXCLUIDO,
} from './informe.js'

const auto = (gastos, ventas = { total: 70479234, efectivo: 27406497, comensales: 2066, dias: 26 }, extra = {}) =>
  ({ ventas, gastos, ...extra })

test('ventas: la columna 2 es el efectivo de las cajas (Loreto 08-26)', () => {
  const inf = construirInforme({ auto: auto([]) })
  assert.deepEqual(inf.totales.ventas, { total: 70479234, col1: 43072737, col2: 27406497 })
})

test('secciones por defecto: lo que salió de comparar Loreto contra la planilla', () => {
  assert.equal(seccionPorDefecto('CMV Alimentos', 'Carnes'), 'cmv')
  assert.equal(seccionPorDefecto('Fijos/Variables', 'Edenor'), 'alquiler')
  assert.equal(seccionPorDefecto('Sueldos', 'Liquidacion final'), 'desvinculaciones')
  assert.equal(seccionPorDefecto('Sueldos', 'Sueldos'), 'sueldos')
  assert.equal(seccionPorDefecto('Socios', 'Sueldos'), 'sueldos')
  assert.equal(seccionPorDefecto('Socios', 'Socios'), 'dividendos')
  assert.equal(seccionPorDefecto('Plan de Pagos', 'Intereses'), 'pasivo')
  assert.equal(seccionPorDefecto('Caja Mayor', 'Retiro $ (Pesos)'), EXCLUIDO)
  assert.equal(seccionPorDefecto('Algo Nuevo', 'X'), 'otros')
})

test('columnas por tipo de comprobante: CM (Caja Mayor) es efectivo', () => {
  assert.equal(columnaDeTipo('A'), 1)
  assert.equal(columnaDeTipo('DC (1)'), 1)
  assert.equal(columnaDeTipo('B'), 2)
  assert.equal(columnaDeTipo('CM'), 2)
  assert.equal(columnaDeTipo('FF'), null)
})

test('CMV: la misma categoría en rubros de distinto tipo son dos renglones, como gestión (LORETO nov-26)', () => {
  const inf = construirInforme({ auto: auto([
    { rubro: 'CMV Alimentos', categoria: 'Cafeteria', tipo: 'A', total: 663685 },
    { rubro: 'CMV Bebidas', categoria: 'Cafeteria', tipo: 'A', total: 339042 },
    { rubro: 'CMV Bebidas', categoria: 'Vermu', tipo: 'A', total: 168000 },
  ]), datos: { ajustes: { 'cmv|vermu': { col1: 100 }, 'cmv|cafeteria|bebidas': { col1: 300000 } } } })
  const cmv = inf.secciones.find((s) => s.key === 'cmv')
  const por = Object.fromEntries(cmv.lineas.map((l) => [l.clave, l]))
  assert.deepEqual(Object.keys(por).sort(), ['cmv|cafeteria', 'cmv|cafeteria|bebidas', 'cmv|vermu'])
  assert.equal(por['cmv|cafeteria'].sub, 'alimentos')
  assert.equal(por['cmv|cafeteria'].total, 663685)
  assert.equal(por['cmv|cafeteria|bebidas'].sub, 'bebidas')
  // Las correcciones siguen con su clave: la de siempre si no choca, la nueva si choca.
  assert.equal(por['cmv|vermu'].total, 100)
  assert.equal(por['cmv|cafeteria|bebidas'].total, 300000)
  assert.equal(inf.valores.cmv.alimentos, 663685)
  assert.equal(inf.valores.cmv.bebidas, 300100)
})

test('fuera del CMV, la misma categoría en dos rubros sigue siendo un solo renglón', () => {
  const inf = construirInforme({ auto: auto([
    { rubro: 'Gastos', categoria: 'Limpieza', tipo: 'A', total: 1000 },
    { rubro: 'Mantenimiento', categoria: 'Limpieza', tipo: 'A', total: 500 },
  ]) })
  const lineas = inf.secciones.flatMap((s) => s.lineas).filter((l) => l.concepto === 'Limpieza')
  assert.equal(lineas.length, 1)
  assert.equal(lineas[0].total, 1500)
})

test('una regla del grupo cambia sección y nombre', () => {
  const inf = construirInforme({
    auto: auto([{ rubro: 'CMV Bebidas', categoria: 'Cafeteria', tipo: 'A', total: 742492 }]),
    reglas: [{ rubro: 'CMV Bebidas', categoria: 'Cafeteria', seccion: 'cmv', concepto: 'Hielo' }],
  })
  const l = inf.secciones.find((s) => s.key === 'cmv').lineas[0]
  assert.equal(l.concepto, 'Hielo')
  assert.equal(l.total, 742492)
})

test('un ajuste pisa la columna de gestión y el total se recalcula', () => {
  const clave = claveLinea('alquiler', 'Edenor')
  const inf = construirInforme({
    auto: auto([{ rubro: 'Fijos/Variables', categoria: 'Edenor', tipo: 'B', total: 828389 }]),
    datos: { ajustes: { [clave]: { col1: 746899, col2: 0 } } },
  })
  const l = inf.secciones.find((s) => s.key === 'alquiler').lineas[0]
  assert.equal(l.total, 746899)
  assert.equal(l.editado, true)
})

test('una línea oculta no suma, pero sigue en la lista', () => {
  const clave = claveLinea('alquiler', 'Edenor')
  const inf = construirInforme({
    auto: auto([{ rubro: 'Fijos/Variables', categoria: 'Edenor', tipo: 'B', total: 100 }]),
    datos: { ajustes: { [clave]: { oculto: true } } },
  })
  const s = inf.secciones.find((x) => x.key === 'alquiler')
  assert.equal(s.lineas.length, 1)
  assert.equal(s.total, 0)
})

test('líneas manuales: impositivos y la apertura del efectivo', () => {
  const inf = construirInforme({
    auto: auto([]),
    datos: { manuales: [
      { id: 'a', seccion: 'impositivos', concepto: 'IVA 08-26', col1: 3454896 },
      { id: 'b', seccion: 'sueldos', concepto: 'Sueldos Extras', col2: 5633900 },
    ] },
  })
  assert.equal(inf.secciones.find((s) => s.key === 'impositivos').total, 3454896)
  assert.equal(inf.secciones.find((s) => s.key === 'sueldos').col2, 5633900)
  assert.equal(inf.valores.egresos.labor, 5633900)
})

test('Caja Mayor queda afuera del P&L y se lista como excluida', () => {
  const inf = construirInforme({ auto: auto([{ rubro: 'Caja Mayor', categoria: 'Retiro $ (Pesos)', tipo: 'CM', total: 7900000 }]) })
  assert.equal(inf.totales.egresos.total, 0)
  assert.equal(inf.excluidos.length, 1)
})

test('resumen: con los valores de la planilla de Loreto da sus mismos números', () => {
  const val = {
    ventasLocal: 70479234, ventasEvento: 0, dias: 26, pax: 2066,
    cmv: { alimentos: 16331644, bebidas: 1971980, movstock: 0 },
    egresos: { fijos: 2167201, publicidad: 0, representacion: 0, descartables: 1135521, instalaciones: 1388508, financieros: 1468258, labor: 15865837, desvinculaciones: 1078667, honorarios: 1996500, eventos: 0, impositivos: 6595943, otros: 0 },
    pasivo: 110024, dividendos: 2209050,
  }
  const r = armarResumen(val)
  assert.equal(r.resultadoBruto.monto, 52175610)
  assert.equal(r.egresos.at(-1).monto, 31696435)
  assert.equal(r.economico.find((f) => f.clave === 'egresos').monto, 50000059)
  assert.equal(r.economico.find((f) => f.clave === 'eerr').monto, 20479175)
  assert.equal(r.final.find((f) => f.clave === 'rf').monto, 18160101)
  assert.equal(Math.round(r.indicadores.promDias), 2710740)
  assert.equal(Math.round(r.indicadores.promPax), 34114)
  assert.equal(fmtPct(r.indicadores.cmvPct), '25,97%')
  assert.equal(fmtPct(r.indicadores.laborPct), '22,51%')
  assert.equal(fmtPct(r.indicadores.eerrPct), '29,06%')
})

test('acumulado: suma meses y recalcula promedios', () => {
  const mes = { ventasLocal: 100, ventasEvento: 0, dias: 10, pax: 5, cmv: { alimentos: 30 }, egresos: { labor: 20 }, pasivo: 0, dividendos: 0 }
  const acc = sumarValores([mes, mes])
  assert.equal(acc.ventasLocal, 200)
  assert.equal(acc.dias, 20)
  assert.equal(armarResumen(acc).indicadores.promDias, 10)
})

test('avisos: sin sección, tipos sin columna y gastos de caja sin detalle', () => {
  const inf = construirInforme({ auto: auto(
    [{ rubro: 'Algo Nuevo', categoria: 'X', tipo: 'FF', total: 500 }],
    undefined, { cajaGastos: 7591000 }) })
  const tipos = inf.avisos.map((a) => a.tipo).sort()
  assert.deepEqual(tipos, ['caja', 'otros', 'tipo'])
})

test('CMV se abre en alimentos, bebidas y mov. de stock para el resumen', () => {
  assert.equal(subCmv('CMV Alimentos'), 'alimentos')
  assert.equal(subCmv('CMV Bebidas'), 'bebidas')
  assert.equal(subCmv('CMV MovStock B2B'), 'movstock')
})

test('formatos de mes', () => {
  assert.equal(mesCorto('2026-08'), '08-26')
  assert.equal(nombreMes('2026-08'), 'agosto')
})

test('ventas por canal: una línea automática por canal, corregible por su clave', () => {
  const inf = construirInforme({
    auto: { ventas: { lineas: [
      { canal: 'Local', total: 1000, col1: 900, col2: 100 },
      { canal: 'Rappi', total: 200, col1: 200, col2: 0 },
      { canal: 'Eventos', total: 50, col1: 50, col2: 0 },
    ], dias: 20, comensales: 40 }, gastos: [] },
    datos: { ajustes: { [claveLinea('ventas', 'Rappi')]: { col1: 250 } } },
  })
  const v = inf.secciones.find((s) => s.key === 'ventas')
  assert.deepEqual(v.lineas.map((l) => [l.concepto, l.origen, l.total]), [['Eventos', 'auto', 50], ['Local', 'auto', 1000], ['Rappi', 'auto', 250]])
  assert.deepEqual(inf.totales.ventas, { total: 1300, col1: 1200, col2: 100 })
  assert.equal(inf.valores.ventasEvento, 50)
  assert.equal(inf.valores.ventasLocal, 1250)
  assert.equal(inf.valores.pax, 40)
})
