import { test } from 'node:test'
import assert from 'node:assert/strict'
import { armarPorLocalMes, leerProvisorias, sumarAGastos, totalProvisorio } from './provisorias.js'

test('sumarAGastos: suma a la línea que ya existe y marca lo provisorio', () => {
  const gastos = [{ clasificacion: 'Gastos Operativos', rubro: 'Fijos/Variables', categoria: 'Luz', total: 100, fiscal: 100, efectivo: 0 }]
  const prov = [{ clasificacion_pyl: 'Gastos Operativos', rubro: 'Fijos/Variables', categoria: 'Luz', total: 40 }]
  assert.deepEqual(sumarAGastos(gastos, prov), [{ ...gastos[0], total: 140, fiscal: 140, provisorio: 40 }])
})

test('sumarAGastos: una categoría sin facturas todavía aparece solo con lo provisorio', () => {
  const out = sumarAGastos([], [{ clasificacion_pyl: null, rubro: 'Fijos/Variables', categoria: 'Gas', total: 70 }])
  assert.deepEqual(out, [{ clasificacion: null, rubro: 'Fijos/Variables', categoria: 'Gas', total: 70, fiscal: 70, efectivo: 0, provisorio: 70 }])
  assert.equal(totalProvisorio([{ total: 70 }, { total: 30 }]), 100)
})

test('leerProvisorias: si la base no deja leerlas, el informe sale sin ellas', async () => {
  const db = { query: async () => { throw new Error('permission denied for schema m_gestion_provisorias') } }
  assert.deepEqual(await leerProvisorias(db, { desde: '2026-12-01', hasta: '2026-12-31' }), [])
})

test('leerProvisorias: con local no filtra por grupo', async () => {
  let args
  const db = { query: async (_sql, a) => { args = a; return { rows: [{ clasificacion_pyl: 'X', rubro: 'R', categoria: 'C', total: '12.6' }] } } }
  const r = await leerProvisorias(db, { desde: 'd', hasta: 'h', local: 'L', grupo: 'G' })
  assert.deepEqual(args, ['d', 'h', 'L', null])
  assert.deepEqual(r, [{ clasificacion_pyl: 'X', rubro: 'R', categoria: 'C', total: 13 }])
})

test('Informe Mensual: provisorias por local y mes, cuántas hay y las abiertas', () => {
  const rows = [
    { local: 'L1', mes: '2026-12', rubro: 'Fijos/Variables', categoria: 'Luz', tipo: 'A', estado: 'abierta', total: 100.4, n: 1 },
    { local: 'L1', mes: '2026-12', rubro: 'Fijos/Variables', categoria: 'Gas', tipo: 'B', estado: 'reemplazada', total: 50, n: 2 },
  ]
  assert.deepEqual(armarPorLocalMes(rows), {
    L1: { '2026-12': { generadas: 3, abiertas: [{ rubro: 'Fijos/Variables', categoria: 'Luz', tipo: 'A', total: 100 }] } },
  })
})
