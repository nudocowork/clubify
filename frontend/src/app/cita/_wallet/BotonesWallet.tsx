'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export type OpcionWallet =
  | { modo: 'tarjeta'; passId: string }
  | { modo: 'pase' }
  | { modo: 'ninguno' };

/**
 * Fase 2 de citas: guardar la cita en la wallet del celular.
 *
 * El pase nace como la tarjeta de sellos del negocio: al mostrarlo en el
 * local, el negocio lo escanea y se convierte en la tarjeta, en el mismo pase.
 * Si el cliente ya tiene la tarjeta no se le da un segundo pase: la cita le
 * llega a la que ya tiene.
 */
export function BotonesWallet({
  token,
  wallet,
  accent,
  negocio,
}: {
  token: string;
  wallet: OpcionWallet | null | undefined;
  accent: string;
  negocio?: string | null;
}) {
  const [plataforma, setPlataforma] = useState<'ios' | 'android' | 'otro'>('otro');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const ua = navigator.userAgent;
    // iPadOS 13+ se presenta como Mac: se reconoce por la pantalla táctil.
    const ipad =
      /Macintosh/.test(ua) &&
      typeof navigator.maxTouchPoints === 'number' &&
      navigator.maxTouchPoints > 1;
    if (/iPhone|iPad|iPod/.test(ua) || ipad) setPlataforma('ios');
    else if (/android/i.test(ua)) setPlataforma('android');
  }, []);

  if (!wallet || wallet.modo === 'ninguno') return null;

  if (wallet.modo === 'tarjeta') {
    return (
      <div className="mt-5 rounded-[12px] px-3 py-3 text-left" style={{ background: '#f1f5f9' }}>
        <div className="text-[13px] font-semibold" style={{ color: '#16241c' }}>
          Tu cita ya está en tu tarjeta{negocio ? ` de ${negocio}` : ''}
        </div>
        <div className="text-[12px] mt-1" style={{ color: '#6b7280' }}>
          Te avisamos por ahí. Al llegar, muéstrala como siempre.
        </div>
        <Link
          href={`/w/${wallet.passId}`}
          className="inline-block mt-2 text-[13px] font-semibold"
          style={{ color: accent }}
        >
          Ver mi tarjeta
        </Link>
      </div>
    );
  }

  const apple = `${API}/api/public/service-reservations/manage/${token}/wallet/apple`;

  async function guardarEnGoogle() {
    if (cargando) return;
    setCargando(true);
    setError(null);
    try {
      const r = await fetch(`${API}/api/public/service-reservations/manage/${token}/wallet/google`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.url) {
        setError(d?.message || 'No se pudo generar el pase. Intenta de nuevo.');
        return;
      }
      // Navegar en la misma pestaña: abrir una nueva después de un `await` lo
      // bloquea el navegador del celular.
      window.location.assign(d.url);
    } catch {
      setError('Error de conexión. Intenta de nuevo.');
    } finally {
      setCargando(false);
    }
  }

  return (
    <div className="mt-5 text-left">
      <div className="text-[13px] font-semibold" style={{ color: '#16241c' }}>
        Guarda tu cita en el celular
      </div>
      <div className="text-[12px] mt-1 mb-3" style={{ color: '#6b7280' }}>
        Al llegar, muestra el pase: se convierte en tu tarjeta de sellos
        {negocio ? ` de ${negocio}` : ''}.
      </div>
      <div className="flex flex-col gap-2">
        {plataforma !== 'android' && (
          <a
            href={apple}
            className="w-full text-center text-sm font-semibold text-white rounded-[12px] py-3"
            style={{ background: '#000' }}
          >
            Agregar a Apple Wallet
          </a>
        )}
        {plataforma !== 'ios' && (
          <button
            type="button"
            onClick={guardarEnGoogle}
            disabled={cargando}
            className="w-full text-sm font-semibold text-white rounded-[12px] py-3"
            style={{ background: '#000', opacity: cargando ? 0.6 : 1 }}
          >
            {cargando ? 'Generando el pase…' : 'Guardar en Google Wallet'}
          </button>
        )}
      </div>
      {error && (
        <div
          className="text-[13px] rounded-[10px] px-3 py-2 mt-2"
          style={{ background: '#fef2f2', color: '#b91c1c' }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
