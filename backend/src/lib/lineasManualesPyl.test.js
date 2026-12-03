import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lineasManualesAGastos, leerLineasManuales, RUBRO_MANUAL } from './lineasManualesPyl.js'

test('lineasManualesAGastos: una fila por concepto en su clasificación, con factura = fiscal', () => {
  const r = lineasManualesAGastos([
    { clasificacion_pyl: 'Gastos Operativos', concepto: 'Alquiler', fiscal: 1000, efectivo: 500, n: 2 },
    { clasificacion_pyl: 'Labor', concepto: 'Extras', fiscal: 0, efectivo: 300, n: 1 },
  ])
  assert.equal(r.sinClasificar, 0)
  assert.deepEqual(r.gastos[0], {
    clasificacion: 'Gastos Operativos', rubro: RUBRO_MANUAL, categoria: 'Alquiler',
    total: 1500, fiscal: 1000, efectivo: 500, provisorio: 0, manual: 1500,
  })
  assert.equal(r.gastos[1].total, 300)
  assert.equal(r.gastos[1].efectivo, 300)
})

test('lineasManualesAGastos: sin clasificación no suma, se cuenta', () => {
  const r = lineasManualesAGastos([
    { clasificacion_pyl: null, concepto: 'Vieja', fiscal: 10, efectivo: 0, n: 3 },
    { clasificacion_pyl: 'CMV', concepto: 'Cero', fiscal: 0, efectivo: 0, n: 1 },
  ])
  assert.deepEqual(r, { gastos: [], sinClasificar: 3 })
})

test('lineasManualesAGastos: montos negativos (ajustes) se respetan', () => {
  const r = lineasManualesAGastos([{ clasificacion_pyl: 'Impuestos', concepto: 'Devolución', fiscal: -200, efectivo: 0, n: 1 }])
  assert.equal(r.gastos[0].total, -200)
})

test('leerLineasManuales: con local no filtra por grupo; si la base falla sale vacío', async () => {
  let params
  const db = { query: async (_q, p) => { params = p; return { rows: [] } } }
  await leerLineasManuales(db, { mes: '2026-11', local: 'EVELIA', grupo: 'GRUPO PERROS' })
  assert.deepEqual(params, ['2026-11', 'EVELIA', null])
  await leerLineasManuales(db, { mes: '2026-11', grupo: 'GRUPO PERROS' })
  assert.deepEqual(params, ['2026-11', null, 'GRUPO PERROS'])
  const roto = { query: async () => { throw new Error('x') } }
  assert.deepEqual(await leerLineasManuales(roto, { mes: '2026-11' }), { gastos: [], sinClasificar: 0, error: true })
})
