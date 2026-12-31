import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  esSuperAdmin, consultas, variacionesIpc, mesAnterior, armarTablero, mesPorDefecto,
} from './tableroEjecutivo.js'

const cerca = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

test('solo entra un super_admin activo', () => {
  assert.equal(esSuperAdmin({ activo: true, roles: ['super_admin'] }), true)
  assert.equal(esSuperAdmin({ activo: true, roles: ['cajero', 'super_admin'] }), true)
  assert.equal(esSuperAdmin({ activo: false, roles: ['super_admin'] }), false)
  // dcsmart entra al resto de Analytics, pero no acá
  assert.equal(esSuperAdmin({ activo: true, roles: ['dcsmart'] }), false)
  assert.equal(esSuperAdmin({ activo: true, roles: ['admin'] }), false)
  assert.equal(esSuperAdmin(undefined), false)
  assert.equal(esSuperAdmin({ activo: true }), false)
})

test('las consultas no aceptan nombres raros de dataset ni de conexión', () => {
  const ok = { proyecto: 'dc-smart-mvp', cdc: 'dcsmart_analytics_cdc', conexion: 'dc-smart-mvp.us-central1.dcsmart_readonly' }
  assert.doesNotThrow(() => consultas(ok))
  assert.throws(() => consultas({ ...ok, cdc: 'x`; DROP TABLE y; --' }))
  assert.throws(() => consultas({ ...ok, proyecto: 'a.b' }))
  assert.throws(() => consultas({ ...ok, conexion: "x'); SELECT 1; --" }))
})

test('las consultas solo leen y filtran por Gastronomía con un parámetro', () => {
  const q = consultas({ proyecto: 'p', cdc: 'd', conexion: 'p.us-central1.c' })
  for (const [nombre, sql] of Object.entries(q)) {
    // lo único que se crea son funciones TEMP de la propia consulta
    assert.doesNotMatch(sql.replace(/CREATE TEMP FUNCTION/g, ''), /\b(CREATE|INSERT|UPDATE|DELETE|MERGE|DROP)\b/i, nombre)
    assert.match(sql, /pl\.tipo_local = @tipo/, nombre)
    assert.match(sql, /`p\.d\.public_locales`/, nombre)
  }
  assert.match(q.avion, /EXTERNAL_QUERY\('p\.us-central1\.c'/)
  assert.doesNotMatch(q.mensual, /EXTERNAL_QUERY/)
})

test('la inflación mensual sale de los índices de INDEC', () => {
  const v = variacionesIpc([
    ['2026-09-01', 100, 200, 50],
    ['2026-10-01', 102, 203, 50.5],
    ['2026-11-01', null, 206, 51],
  ])
  assert.equal(v['2026-09'], undefined) // sin el mes anterior no hay variación
  cerca(v['2026-10'].general, 0.02)
  cerca(v['2026-10'].a01, 0.015)
  cerca(v['2026-10'].a02, 0.01)
  assert.equal(v['2026-11'].general, null)
})

test('mes anterior cruza el año', () => {
  assert.equal(mesAnterior('2026-01'), '2025-12')
  assert.equal(mesAnterior('2026-11'), '2026-10')
})

const mensual = [
  { mes: '2026-09', a_cajas: 900, a_ops_ventas: 100, b_total: 800, d_saldo: 300, d_dias: 20, cmv_alimentos: 200, cmv_bebidas: 100, ventas_x: 1000 },
  { mes: '2026-10', a_cajas: 1100, a_ops_ventas: 100, b_total: 900, d_saldo: 350, d_dias: 25, cmv_alimentos: 300, cmv_bebidas: 100, ventas_x: 1200 },
  { mes: '2026-11', a_cajas: 50, a_ops_ventas: 0, b_total: 10, d_saldo: 360, cmv_alimentos: 0, cmv_bebidas: 0, ventas_x: 50 },
]
const ipc = { '2026-10': { general: 0.02, a01: 0.03, a02: 0.01 } }

test('A, B, resultado y variaciones contra el mes anterior', () => {
  const { meses } = armarTablero({ mensual, ipc, mesActual: '2026-11' })
  const [sep, oct, nov] = meses
  assert.equal(sep.a, 1000)
  assert.equal(sep.a_var, null)
  assert.equal(oct.a, 1200)
  cerca(oct.a_var, 0.2)
  cerca(oct.b_var, 0.125)
  assert.equal(oct.resultado, 300)
  cerca(oct.margen, 0.25)
  // crecimiento real: 1,2 / 1,02 − 1
  cerca(oct.a_var_real, 1.2 / 1.02 - 1)
  assert.equal(nov.parcial, true)
  assert.equal(oct.parcial, false)
  assert.equal(mesPorDefecto(meses), '2026-10')
})

test('X, G y las dos lecturas de la variabilidad', () => {
  const { meses } = armarTablero({ mensual, ipc, mesActual: '2026-11' })
  const [sep, oct] = meses
  cerca(sep.x, 0.3)
  assert.equal(sep.g, null) // sin IPC del mes
  cerca(oct.x, 400 / 1200)
  // G: 01 y 02 ponderadas por el CMV de alimentos (300) y bebidas (100)
  cerca(oct.g, (0.03 * 300 + 0.01 * 100) / 400)
  cerca(oct.x_var_pp, 400 / 1200 - 0.3)
  cerca(oct.x_var_rel, (400 / 1200) / 0.3 - 1)
  cerca(oct.brecha, oct.x_var_rel - oct.g)
  cerca(oct.x_var_anual, (1 + oct.x_var_rel) ** 12 - 1)
  cerca(oct.g_anual, (1 + oct.g) ** 12 - 1)
})

test('avión: solo con lo que tiene archivo; sin archivo queda vacío', () => {
  const avion = [{ mes: '2026-10', a_cubierto: 1000, emitidos_arca: 930, cuits_con_archivo: 13 }]
  const { meses } = armarTablero({ mensual, avion, mesActual: '2026-11' })
  cerca(meses[1].avion, 0.07)
  assert.equal(meses[1].cuits_con_archivo, 13)
  assert.equal(meses[0].avion, null)
  // si la consulta del avión falló, llega null y no rompe nada
  const sinAvion = armarTablero({ mensual, avion: null, mesActual: '2026-11' })
  assert.equal(sinAvion.meses[1].avion, null)
})

test('el desglose por medio se agrupa y se ordena de mayor a menor', () => {
  const medios = [
    { mes: '2026-10', lado: 'A', medio: 'Aplicaciones', detalle: 'Rappi', monto: 30 },
    { mes: '2026-10', lado: 'A', medio: 'Aplicaciones', detalle: 'PedidosYa', monto: 50 },
    { mes: '2026-10', lado: 'A', medio: 'Efectivo', detalle: 'Efectivo del cajón', monto: 500 },
    { mes: '2026-10', lado: 'B', medio: 'Transferencia', detalle: 'Transferencia', monto: 700 },
  ]
  const t = armarTablero({ mensual, medios, mesActual: '2026-11' })
  const a = t.medios['2026-10'].A
  assert.deepEqual(a.map((m) => [m.medio, m.monto]), [['Efectivo', 500], ['Aplicaciones', 80]])
  assert.deepEqual(a[1].detalles.map((d) => d.detalle), ['PedidosYa', 'Rappi'])
  assert.equal(t.medios['2026-10'].B[0].monto, 700)
})

test('plataforma: uso por mes y tamaño actual', () => {
  const plataforma = [
    { mes: '2026-10', cajas: 100, cajas_integracion: 70, locales_operando: 40, grupos_operando: 25, ops: 1000, ops_ia: 500, personas_cliente: 50, personas_dc: 10, locales_activos: 53, grupos_activos: 30 },
  ]
  const t = armarTablero({ mensual, plataforma, mesActual: '2026-11' })
  assert.equal(t.meses[1].cajas, 100)
  assert.equal(t.meses[1].ops_ia, 500)
  assert.equal(t.meses[0].cajas, 0)
  assert.deepEqual(t.plataforma, { locales_activos: 53, grupos_activos: 30 })
})
