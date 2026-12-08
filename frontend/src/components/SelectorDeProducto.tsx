'use client';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '@/lib/api';

export type AccesoFacturacion = {
  permitido: boolean;
  visible: boolean;
  pedirPais: boolean;
  motivo: string;
  country: string | null;
};

/** Una sola consulta por carga de página, compartida por el menú y la página. */
let enCurso: Promise<AccesoFacturacion | null> | null = null;
export function consultarAccesoFacturacion(refrescar = false): Promise<AccesoFacturacion | null> {
  if (!enCurso || refrescar) {
    enCurso = api<AccesoFacturacion>('/facturacion/acceso').catch(() => null);
  }
  return enCurso;
}

/** El acceso a Facturación de este negocio (null mientras llega o si falla). */
export function useAccesoFacturacion(consultar = true): AccesoFacturacion | null {
  const [acceso, setAcceso] = useState<AccesoFacturacion | null>(null);
  useEffect(() => {
    if (!consultar) return;
    let vivo = true;
    consultarAccesoFacturacion().then((a) => vivo && setAcceso(a));
    return () => {
      vivo = false;
    };
  }, [consultar]);
  return acceso;
}

const PRODUCTOS = [
  { id: 'fidelizacion', nombre: 'Fidelización', href: '/app', punto: '#E0559A' },
  { id: 'facturacion', nombre: 'Facturación', href: '/app/facturacion', punto: '#4CC764' },
] as const;

/**
 * Interruptor de dos botones Fidelización | Facturación, debajo del nombre del
 * negocio (opción 1 de Jhon, artefacto HH3cb2bpZ7Gx5Jp7drNpKG). Reemplaza la
 * tarjeta «PRODUCTO … ⇅»: los dos productos siempre a la vista, un toque cambia.
 *
 * Solo se pinta si el backend dice que Facturación es visible para este negocio
 * (en el piloto: solo Nudo Session). Para los demás no aparece nada y el menú
 * queda como siempre. Esconderlo aquí es cosmético: el candado de verdad está en
 * el backend y en la ruta que entrega el POS.
 *
 * Un producto NO contratado se ve apagado y, al tocarlo, dice «No contratado» en
 * vez de cambiar. Hoy Fidelización lo tienen todos; Facturación cuenta como
 * contratada si el backend la permite o solo le falta confirmar el país (eso lo
 * resuelve su propia pantalla).
 */
export function SelectorDeProducto() {
  const acceso = useAccesoFacturacion();
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    if (!aviso) return;
    const t = setTimeout(() => setAviso(null), 2200);
    return () => clearTimeout(t);
  }, [aviso]);

  if (!acceso?.visible) return null;

  const activo = pathname.startsWith('/app/facturacion') ? 'facturacion' : 'fidelizacion';
  const contratado = (id: string) =>
    id === 'fidelizacion' ? true : acceso.permitido || acceso.pedirPais;

  return (
    <div>
      <div
        role="group"
        aria-label="Producto"
        className="grid grid-cols-2 gap-1 p-1 rounded-[11px]"
        style={{ background: '#1A2B22' }}
      >
        {PRODUCTOS.map((p) => {
          const esActivo = p.id === activo;
          const ok = contratado(p.id);
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={esActivo}
              aria-disabled={!ok}
              title={ok ? `Clubify ${p.nombre}` : 'No contratado'}
              onClick={() => {
                if (!ok) {
                  setAviso(p.id);
                  return;
                }
                if (!esActivo) router.push(p.href);
              }}
              // 13.5px no cabía: «Facturación» se salía del botón en la barra de
              // 240px. A 12.5px con menos relleno caben los dos nombres completos.
              className="flex min-w-0 items-center justify-center gap-[6px] whitespace-nowrap rounded-lg text-[12.5px] font-semibold tracking-[-0.01em] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4CC764]"
              style={{
                padding: '8px 4px',
                background: esActivo ? '#FFFFFF' : 'transparent',
                color: esActivo ? '#14201A' : '#8EA197',
                opacity: ok ? 1 : 0.45,
              }}
            >
              <span
                aria-hidden
                className="flex-none rounded-full"
                style={{ width: 7, height: 7, background: p.punto }}
              />
              {aviso === p.id ? 'No contratado' : p.nombre}
            </button>
          );
        })}
      </div>
    </div>
  );
}
