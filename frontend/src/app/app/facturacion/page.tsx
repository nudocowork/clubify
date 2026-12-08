'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { SelectorDePais } from '@/components/SelectorDePais';
import {
  AccesoFacturacion,
  consultarAccesoFacturacion,
  SelectorDeProducto,
} from '@/components/SelectorDeProducto';

// ============================================================================
//   CLUBIFY FACTURACIÓN (POS) dentro del panel del negocio
// ============================================================================
// Quién entra lo decide el backend (`facturacion/acceso-facturacion.ts`):
// piloto solo con Nudo Session; con el lanzamiento oficial, los negocios con
// país CO confirmado. Esta página solo pinta lo que el backend contesta, y el
// POS en sí lo entrega `facturacion/pos/[pase]/...`, que exige un pase firmado:
// abrir la dirección directa no salta la regla.
//
// Por ahora el POS es el prototipo visual de Jhon, con datos de ejemplo.

export default function FacturacionPage() {
  const [acceso, setAcceso] = useState<AccesoFacturacion | null | 'cargando'>('cargando');
  const [pase, setPase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async (refrescar = false) => {
    setError(null);
    const a = await consultarAccesoFacturacion(refrescar);
    setAcceso(a);
    if (a?.permitido) {
      try {
        const r = await api<{ pase: string }>('/facturacion/pase', { method: 'POST' });
        setPase(r.pase);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudo abrir Clubify Facturación.');
      }
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  // Mientras el backend contesta se pinta YA la pantalla completa del POS (vacía,
  // con «Abriendo…»). Antes salía el cuadro gris dentro del panel de
  // Fidelización y, al llegar la respuesta, saltaba a pantalla completa: al
  // recargar se veían dos pantallas distintas, una tras otra.
  if (acceso === 'cargando') return <PosPantallaCompleta pase={null} error={null} />;

  if (acceso?.pedirPais) return <ConfirmarPais onListo={() => cargar(true)} />;

  if (!acceso?.permitido) {
    return (
      <div className="card card-pad max-w-xl">
        <h1 className="text-xl font-bold m-0">Clubify Facturación</h1>
        <p className="text-sm text-mute mt-2 mb-4 leading-relaxed">
          Clubify Facturación todavía no está disponible para tu negocio. Mientras tanto, todo sigue
          funcionando en Clubify Fidelización.
        </p>
        <Link href="/app" className="btn-primary text-sm">
          Ir a Clubify Fidelización
        </Link>
      </div>
    );
  }

  return <PosPantallaCompleta pase={pase} error={error} />;
}

/**
 * El POS ocupa toda la ventana: trae su propio menú, y dentro del marco del
 * panel quedaban dos menús uno dentro del otro. Arriba, una barra fina con el
 * selector de producto para volver a Fidelización.
 */
function PosPantallaCompleta({ pase, error }: { pase: string | null; error: string | null }) {
  const [cargado, setCargado] = useState(false);
  useEffect(() => {
    const antes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = antes;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-sidebar-bg">
      <div className="flex-none flex items-center justify-between gap-3 px-3 py-1.5 text-sidebar-ink text-sm">
        <div className="w-[260px] max-w-[60vw]">
          <SelectorDeProducto />
        </div>
        <span className="text-[11px] font-semibold rounded-full px-2.5 py-1 bg-warn-soft text-warn-ink whitespace-nowrap">
          Piloto · datos de ejemplo
        </span>
      </div>
      {error ? (
        <div className="flex-1 grid place-items-center bg-bg p-6 text-center text-sm text-bad-ink">{error}</div>
      ) : (
        <div className="relative flex-1 bg-bg">
          {(!pase || !cargado) && (
            <div className="absolute inset-0 grid place-items-center text-sm text-mute">
              Abriendo Clubify Facturación…
            </div>
          )}
          {pase && (
            // Oculto hasta que termina de cargar: así no se ve el marco en blanco
            // ni el POS armándose a pedazos.
            <iframe
              src={`/app/facturacion/pos/${encodeURIComponent(pase)}/index.html?como=gerente#/f/salon`}
              title="Clubify Facturación"
              onLoad={() => setCargado(true)}
              className={`absolute inset-0 h-full w-full border-0 bg-white transition-opacity duration-200 ${
                cargado ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ConfirmarPais({ onListo }: { onListo: () => void }) {
  const [pais, setPais] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guardar = async () => {
    setGuardando(true);
    setError(null);
    try {
      await api('/facturacion/pais', { method: 'POST', body: JSON.stringify({ country: pais }) });
      onListo();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar el país.');
      setGuardando(false);
    }
  };

  return (
    <div className="card card-pad max-w-xl">
      <h1 className="text-xl font-bold m-0">Confirma el país de tu negocio</h1>
      <p className="text-sm text-mute mt-2 mb-4 leading-relaxed">
        Clubify Facturación está disponible por país. Dinos dónde está tu negocio para activarla.
      </p>
      <label className="label" htmlFor="pais-confirmar">
        ¿En qué país se encuentra tu negocio?
      </label>
      <SelectorDePais id="pais-confirmar" value={pais} onChange={setPais} />
      {error && <p className="text-sm text-bad-ink mt-3 mb-0">{error}</p>}
      <div className="flex gap-2 mt-4">
        <button className="btn-primary text-sm" disabled={!pais || guardando} onClick={guardar}>
          {guardando ? 'Guardando…' : 'Confirmar país'}
        </button>
        <Link href="/app" className="btn-ghost text-sm">
          Volver a Clubify Fidelización
        </Link>
      </div>
    </div>
  );
}
