import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Chart as ChartJS, CategoryScale, LinearScale, BarElement, BarController, LineElement, LineController,
  PointElement, Tooltip, Legend,
} from 'chart.js'
import { Chart } from 'react-chartjs-2'
import { api } from '../lib/api.js'
import { fmtPesosCorto, fmtPesos, fmtDateTime, fmtMesLargo } from '../lib/format.js'
import {
  COLOR, ventana, mesCorto, nombreDelMes, pct, puntos, fmtEntero, fmtDias, mezcla, mezclaPorMes,
} from '../lib/tableroEjecutivo.js'
import PageHeader from '../components/PageHeader.jsx'
import SelectorMes from '../components/SelectorMes.jsx'
import '../styles/pyl.css'
import '../styles/tablero-ejecutivo.css'

ChartJS.register(CategoryScale, LinearScale, BarElement, BarController, LineElement, LineController, PointElement, Tooltip, Legend)

// Tablero ejecutivo: los números macro de toda la plataforma (locales de
// Gastronomía) para presentar. Solo super_admin (lo controla también el servidor).

const TXT = 'rgba(240,237,232,0.88)'
const TXT_SUAVE = 'rgba(240,237,232,0.55)'
const GRILLA = 'rgba(255,255,255,0.06)'
const SUPERFICIE = '#232c38'

const eje = (formato) => ({
  ticks: { color: TXT_SUAVE, font: { size: 10.5 }, callback: formato },
  grid: { color: GRILLA },
  border: { display: false },
})
const ejeX = { ticks: { color: TXT_SUAVE, font: { size: 10.5 }, maxRotation: 0 }, grid: { display: false }, border: { color: GRILLA } }
const tooltip = (formato) => ({
  backgroundColor: '#1e2b3a', borderColor: 'rgba(255,255,255,0.1)', borderWidth: 1,
  titleColor: '#F0EDE8', bodyColor: '#F0EDE8', padding: 10, boxPadding: 4, usePointStyle: true,
  filter: (item) => item.raw !== null && item.raw !== undefined && !Number.isNaN(item.parsed.y),
  callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${formato(ctx.parsed.y)}` },
})
const leyenda = {
  position: 'top', align: 'end',
  labels: { color: TXT_SUAVE, font: { size: 11 }, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'rectRounded' },
}
const millones = (v) => '$ ' + (v / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 0 }) + ' M'
const porciento = (v) => v.toLocaleString('es-AR', { maximumFractionDigits: 1 }) + ' %'

// Nombre al final de cada línea (además de la leyenda): un punto del color de la
// serie y el texto en el color del texto. Si dos quedan pegadas, se separan.
const etiquetasAlFinal = {
  id: 'etiquetasAlFinal',
  afterDatasetsDraw (chart) {
    const { ctx, chartArea } = chart
    const items = []
    chart.data.datasets.forEach((ds, i) => {
      if ((ds.type || chart.config.type) !== 'line' || !chart.isDatasetVisible(i)) return
      const ultimo = [...chart.getDatasetMeta(i).data].reverse().find((p, k, arr) => {
        const idx = arr.length - 1 - k
        return p && ds.data[idx] !== null && ds.data[idx] !== undefined && !Number.isNaN(p.y)
      })
      if (ultimo) items.push({ x: ultimo.x, y: ultimo.y, texto: ds.corto || ds.label, color: ds.borderColor })
    })
    items.sort((a, b) => a.y - b.y)
    for (let k = 1; k < items.length; k++) if (items[k].y - items[k - 1].y < 13) items[k].y = items[k - 1].y + 13
    ctx.save()
    ctx.font = '600 10.5px Montserrat, sans-serif'
    ctx.textBaseline = 'middle'
    for (const it of items) {
      const y = Math.min(Math.max(it.y, chartArea.top + 4), chartArea.bottom - 4)
      ctx.fillStyle = it.color
      ctx.beginPath(); ctx.arc(it.x + 9, y, 3, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = TXT
      ctx.fillText(it.texto, it.x + 16, y)
    }
    ctx.restore()
  },
}

const linea = (label, data, color, corto) => ({
  type: 'line', label, corto, data, borderColor: color, backgroundColor: color,
  borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12, cubicInterpolationMode: 'monotone', spanGaps: false,
})
const barra = (label, data, color, extra = {}) => ({
  type: 'bar', label, data, backgroundColor: color, borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: 'bottom',
  borderWidth: 0, barPercentage: 0.82, categoryPercentage: 0.62, ...extra,
})

function Kpi ({ titulo, valor, lineas = [], color, nota }) {
  return (
    <div className="te-kpi">
      <div className="te-kpi-titulo">
        {color && <span className="te-kpi-marca" style={{ background: color }} />}
        {titulo}
      </div>
      <div className="te-kpi-valor">{valor}</div>
      {lineas.filter(Boolean).map((l, i) => <div key={i} className="te-kpi-linea">{l}</div>)}
      {nota && <div className="te-kpi-nota">{nota}</div>}
    </div>
  )
}

function Tarjeta ({ titulo, sub, children, className = '' }) {
  return (
    <section className={'te-card ' + className}>
      <div className="te-card-head">
        <h3>{titulo}</h3>
        {sub && <p>{sub}</p>}
      </div>
      {children}
    </section>
  )
}

// Ranking de medios de un mes, con el detalle de cada uno desplegable.
function ListaMedios ({ titulo, lado, total }) {
  const grupos = mezcla(lado)
  if (!grupos.length) return <div className="te-vacio">Sin movimientos en el mes.</div>
  return (
    <div className="te-medios">
      <div className="te-medios-titulo">{titulo} <span>{fmtPesosCorto(total)}</span></div>
      <div className="te-medios-barra" role="img" aria-label={grupos.map((g) => `${g.medio} ${pct(g.parte)}`).join(', ')}>
        {grupos.filter((g) => g.parte > 0).map((g) => (
          <span key={g.medio} style={{ width: `${g.parte * 100}%`, background: g.color }} title={`${g.medio}: ${pct(g.parte)}`} />
        ))}
      </div>
      {grupos.map((g) => (
        <details key={g.medio} className="te-medio">
          <summary>
            <span className="te-medio-color" style={{ background: g.color }} />
            <span className="te-medio-nombre">{g.medio}</span>
            <span className="te-medio-parte">{pct(g.parte)}</span>
            <span className="te-medio-monto">{fmtPesosCorto(g.monto)}</span>
          </summary>
          <ul>
            {g.detalles.slice(0, 12).map((d, i) => (
              <li key={i}><span>{d.detalle}</span><span>{fmtPesos(d.monto)}</span></li>
            ))}
            {g.detalles.length > 12 && <li className="te-medio-resto"><span>y {g.detalles.length - 12} más</span><span /></li>}
          </ul>
        </details>
      ))}
    </div>
  )
}

export default function TableroEjecutivoPage () {
  const [datos, setDatos] = useState(null)
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState('')
  const [mes, setMes] = useState('')
  const raiz = useRef(null)

  const cargar = useCallback((refrescar = false) => {
    setCargando(true)
    setError('')
    api.getTableroEjecutivo(refrescar ? { refrescar: 1 } : {})
      .then((d) => {
        setDatos(d)
        setMes((m) => m || d.mes_por_defecto)
      })
      .catch((err) => setError(err.message))
      .finally(() => setCargando(false))
  }, [])

  useEffect(() => { cargar() }, [cargar])

  const meses = datos?.meses || []
  const i = meses.findIndex((m) => m.mes === mes)
  const m = i >= 0 ? meses[i] : null
  const ant = i > 0 ? meses[i - 1] : null
  const vent = useMemo(() => ventana(meses, mes, 12), [meses, mes])
  const cerrados = vent.filter((x) => !x.parcial)
  const medios = datos?.medios?.[mes]

  const graficoMontos = useMemo(() => ({
    labels: vent.map((x) => mesCorto(x.mes) + (x.parcial ? ' (en curso)' : '')),
    datasets: [
      barra('Ingresos (A)', vent.map((x) => x.a), COLOR.ingresos),
      barra('Egresos (B)', vent.map((x) => x.b), COLOR.egresos),
      { ...linea('Deuda con proveedores (D)', vent.map((x) => x.d_saldo), COLOR.deuda, 'Deuda'), pointRadius: 3 },
    ],
  }), [vent])

  const graficoVariacion = useMemo(() => ({
    labels: cerrados.map((x) => mesCorto(x.mes)),
    datasets: [
      linea('Ingresos (A)', cerrados.map((x) => (x.a_var == null ? null : x.a_var * 100)), COLOR.ingresos, 'Ingresos'),
      linea('Egresos (B)', cerrados.map((x) => (x.b_var == null ? null : x.b_var * 100)), COLOR.egresos, 'Egresos'),
      linea('Inflación (I)', cerrados.map((x) => (x.ipc == null ? null : x.ipc * 100)), COLOR.inflacion, 'Inflación'),
    ],
  }), [cerrados])

  const graficoMezcla = useMemo(() => ({
    labels: vent.map((x) => mesCorto(x.mes)),
    datasets: mezclaPorMes(datos?.medios, vent.map((x) => x.mes), 'A').map((s) => ({
      type: 'bar', label: s.medio, data: s.datos, backgroundColor: s.color, stack: 'a',
      // 2 px del fondo entre segmentos
      borderColor: SUPERFICIE, borderWidth: { top: 2 }, borderSkipped: 'bottom', barPercentage: 0.8, categoryPercentage: 0.7,
    })),
  }), [datos, vent])

  const graficoCmv = useMemo(() => ({
    labels: cerrados.map((x) => mesCorto(x.mes)),
    datasets: [
      linea('Suba del CMV sobre ventas (X)', cerrados.map((x) => (x.x_var_rel == null ? null : x.x_var_rel * 100)), COLOR.ingresos, 'CMV / ventas'),
      linea('Inflación de alimentos y bebidas (G)', cerrados.map((x) => (x.g == null ? null : x.g * 100)), COLOR.inflacion, 'Alim. y bebidas'),
    ],
  }), [cerrados])

  const graficoUso = useMemo(() => ({
    labels: vent.map((x) => mesCorto(x.mes) + (x.parcial ? ' (en curso)' : '')),
    datasets: [
      linea('Cajas que llegan solas (Fudo y TapTap)', vent.map((x) => (x.cajas ? (100 * x.cajas_integracion) / x.cajas : null)), COLOR.ingresos, 'Cajas integradas'),
      linea('OPs cargadas con IA', vent.map((x) => (x.ops ? (100 * x.ops_ia) / x.ops : null)), COLOR.egresos, 'OPs con IA'),
    ],
  }), [vent])

  const opcionesLinea = (formato, extra = {}) => ({
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: 'index', intersect: false },
    layout: { padding: { right: 104 } },
    plugins: { legend: leyenda, tooltip: tooltip(formato) },
    scales: { x: ejeX, y: { ...eje(formato), ...extra } },
  })

  const presentar = () => {
    if (document.fullscreenElement) document.exitFullscreen?.()
    else raiz.current?.requestFullscreen?.()
  }

  const enCurso = m?.parcial
  // La lectura del CMV necesita la inflación de INDEC, que sale a mitad del mes
  // siguiente: si el mes elegido no la tiene, se muestra el último mes completo.
  const lect = i >= 0 ? [...meses.slice(0, i + 1)].reverse().find((x) => !x.parcial && x.x_var_rel != null && x.g != null) : null
  const contra = ant ? `contra ${nombreDelMes(ant.mes)}` : ''

  return (
    <div className="te" ref={raiz}>
      <PageHeader
        title="Tablero ejecutivo"
        chips={['Toda la plataforma', 'Locales de Gastronomía']}
        sub={datos ? `Desde enero de 2025, con datos al ${fmtDateTime(datos.generado)}` : 'Los números macro de DCSMART, para presentar.'}
        actions={(
          <div className="te-acciones no-print">
            <button type="button" className="pyl-btn-sec" onClick={() => cargar(true)} disabled={cargando}>
              {cargando && datos ? 'Actualizando…' : 'Actualizar'}
            </button>
            <button type="button" className="pyl-btn-sec" onClick={presentar}>Pantalla completa</button>
            <button type="button" className="pyl-btn-pdf" onClick={() => window.print()} disabled={!datos}>Descargar PDF</button>
          </div>
        )}
      />

      {datos && <div className="te-filtros no-print"><SelectorMes mes={mes} onChange={setMes} /></div>}

      {error && <p className="login-err">{error}</p>}
      {(datos?.avisos || []).map((a) => <p key={a} className="te-aviso">{a}</p>)}

      {!datos && !error && (
        <div className="te-cargando">
          Armando el tablero con los datos de toda la plataforma. Tarda unos 15 segundos la primera vez.
        </div>
      )}

      {datos && !m && <div className="te-cargando">No hay datos para {fmtMesLargo(mes)}: el tablero arranca en enero de 2025.</div>}

      {m && (
        <>
          <h2 className="te-seccion">
            {fmtMesLargo(m.mes)}
            {enCurso && <span className="te-en-curso">en curso, hasta hoy</span>}
          </h2>

          <div className="te-kpis">
            <Kpi
              titulo="Ingresos (A)" color={COLOR.ingresos} valor={fmtPesosCorto(m.a)}
              lineas={enCurso ? ['El mes todavía no terminó'] : [
                m.a_var != null && `${pct(m.a_var, 1, { signo: true })} ${contra}`,
                m.a_var_real != null ? `${pct(m.a_var_real, 1, { signo: true })} descontada la inflación` : m.ipc == null && 'INDEC todavía no publicó la inflación del mes',
              ]}
            />
            <Kpi
              titulo="Egresos (B)" color={COLOR.egresos} valor={fmtPesosCorto(m.b)}
              lineas={enCurso ? ['El mes todavía no terminó'] : [
                m.b_var != null && `${pct(m.b_var, 1, { signo: true })} ${contra}`,
                m.ipc != null && `Inflación del mes: ${pct(m.ipc)}`,
              ]}
            />
            <Kpi
              titulo="Resultado (A − B)" valor={fmtPesosCorto(m.resultado)}
              lineas={[m.margen != null && `${pct(m.margen)} de los ingresos`]}
            />
            <Kpi
              titulo="Avión (C)" valor={pct(m.avion)}
              lineas={m.avion == null
                ? ['Sin Mis comprobantes subidos para este mes']
                : [`Ventas ${fmtPesosCorto(m.a_cubierto)} y facturado en ARCA ${fmtPesosCorto(m.emitidos)}`, `${fmtEntero(m.cuits_con_archivo)} CUITs con archivo`]}
            />
            <Kpi
              titulo="Deuda con proveedores (D)" color={COLOR.deuda} valor={fmtPesosCorto(m.d_saldo)}
              lineas={[
                `${fmtEntero(m.d_ops_impagas)} OPs sin pagar ${enCurso ? 'a hoy' : 'al cierre'}`,
                m.d_dias != null && `Se pagan a ${fmtDias(m.d_dias)} de la factura`,
              ]}
            />
            <Kpi
              titulo="CMV sobre ventas (X)" valor={pct(m.x)}
              lineas={[
                `Alimentos ${pct(m.x_alimentos)} y bebidas ${pct(m.x_bebidas)}`,
                m.x_var_rel != null && m.g != null && !enCurso && `Subió ${pct(m.x_var_rel, 1, { signo: true })}, la inflación de alimentos y bebidas fue ${pct(m.g)}`,
              ]}
            />
          </div>

          <div className="te-fila">
            <Tarjeta titulo="Ingresos, egresos y deuda" sub="Últimos 12 meses. La deuda es lo facturado y no pagado al cierre de cada mes.">
              <div className="te-grafico">
                <Chart
                  type="bar" data={graficoMontos} plugins={[etiquetasAlFinal]}
                  options={{
                    responsive: true, maintainAspectRatio: false, animation: false,
                    interaction: { mode: 'index', intersect: false },
                    layout: { padding: { right: 56 } },
                    plugins: { legend: leyenda, tooltip: tooltip(fmtPesosCorto) },
                    scales: { x: ejeX, y: { ...eje(millones), beginAtZero: true } },
                  }}
                />
              </div>
            </Tarjeta>
            <Tarjeta titulo="Variación mensual contra la inflación" sub="Cuánto subió o bajó cada mes contra el anterior. Inflación: INDEC, nivel general.">
              <div className="te-grafico">
                <Chart type="line" data={graficoVariacion} plugins={[etiquetasAlFinal]} options={opcionesLinea(porciento)} />
              </div>
            </Tarjeta>
          </div>

          <h2 className="te-seccion">Cómo se cobra y cómo se paga</h2>
          <div className="te-fila">
            <Tarjeta titulo="Parte de cada medio en los ingresos" sub="Últimos 12 meses, en porcentaje de los ingresos del mes.">
              <div className="te-grafico">
                <Chart
                  type="bar" data={graficoMezcla}
                  options={{
                    responsive: true, maintainAspectRatio: false, animation: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: { legend: leyenda, tooltip: tooltip(porciento) },
                    scales: { x: { ...ejeX, stacked: true }, y: { ...eje(porciento), stacked: true, max: 100, beginAtZero: true } },
                  }}
                />
              </div>
            </Tarjeta>
            <Tarjeta titulo={`Medios de ${fmtMesLargo(m.mes).toLowerCase()}`} sub="Tocá un medio para ver de qué se compone." className="te-card-medios">
              <div className="te-medios-par">
                <ListaMedios titulo="Cobros" lado={medios?.A} total={m.a} />
                <ListaMedios titulo="Pagos" lado={medios?.B} total={m.b} />
              </div>
            </Tarjeta>
          </div>

          <h2 className="te-seccion">CMV contra la inflación de alimentos y bebidas</h2>
          <div className="te-fila">
            <Tarjeta titulo="Suba del CMV sobre ventas y la inflación de sus rubros" sub="X = (CMV Alimentos + CMV Bebidas) / ventas. G = inflación de alimentos (01) y bebidas (02) de INDEC, pesada por el CMV de cada uno.">
              <div className="te-grafico">
                <Chart type="line" data={graficoCmv} plugins={[etiquetasAlFinal]} options={opcionesLinea(porciento)} />
              </div>
            </Tarjeta>
            <Tarjeta
              titulo={lect ? `Lectura de ${fmtMesLargo(lect.mes).toLowerCase()}` : 'Lectura del mes'}
              sub={lect && lect.mes !== m.mes ? (enCurso ? `${fmtMesLargo(m.mes)} está en curso: se muestra el último mes con todos los datos.` : `INDEC todavía no publicó la inflación de ${nombreDelMes(m.mes)}: se muestra el último mes con todos los datos.`) : null}
            >
              {!lect ? (
                <div className="te-vacio">Falta la inflación de INDEC o el CMV del mes anterior para comparar.</div>
              ) : (
                <div className="te-lectura">
                  <div className="te-lectura-fila">
                    <span>Suba del CMV sobre ventas</span><strong>{pct(lect.x_var_rel, 1, { signo: true })}</strong>
                  </div>
                  <div className="te-lectura-fila">
                    <span>Inflación de alimentos y bebidas</span><strong>{pct(lect.g, 2)}</strong>
                  </div>
                  <div className="te-lectura-fila destacada">
                    <span>Diferencia</span><strong>{puntos(lect.brecha, 1)}</strong>
                  </div>
                  <div className="te-lectura-sub">Proyectado a 12 meses con la variación de este mes</div>
                  <div className="te-lectura-fila">
                    <span>CMV sobre ventas</span><strong>{pct(lect.x_var_anual, 0, { signo: true })}</strong>
                  </div>
                  <div className="te-lectura-fila">
                    <span>Alimentos y bebidas</span><strong>{pct(lect.g_anual, 0, { signo: true })}</strong>
                  </div>
                  <div className="te-lectura-sub">En puntos contra el mes anterior</div>
                  <div className="te-lectura-fila">
                    <span>CMV sobre ventas</span><strong>{puntos(lect.x_var_pp)}</strong>
                  </div>
                  <div className="te-lectura-fila">
                    <span>Alimentos y bebidas</span><strong>{puntos(lect.g_var_pp)}</strong>
                  </div>
                </div>
              )}
            </Tarjeta>
          </div>

          <h2 className="te-seccion">La plataforma</h2>
          <div className="te-kpis">
            <Kpi
              titulo="Clientes" valor={`${fmtEntero(datos.plataforma.grupos_activos)} grupos`}
              lineas={[`${fmtEntero(datos.plataforma.locales_activos)} locales activos de Gastronomía`, `${fmtEntero(m.locales_operando)} cargaron cajas en ${nombreDelMes(m.mes)}`]}
            />
            <Kpi
              titulo="Cajas del mes" valor={fmtEntero(m.cajas)}
              lineas={[m.cajas ? `${pct(m.cajas_integracion / m.cajas, 0)} llegan solas desde Fudo y TapTap` : null]}
            />
            <Kpi
              titulo="OPs del mes" valor={fmtEntero(m.ops)}
              lineas={[m.ops ? `${pct(m.ops_ia / m.ops, 0)} cargadas con IA` : null]}
            />
            <Kpi
              titulo="Personas que cargan" valor={fmtEntero(m.personas_cliente)}
              lineas={['de los clientes, en cajas u OPs del mes', `y ${fmtEntero(m.personas_dc)} del equipo DC`]}
            />
          </div>
          <div className="te-fila te-fila-una">
            <Tarjeta titulo="Automatización" sub="Parte de las cajas que llegan por integración y de las OPs que se cargan con IA.">
              <div className="te-grafico te-grafico-bajo">
                <Chart type="line" data={graficoUso} plugins={[etiquetasAlFinal]} options={opcionesLinea(porciento, { beginAtZero: true, max: 100 })} />
              </div>
            </Tarjeta>
          </div>

          <h2 className="te-seccion">Mes a mes</h2>
          <section className="te-card te-tabla-card">
            <table className="te-tabla">
              <thead>
                <tr>
                  <th>Mes</th><th>Ingresos (A)</th><th>Var.</th><th>Egresos (B)</th><th>Var.</th><th>Resultado</th>
                  <th>Inflación (I)</th><th>Avión (C)</th><th>Deuda (D)</th><th>Días de pago</th>
                  <th>CMV / ventas (X)</th><th>Alim. y beb. (G)</th><th>Diferencia</th><th>Cajas</th><th>OPs</th>
                </tr>
              </thead>
              <tbody>
                {[...meses].reverse().map((x) => (
                  <tr key={x.mes} className={(x.mes === mes ? 'activo ' : '') + (x.parcial ? 'parcial' : '')} onClick={() => setMes(x.mes)}>
                    <td>{mesCorto(x.mes)}{x.parcial ? ' (en curso)' : ''}</td>
                    <td>{fmtPesosCorto(x.a)}</td>
                    <td>{x.parcial ? '' : pct(x.a_var, 1, { signo: true })}</td>
                    <td>{fmtPesosCorto(x.b)}</td>
                    <td>{x.parcial ? '' : pct(x.b_var, 1, { signo: true })}</td>
                    <td>{fmtPesosCorto(x.resultado)}</td>
                    <td>{pct(x.ipc)}</td>
                    <td>{pct(x.avion)}</td>
                    <td>{fmtPesosCorto(x.d_saldo)}</td>
                    <td>{x.d_dias == null ? '—' : fmtEntero(x.d_dias)}</td>
                    <td>{pct(x.x)}</td>
                    <td>{pct(x.g, 2)}</td>
                    <td>{x.parcial ? '' : puntos(x.brecha, 1)}</td>
                    <td>{fmtEntero(x.cajas)}</td>
                    <td>{fmtEntero(x.ops)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <details className="te-como">
            <summary>Cómo se calcula cada número</summary>
            <ul>
              <li><b>Ingresos (A)</b>: el total de las cajas, por fecha de inicio, más las OPs de ingreso del rubro Ventas, por fecha de factura. Solo locales de Gastronomía.</li>
              <li><b>Egresos (B)</b>: las OPs de egreso por fecha de factura, sin Caja Mayor (CM) ni Stock (STK). Las notas de crédito restan.</li>
              <li><b>Avión (C)</b>: (ingresos − lo facturado en ARCA) / ingresos, con los comprobantes emitidos de Mis comprobantes. Se compara solo en los días y CUITs que tienen el archivo subido; las notas de crédito restan. Hay datos desde noviembre de 2026.</li>
              <li><b>Deuda (D)</b>: las OPs de egreso facturadas hasta el fin del mes y no pagadas a esa fecha. Los días de pago son el promedio entre la factura y el pago de las OPs pagadas en el mes (se descartan fechas fuera de 60 días antes y un año después).</li>
              <li><b>Inflación (I)</b>: variación mensual del IPC nacional de INDEC, nivel general.</li>
              <li><b>CMV sobre ventas (X)</b>: (CMV Alimentos + CMV Bebidas) / (cajas + OPs del rubro Ventas), por período. <b>G</b>: la inflación de Alimentos (01) y de Bebidas alcohólicas (02) de INDEC, pesada por el CMV de cada rubro en el mes. La diferencia compara la suba de X contra G; la proyección a 12 meses compone la variación del mes.</li>
              <li><b>Cobros por medio</b>: el efectivo del cajón (sin lo de apps cobrado en efectivo, que va en Aplicaciones), los cobros de cada caja y las OPs de ventas. "Otros" junta otros medios, lo que no tiene medio y la diferencia de cuadre de las cajas, para que la suma dé el total. El banco de las transferencias no está en los datos.</li>
              <li><b>Plataforma</b>: grupos y locales activos de Gastronomía; las cajas que llegan solas son las de Fudo y TapTap; las personas que cargan son las que crearon cajas u OPs en el mes.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  )
}
