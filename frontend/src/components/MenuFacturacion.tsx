'use client';
import { useEffect, useState } from 'react';
import { SeccionPos, TIPO_IR, TIPO_MENU } from '@/lib/facturacion/puente-pos';

// Menú de Clubify Facturación dentro de la barra lateral de Clubify, debajo del
// interruptor Fidelización | Facturación. Las secciones y páginas las manda el
// POS (ver lib/facturacion/puente-pos.ts), así que los permisos por rol, los
// contadores y la página activa son los mismos que resuelve el POS.
// Se ve y se comporta como el menú de Fidelización: secciones que se abren y
// cierran, y la sección donde está parado queda abierta.

const CLAVE_ABIERTAS = 'clubify-facturacion-secciones';

function iframePos(): HTMLIFrameElement | null {
  return document.querySelector('iframe[data-pos-clubify]');
}

export function MenuFacturacion() {
  // null = el POS aún no ha contestado; [] = contestó sin menú (por ejemplo,
  // está en el asistente de alta del primer ingreso).
  const [secciones, setSecciones] = useState<SeccionPos[] | null>(null);
  const [abiertas, setAbiertas] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(CLAVE_ABIERTAS) ?? '[]'));
    } catch {
      return new Set();
    }
  });

  useEffect(() => {
    const alRecibir = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.data?.tipo !== TIPO_MENU) return;
      if (Array.isArray(e.data.secciones)) setSecciones(e.data.secciones);
    };
    window.addEventListener('message', alRecibir);
    // Si el POS cargó antes que este menú, se le pide que lo vuelva a mandar.
    iframePos()?.contentWindow?.postMessage({ tipo: TIPO_IR, pedir: true }, window.location.origin);
    return () => window.removeEventListener('message', alRecibir);
  }, []);

  const alternar = (nombre: string) =>
    setAbiertas((prev) => {
      const sig = new Set(prev);
      if (sig.has(nombre)) sig.delete(nombre);
      else sig.add(nombre);
      try {
        localStorage.setItem(CLAVE_ABIERTAS, JSON.stringify([...sig]));
      } catch {
        /* sin almacenamiento: solo dura esta visita */
      }
      return sig;
    });

  const ir = (href: string) =>
    iframePos()?.contentWindow?.postMessage({ tipo: TIPO_IR, href }, window.location.origin);

  if (!secciones) {
    return <div className="flex-1 px-3 pt-3 text-[12px] text-sidebar-mute">Cargando menú…</div>;
  }
  if (!secciones.length) {
    return (
      <div className="flex-1 px-3 pt-3 text-[12px] leading-relaxed text-sidebar-mute">
        El menú aparece aquí cuando termines de configurar Clubify Facturación.
      </div>
    );
  }

  return (
    <nav aria-label="Clubify Facturación" className="flex-1 overflow-y-auto sidebar-scroll -mx-1 px-1 pr-2 overscroll-contain">
      {secciones.map((s) => {
        const abierta = s.on || abiertas.has(s.nombre);
        return (
          <div key={s.nombre}>
            <button
              type="button"
              onClick={() => alternar(s.nombre)}
              aria-expanded={abierta}
              className="w-full text-left text-[10px] tracking-[0.18em] uppercase text-sidebar-section font-semibold opacity-85 pt-3.5 px-3 pb-1.5 flex items-center justify-between hover:opacity-100 transition"
            >
              <span className="inline-flex items-center gap-1.5">
                {s.nombre}
                {s.cuenta && !abierta && (
                  <span className="text-[9px] font-extrabold tracking-normal leading-none px-1.5 py-0.5 rounded-full bg-red-500 text-white">
                    {s.cuenta}
                  </span>
                )}
              </span>
              <span className="text-[9px] opacity-60">{abierta ? '▾' : '▸'}</span>
            </button>
            {abierta &&
              s.paginas.map((p) => (
                <a
                  key={p.href}
                  href={p.href}
                  onClick={(e) => {
                    e.preventDefault();
                    ir(p.href);
                  }}
                  aria-current={p.on ? 'page' : undefined}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-[10px] text-[13.5px] transition cursor-pointer ${
                    p.on ? 'bg-sidebar-active text-white shadow-active' : 'text-gray-300 hover:bg-sidebar-hover hover:text-white'
                  }`}
                >
                  {/* El ícono es el SVG que el propio POS pinta (archivo nuestro, mismo origen). */}
                  <span
                    className="flex-none opacity-90 [&>svg]:h-[18px] [&>svg]:w-[18px]"
                    dangerouslySetInnerHTML={{ __html: p.icono }}
                  />
                  <span className="flex-1">{p.nombre}</span>
                  {p.aviso ? (
                    <span className="flex-none text-[10px] font-bold leading-none px-1.5 py-1 rounded-full bg-amber-400 text-amber-950">
                      {p.aviso}
                    </span>
                  ) : p.cuenta ? (
                    <span className="flex-none text-[10px] font-bold leading-none px-1.5 py-1 rounded-full bg-red-500 text-white">
                      {p.cuenta}
                    </span>
                  ) : null}
                </a>
              ))}
          </div>
        );
      })}
    </nav>
  );
}
