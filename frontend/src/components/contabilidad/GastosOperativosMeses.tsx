'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { toast } from '@/components/Toast';
import { money } from './PanoramaPeriodo';

type Mes = {
  mes: string;
  mesActual: string;
  editable: boolean;
  cerrado?: boolean;
  esInicial: boolean;
  gastos: Array<{
    id: string;
    concept: string;
    categoryId: string | null;
    supplier: string | null;
    periodicity: string;
    montoUsd: number;
  }>;
  totalUsd: number;
};

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const NOMBRE = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const etiqueta = (m: string) => `${NOMBRE[Number(m.slice(5)) - 1]} de 20${m.slice(2, 4)}`;
const corta = (m: string) => `${MESES[Number(m.slice(5)) - 1]} ${m.slice(2, 4)}`;

/**
 * Gastos operativos de UN mes (PDF 19): sus valores, editables, y se puede
 * eliminar un gasto que ya no se tenga. Eliminar en un mes deja intactos los
 * meses anteriores (su costo ya quedó) y lo quita de ese mes en adelante.
 *
 * El mes lo manda el selector de período de Contabilidad, y SOLO él (Javier,
 * 2026-12-08). Antes la tabla traía sus propias flechas y arrancaba en el mes
 * de hoy: estando en noviembre se veía diciembre, y un «Eliminar» ahí daba de
 * baja desde diciembre. La única forma de ver diciembre es elegir diciembre.
 */
export function GastosOperativosMeses({
  mes,
  scope,
  catName,
  onCambio,
}: {
  /** "YYYY-MM": el mes elegido arriba en Contabilidad. */
  mes: string;
  scope: string;
  catName: Record<string, string>;
  onCambio: () => void;
}) {
  const [d, setD] = useState<Mes | null>(null);
  const [error, setError] = useState(false);
  const [edit, setEdit] = useState<{ id: string; valor: string } | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    const r = await api<Mes>(`/admin/contabilidad/gastos-operativos/mes/${mes}?scope=${scope}`).catch(() => null);
    setError(!r);
    // Una respuesta de otro mes (se cambió de mes mientras cargaba) no se pinta.
    setD(r && r.mes === mes ? r : null);
  }, [scope, mes]);
  useEffect(() => {
    setD(null);
    setEdit(null);
    void cargar();
  }, [cargar]);

  const guardar = async () => {
    if (!edit || !d) return;
    const monto = Number(edit.valor.replace(/\s/g, '').replace(',', '.'));
    if (!Number.isFinite(monto) || monto < 0) { toast('Escribe un monto válido en USD'); return; }
    setGuardando(true);
    const r = await api<{ ok: boolean }>(`/admin/contabilidad/gastos-operativos/${edit.id}/monto`, {
      method: 'PATCH',
      body: JSON.stringify({ desde: d.mes, montoUsd: monto }),
    }).catch((e: Error) => { toast(e?.message || 'No se pudo guardar'); return null; });
    setGuardando(false);
    if (!r?.ok) return;
    toast(`Guardado: ${money(monto)} desde ${corta(d.mes)}`);
    setEdit(null);
    await cargar();
    onCambio();
  };

  const eliminar = async (id: string, concept: string) => {
    if (!d) return;
    const ok = window.confirm(
      `¿Eliminar «${concept}» desde ${etiqueta(d.mes)}?\n\n` +
        `Los meses anteriores conservan lo que costó; de ${corta(d.mes)} en adelante deja de contar y no vuelve a salir.`,
    );
    if (!ok) return;
    const r = await api<{ ok: boolean }>(`/admin/contabilidad/gastos-operativos/${id}/baja`, {
      method: 'POST',
      body: JSON.stringify({ desde: d.mes }),
    }).catch((e: Error) => { toast(e?.message || 'No se pudo eliminar'); return null; });
    if (!r?.ok) return;
    toast(`«${concept}» eliminado desde ${corta(d.mes)}`);
    await cargar();
    onCambio();
  };

  if (error) return <div className="card card-pad text-sm text-mute">No se pudieron cargar los gastos del mes.</div>;
  if (!d) return <div className="card card-pad text-sm text-mute">Cargando gastos del mes…</div>;

  return (
    <div className="card overflow-hidden p-0">
      <div className="px-4 py-3 border-b border-line2 flex flex-wrap items-center justify-between gap-3">
        <div className="font-semibold text-sm capitalize">
          {etiqueta(d.mes)}{d.mes === d.mesActual ? ' · hoy' : ''}
        </div>
        <div className="text-xs text-mute">
          {d.editable
            ? 'Toca un monto para cambiarlo desde este mes; «Eliminar» lo quita de este mes en adelante.'
            : 'Mes cerrado: se muestra como quedó. Reábrelo en «Cierres» para editar sus costos.'}
        </div>
      </div>

      {d.gastos.length === 0 ? (
        <div className="card-pad text-sm text-mute">No hay gastos operativos en {etiqueta(d.mes)}.</div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-bg2 text-left text-mute text-[11px] uppercase tracking-wider">
            <tr>
              <th className="px-4 py-3 font-semibold">Concepto</th>
              <th className="px-4 py-3 font-semibold text-right">Monto del mes</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {d.gastos.map((x) => {
              const editando = edit?.id === x.id;
              return (
                <tr key={x.id} className="border-t border-line2">
                  <td className="px-4 py-2.5">
                    <div className="font-semibold">{x.concept}</div>
                    <div className="text-[11px] text-mute">
                      {[x.categoryId ? catName[x.categoryId] : null, x.supplier].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap">
                    {editando ? (
                      <input
                        autoFocus
                        inputMode="decimal"
                        className="input w-28 text-right text-sm py-1"
                        value={edit!.valor}
                        disabled={guardando}
                        onChange={(e) => setEdit({ id: x.id, valor: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void guardar();
                          if (e.key === 'Escape') setEdit(null);
                        }}
                        onBlur={() => { if (!guardando) setEdit(null); }}
                        aria-label={`${x.concept}, monto desde ${corta(d.mes)}`}
                      />
                    ) : d.editable ? (
                      <button
                        type="button"
                        className="hover:underline decoration-dotted focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand rounded"
                        title={`Cambiar desde ${corta(d.mes)} en adelante`}
                        onClick={() => setEdit({ id: x.id, valor: String(x.montoUsd) })}
                      >
                        {money(x.montoUsd)}
                      </button>
                    ) : (
                      <span className="text-mute">{money(x.montoUsd)}</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {d.editable && !editando && (
                      <button
                        type="button"
                        className="text-xs font-semibold text-red-600 hover:underline"
                        onClick={() => void eliminar(x.id, x.concept)}
                      >
                        Eliminar
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line2 font-semibold">
              <td className="px-4 py-3">Total del mes</td>
              <td className="px-4 py-3 text-right tabular-nums text-red-600 whitespace-nowrap">−{money(d.totalUsd)}</td>
              <td className="px-4 py-3" />
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}
