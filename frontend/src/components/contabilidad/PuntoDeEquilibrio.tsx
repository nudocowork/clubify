'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { money } from './PanoramaPeriodo';

type Equilibrio = {
  mes: string;
  costosFijosUsd: number;
  egresosUsd: number;
  gastosOperativosUsd: number;
  nominaUsd: number;
  nominaDeMes: string;
  nominaPrestada: boolean;
  feeImpuestoPct: number;
  comisionesPct: number;
  margenContribucion: number;
  ventasEquilibrioUsd: number | null;
  ventasDelMesUsd: number;
  faltanUsd: number | null;
  alcanzado: boolean;
};

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? `${MESES[Number(m.slice(5)) - 1]} de 20${m.slice(2, 4)}` : m);
const pct = (n: number) => `${(n % 1 === 0 ? n : n.toFixed(2)).toString().replace('.', ',')}%`;

/**
 * Punto de equilibrio del mes: cuántas ventas hacen falta para no ganar ni
 * perder (Sara, 2026-12-03). Fijos = egresos + gastos operativos + nómina;
 * de cada venta se van fee+impuesto y comisiones, y lo que queda (el margen de
 * contribución) cubre los fijos.
 */
export function PuntoDeEquilibrio({ scope, mes }: { scope: string; mes?: string }) {
  const [d, setD] = useState<Equilibrio | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const q = `scope=${scope}${mes && /^\d{4}-\d{2}$/.test(mes) ? `&mes=${mes}` : ''}`;
    let vivo = true;
    api<Equilibrio>(`/admin/contabilidad/equilibrio?${q}`)
      .then((r) => { if (vivo) { setD(r); setError(false); } })
      .catch(() => { if (vivo) setError(true); });
    return () => { vivo = false; };
  }, [scope, mes]);

  if (error) return null;
  if (!d) return <div className="card card-pad text-sm text-mute mt-5">Calculando punto de equilibrio…</div>;

  const meta = d.ventasEquilibrioUsd;
  const progreso = meta && meta > 0 ? Math.min(100, Math.round((d.ventasDelMesUsd / meta) * 100)) : 0;

  return (
    <div className="card card-pad mt-5">
      <div className="flex items-baseline justify-between gap-2 flex-wrap mb-1">
        <h3 className="text-base font-semibold m-0">Punto de equilibrio</h3>
        <span className="text-xs text-mute capitalize">{nombreMes(d.mes)}</span>
      </div>

      {meta == null ? (
        <p className="text-sm text-warn m-0 mt-2">
          Los costos variables (fee + impuesto + comisiones) se llevan el 100 % o más de cada venta: con esos porcentajes no hay punto de equilibrio. Revisa los %.
        </p>
      ) : (
        <>
          <p className="text-sm text-mute m-0 mt-1">
            Para no ganar ni perder este mes necesitas vender
          </p>
          <div className="text-3xl font-bold tabular-nums mt-1 mb-3">{money(meta)}</div>

          {/* Avance del mes contra la meta */}
          <div className="h-2.5 rounded-full bg-bg2 overflow-hidden">
            <div
              className={`h-full rounded-full ${d.alcanzado ? 'bg-ok' : 'bg-brand'}`}
              style={{ width: `${progreso}%` }}
            />
          </div>
          <div className="flex justify-between text-xs mt-1.5">
            <span className="text-mute">Llevas <span className="font-semibold text-fg tabular-nums">{money(d.ventasDelMesUsd)}</span></span>
            {d.alcanzado ? (
              <span className="text-ok font-semibold">✓ Ya lo superaste por {money(d.ventasDelMesUsd - meta)}</span>
            ) : (
              <span className="text-warn font-semibold tabular-nums">Te faltan {money(d.faltanUsd ?? 0)}</span>
            )}
          </div>

          {/* De dónde sale el número */}
          <div className="mt-4 pt-3 border-t border-line2 text-sm space-y-1">
            <div className="flex justify-between"><span className="text-mute">Costos fijos del mes</span><span className="tabular-nums font-semibold">{money(d.costosFijosUsd)}</span></div>
            <div className="flex justify-between text-xs text-mute"><span className="pl-3">· Egresos</span><span className="tabular-nums">{money(d.egresosUsd)}</span></div>
            <div className="flex justify-between text-xs text-mute"><span className="pl-3">· Gastos operativos</span><span className="tabular-nums">{money(d.gastosOperativosUsd)}</span></div>
            <div className="flex justify-between text-xs text-mute">
              <span className="pl-3">· Nómina{d.nominaPrestada ? <span className="text-warn"> (de {nombreMes(d.nominaDeMes)}, este mes aún no se genera)</span> : null}</span>
              <span className="tabular-nums">{money(d.nominaUsd)}</span>
            </div>
            <div className="flex justify-between pt-1"><span className="text-mute">Margen de contribución</span><span className="tabular-nums font-semibold">{pct(Math.round(d.margenContribucion * 10000) / 100)}</span></div>
            <div className="text-[11px] text-mute">
              De cada venta se van {pct(d.feeImpuestoPct)} de fee + impuesto y {pct(d.comisionesPct)} de comisiones; el resto cubre los fijos. En el equilibrio la utilidad es 0, así que el socio no cuenta.
            </div>
          </div>
        </>
      )}
    </div>
  );
}
