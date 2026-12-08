'use client';
import { useEffect, useRef, useState } from 'react';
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

const PRODUCTOS = [
  {
    id: 'fidelizacion',
    nombre: 'Clubify Fidelización',
    detalle: 'Tarjetas de sellos, premios y clientes',
    href: '/app',
    color: 'bg-pink-500',
    icono: '♡',
  },
  {
    id: 'facturacion',
    nombre: 'Clubify Facturación',
    detalle: 'Mesas, caja, inventario y factura DIAN',
    href: '/app/facturacion',
    color: 'bg-brand',
    icono: '▤',
  },
] as const;

/**
 * «Cambiar de producto», junto al nombre del negocio en el menú del panel.
 *
 * Solo se pinta si el backend dice que Facturación es visible para este
 * negocio (en el piloto: solo Nudo Session). Para los demás no aparece nada y
 * el menú queda igual que antes. Esconderlo aquí es cosmético: el candado de
 * verdad está en el backend y en la ruta que entrega el POS.
 */
export function SelectorDeProducto({ tema = 'oscuro' }: { tema?: 'oscuro' | 'claro' }) {
  const [acceso, setAcceso] = useState<AccesoFacturacion | null>(null);
  const [abierto, setAbierto] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pathname = usePathname() ?? '';
  const router = useRouter();

  useEffect(() => {
    let vivo = true;
    consultarAccesoFacturacion().then((a) => vivo && setAcceso(a));
    return () => {
      vivo = false;
    };
  }, []);

  useEffect(() => {
    function fuera(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false);
    }
    document.addEventListener('mousedown', fuera);
    return () => document.removeEventListener('mousedown', fuera);
  }, []);

  if (!acceso?.visible) return null;

  const activo = pathname.startsWith('/app/facturacion') ? PRODUCTOS[1] : PRODUCTOS[0];
  const oscuro = tema === 'oscuro';

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={abierto}
        className={`w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
          oscuro ? 'bg-white/5 hover:bg-white/10 text-sidebar-ink' : 'hover:bg-white/10 text-white'
        }`}
      >
        <span className={`w-7 h-7 flex-none rounded-lg grid place-items-center text-white text-sm ${activo.color}`}>
          {activo.icono}
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-[10px] uppercase tracking-wider opacity-60">Producto</span>
          <span className="block text-sm font-semibold truncate">{activo.nombre}</span>
        </span>
        <span className="text-xs opacity-60" aria-hidden>
          ⇅
        </span>
      </button>

      {abierto && (
        <div
          role="menu"
          className="absolute z-50 left-0 mt-1.5 w-[280px] rounded-xl bg-white text-ink border border-line shadow-xl p-2"
        >
          <div className="px-2 pt-1 pb-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-mute">
            Cambiar de producto
          </div>
          {PRODUCTOS.map((p) => {
            const esActivo = p.id === activo.id;
            const sinPais = p.id === 'facturacion' && !acceso.permitido;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setAbierto(false);
                  if (!esActivo) router.push(p.href);
                }}
                className={`w-full flex items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition ${
                  esActivo ? 'bg-brand-soft' : 'hover:bg-bg2'
                }`}
              >
                <span className={`w-9 h-9 flex-none rounded-lg grid place-items-center text-white ${p.color}`}>
                  {p.icono}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-bold">{p.nombre}</span>
                  <span className="block text-xs text-mute">
                    {sinPais ? 'Confirma el país de tu negocio para activarla' : p.detalle}
                  </span>
                </span>
                {esActivo && <span className="text-brand-700 font-bold">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
