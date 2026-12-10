'use client';
/**
 * Segmentación de un popup: a qué negocios, en qué módulo y cuántas veces.
 *
 * Existe para poder probar un aviso en un negocio de prueba antes de soltarlo
 * a todos. El backend es quien hace cumplir todo esto; aquí solo se elige.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';

export type Segmentacion = {
  tenantIds: string[];
  modulo: string | null;
  vecesMax: number;
};

/**
 * Los módulos del panel del negocio, con la ruta que el backend compara.
 * `/app` es el dashboard y solo casa consigo mismo; el resto casa también con
 * sus subpáginas. Las etiquetas son las del menú lateral (app_nav), para que
 * se llamen igual que lo que ve el negocio.
 */
const MODULOS: Array<{ ruta: string; nav: string }> = [
  { ruta: '/app', nav: 'dashboard' },
  { ruta: '/app/cards', nav: 'cards' },
  { ruta: '/app/customers', nav: 'customers' },
  { ruta: '/app/historial-sellos', nav: 'stampHistory' },
  { ruta: '/app/notifications', nav: 'push' },
  { ruta: '/app/reviews', nav: 'googleReview' },
  { ruta: '/app/alianzas', nav: 'alliances' },
  { ruta: '/app/club', nav: 'clubCard' },
  { ruta: '/app/reservations', nav: 'todaysAgenda' },
  { ruta: '/app/servicios', nav: 'servicesAgenda' },
  { ruta: '/app/marketing', nav: 'qrCounter' },
  { ruta: '/app/menu', nav: 'menu' },
  { ruta: '/app/menu-book', nav: 'bookMenu' },
  { ruta: '/app/info-links', nav: 'infoLink' },
  { ruta: '/app/translations', nav: 'translations' },
  { ruta: '/app/orders', nav: 'orders' },
  { ruta: '/app/analytics', nav: 'analytics' },
  { ruta: '/app/estadisticas', nav: 'stats' },
  { ruta: '/app/staff', nav: 'staff' },
  { ruta: '/app/settings', nav: 'settings' },
  { ruta: '/app/referrals', nav: 'referrals' },
];

type Negocio = { id: string; name: string; slug?: string | null };

export function SegmentacionPopup({
  value,
  paraNegocios,
  onChange,
}: {
  value: Segmentacion;
  /** Audiencia TENANTS. Negocios y módulos solo aplican al panel del negocio. */
  paraNegocios: boolean;
  onChange: (p: Partial<Segmentacion>) => void;
}) {
  const t = useTranslations('admin_ventas_difusion');
  const tNav = useTranslations('app_nav');
  const [especificos, setEspecificos] = useState(value.tenantIds.length > 0);
  const [negocios, setNegocios] = useState<Negocio[] | null>(null);
  const [buscar, setBuscar] = useState('');

  useEffect(() => {
    if (!paraNegocios || !especificos || negocios) return;
    api<Negocio[]>('/tenants')
      .then((l) => setNegocios(Array.isArray(l) ? l : []))
      .catch(() => setNegocios([]));
  }, [paraNegocios, especificos, negocios]);

  const nombre = useMemo(() => {
    const m = new Map((negocios ?? []).map((n) => [n.id, n.name]));
    return (id: string) => m.get(id) ?? id.slice(0, 8);
  }, [negocios]);

  const resultados = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    if (!q || !negocios) return [];
    return negocios
      .filter(
        (n) =>
          !value.tenantIds.includes(n.id) &&
          (n.name?.toLowerCase().includes(q) || n.slug?.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [buscar, negocios, value.tenantIds]);

  const varias = value.vecesMax > 1;

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
      {paraNegocios && (
        <>
          <div className="flex flex-col gap-2">
            <span className="text-[11px] uppercase tracking-wider text-mute font-semibold">
              {t('segNegociosTitulo')}
            </span>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                checked={!especificos}
                onChange={() => {
                  setEspecificos(false);
                  onChange({ tenantIds: [] });
                }}
              />
              {t('segTodosLosNegocios')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                checked={especificos}
                onChange={() => setEspecificos(true)}
              />
              {t('segNegociosEspecificos')}
            </label>

            {especificos && (
              <div className="flex flex-col gap-2 pl-6">
                {value.tenantIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {value.tenantIds.map((id) => (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 rounded-full bg-violet-50 text-violet-800 text-xs px-2.5 py-1"
                      >
                        {nombre(id)}
                        <button
                          type="button"
                          aria-label={t('segQuitar')}
                          className="text-violet-500 hover:text-violet-900"
                          onClick={() =>
                            onChange({ tenantIds: value.tenantIds.filter((x) => x !== id) })
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <input
                  className="input"
                  value={buscar}
                  onChange={(e) => setBuscar(e.target.value)}
                  placeholder={negocios ? t('segBuscarNegocio') : t('segCargandoNegocios')}
                  disabled={!negocios}
                />
                {resultados.length > 0 && (
                  <div className="flex flex-col rounded-lg border border-line overflow-hidden">
                    {resultados.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        className="text-left text-sm px-3 py-2 hover:bg-violet-50"
                        onClick={() => {
                          onChange({ tenantIds: [...value.tenantIds, n.id] });
                          setBuscar('');
                        }}
                      >
                        {n.name}
                        {n.slug ? <span className="text-mute"> · {n.slug}</span> : null}
                      </button>
                    ))}
                  </div>
                )}
                {value.tenantIds.length === 0 && (
                  <div className="text-xs text-amber-700">{t('segSinNegocios')}</div>
                )}
              </div>
            )}
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wider text-mute font-semibold">
              {t('segModuloTitulo')}
            </span>
            <select
              className="input"
              value={value.modulo ?? ''}
              onChange={(e) => onChange({ modulo: e.target.value || null })}
            >
              <option value="">{t('segModuloCualquiera')}</option>
              {MODULOS.map((m) => (
                <option key={m.ruta} value={m.ruta}>
                  {tNav(m.nav)}
                </option>
              ))}
            </select>
            <span className="text-xs text-mute">
              {value.modulo ? t('segModuloHint') : t('segModuloCualquieraHint')}
            </span>
          </label>
        </>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-[11px] uppercase tracking-wider text-mute font-semibold">
          {t('segVecesTitulo')}
        </span>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            checked={!varias}
            onChange={() => onChange({ vecesMax: 1 })}
          />
          {t('segUnaVez')}
        </label>
        <label className="flex items-center gap-2 text-sm flex-wrap">
          <input
            type="radio"
            checked={varias}
            onChange={() => onChange({ vecesMax: Math.max(2, value.vecesMax) })}
          />
          {t('segVariasVeces')}
          {varias && (
            <input
              className="input w-20"
              type="number"
              min={2}
              max={20}
              value={value.vecesMax}
              onChange={(e) =>
                onChange({
                  vecesMax: Math.min(20, Math.max(2, Math.round(Number(e.target.value) || 2))),
                })
              }
            />
          )}
        </label>
        {varias && <span className="text-xs text-mute">{t('segVariasHint')}</span>}
      </div>
    </div>
  );
}
