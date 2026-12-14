// La ruta del tablero ejecutivo, con BigQuery, la base y el IPC falsos.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import ruta, { mesActualAr } from './tablero_ejecutivo.js'

const FILA_MES = { mes: '2026-10', a_cajas: 1100, a_ops_ventas: 100, b_total: 900, d_saldo: 350, d_dias: 25, cmv_alimentos: 300, cmv_bebidas: 100, ventas_x: 1200 }

async function armar ({ roles = { '1': { activo: true, roles: ['super_admin'] } }, avionFalla = null } = {}) {
  const app = Fastify()
  await app.register(jwt, { secret: 'secreto-de-prueba' })
  await app.register(rateLimit, { global: false })
  const consultas = []
  app.decorate('bqDatasetCdc', 'dcsmart_analytics_cdc')
  app.decorate('bq', {
    query: async ({ query, params }) => {
      consultas.push(query)
      assert.equal(params.tipo, 'Gastronomía')
      if (query.includes('EXTERNAL_QUERY')) {
        if (avionFalla) throw new Error(avionFalla)
        return [[{ mes: '2026-10', a_cubierto: 1000, emitidos_arca: 930, cuits_con_archivo: 13 }]]
      }
      if (query.includes('CREATE TEMP FUNCTION')) return [[{ mes: '2026-10', lado: 'A', medio: 'Efectivo', detalle: 'Efectivo del cajón', monto: 1200 }]]
      if (query.includes('personas_cliente')) return [[{ mes: '2026-10', cajas: 10, locales_activos: 53, grupos_activos: 30 }]]
      return [[FILA_MES]]
    },
  })
  app.decorate('dcsmartRo', { query: async (_sql, [id]) => ({ rows: roles[id] ? [roles[id]] : [] }) })
  let reloj = Date.parse('2026-11-05T15:00:00Z')
  await app.register(ruta, {
    prefix: '/api/tablero-ejecutivo',
    pedirIpc: async () => [['2026-09-01', 100, 200, 50], ['2026-10-01', 102, 206, 50.5]],
    ahora: () => reloj,
  })
  const token = (id) => app.jwt.sign({ id, email: `u${id}@x.com` })
  const pedir = (id, qs = '') => app.inject({
    method: 'GET', url: `/api/tablero-ejecutivo${qs}`, headers: id ? { authorization: `Bearer ${token(id)}` } : {},
  })
  return { app, pedir, consultas, avanzar: (ms) => { reloj += ms } }
}

test('sin sesión: 401', async () => {
  const { pedir } = await armar()
  assert.equal((await pedir(null)).statusCode, 401)
})

test('un usuario que no es super_admin: 403 con el motivo, sin tocar BigQuery', async () => {
  const { pedir, consultas } = await armar({ roles: { '2': { activo: true, roles: ['dcsmart'] } } })
  const r = await pedir('2')
  assert.equal(r.statusCode, 403)
  assert.match(r.json().error, /solo para super admin/)
  assert.equal(consultas.length, 0)
})

test('un super_admin dado de baja (o que ya no existe): 403', async () => {
  const { pedir } = await armar({ roles: { '3': { activo: false, roles: ['super_admin'] } } })
  assert.equal((await pedir('3')).statusCode, 403)
  assert.equal((await pedir('99')).statusCode, 403)
})

test('super_admin: recibe el tablero armado', async () => {
  const { pedir } = await armar()
  const r = await pedir('1')
  assert.equal(r.statusCode, 200)
  const t = r.json()
  assert.equal(t.mes_actual, '2026-11')
  assert.equal(t.mes_por_defecto, '2026-10')
  assert.equal(t.meses[0].a, 1200)
  assert.ok(Math.abs(t.meses[0].avion - 0.07) < 1e-9)
  assert.ok(Math.abs(t.meses[0].ipc - 0.02) < 1e-9)
  assert.equal(t.medios['2026-10'].A[0].medio, 'Efectivo')
  assert.deepEqual(t.plataforma, { locales_activos: 53, grupos_activos: 30 })
  assert.deepEqual(t.avisos, [])
})

test('se guarda 15 minutos; refrescar=1 vuelve a leer', async () => {
  const { pedir, consultas, avanzar } = await armar()
  await pedir('1')
  assert.equal(consultas.length, 4)
  await pedir('1')
  assert.equal(consultas.length, 4)
  await pedir('1', '?refrescar=1')
  assert.equal(consultas.length, 8)
  avanzar(16 * 60 * 1000)
  await pedir('1')
  assert.equal(consultas.length, 12)
})

test('si el avión no tiene permiso, el tablero sale igual con un aviso', async () => {
  const { pedir } = await armar({ avionFalla: 'Access Denied: Connection dcsmart_readonly: Permission bigquery.connections.use denied' })
  const r = await pedir('1')
  assert.equal(r.statusCode, 200)
  const t = r.json()
  assert.equal(t.meses[0].avion, null)
  assert.equal(t.meses[0].a, 1200)
  assert.match(t.avisos[0], /no tiene permiso para leer Mis comprobantes/)
})

test('el mes en curso es el de Argentina, no el de UTC', () => {
  // 1° de diciembre a las 01:00 UTC todavía es 30 de noviembre en Buenos Aires
  assert.equal(mesActualAr(new Date('2026-12-01T01:00:00Z')), '2026-11')
  assert.equal(mesActualAr(new Date('2026-12-01T04:00:00Z')), '2026-12')
})
