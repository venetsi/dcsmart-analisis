// Reporte de Ventas mensual para el cliente: editor con las hojas, de dónde sale
// cada número, corrección a mano, descarga en PDF y cierre del mes.
// El armado de los números vive en lib/reporteVentas.js; acá solo se juntan las piezas.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../lib/api.js'
import { useGroup } from '../context/GroupContext.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import PageHeader from '../components/PageHeader.jsx'
import { Hoja, Mazo, mesEnPalabras } from '../components/reporteVentas/Paginas.jsx'
import { msgError } from '../components/reporteVentas/errores.js'
import PanelDatos from '../components/reporteVentas/PanelDatos.jsx'
import ConfigCliente from '../components/reporteVentas/ConfigCliente.jsx'
import ListaHojas from '../components/informeMensual/ListaHojas.jsx'
import { armarPorLocal, armarReporte, snapshotDe, HOJAS_RV } from '../lib/reporteVentas.js'
import '../styles/reporte-editor.css'
import '../styles/informe-editor.css'

const ANCHO = 1456
const ALTO = 819
const ANCHO_MINI = 132

function mesAnterior() {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() - 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
function moverMes(mes, delta) {
  const [a, m] = mes.split('-').map(Number)
  const d = new Date(a, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const mesActual = () => moverMes(mesAnterior(), 1)
const mesDeIso = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
const fecha = (iso) => (iso ? new Date(iso).toLocaleDateString('es-AR') : '')

// Una hoja que hoy no genera páginas (apagada o sin datos): se puede elegir igual en la lista.
function paginaSinDatos(reporte, clave) {
  const h = HOJAS_RV.find((x) => x.clave === clave)
  if (!h) return null
  const l = h.alcance === 'local' ? reporte.locales[0] : null
  return { id: l ? `${clave}:${l.local}` : clave, tipo: clave, clave, titulo: h.titulo, virtual: true, ...(l ? { local: l.local } : {}) }
}

// Miniatura: la hoja real escalada con CSS.
const Miniatura = memo(function Miniatura({ pagina, reporte, numero, etiqueta, activa, onElegir }) {
  const escala = ANCHO_MINI / ANCHO
  return (
    <button type="button" className={`rve-thumb ime-thumb${activa ? ' on' : ''}`} onClick={() => onElegir(pagina.id)}
      aria-label={`Hoja ${numero}: ${etiqueta}`} aria-current={activa || undefined} title={etiqueta}>
      <span className="rve-thumb-marco" style={{ width: ANCHO_MINI, height: Math.round(ALTO * escala) }}>
        <span className="rve-thumb-hoja" style={{ transform: `scale(${escala})` }} aria-hidden="true">
          <Hoja pagina={pagina} reporte={reporte} numero={numero} />
        </span>
      </span>
      <span className="rve-thumb-et">{numero} · {etiqueta}</span>
    </button>
  )
})

// La hoja elegida, escalada al ancho disponible.
function HojaGrande({ pagina, reporte }) {
  const ref = useRef(null)
  const [escala, setEscala] = useState(0.6)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const medir = () => setEscala(Math.min(1, el.clientWidth / ANCHO))
    medir()
    const ro = new ResizeObserver(medir)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={ref} className="rve-centro-marco">
      <div className="rve-hoja-caja ime-hoja-caja" style={{ width: ANCHO * escala, height: ALTO * escala }}>
        {pagina.virtual
          ? <div className="ime-sin-hoja">
              <strong>{pagina.titulo}</strong>
              <span>Esta hoja no sale en el PDF este mes. Mirá en la lista de la izquierda por qué.</span>
            </div>
          : <div className="rve-hoja-esc" style={{ transform: `scale(${escala})` }}>
              <Hoja pagina={pagina} reporte={reporte} />
            </div>}
      </div>
    </div>
  )
}

export default function ReporteVentasPage() {
  const { grupo } = useGroup()
  const { user } = useAuth()
  const interno = (user?.roles || []).some((r) => r === 'super_admin' || r === 'dcsmart')

  const [clientes, setClientes] = useState(null) // null: todavía no llegaron
  const [clienteId, setClienteId] = useState(null)
  const [mes, setMes] = useState(mesAnterior)
  const [data, setData] = useState(null)
  const [sel, setSel] = useState(null) // { id } de una página o { clave } de una hoja
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [config, setConfig] = useState(false)
  const [confirmar, setConfirmar] = useState(null) // 'restaurar' | 'anticipado' | 'sinVenta' | 'previo'
  const [oks, setOks] = useState({}) // lo ya confirmado del cierre en curso
  const [motivos, setMotivos] = useState([])
  const [imprimir, setImprimir] = useState(null) // { borrador }
  const pedido = useRef(0)

  // ── clientes del grupo ──
  const cargarClientes = useCallback(async (elegir) => {
    if (!grupo) return
    try {
      const lista = await api.rvClientes(grupo)
      setClientes(lista)
      setClienteId((act) => elegir ?? (lista.some((c) => c.id === act) ? act : lista[0]?.id ?? null))
    } catch (e) { setClientes([]); setError(msgError(e)) }
  }, [grupo])
  useEffect(() => { setClientes(null); setData(null); setClienteId(null); cargarClientes() }, [cargarClientes])

  // ── datos del cliente y mes ── (devuelve si se pudieron traer)
  const recargar = useCallback(async () => {
    if (!clienteId) return false
    const mio = ++pedido.current
    try {
      const d = await api.rvGet(clienteId, mes)
      if (mio === pedido.current) setData(d)
      return mio === pedido.current
    } catch (e) { if (mio === pedido.current) setError(msgError(e)); return false }
  }, [clienteId, mes])
  useEffect(() => { setData(null); setError(''); setMotivos([]); setConfirmar(null); recargar() }, [recargar])

  const nombreLocal = useCallback((l) => data?.cliente?.nombres?.[l] || l, [data])

  const reporte = useMemo(() => {
    if (!data) return null
    return armarReporte({
      cliente: data.cliente, mes: data.mes, porLocal: armarPorLocal(data), hoy: new Date(),
      ipc: data.ipc || {}, observaciones: data.observaciones || {}, hojas: data.hojas || [],
    })
  }, [data])

  const pagina = useMemo(() => {
    if (!reporte) return null
    if (sel?.id) {
      const p = reporte.paginas.find((x) => x.id === sel.id)
      if (p) return p
    }
    const clave = sel?.clave || (sel?.id ? sel.id.split(':')[0] : null)
    if (clave) return reporte.paginas.find((x) => x.clave === clave) || paginaSinDatos(reporte, clave)
    return reporte.paginas.find((p) => p.tipo === 'mes') || reporte.paginas[0] || paginaSinDatos(reporte, 'portada')
  }, [reporte, sel])
  const numero = pagina && !pagina.virtual ? reporte.paginas.findIndex((p) => p.id === pagina.id) + 1 : 0

  const cierre = data?.cierres.find((c) => c.mes === mes) || null
  const cerrado = !!cierre
  const cerradoAntes = !!cierre?.cerrado_at && mesDeIso(cierre.cerrado_at) <= mes
  const previoCerrado = !!data?.cierres.some((c) => c.mes === moverMes(mes, -1))
  const puedeEditar = interno && !cerrado
  // Locales sin venta en el mes (alerta de armarLocal): cerrar así pide confirmación.
  const localesSinVenta = (reporte?.locales || [])
    .filter((l) => l.alertas.some((a) => a.endsWith('falta la venta del mes'))).map((l) => nombreLocal(l.local))

  const etiquetaHoja = (p) => {
    const n = p.local ? nombreLocal(p.local) : ''
    return { portada: 'Portada', sintesis: 'Síntesis', consolidado: 'Venta por local', consolidadoHist: 'Histórico del grupo',
      mes: `${n} · indicadores`, canales: `${n} · canales`, comparativo: `${n} · mes a mes`, historico: `${n} · histórico`,
      delivery: `${n} · delivery`, deliveryHist: `${n} · histórico de apps`, medios: `${n} · medios de pago`, turnos: `${n} · turnos`, modalidades: `${n} · modalidades`,
      acumulado: 'Acumulado del año', contraportada: 'Contraportada' }[p.tipo]
  }
  // En la tira todas las miniaturas son de la misma hoja: alcanza con el local.
  const etiquetaCorta = (p) => (p.local ? nombreLocal(p.local) : etiquetaHoja(p))
  const conNombres = (txt) => {
    let t = txt.replace(/\d{4}-\d{2}/g, (m) => mesEnPalabras(m))
    for (const l of data?.cliente?.locales || []) t = t.split(`${l}:`).join(`${nombreLocal(l)}:`)
    return t
  }

  // ── guardar un dato ──
  const guardar = useCallback(async ({ local, mes: m, dato, valor, original }) => {
    setError('')
    setOcupado(true)
    try {
      await api.rvPutValor(clienteId, { local, mes: m, dato, valor, original })
      await recargar()
      return true
    } catch (e) { setError(msgError(e)); return false } finally { setOcupado(false) }
  }, [clienteId, recargar])

  // ── observación de una hoja ('' la borra) ──
  const guardarObs = useCallback(async (paginaObs, texto) => {
    setError('')
    setOcupado(true)
    try { await api.rvPutObs(clienteId, { mes, pagina: paginaObs, texto }); await recargar() }
    catch (e) { setError(msgError(e)) } finally { setOcupado(false) }
  }, [clienteId, mes, recargar])

  // ── qué hojas lleva el reporte y en qué orden (siempre la lista completa) ──
  const guardarHojas = useCallback(async (lista) => {
    setError('')
    setOcupado(true)
    try { await api.rvPutHojas(clienteId, { hojas: lista }); await recargar() }
    catch (e) { setError(msgError(e)) } finally { setOcupado(false) }
  }, [clienteId, recargar])

  // ── inflación de un mes (null = volver a la de INDEC) ──
  const guardarIpc = useCallback(async (mesIpc, variacion) => {
    setError('')
    setOcupado(true)
    try { await api.rvPutIpc({ mes: mesIpc, variacion }); await recargar() }
    catch (e) { setError(msgError(e)) } finally { setOcupado(false) }
  }, [recargar])

  const restaurar = async () => {
    setConfirmar(null)
    setError('')
    setOcupado(true)
    try {
      await api.rvRestaurar(clienteId, mes)
      await recargar()
    } catch (e) {
      setError(e?.status === 409 ? 'El mes está cerrado. Reabrilo para restaurar los valores.' : msgError(e))
    } finally { setOcupado(false) }
  }

  // ── descarga en PDF ──
  useEffect(() => {
    if (!imprimir || !reporte) return undefined
    const anterior = document.title
    document.title = `Reporte de Ventas - ${reporte.cliente.nombre} - ${mesEnPalabras(mes)}${imprimir.borrador ? ' (borrador)' : ''}`
    const fin = () => {
      document.title = anterior
      document.body.classList.remove('imprimiendo-rv')
      window.removeEventListener('afterprint', fin)
      setImprimir(null)
    }
    window.addEventListener('afterprint', fin)
    document.body.classList.add('imprimiendo-rv')
    const t = setTimeout(() => window.print(), 80)
    return () => { clearTimeout(t); window.removeEventListener('afterprint', fin); document.title = anterior; document.body.classList.remove('imprimiendo-rv') }
  }, [imprimir])

  const descargarBorrador = () => setImprimir({ borrador: true })
  const descargarFinal = () => setImprimir({ borrador: false })

  // Pregunta en orden: mes sin terminar, locales sin venta, mes anterior abierto. Cada "sí" pasa al siguiente.
  const cerrarMes = async (ok = {}) => {
    setConfirmar(null)
    setOks(ok)
    setError('')
    if (!reporte.puedeCerrar) { setMotivos(reporte.motivos); return }
    setMotivos([])
    if (reporte.enCurso && !ok.anticipado) { setConfirmar('anticipado'); return }
    if (localesSinVenta.length && !ok.sinVenta) { setConfirmar('sinVenta'); return }
    if (!previoCerrado && !ok.previo) { setConfirmar('previo'); return }
    setOcupado(true)
    try {
      await api.rvCerrar(clienteId, mes, snapshotDe(reporte), !!ok.anticipado)
      // Si no se pudo releer, no se imprime: el PDF saldría con los datos de antes del cierre.
      if (await recargar()) setImprimir({ borrador: false })
      else setError((e) => e || 'El mes quedó cerrado, pero no se pudo volver a cargar. Recargá la página para descargar el final.')
    } catch (e) { setError(msgError(e)) } finally { setOcupado(false) }
  }

  const reabrir = async () => {
    setError('')
    setOcupado(true)
    try { await api.rvReabrir(clienteId, mes); await recargar() }
    catch (e) { setError(msgError(e)) } finally { setOcupado(false) }
  }

  const sinClientes = clientes && clientes.length === 0
  const hayMas = mes < mesActual()

  return (
    <div className="page rve">
      <PageHeader
        title="Reporte de Ventas"
        chips={[grupo, data ? mesEnPalabras(mes) : null]}
        sub="El reporte mensual del cliente: cada número dice de dónde sale, se puede corregir y se baja en PDF."
        actions={interno && clienteId && (
          <button type="button" className="btn-sec" onClick={() => setConfig((v) => !v)}>{config ? 'Volver al reporte' : 'Configurar'}</button>
        )}
      />

      {error && <div className="rve-error" role="alert">{error}</div>}

      {(config || sinClientes) && interno && (
        <ConfigCliente
          grupo={grupo} cliente={data?.cliente || clientes?.find((c) => c.id === clienteId) || null} data={data}
          onGuardado={async (id) => { await cargarClientes(id); await recargar() }}
          onCerrar={() => setConfig(false)}
        />
      )}
      {sinClientes && !interno && (
        <div className="rve-aviso">Este grupo todavía no tiene un reporte armado. Pedile al equipo DC que lo configure.</div>
      )}

      {clientes === null && <div className="rve-aviso">Cargando…</div>}

      {clienteId && !(config && interno) && (
        <>
          <section className="filters rve-barra">
            <div className="fg">
              <label htmlFor="rve-cli">Cliente</label>
              <select id="rve-cli" value={clienteId} onChange={(e) => setClienteId(Number(e.target.value))}>
                {(clientes || []).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
            </div>
            <div className="fg">
              <label>Mes</label>
              <div className="rve-mes">
                <button type="button" className="btn-sec" onClick={() => setMes(moverMes(mes, -1))} aria-label="Mes anterior">‹</button>
                <span>{mesEnPalabras(mes)}</span>
                <button type="button" className="btn-sec" disabled={!hayMas} onClick={() => setMes(moverMes(mes, 1))} aria-label="Mes siguiente">›</button>
              </div>
            </div>
            <div className="rve-acciones">
              {puedeEditar && !confirmar && (
                <button type="button" className="btn-sec" disabled={ocupado || !data} onClick={() => setConfirmar('restaurar')}>Restaurar originales</button>
              )}
              {cerrado
                ? <button type="button" className="btn-pri" disabled={!reporte} onClick={descargarFinal}>Descargar final</button>
                : <button type="button" className="btn-sec" disabled={!reporte} onClick={descargarBorrador}>Descargar borrador</button>}
              {interno && !cerrado && (
                <button type="button" className="btn-pri" disabled={ocupado || !reporte} onClick={() => cerrarMes()}>Cerrar y descargar final</button>
              )}
              {interno && cerrado && (
                <button type="button" className="btn-sec" disabled={ocupado} onClick={reabrir}>Reabrir mes</button>
              )}
            </div>
          </section>

          {confirmar === 'restaurar' && (
            <div className="rve-aviso rve-confirmar">
              ¿Volver todos los datos de {mesEnPalabras(mes)} a sus valores originales? Las correcciones a mano se pierden (queda registro en el historial).
              <button type="button" className="btn-pri" onClick={restaurar}>Sí, restaurar</button>
              <button type="button" className="btn-sec" onClick={() => setConfirmar(null)}>No</button>
            </div>
          )}
          {confirmar === 'anticipado' && (
            <div className="rve-aviso rve-confirmar" role="alert">
              <strong>{mesEnPalabras(mes)} todavía no terminó.</strong> Si lo cerrás ahora, la venta queda fija con lo cargado hasta hoy: lo que se venda después no entra en este reporte ni en el Informe mensual, salvo que reabras el mes y lo vuelvas a cerrar. ¿Cerrar igual?
              <button type="button" className="btn-pri" onClick={() => cerrarMes({ ...oks, anticipado: true })}>Sí, cerrar antes de fin de mes</button>
              <button type="button" className="btn-sec" onClick={() => setConfirmar(null)}>Cancelar</button>
            </div>
          )}
          {confirmar === 'sinVenta' && (
            <div className="rve-aviso rve-confirmar" role="alert">
              {localesSinVenta.length === 1 ? 'Este local no tiene' : 'Estos locales no tienen'} venta en {mesEnPalabras(mes)}: <strong>{localesSinVenta.join(', ')}</strong>.
              {' '}En el reporte final {localesSinVenta.length === 1 ? 'su venta sale' : 'sus ventas salen'} como "—". ¿Cerrar igual?
              <button type="button" className="btn-pri" onClick={() => cerrarMes({ ...oks, sinVenta: true })}>Sí, cerrar sin esa venta</button>
              <button type="button" className="btn-sec" onClick={() => setConfirmar(null)}>Cancelar</button>
            </div>
          )}
          {confirmar === 'previo' && (
            <div className="rve-aviso rve-confirmar">
              El mes anterior no está cerrado. ¿Cerrar {mesEnPalabras(mes)} igual?
              <button type="button" className="btn-pri" onClick={() => cerrarMes({ ...oks, previo: true })}>Sí, cerrar</button>
              <button type="button" className="btn-sec" onClick={() => setConfirmar(null)}>Cancelar</button>
            </div>
          )}
          {motivos.length > 0 && (
            <div className="rve-aviso rve-motivos" role="alert">
              <strong>No se puede cerrar {mesEnPalabras(mes)}:</strong>
              <ul>{motivos.map((m) => <li key={m}>{conNombres(m)}</li>)}</ul>
            </div>
          )}
          {cerrado && (
            <div className="rve-cerrado">
              Mes cerrado por {cierre.cerrado_por || '—'}{cierre.cerrado_at ? ` el ${fecha(cierre.cerrado_at)}` : ''}.
              {interno ? ' La venta y los canales del cierre no se editan; cubiertos, órdenes, tickets, observaciones y lo que falta, sí.' : ' No se puede editar.'}
              {cerradoAntes && <strong> Se cerró antes de fin de mes: la venta posterior al cierre no está incluida.</strong>}
            </div>
          )}

          {!data && !error && <div className="rve-aviso">Cargando…</div>}

          {reporte && pagina && (
            <div className="ime-grid">
              <ListaHojas hojas={reporte.hojas} paginas={reporte.paginas} claveActiva={pagina.clave ?? pagina.tipo} interno={interno}
                ocupado={ocupado} onElegir={(clave) => setSel({ clave })} onGuardar={guardarHojas} nombre="reporte"
                nota="Las hojas por local salen una vez por cada local. Las que quedan seguidas en la lista van juntas para cada local." />
              <div className="ime-centro">
                <div className="ime-centro-cab">
                  <span>{numero ? `Hoja ${numero} de ${reporte.paginas.length}` : 'No sale en el PDF'} · {pagina.virtual ? pagina.titulo : etiquetaHoja(pagina)}</span>
                  {ocupado && <span className="ime-guardando">Guardando…</span>}
                </div>
                <HojaGrande pagina={pagina} reporte={reporte} />
                {/* Miniaturas de la hoja elegida (una por local); las flechas recorren todo el reporte. */}
                <div className="ime-tira-fila">
                  <button type="button" className="btn-sec ime-paso" disabled={numero <= 1} onClick={() => setSel({ id: reporte.paginas[numero - 2].id })}
                    aria-label="Página anterior del reporte" title="Página anterior">‹</button>
                  <nav className="ime-tira" aria-label="Páginas de esta hoja">
                    {reporte.paginas.map((p, i) => (p.clave === (pagina.clave ?? pagina.tipo) ? (
                      <Miniatura key={p.id} pagina={p} reporte={reporte} numero={i + 1} etiqueta={etiquetaCorta(p)}
                        activa={p.id === pagina.id} onElegir={(id) => setSel({ id })} />
                    ) : null))}
                  </nav>
                  <button type="button" className="btn-sec ime-paso" disabled={!numero || numero >= reporte.paginas.length} onClick={() => setSel({ id: reporte.paginas[numero].id })}
                    aria-label="Página siguiente del reporte" title="Página siguiente">›</button>
                </div>
              </div>
              <aside className="rve-panel">
                <PanelDatos reporte={reporte} pagina={pagina} data={data} interno={interno} cerradoMes={cerrado}
                  ocupado={ocupado} onGuardar={guardar} onError={setError} nombreLocal={nombreLocal}
                  onGuardarObs={guardarObs} onGuardarIpc={guardarIpc} onGuardarHojas={guardarHojas} />
              </aside>
            </div>
          )}
        </>
      )}

      {imprimir && reporte && createPortal(<Mazo reporte={reporte} borrador={imprimir.borrador} imprimir />, document.body)}
    </div>
  )
}
