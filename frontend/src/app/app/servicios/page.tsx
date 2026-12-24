'use client';
import { PanelHeader } from '@/components/PanelHeader';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { toast } from '@/components/Toast';
import { useTranslations, useLocale } from 'next-intl';
import {
  alternarServicio,
  haceElServicio,
  haceTodos,
  serviciosAlCrear,
} from '@/lib/servicios-del-profesional.mjs';

// Fase 2 (PDF245 P7): panel del negocio para Reservas de Servicios (citas).
// Gestiona servicios, horarios/excepciones y la agenda de citas. Llama a
// /service-reservations/* (backend Fase 1).

type Service = {
  id: string;
  name: string;
  description: string | null;
  durationMin: number;
  priceCents: number | null;
  isActive: boolean;
  sortOrder: number;
  /** Producto del catálogo del que sale. Null = creado a mano. */
  productId?: string | null;
};
type ProductoDelCatalogo = {
  id: string;
  name: string;
  priceCents: number | null;
  isAvailable: boolean;
  category: string | null;
  serviceId: string | null;
};
type Avail = {
  id?: string;
  providerId?: string | null;
  weekday: number;
  startMin: number;
  endMin: number;
};
type Provider = {
  id: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  serviceIds: string[];
  genero?: 'hombre' | 'mujer' | null;
};
type Exception = {
  id: string;
  date: string;
  closed: boolean;
  startMin: number | null;
  endMin: number | null;
};
type Appt = {
  id: string;
  serviceId: string;
  providerId: string | null;
  customerName: string;
  customerPhone: string;
  startAt: string;
  endAt: string;
  status: string;
  notes: string | null;
  service?: { name: string; durationMin: number };
};
type Slot = { startAt: string; label: string };

// El orden de la semana; el nombre del día lo pone `Intl` con el idioma
// activo. Estaba escrito a mano en español, igual que el resto.
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
/** 2026-01-04 es domingo: sumarle el número del día da ese día. */
const nombreDelDia = (n: number, locale: string) =>
  new Date(Date.UTC(2026, 0, 4 + n)).toLocaleDateString(locale, {
    weekday: 'long',
    timeZone: 'UTC',
  });
const APPT_COLOR: Record<string, { bg: string; fg: string }> = {
  pending: { bg: '#fef9c3', fg: '#a16207' },
  confirmed: { bg: '#dbeafe', fg: '#1d4ed8' },
  completed: { bg: '#dcfce7', fg: '#15803d' },
  cancelled: { bg: '#fee2e2', fg: '#b91c1c' },
  no_show: { bg: '#f3f4f6', fg: '#6b7280' },
};
const APPT_CLAVE: Record<string, string> = {
  pending: 'statusPending',
  confirmed: 'statusConfirmed',
  completed: 'statusCompleted',
  cancelled: 'statusCancelled',
  no_show: 'statusNoShow',
};

const inp =
  'w-full rounded-[10px] px-3 py-2 text-sm outline-none border border-[#dfe3e8] focus:border-[#0ea5e9] bg-white';
const minToHhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const hhmmToMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
const fmtPrice = (c: number | null) =>
  c == null ? '—' : `$${(c / 100).toFixed(2)}`;
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export default function ServiciosPage() {
  const t = useTranslations('app_services');
  const [tab, setTab] = useState<
    'servicios' | 'profesionales' | 'horarios' | 'agenda'
  >('servicios');
  const [services, setServices] = useState<Service[]>([]);
  const [availability, setAvailability] = useState<Avail[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [timezone, setTimezone] = useState('America/Bogota');
  const [slug, setSlug] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // «Horario» en la ficha de un profesional abre Horarios ya con él elegido.
  const [horarioDe, setHorarioDe] = useState<string>('');

  const loadConfig = useCallback(async () => {
    try {
      const c = await api<{
        timezone: string;
        slug: string | null;
        services: Service[];
        availability: Avail[];
        providers: Provider[];
      }>('/service-reservations/config');
      setServices(c?.services ?? []);
      setAvailability(c?.availability ?? []);
      setProviders(c?.providers ?? []);
      setTimezone(c?.timezone ?? 'America/Bogota');
      setSlug(c?.slug ?? null);
    } catch {
      /* noop */
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  return (
    <div className="max-w-3xl">
      <PanelHeader
        tutorial="servicios" title={t('title')} subtitle={t('intro')} />
      {slug && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2 mb-4 text-xs"
          style={{ background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e40af' }}
        >
          <span>{t('linkForCustomers')}</span>
          <code className="font-mono">{`${typeof window !== 'undefined' ? window.location.origin : ''}/cita/${slug}`}</code>
          <button
            onClick={() => {
              navigator.clipboard
                ?.writeText(`${window.location.origin}/cita/${slug}`)
                .then(() => toast(t('linkCopied'), 'success'))
                .catch(() => null);
            }}
            className="ml-auto font-semibold"
            style={{ color: '#1d4ed8' }}
          >
            {t('copy')}
          </button>
        </div>
      )}

      <div className="flex gap-2 mb-4">
        {(
          [
            ['servicios', t('tabServices')],
            ['profesionales', t('tabProviders')],
            ['horarios', t('tabSchedule')],
            ['agenda', t('tabAgenda')],
          ] as [typeof tab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => {
              setHorarioDe('');
              setTab(k);
            }}
            className="text-sm font-semibold rounded-full px-4 py-1.5"
            style={
              tab === k
                ? { background: '#0ea5e9', color: 'white' }
                : { background: 'white', color: '#475569', border: '1px solid #e2e8f0' }
            }
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-sm" style={{ color: '#9aa4af' }}>{t('loading')}</div>
      ) : tab === 'servicios' ? (
        <ServicesTab services={services} providers={providers} onChange={loadConfig} />
      ) : tab === 'profesionales' ? (
        <ProvidersTab
          providers={providers}
          services={services}
          availability={availability}
          onChange={loadConfig}
          onEditSchedule={(id) => {
            setHorarioDe(id);
            setTab('horarios');
          }}
        />
      ) : tab === 'horarios' ? (
        <ScheduleTab
          availability={availability}
          providers={providers}
          initialProvider={horarioDe}
          onSaved={loadConfig}
        />
      ) : (
        <AgendaTab services={services} providers={providers} timezone={timezone} />
      )}
    </div>
  );
}

// ───────────────────── Tab: Servicios ─────────────────────
function ServicesTab({
  services,
  providers,
  onChange,
}: {
  services: Service[];
  providers: Provider[];
  onChange: () => void;
}) {
  const t = useTranslations('app_services');
  const todos = services.map((s) => s.id);
  const activos = providers.filter((p) => p.isActive);
  const [name, setName] = useState('');
  const [duration, setDuration] = useState('30');
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!name.trim()) {
      toast(t('needServiceName'), 'error');
      return;
    }
    setBusy(true);
    try {
      await api('/service-reservations/services', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          durationMin: Number(duration) || 30,
          priceCents: price.trim() === '' ? null : Math.round(Number(price) * 100),
        }),
      });
      setName('');
      setDuration('30');
      setPrice('');
      toast(t('serviceCreated'), 'success');
      onChange();
    } catch (e: any) {
      toast(e.message ?? t('createError'), 'error');
    } finally {
      setBusy(false);
    }
  }
  async function guardarDuracion(s: Service, durationMin: number) {
    try {
      await api(`/service-reservations/services/${s.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ durationMin }),
      });
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }
  async function toggle(s: Service) {
    try {
      await api(`/service-reservations/services/${s.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !s.isActive }),
      });
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }
  async function remove(s: Service) {
    if (!confirm(t('confirmDeleteService', { name: s.name }))) return;
    try {
      await api(`/service-reservations/services/${s.id}`, { method: 'DELETE' });
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }

  return (
    <div className="space-y-4">
      <DesdeElCatalogo services={services} onChange={onChange} />

      <div className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec' }}>
        <div className="text-xs font-bold uppercase mb-2" style={{ color: '#6b7280' }}>
          {t('manualTitle')}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input className={inp + ' sm:col-span-2'} placeholder={t('serviceNamePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
          <input className={inp} type="number" min={5} placeholder={t('minutes')} value={duration} onChange={(e) => setDuration(e.target.value)} title={t('durationTitle')} />
          <input className={inp} type="number" step="0.01" placeholder={t('pricePlaceholder')} value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <button onClick={add} disabled={busy} className="mt-2 text-sm font-semibold text-white rounded-[10px] py-2 px-4" style={{ background: '#16a34a', opacity: busy ? 0.6 : 1 }}>
          {busy ? '…' : t('addService')}
        </button>
      </div>

      {services.length === 0 ? (
        <div className="text-sm rounded-lg px-3 py-6 text-center" style={{ color: '#9aa4af', border: '1px dashed #e5e7eb' }}>
          {t('noServices')}
        </div>
      ) : (
        <div className="space-y-1.5">
          {services.map((s) => (
            <div key={s.id} className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec', opacity: s.isActive ? 1 : 0.6 }}>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold flex items-center gap-1.5 flex-wrap" style={{ color: '#16241c' }}>
                  {s.name}
                  {s.productId && (
                    <span
                      className="text-[10px] font-semibold rounded-full px-2 py-0.5"
                      style={{ background: '#ecfdf5', color: '#15803d' }}
                      title={t('fromCatalogEditHint')}
                    >
                      {t('fromCatalogBadge')}
                    </span>
                  )}
                </div>
                <div className="text-[12px] flex items-center gap-1 flex-wrap" style={{ color: '#6b7785' }}>
                  ⏱️
                  {/* Cada servicio dura lo suyo: al traer varios del catálogo
                      entran con la misma duración y aquí se ajusta uno a uno. */}
                  <input
                    key={`${s.id}-${s.durationMin}`}
                    type="number"
                    min={5}
                    max={720}
                    defaultValue={s.durationMin}
                    title={t('durationTitle')}
                    className="w-14 rounded-[6px] px-1 py-0.5 text-[12px] border border-[#dfe3e8] bg-white"
                    onBlur={(e) => {
                      const n = Math.round(Number(e.target.value));
                      if (n >= 5 && n <= 720 && n !== s.durationMin) void guardarDuracion(s, n);
                      else e.target.value = String(s.durationMin);
                    }}
                  />
                  min · {fmtPrice(s.priceCents)}
                  {s.productId ? ` · ${t('fromCatalogEditHint')}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0 text-[11px] font-semibold">
                <button onClick={() => toggle(s)} style={{ color: '#0ea5e9' }}>
                  {s.isActive ? t('deactivate') : t('activate')}
                </button>
                <button onClick={() => remove(s)} style={{ color: '#b91c1c' }}>
                  {t('delete')}
                </button>
              </div>
            </div>
            {/* Quién lo hace: lo mismo que la pestaña Profesionales, visto
                desde el servicio. Sin profesionales, la agenda es del negocio. */}
            {activos.length > 0 && (
              <div className="mt-2">
                <div className="text-[11px] mb-1" style={{ color: '#9aa4af' }}>
                  {t('providersWhoDoIt')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activos.map((p) => (
                    <ChipServicio
                      key={p.id}
                      on={haceElServicio(p.serviceIds, s.id, todos)}
                      label={p.name}
                      onClick={() => void cambiarServicioDelProfesional(p, s.id, todos, t, onChange)}
                    />
                  ))}
                </div>
              </div>
            )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────────────────── Tab: Profesionales ─────────────────────
// Servicios desde el catálogo: el negocio ya tiene sus servicios con precio en
// el catálogo; volver a escribirlos aquí era doble trabajo y se desfasaban
// (PRIMOR BARBER SHOP, 2026-12-14). Nombre y precio los manda el catálogo.
function DesdeElCatalogo({ services, onChange }: { services: Service[]; onChange: () => void }) {
  const t = useTranslations('app_services');
  const [productos, setProductos] = useState<ProductoDelCatalogo[] | null>(null);
  const [elegidos, setElegidos] = useState<Set<string>>(new Set());
  const [buscar, setBuscar] = useState('');
  const [duracion, setDuracion] = useState('30');
  const [busy, setBusy] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setProductos((await api<ProductoDelCatalogo[]>('/service-reservations/catalog')) ?? []);
    } catch {
      // Backend sin el endpoint todavía: se sigue con la creación a mano.
      setProductos(null);
    }
  }, []);
  // Se recarga cuando cambia la lista de servicios (agregar o borrar uno).
  useEffect(() => {
    void cargar();
  }, [cargar, services.length]);

  const disponibles = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    return (productos ?? []).filter(
      (p) => !p.serviceId && (!q || p.name.toLowerCase().includes(q) || (p.category ?? '').toLowerCase().includes(q)),
    );
  }, [productos, buscar]);

  if (productos === null) return null;

  function alternar(id: string) {
    setElegidos((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function agregar() {
    if (elegidos.size === 0) {
      toast(t('fromCatalogPickOne'), 'error');
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ creados: number }>('/service-reservations/services/from-catalog', {
        method: 'POST',
        body: JSON.stringify({ productIds: [...elegidos], durationMin: Number(duracion) || 30 }),
      });
      setElegidos(new Set());
      toast(t('fromCatalogAdded', { count: r?.creados ?? 0 }), 'success');
      onChange();
      void cargar();
    } catch (e: any) {
      toast(e.message ?? t('createError'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const sinLinkear = productos.filter((p) => !p.serviceId).length;

  return (
    <div className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec' }}>
      <div className="text-xs font-bold uppercase mb-1" style={{ color: '#6b7280' }}>
        {t('fromCatalogTitle')}
      </div>
      <p className="text-[12px] mb-2" style={{ color: '#6b7785' }}>
        {t('fromCatalogHint')}
      </p>
      {productos.length === 0 ? (
        <div className="text-sm py-2" style={{ color: '#9aa4af' }}>{t('fromCatalogEmpty')}</div>
      ) : sinLinkear === 0 ? (
        <div className="text-sm py-2" style={{ color: '#15803d' }}>{t('fromCatalogAllAdded')}</div>
      ) : (
        <>
          {sinLinkear > 8 && (
            <input
              className={inp + ' mb-2'}
              placeholder={t('fromCatalogSearch')}
              value={buscar}
              onChange={(e) => setBuscar(e.target.value)}
            />
          )}
          <div className="max-h-64 overflow-y-auto space-y-1 pr-1">
            {disponibles.map((p) => {
              const on = elegidos.has(p.id);
              return (
                <label
                  key={p.id}
                  className="flex items-center gap-2 px-2 py-1.5 rounded-[8px] cursor-pointer"
                  style={{ background: on ? '#f0fdf4' : 'transparent', border: `1px solid ${on ? '#86efac' : '#eef0f2'}` }}
                >
                  <input type="checkbox" checked={on} onChange={() => alternar(p.id)} />
                  <span className="flex-1 min-w-0">
                    <span className="text-sm font-medium block truncate" style={{ color: '#16241c' }}>{p.name}</span>
                    <span className="text-[11px] block" style={{ color: '#6b7785' }}>
                      {p.category ? `${p.category} · ` : ''}
                      {fmtPrice(p.priceCents)}
                      {!p.isAvailable ? ` · ${t('fromCatalogHidden')}` : ''}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap items-end gap-2 mt-2">
            <label className="text-[11px] font-semibold" style={{ color: '#6b7280' }}>
              {t('fromCatalogDuration')}
              <input
                className={inp + ' mt-1 w-28'}
                type="number"
                min={5}
                max={720}
                value={duracion}
                onChange={(e) => setDuracion(e.target.value)}
              />
            </label>
            <button
              onClick={agregar}
              disabled={busy || elegidos.size === 0}
              className="text-sm font-semibold text-white rounded-[10px] py-2 px-4"
              style={{ background: '#16a34a', opacity: busy || elegidos.size === 0 ? 0.6 : 1 }}
            >
              {busy ? '…' : t('fromCatalogAdd', { count: elegidos.size })}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// Chip de servicio/profesional: con ✓ para que se lea como casilla marcada y
// no como etiqueta decorativa (no se notaba que se podía tocar).
function ChipServicio({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className="text-[11px] font-semibold rounded-[8px] px-2 py-1"
      style={
        on
          ? { background: '#0ea5e9', color: 'white', border: '1px solid #0ea5e9' }
          : { background: 'white', color: '#475569', border: '1px dashed #cbd5e1' }
      }
    >
      {on ? '✓ ' : '+ '}
      {label}
    </button>
  );
}

/**
 * Marca o desmarca un servicio de un profesional y lo guarda. La usan las dos
 * pestañas (Profesionales y Servicios) para que la regla sea una sola.
 */
async function cambiarServicioDelProfesional(
  p: Provider,
  servicioId: string,
  todos: string[],
  t: (k: string) => string,
  despues: () => void,
) {
  const r = alternarServicio(p.serviceIds, servicioId, todos);
  if ('error' in r) {
    toast(t(r.error === 'unicoServicio' ? 'providerOnlyService' : 'providerNeedsOneService'), 'error');
    return;
  }
  try {
    await api(`/service-reservations/providers/${p.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ serviceIds: r.serviceIds }),
    });
    despues();
  } catch (e: any) {
    toast(e.message ?? 'Error', 'error');
  }
}

function ProvidersTab({
  providers,
  services,
  availability,
  onChange,
  onEditSchedule,
}: {
  providers: Provider[];
  services: Service[];
  availability: Avail[];
  onChange: () => void;
  onEditSchedule: (providerId: string) => void;
}) {
  const t = useTranslations('app_services');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  // Profesional al que se le está cambiando el nombre (uno a la vez).
  const [editando, setEditando] = useState<string | null>(null);
  const [nombreEditado, setNombreEditado] = useState('');
  async function guardarNombre(p: Provider) {
    const limpio = nombreEditado.trim();
    if (!limpio) {
      toast(t('needProviderName'), 'error');
      return;
    }
    try {
      if (limpio !== p.name) {
        await api(`/service-reservations/providers/${p.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: limpio }),
        });
        toast(t('providerRenamed'), 'success');
        onChange();
      }
      setEditando(null);
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }

  const todos = services.map((s) => s.id);
  // Servicios elegidos para el profesional nuevo. Vacío = todos.
  const [elegidosNuevo, setElegidosNuevo] = useState<string[]>([]);
  function toggleService(p: Provider, sid: string) {
    void cambiarServicioDelProfesional(p, sid, todos, t, () => onChange());
  }
  async function add() {
    if (!name.trim()) {
      toast(t('needProviderName'), 'error');
      return;
    }
    setBusy(true);
    try {
      const creado = await api<{ id: string }>('/service-reservations/providers', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim() }),
      });
      // El alta solo recibe el nombre; los servicios van en un segundo paso.
      const serviceIds = serviciosAlCrear(elegidosNuevo, todos);
      if (creado?.id && serviceIds.length > 0) {
        await api(`/service-reservations/providers/${creado.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ serviceIds }),
        });
      }
      setName('');
      setElegidosNuevo([]);
      toast(t('providerAdded'), 'success');
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    } finally {
      setBusy(false);
    }
  }
  async function toggle(p: Provider) {
    try {
      await api(`/service-reservations/providers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !p.isActive }),
      });
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }
  // Solo cambia el ícono y «Barbero/Barbera» del aviso de cita al negocio.
  // Tocar el ya elegido lo deja sin definir.
  async function setGenero(p: Provider, g: 'hombre' | 'mujer') {
    try {
      await api(`/service-reservations/providers/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ genero: p.genero === g ? '' : g }),
      });
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }
  async function remove(p: Provider) {
    if (!confirm(t('confirmRemoveProvider', { name: p.name }))) return;
    try {
      await api(`/service-reservations/providers/${p.id}`, { method: 'DELETE' });
      onChange();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }
  return (
    <div className="space-y-4">
      <div className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec' }}>
        <div className="text-xs font-bold uppercase mb-2" style={{ color: '#6b7280' }}>
          {t('newProvider')}
        </div>
        <div className="flex gap-2">
          <input className={inp} placeholder={t('providerNamePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
          <button onClick={add} disabled={busy} className="text-sm font-semibold text-white rounded-[10px] py-2 px-4 shrink-0" style={{ background: '#16a34a', opacity: busy ? 0.6 : 1 }}>
            {busy ? '…' : t('add')}
          </button>
        </div>
        {services.length > 1 && (
          <div className="mt-3">
            <div className="text-[11px] font-semibold mb-1" style={{ color: '#6b7280' }}>
              {elegidosNuevo.length === 0 ? t('newProviderServicesAll') : t('newProviderServicesSome')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {services.map((s) => {
                const on = elegidosNuevo.length === 0 || elegidosNuevo.includes(s.id);
                return (
                  <ChipServicio
                    key={s.id}
                    on={on}
                    label={s.name}
                    onClick={() => {
                      const actuales = elegidosNuevo.length === 0 ? todos : elegidosNuevo;
                      const sig = actuales.includes(s.id)
                        ? actuales.filter((x) => x !== s.id)
                        : [...actuales, s.id];
                      if (sig.length === 0) {
                        toast(t('providerNeedsOneService'), 'error');
                        return;
                      }
                      setElegidosNuevo(sig.length === todos.length ? [] : sig);
                    }}
                  />
                );
              })}
            </div>
          </div>
        )}
        <div className="text-[11px] mt-2" style={{ color: '#9aa4af' }}>
          {t('providersHint')}
        </div>
      </div>
      {providers.length === 0 ? (
        <div className="text-sm rounded-lg px-3 py-6 text-center" style={{ color: '#9aa4af', border: '1px dashed #e5e7eb' }}>
          {t('noProviders')}
        </div>
      ) : (
        <div className="space-y-1.5">
          {providers.map((p) => {
            const doesAll = haceTodos(p.serviceIds, todos);
            return (
              <div key={p.id} className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec', opacity: p.isActive ? 1 : 0.6 }}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    {editando === p.id ? (
                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void guardarNombre(p);
                        }}
                      >
                        <input
                          autoFocus
                          className="rounded-[8px] border border-[#dfe3e8] px-2 py-1 text-sm"
                          value={nombreEditado}
                          maxLength={80}
                          onChange={(e) => setNombreEditado(e.target.value)}
                          onKeyDown={(e) => e.key === 'Escape' && setEditando(null)}
                        />
                        <button type="submit" className="text-[11px] font-semibold text-white rounded-[8px] px-2 py-1" style={{ background: '#16a34a' }}>
                          {t('save')}
                        </button>
                        <button type="button" onClick={() => setEditando(null)} className="text-[11px] font-semibold" style={{ color: '#64748b' }}>
                          {t('cancelEdit')}
                        </button>
                      </form>
                    ) : (
                      <div className="text-sm font-semibold truncate" style={{ color: '#16241c' }}>{p.name}</div>
                    )}
                    <div className="flex gap-1 shrink-0" role="group" aria-label={t('providerGender')}>
                      {(['hombre', 'mujer'] as const).map((g) => (
                        <ChipServicio
                          key={g}
                          on={p.genero === g}
                          label={t(g === 'hombre' ? 'providerMan' : 'providerWoman')}
                          onClick={() => setGenero(p, g)}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] font-semibold shrink-0">
                    {editando !== p.id && (
                      <button
                        onClick={() => {
                          setEditando(p.id);
                          setNombreEditado(p.name);
                        }}
                        style={{ color: '#0ea5e9' }}
                      >
                        {t('editName')}
                      </button>
                    )}
                    {p.isActive && (
                      <button onClick={() => onEditSchedule(p.id)} style={{ color: '#0ea5e9' }}>
                        {t('editSchedule')}
                      </button>
                    )}
                    <button onClick={() => toggle(p)} style={{ color: '#0ea5e9' }}>
                      {p.isActive ? t('deactivate') : t('activate')}
                    </button>
                    <button onClick={() => remove(p)} style={{ color: '#b91c1c' }}>
                      {t('remove')}
                    </button>
                  </div>
                </div>
                {services.length > 0 && (
                  <div className="mt-2">
                    <div className="text-[11px] mb-1" style={{ color: '#9aa4af' }}>
                      {doesAll ? t('servicesTheyDoAll') : t('servicesTheyDo')}
                      {' '}
                      {services.length > 1 ? t('tapToAssign') : t('onlyOneServiceHint')}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {services.map((s) => (
                        <ChipServicio
                          key={s.id}
                          on={haceElServicio(p.serviceIds, s.id, todos)}
                          label={s.name}
                          onClick={() => toggleService(p, s.id)}
                        />
                      ))}
                    </div>
                  </div>
                )}
                <div className="text-[11px] mt-2" style={{ color: '#9aa4af' }}>
                  🕒 {availability.some((r) => r.providerId === p.id) ? t('scheduleSummaryOwn') : t('scheduleSummaryGeneral')}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ───────────────────── Tab: Horarios ─────────────────────
function ScheduleTab({
  availability,
  providers,
  initialProvider = '',
  onSaved,
}: {
  availability: Avail[];
  providers: Provider[];
  initialProvider?: string;
  onSaved: () => void;
}) {
  const t = useTranslations('app_services');
  const locale = useLocale();
  const activeProviders = providers.filter((p) => p.isActive);
  // '' = horario GENERAL del negocio. Un profesional sin franjas propias usa
  // ese (backend: horario-del-profesional.ts); con franjas propias, solo las
  // suyas. Antes el selector no ofrecía el general y cada profesional salía
  // «Cerrado» aunque el negocio tuviera horario (PRIMOR, 2026-12-15).
  const [selectedProvider, setSelectedProvider] = useState<string>(initialProvider);
  // Estado local agrupado por día, filtrado por el profesional seleccionado.
  const [rows, setRows] = useState<Avail[]>([]);
  const [saving, setSaving] = useState(false);
  const [exceptions, setExceptions] = useState<Exception[]>([]);
  const [excDate, setExcDate] = useState(todayStr());
  // El profesional elegido aún usa el general y se le está armando uno propio.
  const [armandoPropio, setArmandoPropio] = useState(false);

  const tienePropio = (id: string) => availability.some((r) => r.providerId === id);
  const general = useMemo(() => availability.filter((r) => !r.providerId), [availability]);
  const nombreElegido = activeProviders.find((p) => p.id === selectedProvider)?.name ?? '';
  // Profesional que usa el general y no se está editando: solo se muestra.
  const soloLectura = !!selectedProvider && !tienePropio(selectedProvider) && !armandoPropio;

  // Si el profesional elegido quedó inactivo o se borró, vuelve al general.
  useEffect(() => {
    if (selectedProvider && !activeProviders.some((p) => p.id === selectedProvider)) {
      setSelectedProvider('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers]);

  useEffect(() => {
    setArmandoPropio(false);
  }, [selectedProvider]);

  useEffect(() => {
    if (selectedProvider && tienePropio(selectedProvider)) {
      setRows(availability.filter((r) => r.providerId === selectedProvider));
    } else {
      // General, o profesional que usa el general (se ve el general).
      setRows(general.map((r) => ({ weekday: r.weekday, startMin: r.startMin, endMin: r.endMin })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availability, selectedProvider, general]);

  async function volverAlGeneral() {
    if (!confirm(t('backToGeneralConfirm', { name: nombreElegido }))) return;
    setSaving(true);
    try {
      await api('/service-reservations/availability', {
        method: 'PUT',
        body: JSON.stringify({ providerId: selectedProvider, rows: [] }),
      });
      toast(t('backToGeneralDone', { name: nombreElegido }), 'success');
      onSaved();
    } catch (e: any) {
      toast(e.message ?? t('saveError'), 'error');
    } finally {
      setSaving(false);
    }
  }
  const loadExc = useCallback(async () => {
    try {
      setExceptions((await api<Exception[]>('/service-reservations/exceptions')) ?? []);
    } catch {
      /* noop */
    }
  }, []);
  useEffect(() => {
    loadExc();
  }, [loadExc]);

  const byDay = useMemo(() => {
    const m: Record<number, Avail[]> = {};
    for (const n of WEEKDAYS) m[n] = [];
    for (const r of rows) (m[r.weekday] ??= []).push(r);
    return m;
  }, [rows]);

  function addWindow(weekday: number) {
    setRows((p) => [...p, { weekday, startMin: 540, endMin: 1080 }]);
  }
  function updateWindow(idx: number, patch: Partial<Avail>) {
    setRows((p) => p.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }
  function removeWindow(target: Avail) {
    setRows((p) => p.filter((r) => r !== target));
  }
  // Duplica las franjas de un día a otros días (reemplaza las de los destinos).
  function copyDayTo(fromWeekday: number, targets: number[]) {
    setRows((p) => {
      const windows = p.filter((r) => r.weekday === fromWeekday).map((w) => ({ startMin: w.startMin, endMin: w.endMin }));
      const kept = p.filter((r) => !targets.includes(r.weekday));
      const copies = targets.flatMap((wd) => windows.map((w) => ({ weekday: wd, startMin: w.startMin, endMin: w.endMin })));
      return [...kept, ...copies];
    });
    toast(t('scheduleCopied'), 'success');
  }
  const COPY_TARGETS: Record<string, number[]> = { all: [1, 2, 3, 4, 5, 6, 0], week: [1, 2, 3, 4, 5], weekend: [6, 0] };
  async function save() {
    const bad = rows.find((r) => r.endMin <= r.startMin);
    if (bad) {
      toast(t('badWindow'), 'error');
      return;
    }
    setSaving(true);
    try {
      await api('/service-reservations/availability', {
        method: 'PUT',
        body: JSON.stringify({
          providerId: selectedProvider || null,
          rows: rows.map((r) => ({ weekday: r.weekday, startMin: r.startMin, endMin: r.endMin })),
        }),
      });
      // Un horario especial sin franjas = vuelve a usar el general (no
      // «cerrado»): se dice para que no crea que lo dejó sin atender.
      toast(
        selectedProvider && rows.length === 0
          ? t('ownEmptyUsesGeneral', { name: nombreElegido })
          : t('scheduleSaved'),
        'success',
      );
      setArmandoPropio(false);
      onSaved();
    } catch (e: any) {
      toast(e.message ?? t('saveError'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function addException(closed: boolean) {
    try {
      await api('/service-reservations/exceptions', {
        method: 'POST',
        body: JSON.stringify({ date: excDate, closed }),
      });
      toast(t('exceptionSaved'), 'success');
      loadExc();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }
  async function removeException(id: string) {
    try {
      await api(`/service-reservations/exceptions/${id}`, { method: 'DELETE' });
      loadExc();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }

  return (
    <div className="space-y-4">
      <div className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec' }}>
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="text-xs font-bold uppercase" style={{ color: '#6b7280' }}>
            {t('weeklySchedule')}
          </div>
          {activeProviders.length > 0 && (
            <select
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value)}
              className="text-[12px] rounded-[8px] border border-[#dfe3e8] px-2 py-1"
            >
              <option value="">{t('generalScheduleOption')}</option>
              {activeProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {tienePropio(p.id) ? t('ownScheduleTag') : t('usesGeneralTag')}
                </option>
              ))}
            </select>
          )}
        </div>
        {activeProviders.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2 mb-3 text-[12px]"
            style={{ background: '#f0f9ff', border: '1px solid #bae6fd', color: '#075985' }}
          >
            <span className="flex-1 min-w-[200px]">
              {!selectedProvider
                ? t('generalScheduleHint')
                : soloLectura
                  ? t('providerUsesGeneral', { name: nombreElegido })
                  : tienePropio(selectedProvider)
                    ? t('providerHasOwn', { name: nombreElegido })
                    : t('providerBuildingOwn', { name: nombreElegido })}
            </span>
            {soloLectura && (
              <button
                onClick={() => setArmandoPropio(true)}
                className="font-semibold rounded-[8px] px-2.5 py-1 text-white"
                style={{ background: '#0ea5e9' }}
              >
                {t('giveOwnSchedule', { name: nombreElegido })}
              </button>
            )}
            {!!selectedProvider && tienePropio(selectedProvider) && (
              <button
                onClick={volverAlGeneral}
                disabled={saving}
                className="font-semibold rounded-[8px] px-2.5 py-1"
                style={{ background: 'white', color: '#0369a1', border: '1px solid #7dd3fc' }}
              >
                {t('backToGeneral')}
              </button>
            )}
            {armandoPropio && (
              <button
                onClick={() => setArmandoPropio(false)}
                className="font-semibold"
                style={{ color: '#64748b' }}
              >
                {t('cancelOwn')}
              </button>
            )}
          </div>
        )}
        <div className="space-y-2" style={soloLectura ? { opacity: 0.75, pointerEvents: 'none' } : undefined} aria-disabled={soloLectura}>
          {WEEKDAYS.map((n) => (
            <div key={n} className="flex flex-wrap items-center gap-2">
              <div className="w-24 text-sm font-semibold capitalize" style={{ color: '#334155' }}>
                {nombreDelDia(n, locale)}
              </div>
              <div className="flex flex-wrap items-center gap-2 flex-1">
                {byDay[n].length === 0 && (
                  <span className="text-[12px]" style={{ color: '#9aa4af' }}>{t('closed')}</span>
                )}
                {rows.map((r, idx) =>
                  r.weekday === n ? (
                    <span key={idx} className="inline-flex items-center gap-1">
                      <input type="time" className="rounded-[8px] border border-[#dfe3e8] px-2 py-1 text-sm" value={minToHhmm(r.startMin)} onChange={(e) => updateWindow(idx, { startMin: hhmmToMin(e.target.value) })} />
                      <span style={{ color: '#9aa4af' }}>–</span>
                      <input type="time" className="rounded-[8px] border border-[#dfe3e8] px-2 py-1 text-sm" value={minToHhmm(r.endMin)} onChange={(e) => updateWindow(idx, { endMin: hhmmToMin(e.target.value) })} />
                      <button onClick={() => removeWindow(r)} className="text-[13px]" style={{ color: '#b91c1c' }} title={t('removeWindow')}>×</button>
                    </span>
                  ) : null,
                )}
                <button onClick={() => addWindow(n)} className="text-[12px] font-semibold" style={{ color: '#0ea5e9' }}>
                  {t('addWindow')}
                </button>
                {byDay[n].length > 0 && (
                  <select
                    value=""
                    onChange={(e) => { const v = e.target.value; if (v && COPY_TARGETS[v]) copyDayTo(n, COPY_TARGETS[v]); e.currentTarget.value = ''; }}
                    className="text-[12px] rounded-[8px] border border-[#dfe3e8] px-1.5 py-1"
                    style={{ color: '#0ea5e9' }}
                    title={t('copyToTitle')}
                  >
                    <option value="">{t('copyTo')}</option>
                    <option value="all">{t('copyAll')}</option>
                    <option value="week">{t('copyWeek')}</option>
                    <option value="weekend">{t('copyWeekend')}</option>
                  </select>
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[11px]" style={{ color: '#9aa4af' }}>
          {t('scheduleHint')}
        </p>
        {!soloLectura && (
          <button onClick={save} disabled={saving} className="mt-3 text-sm font-semibold text-white rounded-[10px] py-2 px-4" style={{ background: '#16a34a', opacity: saving ? 0.6 : 1 }}>
            {saving
              ? t('savingSchedule')
              : selectedProvider
                ? t('saveOwnSchedule', { name: nombreElegido })
                : t('saveSchedule')}
          </button>
        )}
      </div>

      <div className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec' }}>
        <div className="text-xs font-bold uppercase mb-2" style={{ color: '#6b7280' }}>
          {t('exceptionsTitle')}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" className="rounded-[8px] border border-[#dfe3e8] px-2 py-1.5 text-sm" value={excDate} onChange={(e) => setExcDate(e.target.value)} />
          <button onClick={() => addException(true)} className="text-sm font-semibold rounded-[10px] py-1.5 px-3" style={{ background: '#fef2f2', color: '#ef4444' }}>
            {t('markClosed')}
          </button>
        </div>
        {exceptions.length > 0 && (
          <div className="mt-2 space-y-1">
            {exceptions.map((x) => (
              <div key={x.id} className="flex items-center justify-between text-[13px] px-2 py-1 rounded" style={{ background: '#f8fafc' }}>
                <span>{x.date?.slice(0, 10)} · {x.closed ? t('closed') : `${minToHhmm(x.startMin ?? 0)}–${minToHhmm(x.endMin ?? 0)}`}</span>
                <button onClick={() => removeException(x.id)} style={{ color: '#b91c1c' }} className="text-[11px] font-semibold">
                  {t('remove')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────────────── Tab: Agenda ─────────────────────
function AgendaTab({
  services,
  providers,
  timezone,
}: {
  services: Service[];
  providers: Provider[];
  timezone: string;
}) {
  const t = useTranslations('app_services');
  const locale = useLocale();
  const providerName = (id: string | null) =>
    id ? providers.find((p) => p.id === id)?.name ?? null : null;
  const [date, setDate] = useState(todayStr());
  const [appts, setAppts] = useState<Appt[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  // '' = todos (agrupados por profesional); 'none' = citas sin profesional.
  const [filtro, setFiltro] = useState<string>('');

  const fmtTime = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setAppts(
        (await api<Appt[]>(
          `/service-reservations/appointments?from=${date}&to=${date}`,
        )) ?? [],
      );
    } catch {
      setAppts([]);
    } finally {
      setLoading(false);
    }
  }, [date]);
  useEffect(() => {
    load();
  }, [load]);

  // Con profesionales y «Todos»: un bloque por profesional, en el orden de la
  // pestaña Profesionales, para que cada barbero vea solo lo suyo de un vistazo.
  const visibles = appts.filter((a) =>
    filtro === '' ? true : filtro === 'none' ? !a.providerId : a.providerId === filtro,
  );
  const grupos: { key: string; titulo: string | null; citas: Appt[] }[] =
    filtro !== '' || providers.length === 0
      ? [{ key: 'todo', titulo: null, citas: visibles }]
      : [
          ...providers.map((p) => ({
            key: p.id,
            titulo: p.name,
            citas: visibles.filter((a) => a.providerId === p.id),
          })),
          {
            key: 'none',
            titulo: t('noProvider'),
            citas: visibles.filter((a) => !a.providerId || !providers.some((p) => p.id === a.providerId)),
          },
        ].filter((g) => g.citas.length > 0);

  async function setStatus(id: string, status: string) {
    try {
      await api(`/service-reservations/appointments/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      load();
    } catch (e: any) {
      toast(e.message ?? 'Error', 'error');
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <input type="date" className="rounded-[8px] border border-[#dfe3e8] px-2 py-1.5 text-sm" value={date} onChange={(e) => setDate(e.target.value)} />
        <button onClick={() => setShowNew(true)} disabled={services.length === 0} className="ml-auto text-sm font-semibold text-white rounded-[10px] py-1.5 px-3" style={{ background: '#16a34a', opacity: services.length === 0 ? 0.5 : 1 }} title={services.length === 0 ? t('createServiceFirst') : t('scheduleAppointment')}>
          {t('newAppointment')}
        </button>
      </div>

      {providers.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('filterByProvider')}>
          {[
            { id: '', label: t('agendaAll'), n: appts.length },
            ...providers
              .filter((p) => p.isActive || appts.some((a) => a.providerId === p.id))
              .map((p) => ({ id: p.id, label: p.name, n: appts.filter((a) => a.providerId === p.id).length })),
            ...(appts.some((a) => !a.providerId)
              ? [{ id: 'none', label: t('noProvider'), n: appts.filter((a) => !a.providerId).length }]
              : []),
          ].map((f) => (
            <button
              key={f.id || 'all'}
              type="button"
              onClick={() => setFiltro(f.id)}
              aria-pressed={filtro === f.id}
              className="text-[12px] font-semibold rounded-full px-3 py-1"
              style={
                filtro === f.id
                  ? { background: '#0ea5e9', color: 'white', border: '1px solid #0ea5e9' }
                  : { background: 'white', color: '#475569', border: '1px solid #e2e8f0' }
              }
            >
              {f.label} · {f.n}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="text-sm" style={{ color: '#9aa4af' }}>{t('loading')}</div>
      ) : visibles.length === 0 ? (
        <div className="text-sm rounded-lg px-3 py-6 text-center" style={{ color: '#9aa4af', border: '1px dashed #e5e7eb' }}>
          {t('noAppointments')}
        </div>
      ) : (
        <div className="space-y-4">
          {grupos.map((g) => (
            <div key={g.key} className="space-y-1.5">
              {g.titulo && (
                <div className="flex items-center gap-2 text-xs font-bold uppercase" style={{ color: '#6b7280' }}>
                  <span>👤 {g.titulo}</span>
                  <span className="font-semibold normal-case" style={{ color: '#9aa4af' }}>
                    {t('appointmentsCount', { n: g.citas.length })}
                  </span>
                </div>
              )}
          {g.citas.map((a) => {
            const color = APPT_COLOR[a.status] ?? APPT_COLOR.confirmed;
            const done = a.status === 'cancelled' || a.status === 'no_show' || a.status === 'completed';
            return (
              <div key={a.id} className="p-3 rounded-[12px]" style={{ background: 'white', border: '1px solid #e7e9ec', opacity: a.status === 'cancelled' ? 0.6 : 1 }}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold" style={{ color: '#16241c' }}>
                      {fmtTime(a.startAt)}–{fmtTime(a.endAt)} ·{' '}
                      {a.service?.name ?? t('service')}
                    </div>
                    <div className="text-[12.5px]" style={{ color: '#6b7785' }}>
                      {a.customerName} · {a.customerPhone}
                      {g.titulo ? '' : providerName(a.providerId) ? ` · 👤 ${providerName(a.providerId)}` : ''}
                    </div>
                    {a.notes && <div className="text-[11px] mt-0.5" style={{ color: '#9aa4af' }}>{a.notes}</div>}
                  </div>
                  <span className="text-[10px] font-bold px-2 py-1 rounded-full shrink-0" style={{ background: color.bg, color: color.fg }}>
                    {t((APPT_CLAVE[a.status] ?? 'statusConfirmed') as any)}
                  </span>
                </div>
                {!done && (
                  <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-semibold">
                    {a.status !== 'confirmed' && (
                      <button onClick={() => setStatus(a.id, 'confirmed')} style={{ color: '#1d4ed8' }}>{t('confirm')}</button>
                    )}
                    <button onClick={() => setStatus(a.id, 'completed')} style={{ color: '#15803d' }}>{t('complete')}</button>
                    <button onClick={() => setStatus(a.id, 'no_show')} style={{ color: '#6b7280' }}>{t('noShow')}</button>
                    <button onClick={() => { if (confirm(t('confirmCancelAppointment'))) setStatus(a.id, 'cancelled'); }} style={{ color: '#b91c1c' }} className="ml-auto">
                      {t('cancel')}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
            </div>
          ))}
        </div>
      )}

      {showNew && (
        <NewAppointmentModal
          services={services.filter((s) => s.isActive)}
          providers={providers.filter((p) => p.isActive)}
          defaultDate={date}
          onClose={() => setShowNew(false)}
          onCreated={() => {
            setShowNew(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function NewAppointmentModal({
  services,
  providers,
  defaultDate,
  onClose,
  onCreated,
}: {
  services: Service[];
  providers: Provider[];
  defaultDate: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = useTranslations('app_services');
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [providerId, setProviderId] = useState(providers[0]?.id ?? '');
  const [date, setDate] = useState(defaultDate);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slot, setSlot] = useState('');
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);

  // Solo profesionales que hacen el servicio elegido (serviceIds vacío = todos).
  const providersForService = providers.filter(
    (p) => p.serviceIds.length === 0 || p.serviceIds.includes(serviceId),
  );
  // Al cambiar de servicio, si el profesional elegido no lo hace, resetea.
  useEffect(() => {
    if (
      providersForService.length > 0 &&
      !providersForService.some((p) => p.id === providerId)
    ) {
      setProviderId(providersForService[0].id);
    }
    if (providersForService.length === 0 && providerId) setProviderId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId]);

  const loadSlots = useCallback(async () => {
    if (!serviceId || !date) return;
    if (providersForService.length > 0 && !providerId) return;
    setLoadingSlots(true);
    setSlot('');
    try {
      const q = `serviceId=${serviceId}&date=${date}${providerId ? `&providerId=${providerId}` : ''}`;
      const r = await api<{ slots: Slot[] }>(
        `/service-reservations/slots?${q}`,
      );
      setSlots(r?.slots ?? []);
    } catch {
      setSlots([]);
    } finally {
      setLoadingSlots(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId, date, providerId, providersForService.length]);
  useEffect(() => {
    loadSlots();
  }, [loadSlots]);

  async function create() {
    if (!serviceId || !slot) {
      toast(t('needServiceAndTime'), 'error');
      return;
    }
    if (providersForService.length > 0 && !providerId) {
      toast(t('needProvider'), 'error');
      return;
    }
    if (!name.trim() || phone.trim().length < 6) {
      toast(t('needCustomer'), 'error');
      return;
    }
    setBusy(true);
    try {
      await api('/service-reservations/appointments', {
        method: 'POST',
        body: JSON.stringify({
          serviceId,
          providerId: providerId || undefined,
          startAt: slot,
          customerName: name.trim(),
          customerPhone: phone.trim(),
        }),
      });
      toast(t('booked'), 'success');
      onCreated();
    } catch (e: any) {
      toast(e.message ?? t('bookError'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.5)' }} onClick={onClose}>
      <div className="bg-white rounded-2xl p-4 w-full max-w-sm shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm mb-3">{t('modalTitle')}</div>
        <label className="block text-[11px] font-semibold mb-1" style={{ color: '#64748b' }}>{t('service')}</label>
        <select className={inp + ' mb-2'} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
          {services.map((s) => (
            <option key={s.id} value={s.id}>{s.name} ({s.durationMin} min)</option>
          ))}
        </select>
        {providersForService.length > 0 && (
          <>
            <label className="block text-[11px] font-semibold mb-1" style={{ color: '#64748b' }}>{t('provider')}</label>
            <select className={inp + ' mb-2'} value={providerId} onChange={(e) => setProviderId(e.target.value)}>
              {providersForService.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </>
        )}
        {providers.length > 0 && providersForService.length === 0 && (
          <div className="text-[12px] rounded-[10px] px-2 py-1.5 mb-2" style={{ color: '#a16207', background: '#fef9c3' }}>
            {t('noProviderForService')}
          </div>
        )}
        <label className="block text-[11px] font-semibold mb-1" style={{ color: '#64748b' }}>{t('date')}</label>
        <input type="date" className={inp + ' mb-2'} value={date} onChange={(e) => setDate(e.target.value)} />
        <label className="block text-[11px] font-semibold mb-1" style={{ color: '#64748b' }}>{t('time')}</label>
        {loadingSlots ? (
          <div className="text-[12px] mb-2" style={{ color: '#9aa4af' }}>{t('loadingSlots')}</div>
        ) : slots.length === 0 ? (
          <div className="text-[12px] mb-2" style={{ color: '#a16207' }}>{t('noSlots')}</div>
        ) : (
          <div className="flex flex-wrap gap-1.5 mb-2 max-h-32 overflow-auto">
            {slots.map((s) => (
              <button key={s.startAt} onClick={() => setSlot(s.startAt)} className="text-[12px] font-semibold rounded-[8px] px-2 py-1" style={slot === s.startAt ? { background: '#0ea5e9', color: 'white' } : { background: '#f1f5f9', color: '#334155' }}>
                {s.label}
              </button>
            ))}
          </div>
        )}
        <input className={inp + ' mb-2'} placeholder={t('customerNamePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
        <input className={inp + ' mb-3'} placeholder={t('phonePlaceholder')} value={phone} onChange={(e) => setPhone(e.target.value)} />
        <div className="flex gap-2">
          <button onClick={onClose} className="flex-1 text-sm font-semibold rounded-[10px] py-2" style={{ border: '1px solid #e5e7eb', color: '#475569' }}>{t('cancel')}</button>
          <button onClick={create} disabled={busy || !slot} className="flex-1 text-sm font-semibold text-white rounded-[10px] py-2" style={{ background: '#16a34a', opacity: busy || !slot ? 0.6 : 1 }}>
            {busy ? '…' : t('book')}
          </button>
        </div>
      </div>
    </div>
  );
}
