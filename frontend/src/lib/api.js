const TOKEN_KEY = 'dcsmart_analytics_token'

export function getToken() {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// AuthContext se suscribe acá para poder reaccionar a un 401 sin que api.js
// tenga que conocer React (evita una dependencia circular con el contexto).
let onUnauthorized = null
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn
}

// Lo que se muestra cuando el servidor no da un motivo propio: nunca un código ni inglés.
export const MSG_ERROR_GENERICO = 'No se pudo completar la operación. Probá de nuevo en un momento.'

// Las rutas propias responden { error: 'motivo en castellano' }. Los errores del framework
// (Fastify) traen además statusCode y code, con un error en inglés ("Bad Request"): esos no
// se muestran tal cual.
function mensajeDe(data) {
  if (!data || typeof data.error !== 'string' || !data.error.trim()) return MSG_ERROR_GENERICO
  if ('statusCode' in data || 'code' in data) return MSG_ERROR_GENERICO
  return data.error
}

async function request(path, { method = 'GET', body, auth = true } = {}) {
  // Content-Type JSON solo si hay cuerpo: con el encabezado y sin cuerpo (un DELETE),
  // Fastify responde 400 "Bad Request" (FST_ERR_CTP_EMPTY_JSON_BODY) sin llegar a la ruta.
  const headers = body !== undefined ? { 'Content-Type': 'application/json' } : {}
  if (auth) {
    const token = getToken()
    if (token) headers.Authorization = `Bearer ${token}`
  }

  let resp
  try {
    resp = await fetch(`/api${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
  } catch {
    throw new ApiError(0, 'No se pudo conectar con el servidor.')
  }

  if (resp.status === 401 && auth) onUnauthorized?.()

  let data = null
  try { data = await resp.json() } catch { /* respuesta sin body */ }

  if (!resp.ok) {
    throw new ApiError(resp.status, mensajeDe(data))
  }
  return data
}

function toQueryString(query = {}) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, v)
  }
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

export const api = {
  login: (email, password) => request('/auth/login', { method: 'POST', body: { email, password }, auth: false }),
  loginGoogle: (credential) => request('/auth/google', { method: 'POST', body: { credential }, auth: false }),
  loginSso: (ticket) => request('/auth/sso', { method: 'POST', body: { ticket }, auth: false }),
  me: () => request('/auth/me'),

  getGrupos: () => request('/data/grupos'),
  getDashboard: (query) => request(`/data/dashboard${toQueryString(query)}`),
  getPyl: (query) => request(`/data/pyl${toQueryString(query)}`),
  getDatasetOptions: (dataset, query) => request(`/data/${dataset}/options${toQueryString(query)}`),
  getFrescura: () => request('/data/frescura'),

  // Reporte de Ventas Mensuales (P&L por tipo de comprobante)
  getReporteMensual: (query) => request(`/data/reporte-mensual${toQueryString(query)}`),
  getReporteManual: (query) => request(`/reporte-manual${toQueryString(query)}`),
  getReporteManualAnterior: (query) => request(`/reporte-manual/anterior${toQueryString(query)}`),
  putReporteManual: (body) => request('/reporte-manual', { method: 'PUT', body }),

  // Reporte de Ventas mensual por cliente (ver routes/reporte_ventas.js)
  rvClientes: (grupo) => request(`/reporte-ventas/clientes${toQueryString({ grupo })}`),
  rvGet: (id, mes) => request(`/reporte-ventas/${id}${toQueryString({ mes })}`),
  rvPutValor: (id, body) => request(`/reporte-ventas/${id}/valor`, { method: 'PUT', body }),
  rvPutObs: (id, body) => request(`/reporte-ventas/${id}/observacion`, { method: 'PUT', body }),
  rvPutIpc: (body) => request('/reporte-ventas/ipc', { method: 'PUT', body }),
  rvRestaurar: (id, mes) => request(`/reporte-ventas/${id}/restaurar`, { method: 'POST', body: { mes } }),
  rvCerrar: (id, mes, snapshot, anticipado = false) => request(`/reporte-ventas/${id}/cerrar`, { method: 'POST', body: { mes, snapshot, anticipado } }),
  rvReabrir: (id, mes) => request(`/reporte-ventas/${id}/reabrir`, { method: 'POST', body: { mes } }),
  rvCrearCliente: (body) => request('/reporte-ventas/clientes', { method: 'POST', body }),
  rvGuardarCliente: (id, body) => request(`/reporte-ventas/clientes/${id}`, { method: 'PUT', body }),
  rvPutRegla: (id, body) => request(`/reporte-ventas/${id}/regla`, { method: 'PUT', body }),
  rvDelRegla: (id, body) => request(`/reporte-ventas/${id}/regla`, { method: 'DELETE', body }),
  rvPutHojas: (id, body) => request(`/reporte-ventas/${id}/hojas`, { method: 'PUT', body }),
  // Informe Mensual
  imClientes: (grupo) => request(`/informe-mensual/clientes${toQueryString({ grupo })}`),
  imGet: (id, mes) => request(`/informe-mensual/${id}${toQueryString({ mes })}`),
  imPutLinea: (id, body) => request(`/informe-mensual/${id}/linea`, { method: 'PUT', body }),
  imDelLinea: (id, lineaId) => request(`/informe-mensual/${id}/linea/${lineaId}`, { method: 'DELETE' }),
  imPutValor: (id, body) => request(`/informe-mensual/${id}/valor`, { method: 'PUT', body }),
  imPutTexto: (id, body) => request(`/informe-mensual/${id}/texto`, { method: 'PUT', body }),
  imPutObs: (id, body) => request(`/informe-mensual/${id}/observacion`, { method: 'PUT', body }),
  imPutHojas: (id, body) => request(`/informe-mensual/${id}/hojas`, { method: 'PUT', body }),
  imPutRegla: (body) => request('/informe-mensual/regla', { method: 'PUT', body }),
  imPutRazonSocial: (id, body) => request(`/informe-mensual/clientes/${id}/razon-social`, { method: 'PUT', body }),
  imCerrar: (id, mes, snapshot) => request(`/informe-mensual/${id}/cerrar`, { method: 'POST', body: { mes, snapshot } }),
  imReabrir: (id, mes) => request(`/informe-mensual/${id}/reabrir`, { method: 'POST', body: { mes } }),

  // periodo = { mes } o { desde, hasta }
  ciGet: (grupo, periodo) => request(`/costo-impositivo${toQueryString({ grupo, ...periodo })}`),
  ciFacturas: (idLocal, periodo) => request(`/costo-impositivo/facturas${toQueryString({ id_local: idLocal, ...periodo })}`),
  ciPutLocal: (body) => request('/costo-impositivo/local', { method: 'PUT', body }),

  // Tablero ejecutivo, solo super_admin (ver routes/tablero_ejecutivo.js)
  getTableroEjecutivo: (query) => request(`/tablero-ejecutivo${toQueryString(query)}`),

  getUsers: (search) => request(`/access/users${toQueryString({ search })}`),
  updateUserAccess: (id, body) => request(`/access/users/${id}`, { method: 'PUT', body })
}
