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
 * El POS ocupa la ventana salvo la barra lateral: en computador queda a la
 * vista el encabezado del negocio con el interruptor Fidelización | Facturación
 * (AppShell esconde ahí el menú de Fidelización, porque el POS trae el suyo y
 * dos menús juntos confundían). En el celular, donde la barra lateral es un
 * cajón, arriba va una barra con el nombre del negocio y el interruptor.
 */
/**
 * Nudo Session es la cuenta de demostración del piloto: en el POS abre el
 * negocio de ejemplo de Jhon («nudo», con mesas, carta y ventas) en vez de su
 * propio id. Con su id el POS lo trata como negocio nuevo y le pide el
 * asistente de alta de 8 pasos, que no se quiere llenar para probar ni mostrar.
 */
const NEGOCIO_DEMO_POS: Record<string, string> = {
  '0fa98aa8-cd75-49a2-903b-114d584b53c1': 'nudo',
};

function PosPantallaCompleta({ pase, error }: { pase: string | null; error: string | null }) {
  const [cargado, setCargado] = useState(false);
  const [negocio, setNegocio] = useState<string | null>(null);
  // Id de la subcuenta de Fidelización: el POS lo recibe en ?negocio= para
  // trabajar sobre la MISMA cuenta (regla de Jhon, ESPECIFICACION.md §13).
  const [negocioId, setNegocioId] = useState<string | null>(null);
  useEffect(() => {
    const antes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    api<{ id?: string; brandName?: string }>('/tenants/me')
      .then((t) => {
        setNegocio(t?.brandName ?? null);
        setNegocioId(t?.id ?? null);
      })
      .catch(() => {});
    return () => {
      document.body.style.overflow = antes;
    };
  }, []);

  return (
    // Con la barra guardada (AppShell marca <html data-barra-guardada>) el POS
    // ocupa todo el ancho.
    <div className="fixed inset-0 lg:left-[240px] lg:[html[data-barra-guardada]_&]:left-0 z-[100] flex flex-col bg-sidebar-bg">
      <div className="lg:hidden flex-none flex items-center gap-3 px-3 py-2 text-sm">
        <div className="flex-1 min-w-0">
          <div className="truncate text-[15px] font-extrabold leading-tight" style={{ color: '#F1F5F3' }}>
            {negocio ?? ' '}
          </div>
          <div className="text-[12.5px]" style={{ color: '#8EA197' }}>
            Panel de control
          </div>
        </div>
        <div className="w-[230px] max-w-[60vw] flex-none">
          <SelectorDeProducto />
        </div>
      </div>
      <div className="flex-none hidden lg:flex justify-end px-3 py-1.5">
        <span className="text-[11px] font-semibold rounded-full px-2.5 py-1 bg-warn-soft text-warn-ink whitespace-nowrap">
          Piloto · datos de ejemplo
        </span>
      </div>
      {error ? (
        <div className="flex-1 grid place-items-center bg-bg p-6 text-center text-sm text-bad-ink">{error}</div>
      ) : (
        <div className="relative flex-1 bg-bg">
          {(!pase || !negocioId || !cargado) && (
            <div className="absolute inset-0 grid place-items-center text-sm text-mute">
              Abriendo Clubify Facturación…
            </div>
          )}
          {pase && negocioId && (
            // Oculto hasta que termina de cargar: así no se ve el marco en blanco
            // ni el POS armándose a pedazos. Sin ?negocio= el POS abriría el
            // último negocio usado en este navegador, que puede ser otro.
            <iframe
              src={`/app/facturacion/pos/${encodeURIComponent(pase)}/index.html?negocio=${encodeURIComponent(NEGOCIO_DEMO_POS[negocioId] ?? negocioId)}&nombre=${encodeURIComponent(negocio ?? '')}&como=gerente#/f/salon`}
              title="Clubify Facturación"
              data-pos-clubify=""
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
