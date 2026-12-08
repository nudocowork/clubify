'use client';

// Ruta pública del menú libro / flipbook (F5.2). Antes vivía dentro de
// /m/[slug] cuando menuLayout=FLIPBOOK. Ahora es un modo independiente
// con su propia URL y QR, decoupleado del menú digital.
//
// Comportamiento:
//   - Fetch a /api/public/m/<slug> para obtener brandName, primary,
//     bookMenuEnabled, digitalMenuEnabled.
//   - Si bookMenuEnabled=false:
//        si digitalMenuEnabled=true → redirige a /m/<slug>
//        si ambos false           → muestra "menú no disponible"
//   - Si bookMenuEnabled=true → renderiza MenuBookViewer con urlPrefix='/book'.
//
// Para deep-links /book/[slug]/[sectionSlug] el sectionSlug se pasa al
// MenuBookViewer vía initialSectionSlug.

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { MenuBookViewer } from '@/components/menu/MenuBookViewer';
import { firmaDelLibro } from '@/lib/menu/firma-del-libro.mjs';
import { urlDelLibro, urlDelNegocio } from '@/lib/api-publica.mjs';

// Compartida por las dos formas del pie (enlace cuando la marca tiene web,
// texto cuando no): el aspecto es el mismo, lo que cambia es si se puede
// pinchar.
const CLASE_FIRMA =
  'fixed bottom-2 right-2 z-10 text-[9px] text-mute/70 hover:text-mute font-medium tracking-tight select-none px-1.5 py-0.5 rounded bg-white/60 backdrop-blur-sm';

type Storefront = {
  brandName: string;
  primaryColor: string;
  pageBackgroundColor?: string | null;
  digitalMenuEnabled?: boolean;
  bookMenuEnabled?: boolean;
  menuLayout?: string;
  // Marca blanca del negocio (atribución/web). El badge muestra la marca del
  // negocio (Sellea), nunca Clubify hardcodeado.
  brand?: {
    name: string;
    websiteUrl?: string | null;
    attribution?: { madeWith?: string | null } | null;
  } | null;
};

export default function BookClient() {
  const params = useParams<{ slug: string; sectionSlug?: string }>();
  const slug = params?.slug ?? '';
  const initialSectionSlug = params?.sectionSlug;

  const [s, setS] = useState<Storefront | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  // Libro extra del enlace (`?libro=`). Se lee en el efecto —no en el render—
  // porque el HTML del servidor no conoce la query. El visor se monta después
  // de tener el negocio, así que para entonces ya está puesto.
  const [libro, setLibro] = useState<string | null>(null);

  // HOTFIX 2026-06-05 (bug I): fetch sin cancellation. Si el cliente
  // navega `/book/a` → `/book/b` rápido, la respuesta de `a` puede
  // llegar después y pisar el state con storefront equivocada.
  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    const ctrl = new AbortController();
    const libroDelEnlace = new URLSearchParams(window.location.search).get('libro') || null;
    setLibro(libroDelEnlace);
    // El libro se pide YA, en paralelo con el negocio. El visor no se monta
    // hasta tener el negocio y entonces pedía el libro: dos viajes en fila
    // antes de la primera imagen (~250 ms en una red móvil, medido). La
    // respuesta lleva `max-age=30`, así que cuando el visor haga su propio
    // `fetch` el navegador se la da de su caché (o espera a esta misma si
    // aún no ha llegado) sin volver a la red. Si falla, el visor lo intenta
    // por su cuenta como siempre: aquí no se espera a nada. El cuerpo se lee
    // solo para que la entrada de caché quede completa.
    fetch(urlDelLibro(slug, { libro: libroDelEnlace }), { signal: ctrl.signal })
      .then((r) => r.arrayBuffer())
      .catch(() => {});
    // Ruta relativa: pasa por la caché del borde (ver `api-publica.mjs`).
    fetch(urlDelNegocio(slug), { signal: ctrl.signal })
      .then(async (r) => {
        if (cancelled) return;
        if (!r.ok) {
          setLoadErr(`Negocio no encontrado (${r.status})`);
          return;
        }
        const d = (await r.json()) as Storefront;
        if (!cancelled) setS(d);
      })
      .catch((e) => {
        if (cancelled || e?.name === 'AbortError') return;
        setLoadErr(e?.message || 'Error de red');
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [slug]);

  // Redirige a /m/<slug> si el dueño desactivó el libro pero tiene digital.
  // Solo lo hacemos cuando ya cargó la data — sino podría redirigir antes
  // de saber el estado real.
  useEffect(() => {
    if (!s) return;
    const bookOff = s.bookMenuEnabled === false;
    const digitalOn = s.digitalMenuEnabled !== false;
    // menuLayout=FLIPBOOK legacy → tratamos como bookOn (pre-migration).
    const legacyFlipbook = s.menuLayout === 'FLIPBOOK';
    // Con el libro APAGADO se vuelve a la carta aunque el diseño diga
    // FLIPBOOK (legado): si no, un libro sin páginas dejaba al cliente en
    // «La carta todavía se está preparando» (Rápidos y Fabulosos, 2026-10-20).
    void legacyFlipbook;
    if (bookOff && digitalOn) {
      if (typeof window !== 'undefined') {
        window.location.replace(`/m/${slug}${initialSectionSlug ? `/${initialSectionSlug}` : ''}`);
      }
    }
  }, [s, slug, initialSectionSlug]);

  if (loadErr) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-ink">
        <div className="max-w-md mx-auto px-5 py-12 text-center">
          <div className="text-3xl mb-2">📖</div>
          <div className="font-semibold text-lg">Menú no disponible</div>
          <div className="text-sm text-mute mt-1">{loadErr}</div>
        </div>
      </div>
    );
  }

  if (!s) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <div className="text-sm text-mute">Cargando…</div>
      </div>
    );
  }

  const bookOn =
    s.bookMenuEnabled === true || (s.menuLayout === 'FLIPBOOK' && s.bookMenuEnabled !== false);
  if (!bookOn) {
    // bookOff && !digitalOn → mostramos placeholder. (Si digital sí está,
    // el useEffect de arriba ya redirigió.)
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-ink">
        <div className="max-w-md mx-auto px-5 py-12 text-center">
          <div className="text-3xl mb-2">📖</div>
          <div className="font-semibold text-lg">Menú libro no disponible</div>
          <div className="text-sm text-mute mt-1">
            Este negocio aún no activó el modo libro.
          </div>
        </div>
      </div>
    );
  }

  const pageBg = s.pageBackgroundColor || '#FAFBFC';
  const primary = s.primaryColor || '#6366F1';
  // Sin marca resuelta el pie no se pinta. Esta carta la ve el cliente final
  // de un negocio que puede ser de marca blanca: firmarla con la plataforma
  // la delata. Ver `firma-del-libro.mjs`.
  const firma = firmaDelLibro(s.brand);

  return (
    <div className="min-h-screen relative" style={{ background: pageBg }}>
      <MenuBookViewer
        slug={slug}
        primary={primary}
        initialSectionSlug={initialSectionSlug}
        urlPrefix="/book"
        libro={libro}
        cartaHref={s.digitalMenuEnabled !== false ? `/m/${slug}` : null}
      />
      {firma &&
        (firma.enlace ? (
          <a
            href={firma.enlace}
            target="_blank"
            rel="noopener noreferrer"
            className={CLASE_FIRMA}
          >
            {firma.nombre}
          </a>
        ) : (
          // Marca sin web usable: la atribución se conserva como texto. No se
          // enlaza a la plataforma, que es la otra mitad de la misma fuga.
          <span className={CLASE_FIRMA}>{firma.nombre}</span>
        ))}
    </div>
  );
}
