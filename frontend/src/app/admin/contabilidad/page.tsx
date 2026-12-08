'use client';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANCHOS_DE_COLUMNA,
  comoTexto,
  filasParaExcel,
  nombreDelArchivo,
} from '@/lib/lista-de-proximos-cobros.mjs';
import { api } from '@/lib/api';
import { toast } from '@/components/Toast';
import { GastosOperativosMeses } from '@/components/contabilidad/GastosOperativosMeses';
import { PuntoDeEquilibrio } from '@/components/contabilidad/PuntoDeEquilibrio';
import { AnalisisFinanciero } from '@/components/contabilidad/AnalisisFinanciero';
import {
  SelectorPeriodo,
  diaEnPeriodo,
  diaPorDefectoDelPeriodo,
  esMes,
  nombreDePeriodo,
  periodoActual,
} from '@/components/SelectorPeriodo';
import {
  PanoramaPeriodo,
  money,
  type Panorama,
} from '@/components/contabilidad/PanoramaPeriodo';

// CONTABILIDAD — Fases 1-2. Ingresos (real por transacción) + Conciliación +
// Egresos (fijo/%, pagos parciales, "por revisar") + Gastos operativos
// (recurrentes). Los demás apartados llegan en fases siguientes; quedan como
// "próximamente". Lee/escribe /admin/contabilidad/*.

type Row = {
  id: string; gateway: string; externalTxId: string; brandName: string | null;
  isFirstPayment: boolean; grossUsd: number; gatewayFeeUsd: number; taxUsd: number;
  netExpectedUsd: number; netReceivedUsd: number | null; differenceUsd: number | null;
  reconStatus: 'PENDING' | 'RECONCILED' | 'REVIEW'; saleDate: string; note?: string | null;
  category: string | null; status: string; refundedAt: string | null;
  planPeriodicity: string | null; productName: string | null; tenantId: string | null;
  /** Negocios del grupo cuando el cobro es de un grupo empresarial. */
  negociosDelGrupo?: string[];
};
/** Para buscar sin que importen mayúsculas ni tildes. */
const sinTildes = (t: string) => t.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

type Resumen = {
  count: number; grossUsd: number; gatewayFeeUsd: number; taxUsd: number;
  netExpectedUsd: number; netReceivedUsd: number; pendingRecon: number; inReview: number;
  refundedUsd?: number; refundedCount?: number;
  intermediadoUsd?: number; intermediadoCount?: number;
  porCategoria?: Record<string, { count: number; grossUsd: number }>;
};
/** La cadena completa de un ingreso: pasarela → negocio → plan → comisiones. */
type Traza = {
  ingreso: { id: string; fecha: string; periodo: string | null; categoria: string | null; estado: string; devueltoEl: string | null; bruto: number; feePasarela: number; impuesto: number; netoEsperado: number; netoRecibido: number | null; conciliacion: string };
  origen: { pasarela: string; referencia: string; productoEnLaPasarela: string | null; moneda: string | null };
  negocio: { id: string; nombre: string; correo: string; estado: string; marca: string; plan: string | null; periodicidad: string | null; precioPactado: number | null; proximoCobro: string | null } | null;
  comisiones: Array<{ id: string; beneficiario: string | null; codigo: string | null; rol: string | null; generada: number; pagada: number; estado: string; estadoDePago: string; fechaDeGeneracion: string | null; fechaDePago: string | null }>;
};
type Cat = { id: string; name: string; slug: string; color: string | null; active: boolean };
type Exp = { id: string; concept: string; categoryId: string | null; supplier: string | null; amountUsd: number; amountPaidUsd: number; outstandingUsd: number; status: string; method: string | null; expenseDate: string; pctRate: number | null; pctBase: number | null; receiptUrl: string | null };
type ExpResumen = { count: number; totalUsd: number; paidUsd: number; outstandingUsd: number; pending: number };
type Rec = { id: string; concept: string; categoryId: string | null; supplier: string | null; amountUsd: number; periodicity: string; active: boolean; nextDueDate: string | null };
type PEmp = { id: string; name: string; role: string | null; payType: string | null; amountUsd: number; periodicity: string; active: boolean };
type PRun = { id: string; periodLabel: string; totalUsd: number; amountPaidUsd: number; outstandingUsd: number; status: string; itemCount: number; createdAt: string; paidAt: string | null; periodStart?: string | null; periodEnd?: string | null };
type PResumen = { colaboradores: number; nominaProximaUsd: number; pendienteUsd: number; pagadaUsd: number };
type PItem = { id: string; employeeId?: string | null; employeeName: string; role: string | null; baseUsd: number; bonusUsd: number; deductionUsd: number; totalUsd: number };
type Mov = { date: string; kind: 'INGRESO' | 'EGRESO'; category: string; concept: string; party: string | null; grossUsd: number | null; debitUsd: number; creditUsd: number; balanceUsd: number; status: string; reference: string | null; hasReceipt: boolean };
type MovResp = { movements: Mov[]; summary: { ingresosUsd: number; egresosUsd: number; saldoUsd: number; count: number } };

const fmtDate = (s: string) => new Date(s).toLocaleDateString('es-CO', { day: '2-digit', month: 'short' });

const GATEWAY_BDG: Record<string, string> = { HOTMART: 'bg-slate-100 text-slate-700', STRIPE: 'bg-indigo-100 text-indigo-700', CROSS: 'bg-blue-100 text-blue-700', WHOP: 'bg-orange-100 text-orange-700', MANUAL: 'bg-amber-100 text-amber-800', MERCADOPAGO: 'bg-sky-100 text-sky-700' };
const RECON_BDG: Record<string, { cls: string; label: string }> = { RECONCILED: { cls: 'bg-emerald-100 text-emerald-700', label: 'Conciliado' }, REVIEW: { cls: 'bg-amber-100 text-amber-800', label: 'Revisar' }, PENDING: { cls: 'bg-slate-200 text-slate-600', label: 'Sin conciliar' } };
/** Clase de ingreso. `null` es una fila anterior a que existiera la columna. */
const CAT_BDG: Record<string, { cls: string; label: string }> = {
  NUEVA: { cls: 'bg-violet-100 text-violet-700', label: 'Venta nueva' },
  RENOVACION: { cls: 'bg-blue-100 text-blue-700', label: 'Renovación' },
  UPGRADE: { cls: 'bg-amber-100 text-amber-800', label: 'Upgrade' },
  OTRO: { cls: 'bg-slate-100 text-slate-700', label: 'Otro ingreso' },
  MARCA_BLANCA: { cls: 'bg-marca-blanca-soft text-marca-blanca-ink', label: 'Marca blanca' },
};
/** Estado del dinero. Solo PAGADO suma; el resto se ve pero no cuenta. */
const ESTADO_BDG: Record<string, { cls: string; label: string }> = {
  PAGADO: { cls: 'bg-emerald-100 text-emerald-700', label: 'Pagado' },
  REEMBOLSADO: { cls: 'bg-red-100 text-red-700', label: 'Reembolsado' },
  CANCELADO: { cls: 'bg-slate-200 text-slate-600', label: 'Cancelado' },
  EN_REVISION: { cls: 'bg-amber-100 text-amber-800', label: 'En revisión' },
  // Pasa por Clubify pero es de otro (automatizaciones de una marca blanca).
  INTERMEDIADO: { cls: 'bg-orange-100 text-orange-800', label: 'Servicio adicional' },
};
const EXP_BDG: Record<string, { cls: string; label: string }> = { PAID: { cls: 'bg-emerald-100 text-emerald-700', label: 'Pagado' }, PARTIAL: { cls: 'bg-blue-100 text-blue-700', label: 'Parcial' }, REVIEW: { cls: 'bg-amber-100 text-amber-800', label: 'Por revisar' }, PENDING: { cls: 'bg-slate-200 text-slate-600', label: 'Pendiente' } };

type Tab = 'resumen' | 'ingresos' | 'conciliacion' | 'egresos' | 'gastos' | 'nomina' | 'comisiones' | 'cobros' | 'movimientos' | 'cierres';
type Comisiones = {
  period: string; totalUsd: number; pagadoUsd: number; pendienteUsd: number; count: number;
  porBeneficiario: Array<{ code: string; nombre: string; rol: string; totalUsd: number; pagadoUsd: number; pendienteUsd: number; count: number }>;
};
/** Las comisiones repartidas por CORTE, que es como se pagan (cada 15 días). */
type CorteComisiones = {
  code: string; cutoffDate: string; periodStart: string | null; periodEnd: string | null;
  status: string; paymentDate: string | null; receivedAt: string | null;
  count: number; totalUsd: number; pagadoUsd: number; pendienteUsd: number;
  // `pagadoEl`, `comprobanteUrl` y `referencia` salen de la transferencia real
  // a esa persona en ese corte: cuadrar contra el banco necesita el respaldo,
  // no solo el monto.
  personas: Array<{ code: string; nombre: string; rol: string; count: number; totalUsd: number; pagadoUsd: number; pendienteUsd: number; pagadoEl: string | null; comprobanteUrl: string | null; referencia: string | null }>;
};
type CortesDeComisiones = {
  period: string; cortes: CorteComisiones[]; totalCortesUsd: number; pagadoCortesUsd: number;
  sinCorte: { count: number; totalUsd: number };
};
type CobroProximo = { tenantId: string | null; groupId: string | null; negocio: string; esGrupo: boolean; fechaCobro: string | null; plan: string; periodicidad: string; montoUsd: number; metodo: string; ultimoPago: string | null; estado: string };
type Cobros = { dias: number; resumen: { proximos: { count: number; amountUsd: number }; procesados: { count: number; amountUsd: number }; noProcesados: { count: number; amountUsd: number } }; filas: CobroProximo[] };
type Cierre = { id: string; period: string; scope: string; grossUsd: string | number; feeTaxUsd: string | number; netUsd: string | number; egresosUsd: string | number; nominaUsd: string | number; comisionesUsd: string | number; socioUsd?: string | number; utilidadUsd: string | number; note: string | null; closedAt: string };
const EXP_STATUS_LABEL: Record<string, string> = { PAID: 'Pagado', PARTIAL: 'Parcial', PENDING: 'Pendiente' };
/** Lo que devuelve la conciliación: qué falta, qué se devolvió y qué no cuadra. */
type InformeConciliacion = {
  simulado: boolean;
  revisados: number;
  yaEstaban: number;
  creados: Array<{ gateway: string; externalTxId: string; grossUsd: number; saleDate: string; tenant: string | null; categoria: string; fuente: string }>;
  devueltos: Array<{ externalTxId: string; estado: string }>;
  adoptados: Array<{ de: string; a: string; brandName: string | null }>;
  enDisputa: string[];
  sinResolver: Array<{ gateway: string; externalTxId: string; motivo: string; pista: string | null }>;
  /** Apuntes del libro que ninguna pasarela respalda. */
  sinRespaldo: Array<{ gateway: string; externalTxId: string; grossUsd: number; saleDate: string; brandName: string | null; nota: string | null }>;
  /** Cobros reconstruidos a mano (mayo/junio): no hay evento de pasarela de esa
   *  época, así que no son un descuadre. Van aparte del aviso de arriba. */
  reconstruidos?: Array<{ gateway: string; externalTxId: string; grossUsd: number; saleDate: string; brandName: string | null; nota: string | null }>;
};

export default function ContabilidadPage() {
  // Se entra por el Resumen: las métricas del período son lo primero que se ve.
  const [tab, setTab] = useState<Tab>('resumen');
  const [scope, setScope] = useState<'clubify' | 'all'>('clubify');
  const [loading, setLoading] = useState(true);
  /**
   * A qué período y alcance pertenecen las cifras que hay ahora en el estado.
   *
   * EL FALLO (2026-09-12, Javier: «en mayo carga los montos y luego los
   * quita»): al elegir otro mes, React repinta con el período NUEVO y los
   * datos VIEJOS —el efecto que dispara la carga corre DESPUÉS del render—,
   * así que durante un frame se ven los montos de septiembre bajo el título
   * de mayo. Con mayo, que está vacío, se lee como si el módulo cargara las
   * cifras y luego las borrara.
   *
   * No se arregla con un `setLoading(true)` antes, porque el problema es el
   * orden del render, no el de la petición: mientras esto no coincida con lo
   * que se está mirando, no se pinta ninguna cifra.
   */
  const [vistaCargada, setVistaCargada] = useState<string | null>(null);
  /** Descarta respuestas que llegan tarde: solo manda la última petición. */
  const ultimaPeticion = useRef(0);

  const [resumen, setResumen] = useState<Resumen | null>(null);
  // Resumen SIN período, solo para avisar de lo que quedó pendiente en otros
  // meses. No se mezcla con las cifras del período: únicamente dice que existe.
  const [pendienteGlobal, setPendienteGlobal] = useState<Resumen | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [edit, setEdit] = useState<{ id: string; value: string } | null>(null);

  // Filtros de la pestaña Ingresos. Se aplican en memoria sobre lo que ya trajo
  // el período: son pocos cientos de filas y así el filtro responde al instante.
  const [filtroCat, setFiltroCat] = useState('');
  const [filtroGw, setFiltroGw] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');
  const [buscaIngreso, setBuscaIngreso] = useState('');
  const [traza, setTraza] = useState<Traza | null>(null);
  const [cargandoTraza, setCargandoTraza] = useState(false);
  const [informe, setInforme] = useState<InformeConciliacion | null>(null);
  const [conciliando, setConciliando] = useState(false);

  const [cats, setCats] = useState<Cat[]>([]);
  const [exps, setExps] = useState<Exp[]>([]);
  const [expResumen, setExpResumen] = useState<ExpResumen | null>(null);
  const [recs, setRecs] = useState<Rec[]>([]);
  const [showEgreso, setShowEgreso] = useState(false);
  const [showRec, setShowRec] = useState(false);
  const [payFor, setPayFor] = useState<Exp | null>(null);

  const [emps, setEmps] = useState<PEmp[]>([]);
  const [runs, setRuns] = useState<PRun[]>([]);
  const [pRes, setPRes] = useState<PResumen | null>(null);
  const [showEmp, setShowEmp] = useState(false);
  const [editEmp, setEditEmp] = useState<PEmp | null>(null);
  const [showGen, setShowGen] = useState(false);
  const [payRun, setPayRun] = useState<PRun | null>(null);
  const [detailRun, setDetailRun] = useState<string | null>(null);

  const [mov, setMov] = useState<MovResp | null>(null);
  const [movKind, setMovKind] = useState<'' | 'INGRESO' | 'EGRESO'>('');
  const [panorama, setPanorama] = useState<Panorama | null>(null);
  const [comisiones, setComisiones] = useState<Comisiones | null>(null);
  const [cortesCom, setCortesCom] = useState<CortesDeComisiones | null>(null);
  const [corteAbierto, setCorteAbierto] = useState<string | null>(null);
  const [cobros, setCobros] = useState<Cobros | null>(null);
  // Ventana de los próximos cobros: días hacia adelante, no un período contable.
  const [diasCobros, setDiasCobros] = useState(30);
  /** Confirmación de que la lista se copió. Sin ella no se sabe si pasó algo. */
  const [copiado, setCopiado] = useState(false);
  /** El Excel tarda un momento la primera vez: se carga la librería. */
  const [bajando, setBajando] = useState(false);

  /**
   * La lista de próximos cobros, lista para pegarle a Samu.
   *
   * `navigator.clipboard` no existe fuera de https y puede estar bloqueado, así
   * que hay respaldo: si falla, se abre un prompt con el texto seleccionable.
   * Perder el recado por un permiso del navegador no es una opción.
   */
  async function copiarProximosCobros() {
    if (!cobros) return;
    const texto = comoTexto(cobros.filas, { dias: cobros.dias });
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      window.prompt('Copia la lista con Ctrl+C:', texto);
    }
  }

  /**
   * El mismo recorte, en un Excel de verdad.
   *
   * La librería se carga con `import()` DENTRO del click, no arriba: son ~1,8
   * MB que no tienen por qué viajar en el paquete de todo el que abre
   * Contabilidad y nunca exporta. Se descarga la primera vez que alguien
   * pulsa, y el navegador la cachea.
   */
  async function descargarProximosCobros() {
    if (!cobros) return;
    setBajando(true);
    try {
      // `/browser` explícito: el paquete no tiene entrada raíz, solo
      // `./node`, `./browser` y `./universal`. La de node pide `fs`.
      const { default: writeXlsxFile } = await import('write-excel-file/browser');
      // En el navegador devuelve `{ toBlob, toFile }`: el nombre del archivo
      // va en `toFile`, no en las opciones de la hoja.
      await writeXlsxFile(filasParaExcel(cobros.filas), {
        columns: ANCHOS_DE_COLUMNA,
        sheet: 'Próximos cobros',
        // Con las filas fijas, al bajar por la lista la cabecera se queda a la
        // vista: con 90 días son muchos negocios.
        stickyRowsCount: 1,
      }).toFile(nombreDelArchivo());
    } catch {
      // Si la librería no carga (red caída, bloqueo), no se deja al usuario
      // sin nada: la lista de texto es la misma información.
      await copiarProximosCobros();
    } finally {
      setBajando(false);
    }
  }
  const [cierres, setCierres] = useState<Cierre[]>([]);
  // El período contable manda sobre TODO el módulo, no sobre una pestaña.
  // Arranca en el mes en curso y se lee de la URL al montar (no en el
  // useState, que también corre en el prerender del servidor y ahí no hay
  // `window`); así un enlace a ?periodo=2026-08 abre agosto.
  const [periodo, setPeriodo] = useState<string>(periodoActual);
  // DOS NIVELES (Software Clubify 17, 2026-11-27): Contabilidad abre con el
  // «Análisis financiero» de todos los meses, sin pestañas ni mes elegido; al
  // entrar a un mes se ve la pantalla de siempre. Un enlace con ?periodo= (los
  // que ya existen desde otras pantallas) sigue abriendo directo ese mes.
  const [nivel, setNivel] = useState<'general' | 'mes'>('general');
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get('periodo');
    if (p) {
      setPeriodo(p);
      setNivel('mes');
    }
  }, []);
  const cambiarPeriodo = useCallback((p: string) => {
    setPeriodo(p);
    // replaceState y no push: cambiar de mes no es navegar, y llenar el
    // historial obligaría a dar diez veces atrás para salir del módulo.
    const url = new URL(window.location.href);
    url.searchParams.set('periodo', p);
    window.history.replaceState(null, '', url);
  }, []);

  const load = useCallback(async () => {
    const mia = ++ultimaPeticion.current;
    setLoading(true);
    try {
      // `q` va en TODAS: el módulo entero muestra un solo período. Las que no
      // lo llevan son las que no pertenecen a un mes — las categorías, los
      // gastos recurrentes (plantillas) y los colaboradores (las personas que
      // hay hoy) — y los cierres, que son la lista de meses ya cerrados.
      const q = `scope=${scope}&period=${encodeURIComponent(periodo)}`;
      const [r, list, c, e, er, rc, em, ru, pr, mv, rep, ci, global, com, cob, cortesC] = await Promise.all([
        api<Resumen>(`/admin/contabilidad/ingresos/resumen?${q}`).catch(() => null),
        api<Row[]>(`/admin/contabilidad/ingresos?${q}`).catch(() => []),
        api<Cat[]>(`/admin/contabilidad/categorias`).catch(() => []),
        api<Exp[]>(`/admin/contabilidad/egresos?${q}`).catch(() => []),
        api<ExpResumen>(`/admin/contabilidad/egresos/resumen?${q}`).catch(() => null),
        api<Rec[]>(`/admin/contabilidad/gastos-recurrentes?scope=${scope}`).catch(() => []),
        api<PEmp[]>(`/admin/contabilidad/nomina/colaboradores?scope=${scope}`).catch(() => []),
        api<PRun[]>(`/admin/contabilidad/nomina/cortes?${q}`).catch(() => []),
        api<PResumen>(`/admin/contabilidad/nomina/resumen?${q}`).catch(() => null),
        api<MovResp>(`/admin/contabilidad/movimientos?${q}${movKind ? `&kind=${movKind}` : ''}`).catch(() => null),
        api<Panorama>(`/admin/contabilidad/panorama?${q}`).catch(() => null),
        api<Cierre[]>(`/admin/contabilidad/cierres?scope=${scope}`).catch(() => []),
        api<Resumen>(`/admin/contabilidad/ingresos/resumen?scope=${scope}&period=todo`).catch(() => null),
        api<Comisiones>(`/admin/contabilidad/comisiones?period=${encodeURIComponent(periodo)}`).catch(() => null),
        api<Cobros>(`/admin/contabilidad/proximos-cobros?dias=${diasCobros}`).catch(() => null),
        // Las mismas comisiones, pero por corte: es lo que de verdad se paga.
        api<CortesDeComisiones>(`/admin/contabilidad/comisiones/cortes?period=${encodeURIComponent(periodo)}`).catch(() => null),
      ]);
      // Una respuesta que llega después de haber cambiado de mes NO se pinta:
      // dejaría las cifras de un período bajo el título de otro, que es el
      // mismo error de fondo que el parpadeo de arriba.
      if (mia !== ultimaPeticion.current) return;
      setPendienteGlobal(global); setComisiones(com); setCobros(cob); setCortesCom(cortesC);
      setResumen(r); setRows((list ?? []) as Row[]); setCats((c ?? []) as Cat[]);
      setExps((e ?? []) as Exp[]); setExpResumen(er); setRecs((rc ?? []) as Rec[]);
      setEmps((em ?? []) as PEmp[]); setRuns((ru ?? []) as PRun[]); setPRes(pr);
      setMov(mv); setPanorama(rep); setCierres((ci ?? []) as Cierre[]);
      setVistaCargada(`${scope}|${periodo}`);
    } finally {
      if (mia === ultimaPeticion.current) setLoading(false);
    }
  }, [scope, movKind, periodo, diasCobros]);
  useEffect(() => { void load(); }, [load]);

  // Si el período es el mes que está corriendo, hay que decirlo: comparado con
  // el mes anterior COMPLETO siempre va a salir hundido, y sin este aviso la
  // caída se lee como que el negocio se cayó y no como que el mes va por el día 4.
  // «Eliminar de por vida» (Sara): la ficha desaparece y ya no entra en los
  // pagos nuevos; lo que ya se le pagó se queda en sus cortes.
  async function eliminarColaborador(e: PEmp) {
    if (!window.confirm(`¿Eliminar a ${e.name}? Deja de aparecer y no entra en los próximos pagos. Lo que ya se le pagó se conserva.`)) return;
    const r = await api<{ ok: boolean }>(`/admin/contabilidad/nomina/colaboradores/${e.id}`, { method: 'DELETE' }).catch(() => null);
    if (r?.ok) { toast('Colaborador eliminado'); void load(); } else toast('No se pudo eliminar');
  }

  const mesEnCurso = useMemo(() => {
    if (periodo !== periodoActual()) return null;
    const h = new Date();
    return { dia: h.getDate(), total: new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate() };
  }, [periodo]);

  const catName = useMemo(() => Object.fromEntries(cats.map((c) => [c.id, c.name])), [cats]);

  async function conciliar(id: string, value: string) {
    const net = Number(value.replace(',', '.'));
    if (!Number.isFinite(net)) { toast('Escribe un monto válido'); return; }
    const res = await api<{ ok: boolean; reconStatus?: string; differenceUsd?: number }>(`/admin/contabilidad/ingresos/${id}/conciliar`, { method: 'PATCH', body: JSON.stringify({ netReceivedUsd: net }) }).catch(() => null);
    if (res?.ok) { toast(res.reconStatus === 'RECONCILED' ? 'Conciliado ✅' : `Guardado · dif ${money(res.differenceUsd ?? 0)}`); setEdit(null); void load(); }
    else toast('No se pudo conciliar');
  }
  const conciliables = rows.filter((r) => r.reconStatus !== 'RECONCILED');

  // Los ingresos que pasan los filtros de la pestaña.
  const ingresosVisibles = useMemo(() => {
    const q = sinTildes(buscaIngreso.trim());
    return rows.filter((r) => {
      if (filtroCat && (r.category ?? '') !== filtroCat) return false;
      if (filtroGw && r.gateway !== filtroGw) return false;
      if (filtroEstado && (r.status || 'PAGADO') !== filtroEstado) return false;
      if (!q) return true;
      // Un cobro de grupo va a nombre del grupo: también se encuentra por el
      // de cualquiera de sus negocios, y con o sin tildes («Mistika» halla
      // «Místika»). Sin esto Sara buscó a Grupo Mística y no lo vio.
      return [r.brandName, r.productName, r.externalTxId, ...(r.negociosDelGrupo ?? [])].some((t) =>
        sinTildes(t ?? '').includes(q),
      );
    });
  }, [rows, filtroCat, filtroGw, filtroEstado, buscaIngreso]);

  /** Abre la cadena completa de un ingreso: pasarela → negocio → comisiones. */
  async function verTraza(id: string) {
    setCargandoTraza(true);
    const t = await api<Traza>(`/admin/contabilidad/ingresos/${id}/trazabilidad`).catch(() => null);
    setCargandoTraza(false);
    if (!t) { toast('No se pudo abrir la trazabilidad'); return; }
    setTraza(t);
  }

  /**
   * Pide al backend que revise las pasarelas y escriba lo que falte.
   *
   * Primero SIMULA y enseña qué haría: aplicar a ciegas sobre contabilidad es
   * exactamente lo que no debe poder hacerse desde un botón.
   */
  async function conciliarIngresos(aplicar: boolean) {
    setConciliando(true);
    const r = await api<InformeConciliacion>(
      `/admin/contabilidad/conciliar-ingresos${aplicar ? '' : '?simular=1'}`,
      { method: 'POST' },
    ).catch(() => null);
    setConciliando(false);
    if (!r) { toast('No se pudo conciliar'); return; }
    setInforme(r);
    if (aplicar) {
      toast(
        r.creados.length
          ? `${r.creados.length} ${r.creados.length === 1 ? 'ingreso recuperado' : 'ingresos recuperados'} ✅`
          : 'Todo estaba ya en el libro ✅',
      );
      void load();
    }
  }
  // Lo que quedó pendiente FUERA del período que se está viendo. Sin esto, un
  // cobro sin conciliar de agosto se volvería invisible en septiembre y nadie
  // volvería a por él.
  const pendientesDelPeriodo = (resumen?.pendingRecon ?? 0) + (resumen?.inReview ?? 0);
  const sinConciliarFuera = Math.max(
    0,
    (pendienteGlobal?.pendingRecon ?? 0) + (pendienteGlobal?.inReview ?? 0) - pendientesDelPeriodo,
  );

  async function cerrarMes() {
    // Se cierra el MES: un trimestre o un año no son períodos contables que se
    // congelen, son formas de mirar meses que ya existen.
    if (!esMes(periodo)) { toast('Elige un mes para poder cerrarlo'); return; }
    const r = await api(`/admin/contabilidad/cierres`, { method: 'POST', body: JSON.stringify({ period: periodo, scope }) }).catch(() => null);
    if (r) { toast(`${nombreDePeriodo(periodo)} cerrado ✅`, 'success'); void load(); } else toast('No se pudo cerrar el mes', 'error');
  }
  async function reabrirMes(id: string, period: string) {
    if (!window.confirm(`¿Reabrir ${period}? Se borra el cierre y se podrá recalcular.`)) return;
    await api(`/admin/contabilidad/cierres/${id}`, { method: 'DELETE' }).catch(() => null);
    toast(`${period} reabierto`, 'success'); void load();
  }

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">Contabilidad <span className="page-crumb">/ Centro financiero</span></h1>
        <div className="inline-flex bg-bg2 border border-line rounded-pill p-1">
          <button onClick={() => setScope('clubify')} className={`px-3 py-1.5 rounded-pill text-xs font-semibold ${scope === 'clubify' ? 'bg-white shadow-sm2 text-ink' : 'text-mute'}`}>Clubify</button>
          <button onClick={() => setScope('all')} className={`px-3 py-1.5 rounded-pill text-xs font-semibold ${scope === 'all' ? 'bg-white shadow-sm2 text-ink' : 'text-mute'}`}>Todas las marcas</button>
        </div>
      </div>

      {nivel === 'general' ? (
        <AnalisisFinanciero
          scope={scope}
          onIrAMes={(p) => {
            cambiarPeriodo(p);
            setTab('resumen');
            setNivel('mes');
          }}
        />
      ) : (
      <>
      <button
        type="button"
        onClick={() => {
          setNivel('general');
          // Sin ?periodo= en la URL: recargar vuelve a la vista general.
          const url = new URL(window.location.href);
          url.searchParams.delete('periodo');
          window.history.replaceState(null, '', url);
        }}
        className="text-sm font-semibold text-brand hover:underline mb-3"
      >
        ← Volver al análisis financiero
      </button>

      {/* El período contable manda sobre todo lo de abajo. */}
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <SelectorPeriodo valor={periodo} onChange={cambiarPeriodo} />
        <span className="text-xs text-mute">
          Todo lo que ves abajo es de <strong className="text-ink capitalize">{nombreDePeriodo(periodo)}</strong>.
          {mesEnCurso && <> · <strong className="text-ink">mes en curso</strong>, día {mesEnCurso.dia} de {mesEnCurso.total}</>}
        </span>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 mb-4 border-b border-line2 overflow-x-auto">
        {([['resumen', 'Resumen'], ['ingresos', 'Ingresos'], ['conciliacion', `Conciliación${resumen && resumen.pendingRecon + resumen.inReview > 0 ? ` (${resumen.pendingRecon + resumen.inReview})` : ''}`], ['egresos', 'Egresos'], ['gastos', 'Gastos operativos'], ['nomina', 'Nómina'], ['comisiones', 'Comisiones'], ['cobros', 'Próximos cobros'], ['movimientos', 'Movimientos'], ['cierres', 'Cierres']] as [Tab, string][]).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} className={`px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px whitespace-nowrap ${tab === id ? 'border-brand text-brand' : 'border-transparent text-mute hover:text-ink'}`}>{label}</button>
        ))}
      </div>

      {loading || vistaCargada !== `${scope}|${periodo}` ? (
        <div className="card card-pad text-center text-mute">Cargando…</div>
      ) : (
        <>
          {/* ===== INGRESOS / CONCILIACIÓN ===== */}
          {(tab === 'ingresos' || tab === 'conciliacion') && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
              <Kpi lbl="Ventas realizadas" dot="#22C55E" val={money(resumen?.grossUsd ?? 0)} sub={`${resumen?.count ?? 0} cobros${resumen?.intermediadoUsd ? ` · aparte ${money(resumen.intermediadoUsd)} de servicios adicionales` : ''}`} />
              <Kpi lbl="Fee + impuestos" dot="#DC2626" val={money((resumen?.gatewayFeeUsd ?? 0) + (resumen?.taxUsd ?? 0))} sub={`fee ${money(resumen?.gatewayFeeUsd ?? 0)} · imp ${money(resumen?.taxUsd ?? 0)}`} />
              <Kpi lbl="Neto esperado" dot="#2563EB" val={money(resumen?.netExpectedUsd ?? 0)} sub="después de deducciones" />
              <Kpi lbl="Neto recibido" dot="#16A34A" val={money(resumen?.netReceivedUsd ?? 0)} sub={`${resumen?.pendingRecon ?? 0} sin conciliar · ${resumen?.inReview ?? 0} a revisar`} />
            </div>
          )}

          {tab === 'ingresos' && (rows.length === 0 ? <EmptyState what="ingresos" /> : (
            <>
            {/* Filtros de la pestaña. El período lo manda el selector de arriba;
                aquí se afina por clase, pasarela y estado, que es como se busca
                «cuánto vino de renovaciones por Hotmart». */}
            <div className="flex items-center gap-2 mb-3 flex-wrap">
              <select value={filtroCat} onChange={(e) => setFiltroCat(e.target.value)} className="input h-9 text-sm w-auto">
                <option value="">Todas las clases</option>
                {Object.entries(CAT_BDG).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <select value={filtroGw} onChange={(e) => setFiltroGw(e.target.value)} className="input h-9 text-sm w-auto">
                <option value="">Todas las pasarelas</option>
                {[...new Set(rows.map((r) => r.gateway))].sort().map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
              <select value={filtroEstado} onChange={(e) => setFiltroEstado(e.target.value)} className="input h-9 text-sm w-auto">
                <option value="">Todos los estados</option>
                {Object.entries(ESTADO_BDG).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <input value={buscaIngreso} onChange={(e) => setBuscaIngreso(e.target.value)} placeholder="Buscar negocio o referencia…" className="input h-9 text-sm w-auto flex-1 min-w-[200px]" />
              {ingresosVisibles.length !== rows.length && (
                <span className="text-xs text-mute">{ingresosVisibles.length} de {rows.length}</span>
              )}
            </div>
            <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[1250px]">
              <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                {['Fecha', 'Negocio', 'Clase', 'Periodicidad', 'Pasarela', 'Referencia'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
                {['Venta realizada', 'Fee', 'Impuesto', 'Neto esp.', 'Neto recib.', 'Dif.'].map((h) => <th key={h} className="px-4 py-3 font-semibold text-right">{h}</th>)}
                <th className="px-4 py-3 font-semibold">Estado</th>
                <th className="px-4 py-3 font-semibold">Conciliación</th>
                <th className="px-4 py-3" />
              </tr></thead>
              <tbody>{ingresosVisibles.map((r) => {
                const devuelto = !!r.status && r.status !== 'PAGADO';
                const cat = CAT_BDG[r.category ?? ''] ?? {
                  cls: 'bg-slate-100 text-slate-500',
                  label: r.isFirstPayment ? 'Venta nueva' : 'Renovación',
                };
                const est = ESTADO_BDG[r.status] ?? ESTADO_BDG.PAGADO;
                return (
                  <tr key={r.id} className={`border-t border-line2 hover:bg-bg2/40 ${devuelto ? 'opacity-60' : ''}`}>
                    <td className="px-4 py-3">{fmtDate(r.saleDate)}</td>
                    <td className="px-4 py-3">
                      <div className="font-semibold">{r.brandName ?? r.productName ?? '—'}</div>
                      {!!r.negociosDelGrupo?.length && (
                        <div className="text-[11px] text-mute font-normal">{r.negociosDelGrupo.join(' · ')}</div>
                      )}
                    </td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${cat.cls}`}>{cat.label}</span></td>
                    <td className="px-4 py-3 text-mute text-xs">{r.planPeriodicity ?? '—'}</td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${GATEWAY_BDG[r.gateway] ?? 'bg-slate-100 text-slate-700'}`}>{r.gateway}</span></td>
                    <td className="px-4 py-3 text-mute2 text-[11px] font-mono">{r.externalTxId}</td>
                    <td className={`px-4 py-3 text-right tabular-nums ${devuelto ? 'line-through' : ''}`}>{money(r.grossUsd)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-bad">{money(-r.gatewayFeeUsd)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-bad">{money(-r.taxUsd)}</td>
                    <td className="px-4 py-3 text-right tabular-nums font-medium">{money(r.netExpectedUsd)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{money(r.netReceivedUsd)}</td>
                    <td className={`px-4 py-3 text-right tabular-nums ${r.differenceUsd ? 'text-warn' : ''}`}>{r.differenceUsd == null ? '—' : money(r.differenceUsd)}</td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${est.cls}`}>{est.label}</span></td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${RECON_BDG[r.reconStatus].cls}`}>{RECON_BDG[r.reconStatus].label}</span></td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={() => verTraza(r.id)} className="text-xs font-semibold text-brand hover:underline whitespace-nowrap">
                        ¿De dónde salió?
                      </button>
                    </td>
                  </tr>
                );
              })}</tbody>
            </table></div></div>
            </>
          ))}

          {tab === 'conciliacion' && (
            <div className="card card-pad mb-3">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <div className="font-semibold text-sm">Revisar las pasarelas contra el libro</div>
                  <p className="text-xs text-mute mt-0.5 max-w-xl">
                    Compara los cobros que guardan Hotmart, Stripe, Cross y los pagos
                    manuales con lo que hay en Contabilidad, y recupera lo que falte.
                    No puede duplicar: cada cobro entra por su referencia única.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => void conciliarIngresos(false)} disabled={conciliando} className="btn-ghost text-sm whitespace-nowrap">
                    {conciliando ? 'Revisando…' : 'Ver qué falta'}
                  </button>
                  {!!informe?.simulado && informe.creados.length > 0 && (
                    <button onClick={() => void conciliarIngresos(true)} disabled={conciliando} className="btn-primary text-sm whitespace-nowrap">
                      Recuperar {informe.creados.length}
                    </button>
                  )}
                </div>
              </div>

              {informe && (
                <div className="mt-3 pt-3 border-t border-line2 text-sm">
                  <p className="text-xs text-mute mb-2">
                    {informe.revisados} cobros revisados en las pasarelas · {informe.yaEstaban} ya estaban en el libro
                    {informe.simulado && <> · <strong className="text-ink">simulación, no se ha escrito nada</strong></>}
                  </p>
                  {informe.creados.length === 0 ? (
                    <p className="text-ok text-sm font-medium">Todo lo que cobraron las pasarelas está en el libro ✅</p>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {informe.creados.map((c) => (
                        <li key={`${c.gateway}-${c.externalTxId}`} className="flex items-center gap-2 text-xs">
                          <span className="text-mute w-16">{fmtDate(c.saleDate)}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${GATEWAY_BDG[c.gateway] ?? 'bg-slate-100 text-slate-700'}`}>{c.gateway}</span>
                          <span className="flex-1">{c.tenant ?? 'sin negocio'}</span>
                          <span className="font-mono text-mute2 text-[10px]">{c.externalTxId}</span>
                          <span className="tabular-nums font-medium">{money(c.grossUsd)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {informe.devueltos.length > 0 && (
                    <p className="text-xs text-mute mt-2">
                      {informe.devueltos.length} {informe.devueltos.length === 1 ? 'cobro devuelto' : 'cobros devueltos'} por la
                      pasarela: dejan de sumar.
                    </p>
                  )}
                  {informe.enDisputa.length > 0 && (
                    <p className="text-xs text-warn mt-1">
                      {informe.enDisputa.length} con una disputa abierta. Siguen contando hasta que se resuelva:{' '}
                      <span className="font-mono">{informe.enDisputa.join(', ')}</span>
                    </p>
                  )}
                  {informe.sinRespaldo.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-line2">
                      <p className="text-xs font-medium text-warn">
                        Apuntados en el libro sin respaldo de ninguna pasarela ({informe.sinRespaldo.length}):
                      </p>
                      <p className="text-[11px] text-mute mt-0.5 mb-1.5">
                        No es dinero que falte — es dinero apuntado que no se puede
                        demostrar. Vienen de reconstrucciones hechas a partir de la
                        fecha del último cobro del negocio y el precio de su plan.
                      </p>
                      <ul className="text-xs text-mute flex flex-col gap-1">
                        {informe.sinRespaldo.map((x) => (
                          <li key={`${x.gateway}-${x.externalTxId}`} className="flex items-center gap-2">
                            <span className="text-mute w-16">{fmtDate(x.saleDate)}</span>
                            <span className="flex-1">{x.brandName ?? '—'}</span>
                            <span className="font-mono text-[10px]">{x.externalTxId}</span>
                            <span className="tabular-nums font-medium">{money(x.grossUsd)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {(informe.reconstruidos?.length ?? 0) > 0 && (
                    <div className="mt-3 pt-3 border-t border-line2">
                      <p className="text-xs font-medium">
                        Cobros reconstruidos a mano ({informe.reconstruidos!.length}):
                      </p>
                      <p className="text-[11px] text-mute mt-0.5 mb-1.5">
                        De mayo y la primera quincena de junio no se guardaba el
                        aviso de la pasarela, así que estos cobros se reconstruyeron
                        desde la fecha que enseña Comisiones y el precio del plan de
                        cada negocio. Son ventas reales; lo que no existe es el
                        comprobante de la pasarela. Cada fila lleva escrito de dónde
                        salió su fecha y su importe.
                      </p>
                      <ul className="text-xs text-mute flex flex-col gap-1">
                        {informe.reconstruidos!.map((x) => (
                          <li key={`${x.gateway}-${x.externalTxId}`} className="flex items-center gap-2">
                            <span className="text-mute w-16">{fmtDate(x.saleDate)}</span>
                            <span className="flex-1">{x.brandName ?? '—'}</span>
                            <span className="tabular-nums font-medium">{money(x.grossUsd)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {informe.sinResolver.length > 0 && (
                    <div className="mt-2">
                      <p className="text-xs text-warn font-medium">No se pudieron registrar (no se inventa el importe):</p>
                      <ul className="text-xs text-mute mt-1">
                        {informe.sinResolver.map((x) => (
                          <li key={x.externalTxId}>· {x.gateway} {x.externalTxId} — {x.motivo}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'conciliacion' && sinConciliarFuera > 0 && (
            <div className="card card-pad mb-3 flex items-center justify-between gap-3 flex-wrap border-amber-300">
              <span className="text-sm">
                Hay <strong>{sinConciliarFuera}</strong> {sinConciliarFuera === 1 ? 'cobro' : 'cobros'} sin conciliar de <strong>otros períodos</strong>. No se suman a las cifras de <span className="capitalize">{nombreDePeriodo(periodo)}</span>.
              </span>
              <button onClick={() => cambiarPeriodo('todo')} className="text-sm font-semibold text-brand hover:underline whitespace-nowrap">Ver todo el histórico</button>
            </div>
          )}

          {tab === 'conciliacion' && (conciliables.length === 0 ? <div className="card card-pad text-center text-mute">Nada por conciliar en <span className="capitalize">{nombreDePeriodo(periodo)}</span> ✅</div> : (
            <div className="grid md:grid-cols-2 gap-3">{conciliables.map((r) => (
              <div key={r.id} className={`card card-pad ${r.reconStatus === 'REVIEW' ? 'border-amber-300' : ''}`}>
                <div className="flex justify-between items-center mb-2"><b>{r.brandName ?? '—'}</b><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${RECON_BDG[r.reconStatus].cls}`}>{RECON_BDG[r.reconStatus].label}</span></div>
                <div className="text-xs text-mute mb-3">{r.gateway} · {r.externalTxId} · {fmtDate(r.saleDate)}</div>
                <div className="flex justify-between py-1 text-sm border-b border-dashed border-line"><span>Venta realizada</span><b>{money(r.grossUsd)}</b></div>
                <div className="flex justify-between py-1 text-sm border-b border-dashed border-line"><span>− Fee pasarela</span><span className="text-bad">{money(-r.gatewayFeeUsd)}</span></div>
                <div className="flex justify-between py-1 text-sm border-b border-dashed border-line"><span>− Impuesto</span><span className="text-bad">{money(-r.taxUsd)}</span></div>
                <div className="flex justify-between py-1.5 text-sm font-bold border-b-2 border-ink"><span>Neto esperado</span><span>{money(r.netExpectedUsd)}</span></div>
                <div className="mt-3"><label className="label">Neto realmente recibido</label><div className="flex gap-2">
                  <input className="input flex-1" placeholder={String(r.netExpectedUsd)} value={edit?.id === r.id ? edit.value : (r.netReceivedUsd != null ? String(r.netReceivedUsd) : '')} onChange={(ev) => setEdit({ id: r.id, value: ev.target.value })} />
                  <button className="btn-primary text-sm px-4 rounded-pill" onClick={() => conciliar(r.id, edit?.id === r.id ? edit.value : String(r.netExpectedUsd))}>Conciliar</button>
                </div></div>
              </div>
            ))}</div>
          ))}

          {/* ===== EGRESOS ===== */}
          {tab === 'egresos' && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                <Kpi lbl="Total egresos" dot="#DC2626" val={money(expResumen?.totalUsd ?? 0)} sub={`${expResumen?.count ?? 0} egresos`} />
                <Kpi lbl="Pagado" dot="#16A34A" val={money(expResumen?.paidUsd ?? 0)} sub="con comprobante" />
                <Kpi lbl="Pendiente" dot="#D97706" val={money(expResumen?.outstandingUsd ?? 0)} sub={`${expResumen?.pending ?? 0} sin pagar/revisar`} />
                <div className="card card-pad flex items-center justify-center"><button className="btn-primary rounded-pill" onClick={() => setShowEgreso(true)}>+ Nuevo egreso</button></div>
              </div>
              {exps.length === 0 ? <EmptyState what="egresos" cta={() => setShowEgreso(true)} /> : (
                <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[950px]">
                  <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                    <th className="px-4 py-3 font-semibold">Fecha</th><th className="px-4 py-3 font-semibold">Concepto</th><th className="px-4 py-3 font-semibold">Categoría</th><th className="px-4 py-3 font-semibold">Proveedor</th>
                    <th className="px-4 py-3 font-semibold text-right">Monto</th><th className="px-4 py-3 font-semibold text-right">Pagado</th><th className="px-4 py-3 font-semibold text-right">Saldo</th><th className="px-4 py-3 font-semibold">Estado</th><th className="px-4 py-3"></th>
                  </tr></thead>
                  <tbody>{exps.map((e) => (
                    <tr key={e.id} className="border-t border-line2 hover:bg-bg2/40">
                      <td className="px-4 py-3">{fmtDate(e.expenseDate)}</td>
                      <td className="px-4 py-3 font-semibold">{e.concept}{e.pctRate != null ? <span className="text-mute font-normal"> · {e.pctRate}% de {money(e.pctBase)}</span> : null}</td>
                      <td className="px-4 py-3">{e.categoryId ? catName[e.categoryId] ?? '—' : '—'}</td>
                      <td className="px-4 py-3 text-mute">{e.supplier ?? '—'}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{money(e.amountUsd)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{money(e.amountPaidUsd)}</td>
                      <td className={`px-4 py-3 text-right tabular-nums ${e.outstandingUsd > 0 ? 'text-warn font-medium' : ''}`}>{money(e.outstandingUsd)}</td>
                      <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${(EXP_BDG[e.status] ?? EXP_BDG.PENDING).cls}`}>{(EXP_BDG[e.status] ?? EXP_BDG.PENDING).label}</span></td>
                      <td className="px-4 py-3">{e.status !== 'PAID' && <button className="text-xs font-semibold text-brand hover:underline" onClick={() => setPayFor(e)}>Registrar pago</button>}</td>
                    </tr>
                  ))}</tbody>
                </table></div></div>
              )}
            </>
          )}

          {/* ===== GASTOS OPERATIVOS (recurrentes) ===== */}
          {tab === 'gastos' && (
            <>
              <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
                <p className="text-mute text-sm m-0">
                  Gastos que se repiten cada mes. Un gasto cuenta desde el mes en que lo creas y se resta en la cascada de utilidad de cada mes.
                </p>
                <button
                  className="btn-primary rounded-pill text-sm disabled:opacity-40"
                  disabled={!esMes(periodo)}
                  title={esMes(periodo) ? undefined : 'Elige un mes arriba para crear un gasto'}
                  onClick={() => setShowRec(true)}
                >
                  + Nuevo gasto en <span className="capitalize">{esMes(periodo) ? nombreDePeriodo(periodo) : 'un mes'}</span>
                </button>
              </div>
              {/* La tabla muestra SOLO el mes elegido arriba (Javier, 2026-12-08):
                  antes traía su propio selector que arrancaba en el mes de hoy, y
                  estando en noviembre se veía y se eliminaba en diciembre. */}
              {!esMes(periodo) ? (
                <div className="card card-pad text-sm text-mute">
                  Elige un mes arriba para ver y editar sus gastos operativos.
                </div>
              ) : recs.length === 0 ? <EmptyState what="gastos recurrentes" cta={() => setShowRec(true)} /> : (
                <GastosOperativosMeses mes={periodo} scope={scope} catName={catName} onCambio={() => void load()} />
              )}
            </>
          )}

          {/* ===== NÓMINA ===== */}
          {tab === 'nomina' && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                <Kpi lbl="Nómina próxima" dot="#7C3AED" val={money(pRes?.nominaProximaUsd ?? 0)} sub={`${pRes?.colaboradores ?? 0} colaboradores`} />
                <Kpi lbl="Pendiente" dot="#D97706" val={money(pRes?.pendienteUsd ?? 0)} sub="cortes sin pagar" />
                <Kpi lbl="Pagada" dot="#16A34A" val={money(pRes?.pagadaUsd ?? 0)} sub="acumulado" />
                <div className="card card-pad flex items-center justify-center gap-2">
                  <button className="btn-primary rounded-pill text-sm" onClick={() => setShowGen(true)}>Generar pago</button>
                  <button className="btn-ghost rounded-pill text-sm" onClick={() => setShowEmp(true)}>+ Colaborador</button>
                </div>
              </div>
              <div className="card overflow-hidden p-0 mb-5"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[700px]">
                <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                  <th className="px-4 py-3 font-semibold">Colaborador</th><th className="px-4 py-3 font-semibold">Cargo</th><th className="px-4 py-3 font-semibold">Tipo</th><th className="px-4 py-3 font-semibold text-right">Monto</th><th className="px-4 py-3 font-semibold">Periodicidad</th><th className="px-4 py-3 font-semibold">Estado</th><th className="px-4 py-3"></th>
                </tr></thead>
                <tbody>{emps.length === 0 ? <tr><td colSpan={7} className="px-4 py-6 text-center text-mute">Sin colaboradores — agregá el primero.</td></tr> : emps.map((e) => (
                  <tr key={e.id} className="border-t border-line2 hover:bg-bg2/40">
                    <td className="px-4 py-3 font-semibold">{e.name}</td>
                    <td className="px-4 py-3">{e.role ?? '—'}</td>
                    <td className="px-4 py-3">{e.payType ?? '—'}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{money(e.amountUsd)}</td>
                    <td className="px-4 py-3">{e.periodicity}</td>
                    <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${e.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>{e.active ? 'Activo' : 'Inactivo'}</span></td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <button className="text-xs font-semibold text-brand hover:underline mr-3" onClick={() => setEditEmp(e)}>Editar</button>
                      <button className="text-xs font-semibold text-red-600 hover:underline" onClick={() => void eliminarColaborador(e)}>Eliminar</button>
                    </td>
                  </tr>
                ))}</tbody>
              </table></div></div>
              <div className="font-semibold text-sm mb-2">Cortes de nómina</div>
              {runs.length === 0 ? <div className="card card-pad text-center text-mute">Sin cortes todavía. Generá un pago con los colaboradores.</div> : (
                <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[750px]">
                  <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                    <th className="px-4 py-3 font-semibold">Período</th><th className="px-4 py-3 font-semibold text-right">Colab.</th><th className="px-4 py-3 font-semibold text-right">Total</th><th className="px-4 py-3 font-semibold text-right">Pagado</th><th className="px-4 py-3 font-semibold text-right">Saldo</th><th className="px-4 py-3 font-semibold">Estado</th><th className="px-4 py-3"></th>
                  </tr></thead>
                  <tbody>{runs.map((r) => (
                    <tr key={r.id} className="border-t border-line2 hover:bg-bg2/40">
                      <td className="px-4 py-3 font-semibold"><button className="hover:underline text-left" onClick={() => setDetailRun(r.id)}>{r.periodLabel}</button></td>
                      <td className="px-4 py-3 text-right">{r.itemCount}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{money(r.totalUsd)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{money(r.amountPaidUsd)}</td>
                      <td className={`px-4 py-3 text-right tabular-nums ${r.outstandingUsd > 0 ? 'text-warn font-medium' : ''}`}>{money(r.outstandingUsd)}</td>
                      <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${(EXP_BDG[r.status] ?? EXP_BDG.PENDING).cls}`}>{EXP_STATUS_LABEL[r.status] ?? r.status}</span></td>
                      <td className="px-4 py-3">{r.status !== 'PAID' && <button className="text-xs font-semibold text-brand hover:underline" onClick={() => setPayRun(r)}>Registrar pago</button>}</td>
                    </tr>
                  ))}</tbody>
                </table></div></div>
              )}
            </>
          )}

          {/* ===== MOVIMIENTOS (F4): libro unificado ingresos + egresos ===== */}
          {tab === 'movimientos' && (
            <>
              {mov && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
                  <Kpi lbl="Ingresos" dot="#16A34A" val={money(mov.summary.ingresosUsd)} sub={`${mov.summary.count} movimientos`} />
                  <Kpi lbl="Egresos" dot="#DC2626" val={money(mov.summary.egresosUsd)} sub="salidas" />
                  <Kpi lbl="Saldo" dot="#2563EB" val={money(mov.summary.saldoUsd)} sub="ingresos − egresos" />
                  <Kpi lbl="Total" dot="#6B7280" val={String(mov.summary.count)} sub="registros" />
                </div>
              )}
              <div className="flex gap-1.5 mb-3">
                {([['', 'Todos'], ['INGRESO', 'Ingresos'], ['EGRESO', 'Egresos']] as ['' | 'INGRESO' | 'EGRESO', string][]).map(([k, lbl]) => (
                  <button key={k} onClick={() => setMovKind(k)} className={`text-xs px-3 py-1 rounded-pill border transition ${movKind === k ? 'bg-brand/10 border-brand text-brand font-semibold' : 'border-line2 text-mute hover:text-ink'}`}>{lbl}</button>
                ))}
              </div>
              {!mov || mov.movements.length === 0 ? (
                <div className="card card-pad text-center text-mute">Sin movimientos en este alcance.</div>
              ) : (
                <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[900px]">
                  <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                    <th className="px-4 py-3 font-semibold">Fecha</th>
                    <th className="px-4 py-3 font-semibold">Tipo</th>
                    <th className="px-4 py-3 font-semibold">Categoría</th>
                    <th className="px-4 py-3 font-semibold">Concepto</th>
                    <th className="px-4 py-3 font-semibold text-right">Débito</th>
                    <th className="px-4 py-3 font-semibold text-right">Crédito</th>
                    <th className="px-4 py-3 font-semibold text-right">Saldo</th>
                  </tr></thead>
                  <tbody>
                    {mov.movements.map((m, i) => (
                      <tr key={i} className="border-t border-line2">
                        <td className="px-4 py-3 whitespace-nowrap">{new Date(m.date).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: '2-digit' })}</td>
                        <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${m.kind === 'INGRESO' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>{m.kind === 'INGRESO' ? 'Ingreso' : 'Egreso'}</span></td>
                        <td className="px-4 py-3 text-mute whitespace-nowrap">{m.category}</td>
                        <td className="px-4 py-3">{m.concept}{m.party && <span className="text-mute"> · {m.party}</span>}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-red-600">{m.debitUsd ? money(m.debitUsd) : '—'}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-emerald-600">{m.creditUsd ? money(m.creditUsd) : '—'}</td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">{money(m.balanceUsd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div></div>
              )}
            </>
          )}

          {/* ===== RESUMEN (F2): las métricas del período, lo primero que se ve.
               Reemplaza a la vieja pestaña Reportes: era la misma cascada, pero
               enterrada al final y con la serie en una tabla. ===== */}
          {tab === 'resumen' && (
            !panorama ? <div className="card card-pad text-center text-mute">Sin datos.</div> : (
              <>
                <PanoramaPeriodo
                  datos={panorama}
                  nombrePeriodo={nombreDePeriodo(periodo)}
                  nombreAnterior={panorama.anterior ? nombreDePeriodo(panorama.anterior.period) : null}
                />
                <PuntoDeEquilibrio scope={scope} mes={periodo} />
              </>
            )
          )}

          {/* ===== COMISIONES (F3): la misma línea de la cascada, abierta ===== */}
          {tab === 'comisiones' && (
            !comisiones ? <div className="card card-pad text-center text-mute">Sin datos.</div> : (
              <>
                {/* LOS CORTES PRIMERO: las comisiones se pagan cada 15 días y
                    entran al corte en el que quedan disponibles, no en el mes en
                    que se generaron. Contabilidad agrupaba por fecha de la
                    comisión y por eso no cuadraba con el módulo de Comisiones
                    (Sara, 2026-09-17: las 3 de Nicolas Rojas, de negocios de
                    agosto, entran al corte del 15-09). */}
                {cortesCom && (cortesCom.cortes.length > 0 || cortesCom.sinCorte.count > 0) && (
                  <div className="mb-5">
                    <div className="flex items-baseline justify-between gap-2 flex-wrap mb-2">
                      <h2 className="text-base font-semibold m-0">Cortes de comisiones</h2>
                      {/* «Lo que se paga en septiembre» era mentira: un corte se
                          cierra el 15 y puede transferirse en el mes siguiente.
                          El titular dice lo que la tabla agrupa —la fecha de
                          corte— y debajo va la conciliación con la cascada. */}
                      <span className="text-[11px] text-mute">
                        Con fecha de corte en <span className="capitalize">{nombreDePeriodo(periodo)}</span>:{' '}
                        <strong className="text-ink">{money(cortesCom.totalCortesUsd)}</strong> en {cortesCom.cortes.length}{' '}
                        {cortesCom.cortes.length === 1 ? 'corte' : 'cortes'}
                      </span>
                    </div>
                    {cortesCom.cortes.length === 0 ? (
                      <div className="card card-pad text-sm text-mute">
                        Este período todavía no tiene ningún corte cerrado con esta fecha.
                      </div>
                    ) : (
                    <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[780px]">
                      <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                        {['Corte', 'Período', 'Estado', 'Comisiones', 'Total', 'Pagado', 'Pendiente'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
                      </tr></thead>
                      <tbody>{cortesCom.cortes.map((c) => (
                        <Fragment key={c.code}>
                          <tr className="border-t border-line2 hover:bg-bg2/40">
                            <td className="px-4 py-3 font-semibold">
                              <button className="hover:underline text-left" onClick={() => setCorteAbierto(corteAbierto === c.code ? null : c.code)}>
                                {c.code} {corteAbierto === c.code ? '▾' : '▸'}
                              </button>
                            </td>
                            <td className="px-4 py-3 text-mute text-xs whitespace-nowrap">
                              {c.periodStart && c.periodEnd
                                ? `${fmtDate(c.periodStart)} → ${fmtDate(c.periodEnd)}`
                                : `corte ${fmtDate(c.cutoffDate)}`}
                            </td>
                            <td className="px-4 py-3">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${c.status === 'CLOSED' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                                {c.status === 'CLOSED' ? 'Cerrado' : 'Abierto'}
                              </span>
                              {c.paymentDate && <span className="text-[10px] text-mute ml-2">transf. {fmtDate(c.paymentDate)}</span>}
                            </td>
                            <td className="px-4 py-3 text-mute tabular-nums">{c.count}</td>
                            <td className="px-4 py-3 tabular-nums font-medium">{money(c.totalUsd)}</td>
                            <td className="px-4 py-3 tabular-nums text-ok">{money(c.pagadoUsd)}</td>
                            <td className={`px-4 py-3 tabular-nums font-semibold ${c.pendienteUsd > 0 ? 'text-red-600' : 'text-mute'}`}>{money(c.pendienteUsd)}</td>
                          </tr>
                          {corteAbierto === c.code && c.personas.map((p) => (
                            <tr key={`${c.code}-${p.code}`} className="border-t border-line2 bg-bg2/30 text-xs">
                              <td className="px-4 py-2 pl-8">
                                {p.nombre}
                                <span className="text-mute ml-1.5">{p.code}</span>
                              </td>
                              <td className="px-4 py-2 text-mute">{p.rol}</td>
                              <td className="px-4 py-2 whitespace-nowrap">
                                {/* El respaldo de la transferencia, que es lo que hace falta para cuadrar contra el banco. */}
                                {p.pagadoEl && <span className="text-[10px] text-mute">pagado {fmtDate(p.pagadoEl)}</span>}
                                {p.comprobanteUrl && (
                                  <a
                                    href={p.comprobanteUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    title={p.referencia ? `Referencia ${p.referencia}` : 'Comprobante'}
                                    className="text-[10px] text-brand font-semibold ml-2 hover:underline"
                                  >
                                    comprobante
                                  </a>
                                )}
                              </td>
                              <td className="px-4 py-2 text-mute tabular-nums">{p.count}</td>
                              <td className="px-4 py-2 tabular-nums">{money(p.totalUsd)}</td>
                              <td className="px-4 py-2 tabular-nums text-ok">{money(p.pagadoUsd)}</td>
                              <td className={`px-4 py-2 tabular-nums ${p.pendienteUsd > 0 ? 'text-red-600' : 'text-mute'}`}>{money(p.pendienteUsd)}</td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}</tbody>
                    </table></div></div>
                    )}
                    <p className="text-[11px] text-mute mt-2">
                      Salen del módulo de Comisiones: los mismos cortes, las mismas personas y los mismos montos.
                      Cuando ahí se marcan como pagadas con su comprobante, acá aparece en «Pagado» del corte.
                      {cortesCom.sinCorte.count > 0 && (
                        <> Además, <strong className="text-ink">{money(cortesCom.sinCorte.totalUsd)}</strong> en{' '}
                        {cortesCom.sinCorte.count} {cortesCom.sinCorte.count === 1 ? 'comisión generada' : 'comisiones generadas'} este período
                        que todavía no entran a ningún corte (se liberan 15 días después de la venta).</>
                      )}
                    </p>
                    {/* Sin esta línea hay dos cifras distintas para «septiembre»
                        en dos pestañas y ninguna explica a la otra: la tabla
                        agrupa por fecha de corte y la cascada por la fecha en
                        que salió el dinero. */}
                    {panorama && (
                      <p className="text-[11px] text-mute mt-1">
                        Salido del banco dentro de <span className="capitalize">{nombreDePeriodo(periodo)}</span>,
                        que es lo que resta la cascada del Resumen:{' '}
                        <strong className="text-ink">{money(panorama.resumen.comisionesUsd)}</strong>.
                        Puede ser un corte de otro mes: se cierra el 15 o el 30 y la transferencia sale días después.
                      </p>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                  <Kpi lbl="Generadas en el período" dot="#eda100" val={money(comisiones.totalUsd)} sub={`${comisiones.count} ${comisiones.count === 1 ? 'comisión' : 'comisiones'}`} />
                  <Kpi lbl="Pagadas" dot="#16A34A" val={money(comisiones.pagadoUsd)} sub="ya liquidadas" />
                  <Kpi lbl="Pendientes" dot="#DC2626" val={money(comisiones.pendienteUsd)} sub="por pagar" />
                  <Kpi lbl="Beneficiarios" dot="#2563EB" val={String(comisiones.porBeneficiario.length)} sub="con comisión en el período" />
                </div>
                <p className="text-xs text-mute mb-3">
                  Ojo con estas cuatro tarjetas: son las comisiones <strong className="text-ink">generadas</strong> en el período,
                  que no son las que se pagan en él — para eso están los cortes de arriba.
                  Este total es el de la nota «Comisiones <strong className="text-ink">generadas</strong> en el mes» de la cascada del Resumen;
                  la línea «− Comisiones afiliados» de esa cascada es otra cosa: lo que salió del banco dentro del mes.
                  Todavía no se separan por marca — son el costo de afiliados de la plataforma entera.{' '}
                  {/* El libro de asientos NO es otra versión de estas cifras: su
                      ingreso es el precio de la suscripción atribuida, no el
                      cobro real, y no ve los negocios sin afiliado. Se enlaza
                      diciendo para qué sirve, para que nadie compare totales. */}
                  ¿Necesitas el detalle en doble partida para el contador?{' '}
                  <a href="/admin/accounting" className="text-brand font-semibold hover:underline">Abrir el libro de comisiones</a>{' '}
                  — cuadra Debe contra Haber, pero cuenta solo comisiones y no incluye fee, impuestos ni egresos.
                </p>
                {comisiones.porBeneficiario.length === 0 ? (
                  <div className="card card-pad text-center text-mute">Ninguna comisión en <span className="capitalize">{nombreDePeriodo(periodo)}</span>.</div>
                ) : (
                  <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[720px]">
                    <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                      {['Beneficiario', 'Código', 'Rol', 'Comisiones', 'Total', 'Pagado', 'Pendiente'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
                    </tr></thead>
                    <tbody>{comisiones.porBeneficiario.map((b) => (
                      <tr key={b.code} className="border-t border-line2">
                        <td className="px-4 py-3 font-semibold">{b.nombre}</td>
                        <td className="px-4 py-3 text-mute">{b.code}</td>
                        <td className="px-4 py-3 text-mute text-xs">{b.rol}</td>
                        <td className="px-4 py-3 text-mute tabular-nums">{b.count}</td>
                        <td className="px-4 py-3 tabular-nums font-medium">{money(b.totalUsd)}</td>
                        <td className="px-4 py-3 tabular-nums text-ok">{money(b.pagadoUsd)}</td>
                        <td className={`px-4 py-3 tabular-nums font-semibold ${b.pendienteUsd > 0 ? 'text-red-600' : 'text-mute'}`}>{money(b.pendienteUsd)}</td>
                      </tr>
                    ))}</tbody>
                  </table></div></div>
                )}
              </>
            )
          )}

          {/* ===== PRÓXIMOS COBROS (F3): lo que viene, NO lo del período ===== */}
          {tab === 'cobros' && (
            !cobros ? <div className="card card-pad text-center text-mute">Sin datos.</div> : (
              <>
                <div className="card card-pad mb-3 border-amber-300">
                  <p className="text-sm">
                    <strong>Esto no entra en {nombreDePeriodo(periodo)}.</strong> Es plata que todavía no se cobró:
                    una proyección de lo que vence en los próximos días. Entrará al período en el que se cobre de verdad.
                  </p>
                </div>
                <div className="flex items-center gap-2 mb-4 flex-wrap">
                  <span className="text-sm text-mute">Ventana:</span>
                  <div className="inline-flex bg-bg2 border border-line rounded-pill p-1">
                    {[7, 30, 90].map((d) => (
                      <button key={d} onClick={() => setDiasCobros(d)} className={`px-3 py-1.5 rounded-pill text-xs font-semibold ${diasCobros === d ? 'bg-white shadow-sm2 text-ink' : 'text-mute'}`}>{d} días</button>
                    ))}
                  </div>
                  {/* SACAR LA LISTA. Sara la leía de la tabla y le pasaba los
                      negocios a Samu uno a uno. Van SOLO tres campos —quién,
                      cuándo y qué plan—: lo demás es de Contabilidad, no del
                      recado, y obligaría a Samu a filtrar otra vez.

                      Copiar va primero porque es lo que resuelve el problema:
                      se pega en WhatsApp y ya. El CSV es un archivo que hay
                      que abrir en otra aplicación. */}
                  {cobros.filas.length > 0 && (
                    <div className="flex items-center gap-2 ml-auto">
                      <button
                        onClick={() => void copiarProximosCobros()}
                        className="text-xs px-3 py-1.5 rounded-pill border border-line font-semibold hover:bg-bg2"
                      >
                        {copiado ? '✓ Copiada' : 'Copiar lista'}
                      </button>
                      <button
                        onClick={() => void descargarProximosCobros()}
                        disabled={bajando}
                        className="text-xs px-3 py-1.5 rounded-pill border border-line font-semibold hover:bg-bg2 disabled:opacity-50"
                      >
                        {bajando ? 'Generando…' : 'Descargar Excel'}
                      </button>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
                  <Kpi lbl="Por cobrar" dot="#eda100" val={money(cobros.resumen.proximos.amountUsd)} sub={`${cobros.resumen.proximos.count} negocios con cobro cerca`} />
                  <Kpi lbl="Cobrados (7 días)" dot="#16A34A" val={money(cobros.resumen.procesados.amountUsd)} sub={`${cobros.resumen.procesados.count} cobros que sí entraron`} />
                  <Kpi lbl="No procesados" dot="#DC2626" val={money(cobros.resumen.noProcesados.amountUsd)} sub={`${cobros.resumen.noProcesados.count} en gracia o suspendidos`} />
                </div>
                {cobros.filas.length === 0 ? (
                  <div className="card card-pad text-center text-mute">Ningún cobro previsto en los próximos {cobros.dias} días.</div>
                ) : (
                  <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[820px]">
                    <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                      {['Negocio', 'Cobra el', 'Plan', 'Periodicidad', 'Método', 'Último pago', 'Monto'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
                    </tr></thead>
                    <tbody>{cobros.filas.map((f, i) => (
                      <tr key={`${f.tenantId ?? f.groupId ?? i}`} className="border-t border-line2">
                        <td className="px-4 py-3 font-semibold">{f.negocio}{f.esGrupo && <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-100 text-blue-700">grupo</span>}</td>
                        <td className="px-4 py-3">{f.fechaCobro ? fmtDate(f.fechaCobro) : '—'}</td>
                        <td className="px-4 py-3 text-mute">{f.plan}</td>
                        <td className="px-4 py-3 text-mute text-xs">{f.periodicidad}</td>
                        <td className="px-4 py-3 text-mute text-xs">{f.metodo}</td>
                        <td className="px-4 py-3 text-mute">{f.ultimoPago ? fmtDate(f.ultimoPago) : '—'}</td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold">{money(f.montoUsd)}</td>
                      </tr>
                    ))}</tbody>
                  </table></div></div>
                )}
              </>
            )
          )}

          {/* ===== CIERRES (F5): cierre mensual con snapshot ===== */}
          {tab === 'cierres' && (
            <>
              <div className="flex items-center gap-2 mb-4 flex-wrap">
                <button onClick={cerrarMes} disabled={!esMes(periodo)} className="text-sm px-4 py-2 rounded-md bg-brand text-white font-semibold hover:opacity-90 disabled:opacity-40 disabled:hover:opacity-40">Cerrar <span className="capitalize">{nombreDePeriodo(periodo)}</span></button>
                {esMes(periodo)
                  ? panorama && <span className="text-xs text-mute">Utilidad calculada: <strong className={panorama.resumen.utilidadUsd >= 0 ? 'text-ok' : 'text-red-600'}>{money(panorama.resumen.utilidadUsd)}</strong></span>
                  : <span className="text-xs text-mute">Elige un <strong>mes</strong> arriba para cerrarlo: lo que se congela es el mes, no el trimestre ni el año.</span>}
              </div>
              {cierres.length === 0 ? (
                <div className="card card-pad text-center text-mute">Ningún mes cerrado todavía. Cerrar un mes congela su utilidad.</div>
              ) : (
                <div className="card overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full text-sm min-w-[820px]">
                  <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider"><tr>
                    <th className="px-4 py-3 font-semibold">Mes</th>
                    <th className="px-4 py-3 font-semibold text-right">Ventas realizadas</th>
                    <th className="px-4 py-3 font-semibold text-right">Neto</th>
                    <th className="px-4 py-3 font-semibold text-right">Egresos</th>
                    <th className="px-4 py-3 font-semibold text-right">Nómina</th>
                    <th className="px-4 py-3 font-semibold text-right">Comisiones</th>
                    <th className="px-4 py-3 font-semibold text-right">Socio</th>
                    <th className="px-4 py-3 font-semibold text-right">Utilidad</th>
                    <th className="px-4 py-3 font-semibold">Cerrado</th>
                    <th className="px-4 py-3 font-semibold"></th>
                  </tr></thead>
                  <tbody>
                    {cierres.map((c) => (
                      <tr key={c.id} className="border-t border-line2">
                        <td className="px-4 py-3 font-medium">{c.period}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{money(Number(c.grossUsd))}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{money(Number(c.netUsd))}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-red-600">{money(Number(c.egresosUsd))}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-red-600">{money(Number(c.nominaUsd))}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-red-600">{money(Number(c.comisionesUsd))}</td>
                        <td className="px-4 py-3 text-right tabular-nums text-red-600">{money(Number(c.socioUsd ?? 0))}</td>
                        <td className={`px-4 py-3 text-right tabular-nums font-semibold ${Number(c.utilidadUsd) >= 0 ? 'text-ok' : 'text-red-600'}`}>{money(Number(c.utilidadUsd))}</td>
                        <td className="px-4 py-3 text-mute text-xs whitespace-nowrap">{new Date(c.closedAt).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: '2-digit' })}</td>
                        <td className="px-4 py-3"><button onClick={() => reabrirMes(c.id, c.period)} className="text-xs text-red-600 hover:underline">Reabrir</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table></div></div>
              )}
            </>
          )}
        </>
      )}
      </>
      )}

      {showEgreso && <EgresoModal cats={cats} periodo={periodo} onClose={() => setShowEgreso(false)} onSaved={() => { setShowEgreso(false); void load(); }} />}
      {showRec && esMes(periodo) && <RecurrenteModal mes={periodo} cats={cats} onClose={() => setShowRec(false)} onSaved={() => { setShowRec(false); void load(); }} />}
      {payFor && <PagoModal exp={payFor} onClose={() => setPayFor(null)} onSaved={() => { setPayFor(null); void load(); }} />}
      {(showEmp || editEmp) && <EmpModal emp={editEmp} onClose={() => { setShowEmp(false); setEditEmp(null); }} onSaved={() => { setShowEmp(false); setEditEmp(null); void load(); }} />}
      {showGen && <GenModal emps={emps.filter((e) => e.active)} runs={runs} scope={scope} onClose={() => setShowGen(false)} onSaved={() => { setShowGen(false); void load(); }} />}
      {payRun && <PayRunModal run={payRun} onClose={() => setPayRun(null)} onSaved={() => { setPayRun(null); void load(); }} />}
      {detailRun && <RunDetailModal id={detailRun} emps={emps.filter((e) => e.active)} onClose={() => setDetailRun(null)} onChanged={() => void load()} />}
      {traza && <TrazaModal t={traza} onClose={() => setTraza(null)} />}
      {cargandoTraza && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/20">
          <div className="card card-pad text-sm text-mute">Cargando…</div>
        </div>
      )}
    </div>
  );
}

/**
 * «¿De dónde salió este número?» — la cadena entera de un ingreso.
 *
 * Cada eslabón sale de su módulo dueño: el cobro de la pasarela, el negocio y
 * su plan del módulo de negocios, las comisiones del de comisiones.
 * Contabilidad no guarda una copia de nada de esto: lo enlaza.
 */
function TrazaModal({ t, onClose }: { t: Traza; onClose: () => void }) {
  const fecha = (v: string | null) =>
    v ? new Date(v).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div className="card card-pad w-full max-w-2xl max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div>
            <h3 className="text-lg font-bold">¿De dónde salió este número?</h3>
            <p className="text-xs text-mute mt-0.5">
              {money(t.ingreso.bruto)} · {fecha(t.ingreso.fecha)} · período {t.ingreso.periodo ?? '—'}
            </p>
          </div>
          <button onClick={onClose} className="text-mute hover:text-ink text-xl leading-none">×</button>
        </div>

        <ol className="flex flex-col gap-3 text-sm">
          <li className="border-l-2 border-brand pl-3">
            <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">1 · El cobro en la pasarela</div>
            <div className="mt-1">
              <strong>{t.origen.pasarela}</strong> · referencia{' '}
              <span className="font-mono text-xs bg-bg2 px-1.5 py-0.5 rounded">{t.origen.referencia}</span>
            </div>
            {t.origen.productoEnLaPasarela && (
              <div className="text-mute text-xs mt-0.5">Producto: {t.origen.productoEnLaPasarela}</div>
            )}
          </li>

          <li className="border-l-2 border-line2 pl-3">
            <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">2 · El negocio</div>
            {t.negocio ? (
              <>
                <div className="mt-1"><strong>{t.negocio.nombre}</strong> · {t.negocio.estado} · marca {t.negocio.marca}</div>
                <div className="text-mute text-xs mt-0.5">
                  {t.negocio.correo} · plan {t.negocio.plan ?? '—'} {t.negocio.periodicidad ?? ''}
                  {t.negocio.precioPactado != null && <> · precio pactado {money(t.negocio.precioPactado)}</>}
                </div>
                <div className="text-mute text-xs">Próximo cobro: {fecha(t.negocio.proximoCobro)}</div>
              </>
            ) : (
              <div className="mt-1 text-mute">
                Sin negocio asociado. Es un pack de créditos o una compra que nunca
                llegó a crear cuenta.
              </div>
            )}
          </li>

          <li className="border-l-2 border-line2 pl-3">
            <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">3 · El desglose</div>
            <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              <span className="text-mute">Venta realizada</span><span className="tabular-nums text-right">{money(t.ingreso.bruto)}</span>
              <span className="text-mute">− Fee de pasarela</span><span className="tabular-nums text-right text-red-600">−{money(t.ingreso.feePasarela)}</span>
              <span className="text-mute">− Impuesto</span><span className="tabular-nums text-right text-red-600">−{money(t.ingreso.impuesto)}</span>
              <span className="font-semibold">= Neto esperado</span><span className="tabular-nums text-right font-semibold">{money(t.ingreso.netoEsperado)}</span>
              <span className="text-mute">Neto recibido</span><span className="tabular-nums text-right">{t.ingreso.netoRecibido == null ? 'sin conciliar' : money(t.ingreso.netoRecibido)}</span>
            </div>
            <div className="text-xs text-mute mt-1.5">
              Clase: {CAT_BDG[t.ingreso.categoria ?? '']?.label ?? 'sin clasificar'} ·{' '}
              estado: {ESTADO_BDG[t.ingreso.estado]?.label ?? t.ingreso.estado}
              {t.ingreso.devueltoEl && <> el {fecha(t.ingreso.devueltoEl)}</>}
            </div>
          </li>

          <li className="border-l-2 border-line2 pl-3">
            <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">4 · Las comisiones del período</div>
            {t.comisiones.length === 0 ? (
              <div className="mt-1 text-mute">Este cobro no generó comisiones.</div>
            ) : (
              <ul className="mt-1 flex flex-col gap-1.5">
                {t.comisiones.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 text-xs">
                    <span className="flex-1">
                      {c.beneficiario ?? 'sin beneficiario'}{c.codigo ? ` (${c.codigo})` : ''}
                      <span className="text-mute"> · {c.rol ?? '—'}</span>
                    </span>
                    <span className="tabular-nums">{money(c.generada)}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${c.estadoDePago === 'PAID' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>
                      {c.estadoDePago === 'PAID' ? `pagada ${fecha(c.fechaDePago)}` : 'pendiente'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        </ol>
      </div>
    </div>
  );
}

function Kpi({ lbl, dot, val, sub }: { lbl: string; dot: string; val: string; sub: string }) {
  return (
    <div className="card card-pad">
      <div className="text-[10.5px] uppercase tracking-wide text-mute font-semibold flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: dot }} />{lbl}</div>
      <div className="text-xl font-bold mt-1 tabular-nums">{val}</div>
      <div className="text-[11px] text-mute mt-0.5">{sub}</div>
    </div>
  );
}
function EmptyState({ what, cta }: { what: string; cta?: () => void }) {
  return (
    <div className="card card-pad text-center">
      <div className="text-3xl mb-2">📊</div>
      <b>Todavía no hay {what}</b>
      <p className="text-mute text-sm mt-1 max-w-md mx-auto">{cta ? 'Creá el primero para empezar a llevar el control.' : 'Aparecerán aquí a medida que entren.'}</p>
      {cta && <button className="btn-primary rounded-pill mt-3" onClick={cta}>+ Crear</button>}
    </div>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-surface rounded-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-xl">
        <div className="px-5 py-4 border-b border-line2 flex items-center justify-between"><b className="text-base">{title}</b><button className="text-mute text-xl" onClick={onClose}>×</button></div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/**
 * El período manda sobre la fecha, no al revés.
 *
 * Antes este formulario no tenía campo de fecha y el backend caía a la fecha
 * del sistema: estando en mayo, el egreso se guardaba en septiembre y
 * desaparecía de la pantalla donde lo acababas de crear. Ahora la fecha se pide
 * siempre, nace dentro del período que estás mirando, y salirse de él exige
 * decirlo a propósito. El backend lo vuelve a comprobar por su cuenta.
 */
function EgresoModal({ cats, periodo, onClose, onSaved }: { cats: Cat[]; periodo: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ concept: '', categoryId: '', supplier: '', amountUsd: '', method: 'Tarjeta', account: '', status: 'PENDING', note: '' });
  const [fecha, setFecha] = useState(() => diaPorDefectoDelPeriodo(periodo));
  const [confirmaOtroPeriodo, setConfirmaOtroPeriodo] = useState(false);
  const [mode, setMode] = useState<'fijo' | 'pct'>('fijo');
  const [pct, setPct] = useState({ rate: '8.6', base: '' });
  const [busy, setBusy] = useState(false);
  const calc = mode === 'pct' ? (Number(pct.rate.replace(',', '.')) || 0) * (Number(pct.base.replace(',', '.')) || 0) / 100 : 0;
  const fueraDelPeriodo = !!fecha && !diaEnPeriodo(fecha, periodo);
  async function save() {
    if (!f.concept.trim()) { toast('Ponle un concepto'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) { toast('Ponle una fecha al egreso'); return; }
    if (fueraDelPeriodo && !confirmaOtroPeriodo) { toast(`Esa fecha es de otro período. Confírmalo para guardarla.`); return; }
    setBusy(true);
    const body: any = { concept: f.concept, categoryId: f.categoryId || undefined, supplier: f.supplier || undefined, method: f.method, account: f.account || undefined, status: f.status, note: f.note || undefined, expenseDate: fecha, periodo, confirmarOtroPeriodo: fueraDelPeriodo || undefined };
    if (mode === 'pct') { body.pctRate = Number(pct.rate.replace(',', '.')); body.pctBase = Number(pct.base.replace(',', '.')); }
    else body.amountUsd = Number(f.amountUsd.replace(',', '.'));
    const r = await api(`/admin/contabilidad/egresos`, { method: 'POST', body: JSON.stringify(body) }).catch((e: any) => { toast(e?.message || 'No se pudo guardar'); return null; });
    setBusy(false);
    if (!r) return;
    // Queda en el período de SU fecha, no en el que estabas mirando. Si no es
    // el mismo, se dice — si no, parece que el egreso se perdió.
    toast(fueraDelPeriodo ? `Egreso guardado en ${nombreDePeriodo(fecha.slice(0, 7))}` : 'Egreso guardado');
    onSaved();
  }
  return (
    <Modal title="Crear egreso" onClose={onClose}>
      <div className="mb-3"><label className="label">Concepto</label><input className="input w-full" value={f.concept} onChange={(e) => setF({ ...f, concept: e.target.value })} placeholder="Fee pasarela, Meta Ads, Railway…" /></div>
      <div className="mb-3">
        <label className="label">Fecha</label>
        <input type="date" className="input w-full" value={fecha} onChange={(e) => { setFecha(e.target.value); setConfirmaOtroPeriodo(false); }} />
        {fueraDelPeriodo ? (
          <div className="mt-2 rounded-lg border border-warn bg-warn-soft p-3">
            <div className="text-xs font-semibold mb-1 text-warn-ink">Esa fecha es de otro período</div>
            <p className="text-xs text-mute mb-2">
              Estás gestionando <b>{nombreDePeriodo(periodo)}</b> y esta fecha cae en{' '}
              <b>{nombreDePeriodo(fecha.slice(0, 7))}</b>. Si guardas, el egreso queda ahí
              y no lo verás en esta pantalla.
            </p>
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input type="checkbox" checked={confirmaOtroPeriodo} onChange={(e) => setConfirmaOtroPeriodo(e.target.checked)} />
              Sí, registrarlo en {nombreDePeriodo(fecha.slice(0, 7))}
            </label>
          </div>
        ) : (
          <p className="text-xs text-mute mt-1">Queda registrado en {nombreDePeriodo(fecha.slice(0, 7))}.</p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Categoría</label><select className="input w-full" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">—</option>{cats.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div><label className="label">Proveedor / persona</label><input className="input w-full" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} placeholder="Opcional" /></div>
      </div>
      <div className="mb-3">
        <label className="label">Tipo de monto</label>
        <div className="inline-flex bg-bg2 border border-line rounded-pill p-1 mb-2">
          <button type="button" onClick={() => setMode('fijo')} className={`px-3 py-1.5 rounded-pill text-xs font-semibold ${mode === 'fijo' ? 'bg-white shadow-sm2' : 'text-mute'}`}>Fijo</button>
          <button type="button" onClick={() => setMode('pct')} className={`px-3 py-1.5 rounded-pill text-xs font-semibold ${mode === 'pct' ? 'bg-white shadow-sm2' : 'text-mute'}`}>Porcentaje</button>
        </div>
        {mode === 'fijo' ? <input className="input w-full" value={f.amountUsd} onChange={(e) => setF({ ...f, amountUsd: e.target.value })} placeholder="$0,00" /> : (
          <div>
            <div className="grid grid-cols-2 gap-2 mb-2">
              <div className="flex items-center gap-1"><input className="input w-full text-right" value={pct.rate} onChange={(e) => setPct({ ...pct, rate: e.target.value })} /><span className="font-semibold">%</span></div>
              <div className="flex items-center gap-1"><span className="text-xs text-mute whitespace-nowrap">sobre</span><input className="input w-full text-right" value={pct.base} onChange={(e) => setPct({ ...pct, base: e.target.value })} placeholder="base" /></div>
            </div>
            <div className="bg-bg2 rounded-lg px-3 py-2 flex justify-between text-sm"><span>Monto calculado</span><b>{money(calc)}</b></div>
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Método</label><select className="input w-full" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option>Tarjeta</option><option>Transferencia</option><option>Binance</option><option>Nequi</option><option>Efectivo</option></select></div>
        <div><label className="label">Estado</label><select className="input w-full" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="PENDING">Pendiente</option><option value="REVIEW">Por revisar</option><option value="PAID">Pagado</option></select></div>
      </div>
      <div className="flex gap-2 justify-end"><button className="btn-ghost rounded-pill" onClick={onClose}>Cancelar</button><button className="btn-primary rounded-pill" disabled={busy} onClick={save}>Guardar egreso</button></div>
    </Modal>
  );
}

function RecurrenteModal({ mes, cats, onClose, onSaved }: { mes: string; cats: Cat[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ concept: '', categoryId: '', supplier: '', amountUsd: '', periodicity: 'MENSUAL' });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!f.concept.trim() || !f.amountUsd) { toast('Concepto y monto'); return; }
    setBusy(true);
    const r = await api(`/admin/contabilidad/gastos-recurrentes`, { method: 'POST', body: JSON.stringify({ concept: f.concept, categoryId: f.categoryId || undefined, supplier: f.supplier || undefined, amountUsd: Number(f.amountUsd.replace(',', '.')), periodicity: f.periodicity, desde: mes }) }).catch((e: Error) => { toast(e?.message || 'No se pudo guardar'); return null; });
    setBusy(false);
    if (r) { toast(`Gasto guardado desde ${nombreDePeriodo(mes)}`); onSaved(); }
  }
  return (
    <Modal title={`Nuevo gasto operativo · desde ${nombreDePeriodo(mes)}`} onClose={onClose}>
      <div className="mb-3"><label className="label">Concepto</label><input className="input w-full" value={f.concept} onChange={(e) => setF({ ...f, concept: e.target.value })} placeholder="Railway, Claude, Meta Ads…" /></div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Categoría</label><select className="input w-full" value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">—</option>{cats.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div><label className="label">Proveedor</label><input className="input w-full" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} placeholder="Opcional" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div><label className="label">Monto</label><input className="input w-full" value={f.amountUsd} onChange={(e) => setF({ ...f, amountUsd: e.target.value })} placeholder="$0,00" /></div>
        <div><label className="label">Periodicidad</label><select className="input w-full" value={f.periodicity} onChange={(e) => setF({ ...f, periodicity: e.target.value })}><option>MENSUAL</option><option>QUINCENAL</option><option>ANUAL</option><option>PERSONALIZADO</option></select></div>
      </div>
      <div className="flex gap-2 justify-end"><button className="btn-ghost rounded-pill" onClick={onClose}>Cancelar</button><button className="btn-primary rounded-pill" disabled={busy} onClick={save}>Guardar</button></div>
    </Modal>
  );
}

function PagoModal({ exp, onClose, onSaved }: { exp: Exp; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState(String(exp.outstandingUsd));
  const [method, setMethod] = useState('Transferencia');
  const [busy, setBusy] = useState(false);
  async function save() {
    const n = Number(amount.replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) { toast('Monto inválido'); return; }
    setBusy(true);
    const r = await api<{ ok: boolean; status?: string; outstanding?: number }>(`/admin/contabilidad/egresos/${exp.id}/pago`, { method: 'PATCH', body: JSON.stringify({ amountPaidUsd: n, method }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) { toast(r.status === 'PAID' ? 'Pagado ✅' : `Parcial · saldo ${money(r.outstanding ?? 0)}`); onSaved(); } else toast('No se pudo registrar');
  }
  return (
    <Modal title={`Registrar pago — ${exp.concept}`} onClose={onClose}>
      <div className="bg-bg2 rounded-lg px-4 py-3 mb-4 flex justify-between text-sm"><span>Total {money(exp.amountUsd)} · Pagado {money(exp.amountPaidUsd)}</span><b>Saldo {money(exp.outstandingUsd)}</b></div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Monto a pagar</label><input className="input w-full" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div><label className="label">Método</label><select className="input w-full" value={method} onChange={(e) => setMethod(e.target.value)}><option>Transferencia</option><option>Binance</option><option>Nequi</option><option>Tarjeta</option><option>Efectivo</option></select></div>
      </div>
      <p className="text-xs text-mute mb-4">Podés pagar el total o una parte. Un pago parcial deja el saldo pendiente con historial.</p>
      <div className="flex gap-2 justify-end"><button className="btn-ghost rounded-pill" onClick={onClose}>Cancelar</button><button className="btn-primary rounded-pill" disabled={busy} onClick={save}>Registrar pago</button></div>
    </Modal>
  );
}

function EmpModal({ emp, onClose, onSaved }: { emp?: PEmp | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: emp?.name ?? '',
    role: emp?.role ?? '',
    payType: emp?.payType ?? 'Fijo',
    amountUsd: emp ? String(emp.amountUsd) : '',
    periodicity: emp?.periodicity ?? 'QUINCENAL',
    active: emp?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const monto = Number(f.amountUsd.replace(',', '.'));
  async function save() {
    if (!f.name.trim() || !f.amountUsd || !Number.isFinite(monto)) { toast('Nombre y monto'); return; }
    setBusy(true);
    const body = JSON.stringify({ name: f.name, role: f.role || undefined, payType: f.payType, amountUsd: monto, periodicity: f.periodicity, ...(emp ? { active: f.active } : {}) });
    const r = await api(
      emp ? `/admin/contabilidad/nomina/colaboradores/${emp.id}` : `/admin/contabilidad/nomina/colaboradores`,
      { method: emp ? 'PATCH' : 'POST', body },
    ).catch(() => null);
    setBusy(false);
    if (r) { toast(emp ? 'Colaborador actualizado' : 'Colaborador guardado'); onSaved(); } else toast('No se pudo guardar');
  }
  return (
    <Modal title={emp ? `Editar a ${emp.name}` : 'Nuevo colaborador'} onClose={onClose}>
      <div className="mb-3"><label className="label">Nombre</label><input className="input w-full" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Cargo</label><input className="input w-full" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} placeholder="Marketing, Soporte…" /></div>
        <div><label className="label">Tipo de pago</label><select className="input w-full" value={f.payType} onChange={(e) => setF({ ...f, payType: e.target.value })}><option>Fijo</option><option>Por proyecto</option></select></div>
      </div>
      <div className="grid grid-cols-2 gap-3 mb-2">
        <div><label className="label">Monto por período (USD)</label><input className="input w-full" inputMode="decimal" value={f.amountUsd} onChange={(e) => setF({ ...f, amountUsd: e.target.value })} placeholder="0,00" /></div>
        <div><label className="label">Periodicidad</label><select className="input w-full" value={f.periodicity} onChange={(e) => setF({ ...f, periodicity: e.target.value })}><option>QUINCENAL</option><option>MENSUAL</option><option>PERSONALIZADO</option></select></div>
      </div>
      {/* Los tres primeros colaboradores se guardaron en PESOS (800.000…) en este
          campo, que es de dólares: la cascada habría restado 800 mil dólares. */}
      {Number.isFinite(monto) && monto > 20000 && (
        <p className="text-xs text-amber-700 mb-3">¿Está en pesos? La contabilidad va en <strong>dólares</strong>: {money(monto)} por {f.periodicity === 'QUINCENAL' ? 'quincena' : 'período'}.</p>
      )}
      <p className="text-xs text-mute mb-4">Es el monto de referencia: al generar el pago de cada mes puedes cambiarlo solo para ese mes.</p>
      {emp && (
        <label className="flex items-center gap-2 text-sm mb-4"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activo (entra en los pagos nuevos)</label>
      )}
      <div className="flex gap-2 justify-end"><button className="btn-ghost rounded-pill" onClick={onClose}>Cancelar</button><button className="btn-primary rounded-pill" disabled={busy} onClick={save}>Guardar</button></div>
    </Modal>
  );
}

// Por defecto, el mes en curso: es el corte que se genera el 99% de las veces
// y evita que el corte nazca sin fechas (ver `save`).
function mesEnCurso(): { desde: string; hasta: string } {
  const h = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const ultimo = new Date(h.getFullYear(), h.getMonth() + 1, 0).getDate();
  return {
    desde: `${h.getFullYear()}-${p(h.getMonth() + 1)}-01`,
    hasta: `${h.getFullYear()}-${p(h.getMonth() + 1)}-${p(ultimo)}`,
  };
}

function GenModal({ emps, runs, scope, onClose, onSaved }: { emps: PEmp[]; runs: PRun[]; scope: string; onClose: () => void; onSaved: () => void }) {
  // `runs` son los del período que se está mirando: si Sara está en agosto y
  // genera el 1-15 de septiembre, el duplicado no estaría en esa lista y el
  // aviso no saldría. Se piden todos, una vez, al abrir.
  const [todosLosCortes, setTodosLosCortes] = useState<PRun[]>(runs);
  useEffect(() => {
    void api<PRun[]>(`/admin/contabilidad/nomina/cortes?scope=${scope}&period=todo`)
      .then((r) => { if (Array.isArray(r)) setTodosLosCortes(r); })
      .catch(() => {});
  }, [scope]);
  const [period, setPeriod] = useState('');
  const [rango, setRango] = useState(mesEnCurso);
  // La BASE también se edita aquí: el monto de un colaborador no es el mismo
  // todos los meses (Sara: «este mes 100.000 y el próximo 300.000»). La ficha
  // solo da el valor de partida.
  const [sel, setSel] = useState<Record<string, { on: boolean; base: string; bonus: string; ded: string }>>(() => Object.fromEntries(emps.map((e) => [e.id, { on: true, base: String(e.amountUsd), bonus: '', ded: '' }])));
  const [busy, setBusy] = useState(false);
  const num = (v: string | undefined) => Number((v || '0').replace(',', '.')) || 0;
  const rowTotal = (e: PEmp) => { const s = sel[e.id]; return num(s?.base) + num(s?.bonus) - num(s?.ded); };
  const total = emps.filter((e) => sel[e.id]?.on).reduce((a, e) => a + rowTotal(e), 0);
  const cambiar = (id: string, campo: 'on' | 'base' | 'bonus' | 'ded', valor: string | boolean) =>
    setSel((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { on: true, base: '', bonus: '', ded: '' }), [campo]: valor } }));
  // Atajo para el caso de siempre: el mes entero, con la quincena contada dos veces.
  function mesCompleto() {
    const m = mesEnCurso();
    const nombre = new Date(`${m.desde}T12:00:00Z`).toLocaleDateString('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    setPeriod(`Nómina ${nombre}`);
    setRango(m);
    setSel(Object.fromEntries(emps.map((e) => [e.id, { on: true, base: String(e.periodicity === 'QUINCENAL' ? e.amountUsd * 2 : e.amountUsd), bonus: '', ded: '' }])));
  }
  async function save() {
    const items = emps.filter((e) => sel[e.id]?.on).map((e) => ({ employeeId: e.id, employeeName: e.name, role: e.role, baseUsd: num(sel[e.id].base), bonusUsd: num(sel[e.id].bonus), deductionUsd: num(sel[e.id].ded) }));
    if (!period.trim() || items.length === 0) { toast('Período y al menos un colaborador'); return; }
    if (!rango.desde || !rango.hasta) { toast('Indica desde y hasta qué día cubre el corte'); return; }
    if (rango.hasta < rango.desde) { toast('El corte no puede terminar antes de empezar'); return; }
    setBusy(true);
    // Las fechas van SIEMPRE, no solo la etiqueta: `periodLabel` es texto libre
    // y no sirve para saber a qué mes pertenece el corte. Mientras se mandó solo
    // la etiqueta, la nómina no entraba en ningún reporte ni en ningún cierre y
    // la utilidad salía inflada por ese monto. Al mediodía, para que el borde
    // del mes no se corra por zona horaria.
    const r = await api(`/admin/contabilidad/nomina/cortes`, { method: 'POST', body: JSON.stringify({ periodLabel: period, periodStart: `${rango.desde}T12:00:00.000Z`, periodEnd: `${rango.hasta}T12:00:00.000Z`, items }) }).catch(() => null);
    setBusy(false);
    if (r) { toast('Corte de nómina generado'); onSaved(); } else toast('No se pudo generar');
  }
  // Ya existe un corte que termina ese mismo día: casi siempre es que falta
  // alguien, no que haya que generar otro igual (Sara generó dos del 1-15).
  const yaHay = todosLosCortes.find((r) => (r.periodEnd ?? '').slice(0, 10) === rango.hasta);
  // Con ABONOS, no con el estado: un corte PARCIAL no está «pagado» pero el
  // detalle tampoco deja agregarle a nadie, así que mandarla ahí sería un
  // callejón sin salida. Es el mismo criterio que usa el backend.
  const yaHayConAbonos = !!yaHay && Number(yaHay.amountPaidUsd) > 0;
  return (
    <Modal title="Generar pago de nómina" onClose={onClose}>
      {yaHay && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs mb-3">
          Ya hay un corte que termina el {rango.hasta}: <strong>{yaHay.periodLabel}</strong> ({money(yaHay.totalUsd)},{' '}
          {yaHayConAbonos ? `con ${money(yaHay.amountPaidUsd)} ya pagados` : 'sin pagos todavía'}).
          {yaHayConAbonos
            ? ' Como ya tiene pagos, un corte nuevo con la misma fecha es lo correcto: deja marcados solo a los que falten y desmarca a los que ya cobraron.'
            : ' Si solo falta un colaborador, cierra esto y agrégalo desde el detalle de ese corte en vez de generar otro.'}
        </div>
      )}
      <button className="btn-ghost rounded-pill text-xs mb-3" onClick={mesCompleto}>Mes completo (quincenas × 2)</button>
      <div className="mb-3"><label className="label">Período</label><input className="input w-full" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="Quincena 1–15 sep 2026" /></div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Desde</label><input type="date" className="input w-full" value={rango.desde} onChange={(e) => setRango({ ...rango, desde: e.target.value })} /></div>
        <div><label className="label">Hasta</label><input type="date" className="input w-full" value={rango.hasta} onChange={(e) => setRango({ ...rango, hasta: e.target.value })} /></div>
      </div>
      <p className="text-xs text-mute -mt-2 mb-3">Estas fechas deciden en qué mes contable entra el corte.</p>
      <div className="mb-3">
        <label className="label">Colaboradores (USD)</label>
        {emps.length === 0 ? <p className="text-mute text-sm">No hay colaboradores activos. Agrega uno primero.</p> : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-mute"><span className="w-4" /><span className="flex-1">Colaborador</span><span className="w-24 text-right">Base</span><span className="w-16 text-right">Bono</span><span className="w-16 text-right">Deduc.</span><span className="w-20 text-right">Total</span></div>
            {emps.map((e) => (
              <div key={e.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={sel[e.id]?.on ?? false} onChange={(ev) => cambiar(e.id, 'on', ev.target.checked)} />
                <span className="flex-1 truncate">{e.name}</span>
                <input className="input w-24 text-right py-1" inputMode="decimal" value={sel[e.id]?.base ?? ''} onChange={(ev) => cambiar(e.id, 'base', ev.target.value)} />
                <input className="input w-16 text-right py-1" inputMode="decimal" placeholder="+" value={sel[e.id]?.bonus ?? ''} onChange={(ev) => cambiar(e.id, 'bonus', ev.target.value)} />
                <input className="input w-16 text-right py-1" inputMode="decimal" placeholder="−" value={sel[e.id]?.ded ?? ''} onChange={(ev) => cambiar(e.id, 'ded', ev.target.value)} />
                <span className="w-20 text-right tabular-nums font-medium">{money(rowTotal(e))}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="bg-bg2 rounded-lg px-4 py-3 mb-4 flex justify-between font-bold"><span>Total a pagar</span><span>{money(total)}</span></div>
      <div className="flex gap-2 justify-end"><button className="btn-ghost rounded-pill" onClick={onClose}>Cancelar</button><button className="btn-primary rounded-pill" disabled={busy} onClick={save}>Generar corte</button></div>
    </Modal>
  );
}

function PayRunModal({ run, onClose, onSaved }: { run: PRun; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState(String(run.outstandingUsd));
  const [method, setMethod] = useState('Transferencia');
  const [busy, setBusy] = useState(false);
  async function save() {
    const n = Number(amount.replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) { toast('Monto inválido'); return; }
    setBusy(true);
    const r = await api<{ ok: boolean; status?: string; outstanding?: number }>(`/admin/contabilidad/nomina/cortes/${run.id}/pago`, { method: 'PATCH', body: JSON.stringify({ amountPaidUsd: n, method }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) { toast(r.status === 'PAID' ? 'Pagado ✅' : `Parcial · saldo ${money(r.outstanding ?? 0)}`); onSaved(); } else toast('No se pudo registrar');
  }
  return (
    <Modal title={`Registrar pago — ${run.periodLabel}`} onClose={onClose}>
      <div className="bg-bg2 rounded-lg px-4 py-3 mb-4 flex justify-between text-sm"><span>Total {money(run.totalUsd)} · Pagado {money(run.amountPaidUsd)}</span><b>Saldo {money(run.outstandingUsd)}</b></div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div><label className="label">Monto a pagar</label><input className="input w-full" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div><label className="label">Método</label><select className="input w-full" value={method} onChange={(e) => setMethod(e.target.value)}><option>Transferencia</option><option>Binance</option><option>Nequi</option><option>Efectivo</option></select></div>
      </div>
      <div className="flex gap-2 justify-end"><button className="btn-ghost rounded-pill" onClick={onClose}>Cancelar</button><button className="btn-primary rounded-pill" disabled={busy} onClick={save}>Registrar pago</button></div>
    </Modal>
  );
}

function RunDetailModal({ id, emps, onClose, onChanged }: { id: string; emps: PEmp[]; onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState<PItem[] | null>(null);
  const [label, setLabel] = useState('');
  const [pagado, setPagado] = useState(0);
  const [edit, setEdit] = useState<Record<string, { base: string; bonus: string; ded: string }>>({});
  const [busy, setBusy] = useState(false);
  const cargar = useCallback(() => {
    api<{ periodLabel: string; amountPaidUsd: number; items: PItem[] }>(`/admin/contabilidad/nomina/cortes/${id}`)
      .then((d) => {
        if (!d) return;
        setItems(d.items);
        setLabel(d.periodLabel);
        setPagado(Number(d.amountPaidUsd) || 0);
        setEdit(Object.fromEntries(d.items.map((it) => [it.id, { base: String(it.baseUsd), bonus: String(it.bonusUsd), ded: String(it.deductionUsd) }])));
      })
      .catch(() => setItems([]));
  }, [id]);
  useEffect(() => { cargar(); }, [cargar]);
  const num = (v: string | undefined) => Number((v || '0').replace(',', '.')) || 0;
  async function guardar(it: PItem) {
    const e = edit[it.id];
    setBusy(true);
    const r = await api<{ ok: boolean }>(`/admin/contabilidad/nomina/cortes/${id}/items/${it.id}`, { method: 'PATCH', body: JSON.stringify({ baseUsd: num(e?.base), bonusUsd: num(e?.bonus), deductionUsd: num(e?.ded) }) }).catch((err: Error) => {
      // El backend explica por qué (p. ej. un pago ya abonado no puede bajar de lo pagado).
      toast(err?.message || 'No se pudo guardar');
      return undefined;
    });
    setBusy(false);
    if (r?.ok) { toast('Monto actualizado'); cargar(); onChanged(); } else if (r !== undefined) toast('No se pudo guardar');
  }
  async function quitar(it: PItem) {
    if (!window.confirm(`¿Quitar a ${it.employeeName} de este pago?`)) return;
    const r = await api<{ ok: boolean }>(`/admin/contabilidad/nomina/cortes/${id}/items/${it.id}`, { method: 'DELETE' }).catch((err: Error) => {
      toast(err?.message || 'No se pudo quitar');
      return undefined;
    });
    if (r?.ok) { toast('Quitado del pago'); cargar(); onChanged(); } else if (r !== undefined) toast('No se pudo quitar');
  }
  async function borrarCorte() {
    if (!window.confirm(`¿Borrar el pago «${label}»? Sale de la nómina y de la cascada de ese mes.`)) return;
    const r = await api<{ ok: boolean }>(`/admin/contabilidad/nomina/cortes/${id}`, { method: 'DELETE' }).catch(() => null);
    if (r?.ok) { toast('Pago borrado'); onChanged(); onClose(); } else toast('Solo se puede borrar un pago sin abonos');
  }
  // Agregar a alguien que faltó, sin generar otro corte igual.
  const [nuevoId, setNuevoId] = useState('');
  const [nuevaBase, setNuevaBase] = useState('');
  // Por id Y por nombre, el mismo criterio que el candado del backend: si a
  // alguien le corrigieron el nombre, por nombre volvería a salir como faltante.
  const faltantes = emps.filter(
    (e) => !(items ?? []).some((it) => it.employeeId === e.id || it.employeeName === e.name),
  );
  async function agregar() {
    const emp = emps.find((e) => e.id === nuevoId);
    if (!emp) { toast('Elige a quién agregar'); return; }
    setBusy(true);
    const r = await api<{ ok: boolean; motivo?: string }>(`/admin/contabilidad/nomina/cortes/${id}/items`, {
      method: 'POST',
      body: JSON.stringify({
        employeeId: emp.id,
        employeeName: emp.name,
        role: emp.role ?? undefined,
        baseUsd: nuevaBase ? num(nuevaBase) : emp.amountUsd,
      }),
    }).catch((err: Error) => { toast(err?.message || 'No se pudo agregar'); return undefined; });
    setBusy(false);
    if (r?.ok) { toast(`${emp.name} agregado al pago`); setNuevoId(''); setNuevaBase(''); cargar(); onChanged(); }
    else if (r && !r.ok) toast(
      r.motivo === 'ya-pagado' ? 'Este pago ya tiene abonos: genera un corte aparte'
        : r.motivo === 'ya-esta' ? 'Esa persona ya está en este pago'
        : 'No se pudo agregar',
    );
  }

  const cambiado = (it: PItem) => {
    const e = edit[it.id];
    return !!e && (num(e.base) !== it.baseUsd || num(e.bonus) !== it.bonusUsd || num(e.ded) !== it.deductionUsd);
  };
  return (
    <Modal title={`Detalle — ${label || 'corte'}`} onClose={onClose}>
      {items == null ? <p className="text-mute">Cargando…</p> : items.length === 0 ? <p className="text-mute">Sin ítems.</p> : (
        <>
          <p className="text-xs text-mute mb-3">Los montos de este pago se pueden corregir: cambian el total del corte y la nómina de su mes, no la ficha del colaborador.</p>
          <div className="overflow-x-auto"><table className="w-full text-sm min-w-[460px]">
            <thead className="text-mute text-[11px] uppercase"><tr><th className="text-left py-1">Colaborador</th><th className="text-right py-1">Base</th><th className="text-right py-1">Bono</th><th className="text-right py-1">Deduc</th><th className="text-right py-1">Total</th><th /></tr></thead>
            <tbody>{items.map((it) => (
              <tr key={it.id} className="border-t border-line2">
                <td className="py-2 pr-2">{it.employeeName}{it.role ? <span className="text-mute"> · {it.role}</span> : null}</td>
                <td className="text-right"><input className="input w-20 text-right py-1" inputMode="decimal" value={edit[it.id]?.base ?? ''} onChange={(ev) => setEdit({ ...edit, [it.id]: { ...edit[it.id], base: ev.target.value } })} /></td>
                <td className="text-right"><input className="input w-16 text-right py-1" inputMode="decimal" value={edit[it.id]?.bonus ?? ''} onChange={(ev) => setEdit({ ...edit, [it.id]: { ...edit[it.id], bonus: ev.target.value } })} /></td>
                <td className="text-right"><input className="input w-16 text-right py-1" inputMode="decimal" value={edit[it.id]?.ded ?? ''} onChange={(ev) => setEdit({ ...edit, [it.id]: { ...edit[it.id], ded: ev.target.value } })} /></td>
                <td className="text-right tabular-nums font-medium">{money(it.totalUsd)}</td>
                <td className="text-right whitespace-nowrap pl-2">
                  {cambiado(it) && <button className="text-xs font-semibold text-brand hover:underline mr-2" disabled={busy} onClick={() => void guardar(it)}>Guardar</button>}
                  <button className="text-xs text-red-600 hover:underline" onClick={() => void quitar(it)}>Quitar</button>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        </>
      )}
      {items != null && pagado <= 0 && (
        <>
          <div className="border-t border-line2 mt-4 pt-3">
            <div className="text-[11px] uppercase tracking-wider text-mute font-semibold mb-1.5">Agregar a alguien que faltó</div>
            {faltantes.length === 0 ? (
              <p className="text-xs text-mute">Ya están todos los colaboradores activos en este pago.</p>
            ) : (
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <label className="label">Colaborador</label>
                  <select className="input w-full" value={nuevoId} onChange={(e) => setNuevoId(e.target.value)}>
                    <option value="">Elegir…</option>
                    {faltantes.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                  </select>
                </div>
                <div className="w-28">
                  <label className="label">Base</label>
                  <input className="input w-full text-right" inputMode="decimal" placeholder={nuevoId ? String(emps.find((e) => e.id === nuevoId)?.amountUsd ?? '') : '0'} value={nuevaBase} onChange={(e) => setNuevaBase(e.target.value)} />
                </div>
                <button className="btn-primary rounded-pill text-sm" disabled={busy} onClick={() => void agregar()}>Agregar</button>
              </div>
            )}
          </div>
          <div className="flex justify-end mt-4"><button className="text-xs text-red-600 hover:underline" onClick={() => void borrarCorte()}>Borrar este pago</button></div>
        </>
      )}
      {items != null && pagado > 0 && (
        <p className="text-[11px] text-mute mt-4">
          Este pago ya tiene abonos, así que no se le puede agregar gente ni bajarlo por debajo de lo pagado.
          Si faltó alguien, genera un corte nuevo con la misma fecha solo para esa persona.
        </p>
      )}
    </Modal>
  );
}
