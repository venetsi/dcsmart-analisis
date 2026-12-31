// Tablero ejecutivo: KPIs macro de toda la plataforma (locales de Gastronomía),
// para presentaciones. SOLO super_admin (pedido de Max, 14/12/2026): ni dcsmart
// ni los grants de Analytics alcanzan. Las cuentas están en lib/tableroEjecutivo.js.
//
// Lee BigQuery (la réplica en vivo de gestión) y, para el avión, Mis comprobantes
// por la conexión de solo lectura `dcsmart_readonly`. La cuenta del servicio
// necesita poder usar esa conexión; si no puede, el tablero sale igual y el avión
// queda vacío con un aviso. La inflación sale de la API de series de INDEC.
import { consultas, armarTablero, variacionesIpc, esSuperAdmin, mesPorDefecto, TIPO_LOCAL, DESDE, mesAnterior } from '../lib/tableroEjecutivo.js'
import { SERIES_IPC } from '../lib/ipcDivisiones.js'

const CACHE_MS = 15 * 60 * 1000
const MSG_SOLO_SUPER = 'El tablero ejecutivo es solo para super admin.'
const MSG_FALLO = 'No se pudo armar el tablero. Probá de nuevo en un momento.'
// Tope de lectura por consulta (hoy leen ~130 MB entre las cuatro).
const MAX_BYTES = String(5 * 1024 ** 3)

const plain = (v) => (v === null || typeof v !== 'object' ? v : 'value' in v ? v.value : Number(v.toString()))
const plainRows = (rows) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)])))

// Mes en curso en Argentina, 'AAAA-MM'.
export function mesActualAr (ahora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit' })
    .format(ahora).slice(0, 7)
}

async function pedirIpc (desde) {
  const ids = [SERIES_IPC.general.id, SERIES_IPC['01'].id, SERIES_IPC['02'].id].join(',')
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 8000)
  try {
    const r = await fetch(`https://apis.datos.gob.ar/series/api/series/?ids=${ids}&start_date=${desde}&format=json&limit=1000`, { signal: ctl.signal })
    if (!r.ok) throw new Error(`INDEC respondió ${r.status}`)
    return (await r.json())?.data || []
  } finally { clearTimeout(t) }
}

// deps (para los tests): pedirIpc, ahora
export default async function (fastify, opts = {}) {
  const proyecto = process.env.BQ_PROJECT || 'dc-smart-mvp'
  const conexion = process.env.BQ_CONEXION_GESTION || `${proyecto}.us-central1.dcsmart_readonly`
  const sql = consultas({ proyecto, cdc: fastify.bqDatasetCdc, conexion })
  const leerIpc = opts.pedirIpc || pedirIpc
  const ahora = opts.ahora || (() => Date.now())

  // Se vuelve a mirar el rol en cada pedido (el token dura 12 h).
  async function soloSuperAdmin (req, reply) {
    try { await req.jwtVerify() } catch { return reply.code(401).send({ error: 'No autorizado' }) }
    const { rows } = await fastify.dcsmartRo.query(
      `SELECT u.activo, COALESCE(array_agg(DISTINCT r.nombre) FILTER (WHERE r.nombre IS NOT NULL), '{}') AS roles
         FROM users u
         LEFT JOIN user_app_roles uar ON uar.id_user = u.id
         LEFT JOIN roles r ON r.id = uar.id_role
        WHERE u.id = $1
        GROUP BY u.activo`, [req.user?.id])
    if (!esSuperAdmin(rows[0])) return reply.code(403).send({ error: MSG_SOLO_SUPER })
  }

  const correr = async (consulta) => {
    const [rows] = await fastify.bq.query({
      query: consulta, location: 'us-central1', params: { tipo: TIPO_LOCAL }, maximumBytesBilled: MAX_BYTES,
    })
    return plainRows(rows)
  }

  async function armar () {
    const avisos = []
    const mesActual = mesActualAr(new Date(ahora()))
    const [mensual, medios, plataforma, avion, filasIpc] = await Promise.all([
      correr(sql.mensual),
      correr(sql.medios),
      correr(sql.plataforma),
      // El avión depende de Mis comprobantes y de un permiso aparte: si falla, el resto sale igual.
      correr(sql.avion).catch((err) => {
        fastify.log.error({ err }, 'tablero ejecutivo: avión')
        avisos.push(/permission|access denied|denied/i.test(err?.message || '')
          ? 'El avión no se pudo calcular: el servicio no tiene permiso para leer Mis comprobantes.'
          : 'El avión no se pudo calcular en este momento.')
        return null
      }),
      leerIpc(`${mesAnterior(DESDE.slice(0, 7))}-01`).catch((err) => {
        fastify.log.error({ err }, 'tablero ejecutivo: IPC')
        avisos.push('No se pudo leer la inflación de INDEC: los indicadores contra inflación quedan vacíos.')
        return []
      }),
    ])
    const tablero = armarTablero({ mensual, medios, avion, plataforma, ipc: variacionesIpc(filasIpc), mesActual })
    return {
      generado: new Date(ahora()).toISOString(),
      mes_actual: mesActual,
      mes_por_defecto: mesPorDefecto(tablero.meses),
      avisos,
      ...tablero,
    }
  }

  let cache = null // { at, datos }
  let enCurso = null

  // GET /api/tablero-ejecutivo[?refrescar=1]
  fastify.get('/', {
    preHandler: [soloSuperAdmin],
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const refrescar = req.query?.refrescar === '1'
    if (!refrescar && cache && ahora() - cache.at < CACHE_MS) return cache.datos
    // Dos pedidos juntos comparten la misma corrida (cada una lee BigQuery 15 s).
    enCurso ||= armar().finally(() => { enCurso = null })
    try {
      const datos = await enCurso
      cache = { at: ahora(), datos }
      return datos
    } catch (err) {
      req.log.error({ err }, 'tablero ejecutivo')
      return reply.code(502).send({ error: MSG_FALLO })
    }
  })
}
