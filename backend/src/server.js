// dcsmart-analytics-api — servicio SEPARADO del backend de producción.
// Lee la tabla users original (solo lectura) para autenticar,
// guarda accesos/presets/log en su propia base, consulta BigQuery y proxya la IA.
import Fastify from 'fastify'
import cors from '@fastify/cors'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import 'dotenv/config'

import dbPlugin from './plugins/db.js'
import bqPlugin from './plugins/bigquery.js'
import authRoutes from './routes/auth.js'
import accessRoutes from './routes/access.js'
import internalRoutes from './routes/internal.js'
import presetsRoutes from './routes/presets.js'
import datasetsRoutes from './routes/datasets.js'
import reporteManualRoutes from './routes/reporte_manual.js'
import reporteVentasRoutes from './routes/reporte_ventas.js'
import informeMensualRoutes from './routes/informe_mensual.js'
import tvRoutes from './routes/tv.js'
import costoImpositivoRoutes from './routes/costo_impositivo.js'
import tableroEjecutivoRoutes from './routes/tablero_ejecutivo.js'
import { aceptarJsonVacio } from './lib/jsonVacio.js'

// trustProxy: Cloud Run/Firebase Hosting están delante nuestro — sin esto, req.ip
// (y por lo tanto el rate limit) vería siempre la IP del proxy, no la del cliente real.
// ignoreTrailingSlash: rutas registradas como '/' bajo un prefix (ej. reporte_manual.js
// con prefix '/api/reporte-manual') solo matcheaban con la barra final por defecto,
// mientras el frontend llama sin ella -> 404 en producción.
const app = Fastify({ logger: true, trustProxy: true, ignoreTrailingSlash: true })
// Un DELETE con Content-Type JSON y sin cuerpo no es un error (ver lib/jsonVacio.js, #296).
aceptarJsonVacio(app)

await app.register(cors, {
  origin: (origin, cb) => {
    const allowed = [process.env.FRONTEND_ORIGIN || 'https://analisis.dcsmart.app', 'http://localhost:5173']
    if (!origin || allowed.includes(origin) || /\.web\.app$/.test(origin)) cb(null, true)
    else cb(new Error('Not allowed by CORS'))
  },
  credentials: true
})

await app.register(jwt, { secret: process.env.ANALYTICS_JWT_SECRET })
// global:false = opt-in por ruta (ver config.rateLimit en auth.js) en vez de limitar todo el API
await app.register(rateLimit, { global: false })
await app.register(dbPlugin)
await app.register(bqPlugin)

app.decorate('authenticate', async (req, reply) => {
  try { await req.jwtVerify() } catch { reply.code(401).send({ error: 'No autorizado' }) }
})
app.decorate('requireAdmin', async (req, reply) => {
  try { await req.jwtVerify() } catch { return reply.code(401).send({ error: 'No autorizado' }) }
  if (!req.user.admin) reply.code(403).send({ error: 'Requiere perfil administrador' })
})

app.get('/api/health', async () => ({ ok: true, service: 'dcsmart-analytics-api' }))

await app.register(authRoutes,     { prefix: '/api/auth' })
await app.register(accessRoutes,   { prefix: '/api/access' })
await app.register(internalRoutes, { prefix: '/api/internal' })
await app.register(presetsRoutes,  { prefix: '/api/presets' })
await app.register(datasetsRoutes, { prefix: '/api/data' })
await app.register(reporteManualRoutes, { prefix: '/api/reporte-manual' })
await app.register(reporteVentasRoutes, { prefix: '/api/reporte-ventas' })
await app.register(informeMensualRoutes, { prefix: '/api/informe-mensual' })
await app.register(costoImpositivoRoutes, { prefix: '/api/costo-impositivo' })
// KPIs macro de toda la plataforma, solo super_admin (lib/tableroEjecutivo.js).
await app.register(tableroEjecutivoRoutes, { prefix: '/api/tablero-ejecutivo' })
// Dashboard de la TV de oficina: si esta línea falta, la TV queda congelada en
// "Sin conexión" sin que salte ninguna alarma (pasó del 25/09 al 05/10).
await app.register(tvRoutes, { prefix: '/api/tv' })

const port = process.env.PORT || 8080
app.listen({ port, host: '0.0.0.0' })
