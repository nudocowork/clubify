'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, clearSession, getUser, getImpersonationBackup, renovarSesion, stopImpersonation } from '@/lib/api';
import { Icon } from './Icon';
import { useTranslations } from 'next-intl';
import { NotificationBell } from './NotificationBell';
import { TrialBanner } from './TrialBanner';
import { CommandPalette, CommandHint } from './CommandPalette';
import { PanelHeaderSlotContext } from './PanelHeader';
import { QuickCreateFAB } from './QuickCreateFAB';
import { CardVerificationLockscreen } from './CardVerificationLockscreen';
import { TrialExpiredLockscreen } from './TrialExpiredLockscreen';
import { Logo } from './Logo';
import { TenantSwitcher } from './TenantSwitcher';
import { SupportWidget } from './SupportWidget';
import { LoginPopupBroadcast } from './LoginPopupBroadcast';
import { useBranding } from '@/lib/useBranding';
import { panelBrandCss } from '@/lib/panel-brand-theme';
import { SECCIONES_ADMIN } from '@/lib/secciones-admin';
import { EVENTO_PENDIENTES_POR_ASIGNAR } from '@/lib/pendientes-por-asignar';
import { SelectorDeProducto, useAccesoFacturacion } from '@/components/SelectorDeProducto';
import { MenuFacturacion } from '@/components/MenuFacturacion';
import { paginaPermitida, primeraPaginaPermitida } from '@/lib/permisos-de-equipo';
import {
  getCategoryBySlug,
  resolveMainSectionLabel,
  type BusinessModule,
} from '@/lib/business-categories';

// useLayoutEffect avisa en SSR (no corre en server). Alias isomórfico: en
// cliente corre SÍNCRONO antes del primer paint (para sembrar el branding sin
// flash); en server cae a useEffect (no-op visual, sin warning).
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

type IconName = Parameters<typeof Icon>[0]['name'];

// mixHex + panelBrandCss viven en @/lib/panel-brand-theme (compartidos con los
// layouts server del panel para evitar el flash del tema por defecto / FODT).

// Subrutas reales de /admin (carpetas en app/admin). Si el primer segmento
// tras /admin NO es una de estas, se trata como slug de marca blanca
// (/admin/<slug>). Debe coincidir con RESERVED_ADMIN_ROUTES del middleware.
// Primeros segmentos de rutas admin conocidas. Si un segmento NO está aquí, el
// AppShell lo interpreta como SLUG DE MARCA BLANCA (isOtherBrand=true) y esconde
// los items `clubifyOnly` + trata el panel como de otra marca. Por eso TODA ruta
// real /admin/<seg> debe estar listada; si falta, esa página se ve "rota" (la
// sección del panel desaparece). Falta = bug (pasó con `contabilidad`, que se
// veía como marca). Mantener sincronizado con los directorios de src/app/admin/.
const ADMIN_ROUTE_SEGMENTS = SECCIONES_ADMIN;

type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  /** Si está seteado, el item solo se muestra si la categoría del negocio
   *  habilita ese módulo. Sin module = visible siempre. */
  module?: BusinessModule;
  /** Si está true, el item NO se muestra para usuarios con rol MARKETING.
   *  Aplica solo al sidebar admin (financiero, admins, infra). */
  hideForMarketing?: boolean;
  /** Link externo (abre en nueva pestaña). Usado para Tutoriales /
   *  Academia Clubify (Bloque 2 2026-06-12). */
  external?: boolean;
  /** Contador opcional (ej negocios pendientes en Créditos). */
  badge?: string;
  /** Solo visible para Clubify / plataforma (config global tipo Branding).
   *  Se oculta cuando la marca activa es una marca blanca distinta. */
  clubifyOnly?: boolean;
  /** Solo visible cuando la marca activa es Sellea (features exclusivos de esa
   *  marca, ej. la sección InfoLink del freemium). Oculto para el resto. */
  selleaOnly?: boolean;
  /** Si está seteado, el item (sidebar admin) solo se muestra si la MARCA activa
   *  tiene ese módulo habilitado (ej. 'GROW_BUSINESS_SMS' para Automatizaciones).
   *  Con brandModules sin resolver (Clubify/global) se muestra. */
  requiresBrandModule?: string;
};
type NavGroup = { section: string; items: NavItem[]; badge?: string };

function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();
}

function avatarColor(seed: string) {
  const sum = seed.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  return `avatar-${(sum % 7) + 1}`;
}

// Las raíces "/app" y "/admin" deben matchear solo exact path, sino
// "Dashboard" quedaría activo en cualquier subruta (/app/menu, /app/orders, etc).
function isHrefActive(href: string, pathname: string) {
  if (href === '/app' || href === '/admin') return pathname === href;
  return pathname === href || pathname.startsWith(href + '/');
}

/** Devuelve el href "más específico" que matchea el pathname actual.
 *  Esto evita que parent routes (ej. /app/reservations) queden activos
 *  cuando el usuario está en una sub-ruta (ej. /app/reservations/eventos)
 *  donde otro item también matchea de forma exacta. */
function findBestActiveHref(allHrefs: string[], pathname: string): string | null {
  let best: string | null = null;
  for (const h of allHrefs) {
    if (!isHrefActive(h, pathname)) continue;
    if (best === null || h.length > best.length) best = h;
  }
  if (best) return best;
  // Rutas que ya no tienen ítem propio en la barra pero viven «dentro» de
  // otro apartado. Sin esto, al entrar en ellas no se ilumina nada y el
  // usuario pierde la referencia de dónde está.
  for (const [ruta, padre] of RUTAS_SIN_ITEM_PROPIO) {
    if ((pathname === ruta || pathname.startsWith(ruta + '/')) && allHrefs.includes(padre)) {
      return padre;
    }
  }
  return null;
}

/** Ruta → ítem de la barra que se marca activo al estar en ella.
 *  Suscripción salió de la barra y vive como último apartado de
 *  Configuración (pedido del cliente, 2026-10-12); la ruta `/app/billing` se
 *  conserva porque la usan el banner de prueba, el aviso de suspensión
 *  (`lib/api.ts`), la ayuda y la búsqueda ⌘K. */
const RUTAS_SIN_ITEM_PROPIO: ReadonlyArray<readonly [string, string]> = [
  ['/app/billing', '/app/settings'],
];

export default function AppShell({
  variant,
  children,
  serverBrandColor = null,
  serverBrandBackground = null,
  serverBrandLogo = null,
  serverBrandName = null,
}: {
  variant: 'admin' | 'app';
  children: React.ReactNode;
  /** Color de la marca resuelto en el SERVIDOR por host (layout del panel).
   *  Se usa como valor inicial del tema → el primer paint (SSR) ya sale con el
   *  color real, sin flash del verde Clubify (FODT). */
  serverBrandColor?: string | null;
  /** Color propio del fondo del sidebar (backgroundColor de la marca), resuelto
   *  en el SERVIDOR → primer paint del sidebar con su tono, sin flash. */
  serverBrandBackground?: string | null;
  /** Logo de la marca resuelto en el SERVIDOR (host/slug). Se usa en el primer
   *  paint del sidebar/topbar mientras el cliente confirma la marca → evita el
   *  flash del logo Clubify (FODT del logo). null = Clubify (sin marca). */
  serverBrandLogo?: string | null;
  /** Nombre de la marca resuelto en el SERVIDOR → título del panel sin flash. */
  serverBrandName?: string | null;
}) {
  // El menú lateral estaba escrito a mano en español: 65 etiquetas y 13
  // secciones que no pasaban por el traductor. Es lo primero que se ve.
  const tNav = useTranslations('app_nav');
  const router = useRouter();
  const pathname = usePathname();
  const branding = useBranding();
  // Interruptor Fidelización | Facturación: solo en el panel del negocio y solo
  // si el backend dice que este negocio ve Facturación (piloto: Nudo Session).
  const accesoFacturacion = useAccesoFacturacion(variant === 'app');
  const conInterruptor = variant === 'app' && !!accesoFacturacion?.visible;
  // PDF 1254: último locale de negocio aplicado (para no re-sincronizar el
  // mismo, pero SÍ cuando se cambia de negocio dentro del mismo mount).
  const lastSyncedLocaleRef = useRef<string | null>(null);
  const [user, setUser] = useState<any>(null);
  // Rol personalizado (TENANT_CUSTOM): las secciones que el dueño le marcó.
  // null = todavía no llegaron. Se piden al abrir el panel y no se guardan con
  // la sesión: si el dueño las cambia, se ven en la siguiente carga sin
  // volver a entrar.
  const [permisos, setPermisos] = useState<string[] | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  // En Facturación la barra lateral se puede guardar con su flecha para darle
  // todo el ancho al POS (pedido de Jhon). Solo ahí: en Fidelización el menú
  // queda como siempre. Se recuerda en este navegador.
  const enFacturacion = conInterruptor && !!pathname?.startsWith('/app/facturacion');
  const [barraGuardada, setBarraGuardada] = useState(false);
  useEffect(() => {
    try {
      setBarraGuardada(localStorage.getItem('clubify-facturacion-barra-guardada') === '1');
    } catch {
      /* sin almacenamiento: arranca desplegada */
    }
  }, []);
  const guardarBarra = (v: boolean) => {
    setBarraGuardada(v);
    try {
      localStorage.setItem('clubify-facturacion-barra-guardada', v ? '1' : '0');
    } catch {
      /* solo dura esta visita */
    }
  };
  const barraOculta = enFacturacion && barraGuardada;
  // La página de Facturación (y el POS dentro de ella) leen esta marca para
  // ocupar el ancho que deja la barra.
  useEffect(() => {
    const r = document.documentElement;
    if (barraOculta) r.setAttribute('data-barra-guardada', '');
    else r.removeAttribute('data-barra-guardada');
    return () => r.removeAttribute('data-barra-guardada');
  }, [barraOculta]);
  // Hueco de la barra superior donde cada sección pinta su título y su
  // «Ver tutorial» (ver components/PanelHeader). Se guarda en estado, no en
  // ref, para que las páginas se vuelvan a pintar cuando el hueco ya existe.
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const [headerCount, setHeaderCount] = useState(0);
  // Hueco para «Ver tutorial», pegado al buscador (Javier, 2026-10-26).
  const [tutorialSlot, setTutorialSlot] = useState<HTMLDivElement | null>(null);
  const registerHeader = useCallback(() => {
    setHeaderCount((n) => n + 1);
    return () => setHeaderCount((n) => n - 1);
  }, []);
  const headerCtx = useMemo(
    () => ({ slot: headerSlot, tutorialSlot, register: registerHeader }),
    [headerSlot, tutorialSlot, registerHeader],
  );
  const [impersonation, setImpersonation] = useState<ReturnType<typeof getImpersonationBackup>>(null);
  // Seed anti-flash (FODT) del panel /app. Al entrar por "Entrar al negocio"
  // (impersonation) el backup en sessionStorage YA trae el branding de la marca
  // blanca del negocio (color/logo/nombre). Lo leemos ANTES del primer paint
  // (useLayoutEffect) → el panel sale con la identidad real desde el frame 1,
  // sin esperar el fetch async de /tenants/me (que causaba el flash del verde
  // Clubify + logo genérico + "Mi Negocio").
  const [appSeed, setAppSeed] = useState<{
    brandName: string | null;
    whiteLabelSlug: string | null;
    name: string | null;
    color: string | null;
    icon: string | null;
    logo: string | null;
  } | null>(null);
  const [planName, setPlanName] = useState<string | null>(null);
  // Branding de la marca activa resuelto por slug (para login directo a
  // /admin/<slug> donde no hay pila de impersonación con el branding).
  const [brandFetched, setBrandFetched] = useState<{
    name: string;
    color: string | null;
    // Color propio del fondo del sidebar del panel (opcional). Si la marca lo
    // definió, el sidebar usa ESTE tono en vez del derivado del acento.
    backgroundColor: string | null;
    logoUrl: string | null;
    iconUrl: string | null;
    slug: string;
    modules: string[];
  } | null>(null);
  /**
   * true mientras se resuelve la marca activa.
   *
   * Hace falta porque `brandFetched === null` significa TRES cosas distintas:
   * no es el panel admin, la marca es Clubify (que no se gatea), o **todavía
   * no ha llegado la respuesta**. Ese tercer caso es el que hacía que el menú
   * enseñara «Equipos de ventas» y se lo quitara medio segundo después en el
   * panel de Sellea, que no tiene ese módulo. Un menú que ofrece algo y lo
   * retira es peor que uno que tarda en aparecer.
   */
  // Arranca en `true`, no en `false`: los efectos corren DESPUÉS del primer
  // pintado, así que con `false` ese primer frame ya enseñaba el menú entero
  // — justo el parpadeo que esto viene a quitar. El efecto la baja enseguida
  // cuando no hay nada que resolver.
  const [brandCargando, setBrandCargando] = useState(true);
  // Fase 3 (#6): si el admin actual es de una marca blanca con créditos
  // (no ilimitada), se muestra la sección "Créditos" en /admin. Para
  // Clubify / PLATFORM_OWNER el endpoint da 403 y queda oculta.
  const [showCredits, setShowCredits] = useState(false);
  const [pendingCreditsCount, setPendingCreditsCount] = useState(0);
  // Negocios que pagaron sin vendedor (ni venta directa). Va en el menú para que
  // no dependa de que alguien abra Comisiones y despliegue el aviso: Habibi Bar
  // Cantina estuvo un mes así sin que nadie lo viera (2026-10-16).
  const [pendientesPorAsignar, setPendientesPorAsignar] = useState(0);
  const [tenantInfo, setTenantInfo] = useState<{
    brandName?: string;
    /** Pasarela de la marca (HOTMART/STRIPE/…). Null para Clubify o marca sin
     *  pasarela definida: los textos caen a "la pasarela de pagos". */
    brandGateway?: string | null;
    hotmartSubscriberCode?: string | null;
    businessCategorySlug?: string | null;
    mainSectionLabelOverride?: string | null;
    isLocked?: boolean;
    // Trial nuevo (/prueba o /trial): si trialEndsAt está set, este tenant
    // no pasó por Hotmart antes del primer login — el lockscreen normal
    // de "completar pago" NO aplica hasta que el trial expire.
    trialEndsAt?: string | null;
    status?: string | null;
    // Bloque 2 (2026-06-12): toggles per-tenant para ocultar los links
    // externos de Tutoriales / Academia Clubify desde admin.
    tutorialsEnabled?: boolean;
    /** La academia de SU marca. Null = no tiene y la entrada no se pinta. */
    academiaNegociosUrl?: string | null;
    academyEnabled?: boolean;
    // Reservations module 2026-06-12. SUPER_ADMIN lo activa per-tenant.
    reservationsEnabled?: boolean;
    // Reservas de SERVICIOS (citas) — PDF245 P7. Activado per-tenant.
    serviceReservationsEnabled?: boolean;
    // Alianzas con empresas (convenios). Activado per-tenant: la mayoría de
    // negocios no monta ninguna y no tiene por qué ver la complejidad.
    conveniosEnabled?: boolean;
    clubEnabled?: boolean;
    // Tipo de negocio: 'INFOLINK' = panel reducido (solo InfoLink). null/'FULL'
    // = Negocio Completo (todos los módulos).
    businessType?: string | null;
    // Master Admin 2026-06-14: si la marca blanca tiene créditos ilimitados,
    // este tenant nunca necesita pasar por Hotmart. Salta el lockscreen.
    whiteLabelCreditsUnlimited?: boolean;
    // Módulo Reseñas de la marca (default true). Si la marca lo apaga, se
    // ocultan los items de reseñas del menú.
    reviewsEnabled?: boolean;
    // Slug de la marca blanca del negocio (null = legacy → 'clubify').
    whiteLabelSlug?: string | null;
    // Nombre de la marca blanca (identidad del asistente IA del panel).
    whiteLabelName?: string | null;
    // Módulo COMMUNITY de la marca: gatea la sección Comunidad/Lab en el panel
    // del negocio (genérico por marca). Default true mientras carga (sin flicker).
    communityEnabled?: boolean;
    // Módulo REFERRALS de la marca: gatea el item "Referidos" del panel del
    // negocio. Si la marca lo tiene apagado (ej. Sellea) no aparece. Default
    // true mientras carga (sin flicker).
    referralsEnabled?: boolean;
    // Wallet V3 — permisos "Wallet Avanzado" de la marca (gatea Historial de
    // sellos, etc). null/clave ausente = activo (heredado).
    walletAdvanced?: Record<string, boolean> | null;
    // Branding de la marca blanca para pintar el panel /app (logo + colores).
    // null = Clubify → defaults. Evita el verde + logo Clubify en otra marca.
    whiteLabelBranding?: {
      logoUrl: string | null;
      iconUrl: string | null;
      faviconUrl: string | null;
      primaryColor: string | null;
      secondaryColor: string | null;
      backgroundColor: string | null;
      supportColor: string | null;
    } | null;
  } | null>(null);
  /**
   * Secciones que el usuario ABRIÓ. Todo lo demás está cerrado.
   *
   * Antes se guardaba al revés —las que había cerrado— y eso hacía que
   * cualquier sección NUEVA (una función que estrenamos, un módulo que se
   * activa) apareciera abierta para todos los que ya tenían preferencia
   * guardada: no estaba en el set de "cerradas", así que contaba como
   * abierta. El menú del cliente se iba llenando solo.
   *
   * Guardando las abiertas, lo que no se ha tocado está cerrado — hoy y
   * cuando agreguemos la sección número veinte.
   */
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem('clubify:nav:open');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) setOpenSections(new Set(arr));
      }
      // La preferencia vieja (`clubify:nav:collapsed`) se ignora y se borra: su
      // semántica era la contraria y arrastrarla dejaría medio menú abierto.
      localStorage.removeItem('clubify:nav:collapsed');
    } catch {}
  }, []);

  // Lista de los nombres de sección visibles actualmente — la usa
  // toggleSection cuando es la primera vez que el user toca un toggle
  // (estado default: todas colapsadas) para invertir la semántica del
  // set sin tener que recalcular `groups` desde el closure.
  // Href más específico que matchea el pathname actual — calculado en el
  // render del nav y leído por cada item para decidir su estado activo.
  const bestActiveHrefRef = useRef<string | null>(null);

  function toggleSection(name: string) {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        localStorage.setItem(
          'clubify:nav:open',
          JSON.stringify(Array.from(next)),
        );
      } catch {}
      return next;
    });
  }

  useEffect(() => {
    setImpersonation(getImpersonationBackup());
  }, [pathname]);

  // Pre-paint: siembra el branding del negocio impersonado en el panel /app
  // (ver appSeed). Corre síncrono antes del primer frame → sin flash del tema
  // verde por defecto ni de "Mi Negocio".
  useIsomorphicLayoutEffect(() => {
    if (variant !== 'app') return;
    const t = getImpersonationBackup()?.tenant;
    if (!t) return;
    setAppSeed({
      brandName: t.brandName ?? null,
      whiteLabelSlug: t.whiteLabelSlug ?? null,
      name: t.whiteLabelName ?? null,
      color: t.primaryColor ?? null,
      icon: t.iconUrl ?? null,
      logo: t.logoUrl ?? null,
    });
  }, [variant, pathname]);

  // Resuelve branding + módulos de la marca activa por slug (de la pila de
  // impersonación o de la URL /admin/<slug>). Se fetchea SIEMPRE que haya una
  // marca activa (no solo en login directo) porque el gating de menú por
  // módulos (#2) necesita la lista de módulos también al impersonar.
  useEffect(() => {
    if (variant !== 'admin') {
      setBrandFetched(null);
      setBrandCargando(false);
      return;
    }
    setBrandCargando(true);
    const backup = getImpersonationBackup();
    const m = pathname.match(/^\/admin\/([^/]+)/);
    const urlSlug = m && !ADMIN_ROUTE_SEGMENTS.has(m[1]) ? m[1] : null;
    const slug = backup?.tenant?.slug || urlSlug;
    let cancelled = false;
    type BrandResp = {
      name: string;
      primaryColor: string;
      backgroundColor?: string | null;
      logoUrl?: string | null;
      iconUrl?: string | null;
      slug: string;
      modules?: string[];
    } | null;
    const apply = (r: BrandResp) => {
      if (cancelled || !r) return;
      // Clubify NO se trata como "marca activa": deja el branding default y el
      // panel global sin prefijo de slug.
      if (r.slug === 'clubify') {
        setBrandFetched(null);
        return;
      }
      setBrandFetched({
        name: r.name,
        color: r.primaryColor,
        backgroundColor: r.backgroundColor ?? null,
        logoUrl: r.logoUrl ?? null,
        iconUrl: r.iconUrl ?? null,
        slug: r.slug,
        modules: r.modules ?? [],
      });
    };
    const req: Promise<BrandResp> = slug
      ? api<BrandResp>(
          `/superadmin-public/white-labels/branding?slug=${encodeURIComponent(slug)}`,
        )
      : // Login DIRECTO de un admin de marca por su dominio (ej.
        // app.selleala.com): no hay slug en la URL ni pila de impersonación →
        // resolvemos la marca por el host para pintar el panel con su identidad.
        api<BrandResp>(
          `/superadmin-public/white-labels/branding-by-host?host=${encodeURIComponent(
            typeof window !== 'undefined' ? window.location.host : '',
          )}`,
        );
    // `finally` y no solo `then`: si la petición falla, seguir en «cargando»
    // dejaría el menú recortado para siempre.
    req
      .then(apply)
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setBrandCargando(false);
      });
    return () => {
      cancelled = true;
    };
  }, [variant, pathname]);

  // Fase 3 (#6/#7): resuelve si el admin tiene panel de créditos por marca.
  // 403 (admin global Clubify) o marca ilimitada → oculto.
  useEffect(() => {
    if (variant !== 'admin') {
      setShowCredits(false);
      return;
    }
    let cancelled = false;
    api<{ unlimited?: boolean; pendingTenants?: number } | null>('/admin/credits')
      .then((r) => {
        if (cancelled) return;
        if (r && !r.unlimited) {
          setShowCredits(true);
          setPendingCreditsCount(r.pendingTenants ?? 0);
        } else {
          setShowCredits(false);
        }
      })
      .catch(() => {
        if (!cancelled) setShowCredits(false);
      });
    return () => {
      cancelled = true;
    };
    // whiteLabelId viene del JWT (estable por sesión) → 1 fetch, no por nav.
  }, [variant]);

  // Contador de «Pendientes por asignar vendedor». Solo la plataforma: a una
  // marca blanca (o a marketing) el endpoint le da 403 y el contador queda en 0.
  // Se vuelve a contar cuando una acción del panel o de la ficha avisa.
  useEffect(() => {
    if (variant !== 'admin') return;
    let cancelled = false;
    const contar = () =>
      api<{ total: number }>('/admin/pendientes-por-asignar/contador')
        .then((r) => {
          if (!cancelled) setPendientesPorAsignar(r?.total ?? 0);
        })
        .catch(() => {
          if (!cancelled) setPendientesPorAsignar(0);
        });
    contar();
    window.addEventListener(EVENTO_PENDIENTES_POR_ASIGNAR, contar);
    return () => {
      cancelled = true;
      window.removeEventListener(EVENTO_PENDIENTES_POR_ASIGNAR, contar);
    };
  }, [variant]);

  useEffect(() => {
    const u = getUser();
    if (!u) {
      router.push('/login');
      return;
    }
    // Detección de estado inconsistente: localStorage.clubify_user dice
    // que estás logueado pero la cookie clubify_token desapareció (cookie
    // expiró antes de localStorage, o user borró cookies). Antes la app
    // te dejaba entrar y TODAS las requests fallaban 401 sin pista clara.
    // Ahora forzamos un re-login limpio.
    // Si la cookie de acceso venció pero queda el refresh, se renueva aquí
    // en silencio: solo se manda al login si la sesión de verdad terminó.
    const hasTokenCookie =
      typeof document !== 'undefined' &&
      /(^|;\s*)clubify_token=/.test(document.cookie);
    const entrar = () => {
      const isAdminRole = u.role === 'SUPER_ADMIN' || u.role === 'MARKETING';
      if (variant === 'admin' && !isAdminRole) router.push('/app');
      if (variant === 'app' && isAdminRole) router.push('/admin');
      setUser(u);
    };
    if (hasTokenCookie) {
      entrar();
      return;
    }
    let vivo = true;
    void renovarSesion().then((ok) => {
      if (!vivo) return;
      if (ok) {
        entrar();
        return;
      }
      clearSession();
      router.push('/login?expired=1');
    });
    return () => {
      vivo = false;
    };
  }, [router, variant]);

  // Route guard MARKETING: bloquea rutas admin no permitidas (financiero,
  // gestión de admins, infra). Lista mantenida en paralelo con el sidebar:
  // si agregas un item con hideForMarketing aquí también va el prefijo.
  useEffect(() => {
    if (!user || variant !== 'admin') return;
    if (user.role !== 'MARKETING') return;
    const blocked = [
      '/admin/users',
      '/admin/referrals',
      '/admin/reports',
      '/admin/rankings',
      '/admin/commissions',
      '/admin/maintenance',
      '/admin/audit',
      '/admin/tenants/new',
      '/admin/map',
      // Cobranza manual: acciones de billing SUPER_ADMIN-only — a MARKETING
      // solo le mostraría 403s.
      '/admin/pagos-manuales',
      // Upgrades a anual: los endpoints son SUPER_ADMIN-only, igual que arriba.
      '/admin/upgrades',
      // Lo que pagan las marcas blancas: dinero de la plataforma.
      '/admin/marcas-blancas',
      // ALTO #8 (2026-06-12): payouts (gestión de pagos a afiliados) es
      // dato financiero sensible. Estaba oculto en el sidebar pero el
      // route guard no lo bloqueaba — MARKETING podía entrar por URL
      // directa. Ahora también está bloqueado.
      '/admin/payouts',
      // Reporte de comisiones: vive fuera de /admin, pero es el mismo dinero.
      '/reporte-comisiones',
    ];
    if (blocked.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
      router.replace('/admin');
    }
  }, [pathname, user, variant, router]);

  useEffect(() => {
    if (user?.role !== 'TENANT_CUSTOM') return;
    let vivo = true;
    api<{ permisos?: string[] }>('/auth/me')
      .then((r) => {
        if (vivo) setPermisos(Array.isArray(r?.permisos) ? r.permisos : []);
      })
      .catch(() => {
        if (vivo) setPermisos([]);
      });
    return () => {
      vivo = false;
    };
  }, [user?.role]);

  // Route guard del rol personalizado: fuera de sus secciones (también el
  // inicio /app, que es el resumen del negocio) se le lleva a la primera que
  // tiene. El backend cierra lo mismo por su lado (RolesGuard).
  useEffect(() => {
    if (!user || variant !== 'app' || user.role !== 'TENANT_CUSTOM' || !permisos) return;
    if (paginaPermitida(pathname, permisos)) return;
    const destino = primeraPaginaPermitida(permisos);
    if (destino && destino !== pathname) router.replace(destino);
  }, [pathname, user, variant, router, permisos]);

  // Route guard "Solo pedidos" (TENANT_ORDERS): este empleado solo puede estar
  // en /app/orders*. Cualquier otra ruta de /app (o el root) lo redirige a
  // Pedidos. El backend además bloquea por rol (default-deny) — esto es la capa
  // de UX para que no navegue por URL directa.
  useEffect(() => {
    if (!user || variant !== 'app') return;
    if (user.role !== 'TENANT_ORDERS') return;
    if (!pathname.startsWith('/app/orders')) {
      router.replace('/app/orders');
    }
  }, [pathname, user, variant, router]);

  // #5 Route guard: las páginas de config de PLATAFORMA (Branding,
  // Integraciones SMS) son solo de Clubify. Una marca blanca distinta no debe
  // poder entrar ni por URL directa → redirige a /admin. El slug de marca se
  // resuelve de la pila de impersonación o de la URL /admin/<slug>.
  useEffect(() => {
    if (!user || variant !== 'admin') return;
    const m = pathname.match(/^\/admin\/([^/]+)/);
    const urlSlug = m && !ADMIN_ROUTE_SEGMENTS.has(m[1]) ? m[1] : null;
    const slug = getImpersonationBackup()?.tenant?.slug || urlSlug;
    const isOtherBrand = !!slug && slug !== 'clubify';
    if (!isOtherBrand) return;
    const clubifyOnlyRoutes = [
      '/admin/branding',
      '/admin/integrations',
      '/admin/business-groups',
      // Esconder del menú no basta: sin esto, una marca blanca entraba
      // escribiendo la URL. Ventas es el equipo comercial de Clubify y la
      // auditoría de duplicados su ledger interno.
      '/admin/commissions/audit',
      // El libro de comisiones es de la plataforma: el servidor ya lo niega a
      // las marcas (SoloPlataformaGuard); esto evita la pantalla de error.
      '/admin/accounting',
      // Apagar la plataforma entera: el servidor ya lo niega a las marcas.
      '/admin/maintenance',
      '/admin/industries',
      '/admin/sales-leaderboard',
      '/admin/ventas',
    ];
    const here = urlSlug
      ? pathname.replace(`/admin/${urlSlug}`, '/admin')
      : pathname;
    if (clubifyOnlyRoutes.some((p) => here === p || here.startsWith(p + '/'))) {
      router.replace(urlSlug ? `/admin/${urlSlug}` : '/admin');
      return;
    }

    // EQUIPOS DE VENTAS — se gatea por MÓDULO, no por marca.
    //
    // EL FALLO (2026-09-12, Javier en el panel de Sellea: «le doy clic y me
    // regresa al dashboard»): cuando Equipos de Ventas dejó de ser exclusivo de
    // Clubify, el MENÚ pasó a mostrarse por módulo (`requiresBrandModule`) pero
    // esta lista se quedó con `/admin/sales-teams` dentro. Resultado: a Sellea
    // —que tiene el módulo encendido— el menú le ofrecía la pantalla y esta
    // guarda la devolvía al panel medio segundo después. El backend ya hacía lo
    // correcto; el rebote era solo de aquí.
    //
    // `undefined` = los módulos todavía no han llegado. NO se redirige en ese
    // caso: echaría a una marca que sí lo tiene, por llegar antes el efecto que
    // la respuesta. Es el mismo error de fondo que el parpadeo del menú.
    const modulosDeLaMarca: string[] | null | undefined =
      brandFetched?.modules ?? (brandCargando ? undefined : null);
    const esDeEquipos =
      here === '/admin/sales-teams' || here.startsWith('/admin/sales-teams/');
    if (
      esDeEquipos &&
      Array.isArray(modulosDeLaMarca) &&
      !modulosDeLaMarca.includes('SALES_TEAMS')
    ) {
      router.replace(urlSlug ? `/admin/${urlSlug}` : '/admin');
    }
  }, [pathname, user, variant, router, brandFetched, brandCargando]);

  // Cargar plan del tenant para mostrar badges Pro en sidebar y detectar
  // si todavía falta verificar la tarjeta en Hotmart (lockscreen).
  useEffect(() => {
    if (variant !== 'app') return;
    api<any>('/tenants/me')
      .then((t) => {
        setPlanName(t?.plan?.name ?? null);
        setTenantInfo({
          brandName: t?.brandName,
          hotmartSubscriberCode: t?.hotmartSubscriberCode ?? null,
          businessCategorySlug: t?.businessCategorySlug ?? null,
          mainSectionLabelOverride: t?.mainSectionLabelOverride ?? null,
          isLocked: t?.isLocked ?? false,
          trialEndsAt: t?.trialEndsAt ?? null,
          status: t?.status ?? null,
          tutorialsEnabled: t?.tutorialsEnabled ?? true,
          academiaNegociosUrl: t?.academiaNegociosUrl ?? null,
          academyEnabled: t?.academyEnabled ?? true,
          reservationsEnabled: t?.reservationsEnabled ?? false,
          serviceReservationsEnabled: t?.serviceReservationsEnabled ?? false,
          conveniosEnabled: t?.conveniosEnabled ?? false,
          clubEnabled: t?.clubEnabled ?? false,
          businessType: t?.businessType ?? 'FULL',
          whiteLabelCreditsUnlimited: t?.whiteLabelCreditsUnlimited ?? false,
          reviewsEnabled: t?.reviewsEnabled ?? true,
          whiteLabelSlug: t?.whiteLabelSlug ?? null,
          whiteLabelName: t?.whiteLabelName ?? null,
          communityEnabled: t?.communityEnabled ?? true,
          referralsEnabled: t?.referralsEnabled ?? true,
          walletAdvanced: t?.walletAdvanced ?? null,
          whiteLabelBranding: t?.whiteLabelBranding ?? null,
        });
        // PDF 1254 — idioma POR NEGOCIO: si el idioma activo del panel (cookie
        // NEXT_LOCALE) difiere del idioma del NEGOCIO, lo aplicamos y
        // refrescamos UNA sola vez. Así, al entrar a un negocio, el panel se ve
        // en su idioma, independiente de otros negocios. El guard evita loops.
        const tenantLocale: string | undefined = t?.locale;
        const activeLocale =
          document.cookie.match(/(?:^|;\s*)NEXT_LOCALE=([^;]+)/)?.[1] ?? '';
        if (
          tenantLocale &&
          tenantLocale !== activeLocale &&
          lastSyncedLocaleRef.current !== tenantLocale
        ) {
          lastSyncedLocaleRef.current = tenantLocale;
          fetch('/api/locale', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ locale: tenantLocale }),
          })
            .then(() => router.refresh())
            .catch(() => {});
        }
      })
      .catch(() => null);
  }, [variant, pathname]);

  // Cerrar drawer al navegar
  useEffect(() => {
    setNavOpen(false);
  }, [pathname]);

  // Bloquear scroll body cuando el drawer está abierto
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.style.overflow = navOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [navOpen]);

  // Favicon del panel del negocio por TENANT (no solo por host): si la marca
  // del tenant ≠ clubify y tiene favicon propio, lo aplicamos. Cubre el caso
  // de acceder al panel de un negocio de otra marca desde el dominio Clubify
  // (donde DynamicFavicon, host-based, mostraría el de Clubify). Escribimos
  // sobre el MISMO <link> id que DynamicFavicon → un solo icono, sin pelea.
  useEffect(() => {
    if (variant !== 'app' || typeof document === 'undefined') return;
    const wl = tenantInfo?.whiteLabelBranding;
    const slug = tenantInfo?.whiteLabelSlug;
    if (!wl || !slug || slug === 'clubify') return;
    const fav = wl.faviconUrl || wl.iconUrl || wl.logoUrl;
    if (!fav) return;
    const ID = '__clubify_dynamic_favicon';
    let link = document.getElementById(ID) as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement('link');
      link.id = ID;
      link.rel = 'icon';
      link.type = 'image/png';
      document.head.appendChild(link);
    }
    if (link.href !== fav) link.href = fav;
  }, [variant, tenantInfo?.whiteLabelSlug, tenantInfo?.whiteLabelBranding]);

  const isMarketing = user?.role === 'MARKETING';

  // Slug + módulos de la marca activa. DEBEN declararse ANTES de `groups`:
  // el IIFE de `groups` (más abajo) lee `brandModules` para gatear secciones,
  // y `const` no se hoistea → si se declaran después da TDZ ("Cannot access
  // before initialization") y la pantalla crashea con "Algo salió mal".
  const urlBrandMatch = pathname.match(/^\/admin\/([^/]+)/);
  const urlBrandSlug =
    urlBrandMatch && !ADMIN_ROUTE_SEGMENTS.has(urlBrandMatch[1])
      ? urlBrandMatch[1]
      : null;
  const brandSlug =
    variant === 'admin'
      ? impersonation?.tenant?.slug || urlBrandSlug || brandFetched?.slug || null
      : null;
  /**
   * Módulos de la marca activa, en TRES estados — y la distinción importa:
   *
   *   null       no hay marca que gatear (Clubify o panel global) → se enseña todo
   *   undefined  hay marca pero aún no sabemos sus módulos → se ESCONDE lo gateado
   *   string[]   la lista real
   *
   * Antes «aún no se sabe» y «no hay marca» eran el mismo `null`, así que
   * durante la carga se enseñaba todo y al llegar la respuesta desaparecía lo
   * que la marca no tiene. Eso es lo que se veía en el panel de Sellea con
   * «Equipos de ventas».
   */
  const brandModules: string[] | null | undefined =
    variant === 'admin' && brandSlug
      ? brandFetched?.modules ?? (brandCargando ? undefined : null)
      : null;
  /** Con la marca a medio resolver, lo que depende de un módulo no se pinta. */
  const modulosSinResolver = brandModules === undefined;

  const groups: NavGroup[] =
    variant === 'admin'
      ? (() => {
          const adminGroups: NavGroup[] = [
            {
              section: tNav('secMain'),
              items: [
                { href: '/admin', label: tNav('dashboard'), icon: 'grid' },
                { href: '/admin/tenants', label: tNav('businesses'), icon: 'store' },
                // Rankings de pases y pedidos + métricas generales. Mismo alcance que
                // el ranking que vivía en Negocios (SUPER_ADMIN y MARKETING, por marca).
                { href: '/admin/metricas', label: tNav('metrics'), icon: 'trend-up' },
                // Los InfoLinks de cada negocio con su logo y enlaces para copiar.
                // Por marca en el backend, como Métricas.
                { href: '/admin/biblioteca-infolinks', label: tNav('infoLinkLibrary'), icon: 'spark' },
                // Lo que las marcas blancas le pagan a la plataforma (rebranding,
                // créditos, servicios) y cuál ingresa más. Dinero de la
                // plataforma: solo dentro de Clubify, como Contabilidad.
                { href: '/admin/marcas-blancas', label: tNav('whiteLabelIncome'), icon: 'trend-up', hideForMarketing: true, clubifyOnly: true },
                // Exclusivo Sellea: lista SOLO los negocios "Solo InfoLink"
                // (Gratis y PRO), definidos por su plan. Freemium Sellea.
                { href: '/admin/infolinks', label: tNav('infoLink'), icon: 'spark', selleaOnly: true },
                // Por marca: el backend filtra los pagos de cada una según su
                // pasarela (Sellea los de Stripe de Sellea; Clubify los suyos).
                { href: '/admin/pending-payments', label: tNav('unactivatedPayments'), icon: 'bell', hideForMarketing: true },
                // Cobranza manual (Nequi/efectivo/transferencia): vencidos que
                // hay que perseguir o desconectar a mano. Vale para TODAS las
                // marcas (el backend aísla por marca) → sin clubifyOnly.
                { href: '/admin/pagos-manuales', label: tNav('externalPayments'), icon: 'cash', hideForMarketing: true },
                // Upgrades a anual: lo que esos cobros dejaron sin cerrar
                // (suscripción vieja viva en la pasarela, cobros del ciclo
                // anterior, comisiones a revisar). Vale para todas las marcas
                // —el backend aísla por marca—, igual que Pagos por fuera.
                { href: '/admin/upgrades', label: tNav('annualUpgrades'), icon: 'trend-up', hideForMarketing: true },
                { href: '/admin/business-groups', label: tNav('businessGroups'), icon: 'store', hideForMarketing: true, clubifyOnly: true },
                { href: '/admin/map', label: tNav('map'), icon: 'pin', hideForMarketing: true },
                // Trials es exclusivo de Clubify: las marcas blancas no tienen
                // periodo de prueba (se activan por créditos), así que se oculta
                // para cualquier marca ≠ clubify (mismo gating que Branding).
                { href: '/admin/trials', label: tNav('trials'), icon: 'gift', clubifyOnly: true },
              ],
            },
            {
              section: tNav('secProgram'),
              items: [
                { href: '/admin/referrals', label: tNav('referrals'), icon: 'gift', hideForMarketing: true },
                {
                  href: '/admin/commissions',
                  label: tNav('commissions'),
                  icon: 'trend-up',
                  hideForMarketing: true,
                  // Dentro de otra marca no se pinta: los pendientes son de la
                  // plataforma, no de la marca que se está mirando.
                  badge:
                    pendientesPorAsignar > 0 && !(brandSlug && brandSlug !== 'clubify')
                      ? String(pendientesPorAsignar)
                      : undefined,
                },
                // Auditoría de duplicados: herramienta interna del ledger de
                // comisiones de Clubify (cruces con Hotmart, códigos
                // sintéticos, pagos que no casan). Una marca blanca no tiene
                // ese historial ni nada que auditar ahí.
                { href: '/admin/commissions/audit', label: tNav('duplicatesAudit'), icon: 'trend-up', hideForMarketing: true, clubifyOnly: true },
                // El «Reporte de comisiones» se fusionó con Comisiones
                // (2026-10-28): sus pestañas «Resumen» y «Cierre e historial».
                // Pantalla de ventas en vivo para la TV de la oficina (pantalla completa).
                { href: '/sales-wall', label: tNav('salesWall'), icon: 'spark', hideForMarketing: true, clubifyOnly: true },
                { href: '/admin/payouts', label: tNav('affiliatePayouts'), icon: 'card', hideForMarketing: true },
                { href: '/admin/reports/ambassadors', label: tNav('ambassadorReport'), icon: 'trend-up', hideForMarketing: true },
                { href: '/admin/reports/vendors', label: tNav('sellerReport'), icon: 'trend-up', hideForMarketing: true },
                { href: '/admin/rankings', label: tNav('rankings'), icon: 'spark', hideForMarketing: true },
                { href: '/admin/support-materials', label: tNav('salesMaterial'), icon: 'spark' },
              ],
            },
            {
              // FINANZAS (Contabilidad): centro financiero de Clubify — ingreso
              // real por transacción (bruto/fee/impuesto/neto), egresos, nómina,
              // comisiones y utilidad. Solo Clubify (su propia contabilidad).
              section: tNav('secFinance'),
              items: [
                { href: '/admin/contabilidad', label: tNav('accounting'), icon: 'cash', hideForMarketing: true, clubifyOnly: true },
                // Abonos de 20 y su restante: vive bajo /admin/contabilidad
                // para heredar su ruta reservada y su candado de rol.
                { href: '/admin/contabilidad/abonos', label: tNav('deposits'), icon: 'cash', hideForMarketing: true, clubifyOnly: true },
              ],
            },
            {
              // VENTAS es de Clubify y solo de Clubify: son su equipo
              // comercial, su CRM y sus comunicaciones internas. Una marca
              // blanca no tiene nada que hacer aquí, y con los referidos ya
              // abiertos a las marcas la sección se volvía visible sin
              // sentido. La sección desaparece entera al quedarse sin items
              // (`filter(g => g.items.length > 0)` más abajo).
              section: tNav('secSales'),
              items: [
                { href: '/admin/industries', label: tNav('industries'), icon: 'grid', clubifyOnly: true },
                // Equipos de ventas: deja de ser exclusivo de Clubify. Ahora
                // lo enciende cada marca desde /superadmin/modulos, y el
                // backend lo comprueba de verdad (`team-access.ts`) — esconder
                // el menú no era protección.
                { href: '/admin/sales-teams', label: tNav('salesTeams'), icon: 'users', hideForMarketing: true, requiresBrandModule: 'SALES_TEAMS' },
                { href: '/admin/sales-leaderboard', label: tNav('crmLeaderboard'), icon: 'trend-up', hideForMarketing: true, clubifyOnly: true },
                { href: '/admin/ventas/difusion', label: tNav('internalBroadcast'), icon: 'spark', clubifyOnly: true },
              ],
            },
            {
              section: tNav('secSystem'),
              items: [
                // Fase 3 (#6/#7): sección Créditos solo para admins de marca
                // blanca no-ilimitada (showCredits). Badge = negocios
                // pendientes de activación.
                ...(showCredits
                  ? [
                      {
                        href: '/admin/creditos',
                        label: tNav('credits'),
                        icon: 'card' as const,
                        badge:
                          pendingCreditsCount > 0
                            ? String(pendingCreditsCount)
                            : undefined,
                        hideForMarketing: true,
                      },
                    ]
                  : []),
                { href: '/admin/users', label: tNav('admins'), icon: 'users', hideForMarketing: true },
                // Academia — videos-tutorial por módulo (por marca).
                { href: '/admin/academia', label: tNav('academy'), icon: 'spark', hideForMarketing: true },
                // Automatizaciones (mensajes SMS/WhatsApp editables + carpetas).
                // Solo si la marca tiene el módulo GROW_BUSINESS_SMS habilitado.
                { href: '/admin/automatizaciones', label: tNav('automations'), icon: 'bell', hideForMarketing: true, requiresBrandModule: 'GROW_BUSINESS_SMS' },
                // Historial de envíos (MessageLog): qué salió, a quién y qué
                // falló. Mismo gate que Automatizaciones — es su contracara.
                { href: '/admin/mensajes', label: tNav('sentMessages'), icon: 'history', hideForMarketing: true, requiresBrandModule: 'GROW_BUSINESS_SMS' },
                // «<Marca> Lab»: en una marca blanca el Lab es de su administrador
                // general (Javier, 2026-09-15), no de sus afiliados ni negocios.
                // /admin/lab le enseña el feed de SU marca —qué ve lo decide el
                // backend, `lab/lab-access.ts`—; la moderación sigue en Clubify.
                // Sin nombre de marca resuelto no se pinta: nunca «Clubify Lab».
                ...(brandSlug && brandSlug !== 'clubify' && (impersonation?.tenant?.brandName?.trim() || brandFetched?.name)
                  ? [{ href: '/admin/lab', label: `${impersonation?.tenant?.brandName?.trim() || brandFetched?.name} Lab`, icon: 'spark' as const, hideForMarketing: true }]
                  : []),
                // #5: Branding e Integraciones SMS son config de PLATAFORMA
                // (landing de Clubify, tabla Setting global). Una marca blanca
                // gestiona su identidad desde Master Admin → Marcas, no acá, así
                // que se ocultan para marcas que no sean Clubify.
                { href: '/admin/branding', label: tNav('branding'), icon: 'spark', clubifyOnly: true },
                { href: '/admin/integrations', label: tNav('smsIntegrations'), icon: 'spark', clubifyOnly: true },
                // #4: Categorías + IA Knowledge ocultos (no relevantes para
                // el usuario final). Mantenimiento y Auditoría se dijeron
                // «movidos a Master Admin», pero allá nunca hubo enlace: solo se
                // llegaba escribiendo la dirección, y en una emergencia nadie
                // encontraba el interruptor. Vuelven aquí, solo para Clubify.
                { href: '/admin/maintenance', label: tNav('maintenanceMode'), icon: 'gear', clubifyOnly: true, hideForMarketing: true },
                { href: '/admin/audit', label: tNav('auditLogNav'), icon: 'history', clubifyOnly: true, hideForMarketing: true },
              ],
            },
            {
              section: tNav('secCommunity'),
              items: [
                // Item 13 sprint: review queue + métricas de las propuestas.
                // Accesible a MARKETING (no requiere hideForMarketing).
                // Comunidad/Lab se gatea por el módulo COMMUNITY de la marca
                // (Fase 4): visible solo si la marca lo tiene habilitado.
                { href: '/admin/lab', label: tNav('labAdmin'), icon: 'spark' },
                { href: '/lab', label: tNav('viewPublicLab'), icon: 'spark' },
              ],
            },
          ];
          // #2/#4: gating de secciones por módulo de la marca. brandModules null
          // = marca sin resolver / global (host propio) → mostrar todo (sin
          // flicker). "Programa"/"Ventas" requieren REFERRALS; "Comunidad" (Lab)
          // requiere el módulo COMMUNITY (genérico: cada marca lo habilita por
          // config — solo Clubify lo tiene por defecto).
          const referralSections = new Set(['Programa', 'Ventas']);
          const moduleAllowed = (g: NavGroup) => {
            const gateada =
              g.section === 'Comunidad' || referralSections.has(g.section);
            // Aún sin resolver: esconder lo gateado en vez de enseñarlo y
            // quitarlo después. Lo no gateado se pinta igual.
            if (modulosSinResolver) return !gateada;
            if (!brandModules) return true;
            if (g.section === 'Comunidad')
              return brandModules.includes('COMMUNITY');
            if (referralSections.has(g.section))
              return brandModules.includes('REFERRALS');
            return true;
          };
          // #5: marca blanca distinta de Clubify → ocultar items clubifyOnly
          // (config de plataforma: Branding, Integraciones SMS).
          const isOtherBrand = !!brandSlug && brandSlug !== 'clubify';
          const visibleItem = (it: NavItem) =>
            (!isOtherBrand || !it.clubifyOnly) &&
            // Exclusivo de Sellea: la sección InfoLink solo aparece en su panel.
            (!it.selleaOnly || brandSlug === 'sellea') &&
            (!isMarketing || !it.hideForMarketing) &&
            // Gate por módulo de la marca (ej. Automatizaciones ↔ GROW_BUSINESS_SMS).
            // brandModules null (Clubify/global sin resolver) → se muestra.
            (!it.requiresBrandModule ||
              (modulosSinResolver
                ? false
                : !brandModules || brandModules.includes(it.requiresBrandModule)));
          return adminGroups
            .filter(moduleAllowed)
            .map((g) => ({ ...g, items: g.items.filter(visibleItem) }))
            .filter((g) => g.items.length > 0);
        })()
      : (() => {
          // Empleado "Solo pedidos" (TENANT_ORDERS): el menú muestra ÚNICAMENTE
          // Pedidos. El resto queda oculto acá y bloqueado por el route guard +
          // los @Roles del backend (default-deny).
          if (user?.role === 'TENANT_ORDERS') {
            return [
              {
                section: '',
                items: [
                  { href: '/app/orders', label: tNav('orders'), icon: 'shopping-bag' as IconName },
                ],
              },
            ] as NavGroup[];
          }
          // Negocio "Solo InfoLink": panel reducido, producto independiente.
          // Solo Dashboard, InfoLink, QR InfoLink, Estadísticas y Configuración
          // (Suscripción va dentro de Configuración, como último apartado).
          // El backend además bloquea el resto de módulos (guard).
          if (tenantInfo?.businessType === 'INFOLINK') {
            return [
              {
                section: '',
                items: [{ href: '/app', label: tNav('dashboard'), icon: 'grid' as IconName }],
              },
              {
                section: tNav('infoLink'),
                items: [
                  { href: '/app/info-links', label: tNav('infoLink'), icon: 'spark' as IconName },
                  { href: '/app/marketing/qr-infolink', label: tNav('qrInfoLink'), icon: 'qr' as IconName },
                  { href: '/app/estadisticas', label: tNav('stats'), icon: 'history' as IconName },
                ],
              },
              {
                section: tNav('secAccount'),
                items: [
                  { href: '/app/settings', label: tNav('settings'), icon: 'gear' as IconName },
                ],
              },
            ] as NavGroup[];
          }
          const catSlug = tenantInfo?.businessCategorySlug;
          const cat = getCategoryBySlug(catSlug);
          const has = (m: BusinessModule) => cat.modules.includes(m);
          // Label de sección principal — override custom del tenant pisa el
          // mapping de la categoría. Aplica a sidebar + título de sección +
          // QR Menú (que pasa a "QR Servicios" / "QR Tratamientos" / etc).
          const menuLabel = resolveMainSectionLabel(
            tenantInfo?.mainSectionLabelOverride,
            catSlug,
          );
          // "Menú digital" se queda solo si el label es "Menú"; sino usa el
          // label directo (ya no hay un "digital" que sumar para custom).
          const catalogSectionName =
            menuLabel === 'Menú' ? 'Menú digital' : menuLabel;

          const all: NavGroup[] = [
            // Dashboard standalone (sin header)
            {
              section: '',
              items: [{ href: '/app', label: tNav('dashboard'), icon: 'grid' }],
            },
            {
              section: tNav('secLoyalty'),
              items: [
                { href: '/app/cards', label: tNav('cards'), icon: 'card', module: 'cards' },
                { href: '/app/customers', label: tNav('customers'), icon: 'users', module: 'customers' },
                { href: '/scan', label: tNav('scanner'), icon: 'qr', module: 'scanner' },
                // Wallet V3 — Historial de sellos, si la marca lo permite.
                ...(tenantInfo?.walletAdvanced?.showHistory !== false
                  ? [{ href: '/app/historial-sellos', label: tNav('stampHistory'), icon: 'clock' as const }]
                  : []),
                // QR personal por empleado + ranking del mes (2026-12-24).
                { href: '/app/colaboradores', label: tNav('collaborators'), icon: 'users' },
                { href: '/app/notifications', label: tNav('push'), icon: 'bell', module: 'push' },
                { href: '/app/reviews', label: tNav('googleReview'), icon: 'spark' },
                // Alianzas: un estilo de tarjeta propio, no un tipo dentro del
                // asistente de tarjetas. Solo si el módulo está encendido para
                // este negocio.
                ...(tenantInfo?.conveniosEnabled
                  ? [
                      {
                        href: '/app/alianzas',
                        label: tNav('alliances'),
                        icon: 'users' as const,
                      },
                    ]
                  : []),
                // Tarjeta de Club: otro estilo de tarjeta propio, no un tipo
                // dentro del asistente. Como Alianzas, solo si el módulo está
                // encendido para este negocio.
                ...(tenantInfo?.clubEnabled
                  ? [
                      {
                        href: '/app/club',
                        label: tNav('clubCard'),
                        icon: 'card' as const,
                      },
                    ]
                  : []),
              ],
            },
            // Reservas: solo aparece si el SUPER_ADMIN activó el módulo
            // para el tenant via Tenant.reservationsEnabled.
            ...(tenantInfo?.reservationsEnabled
              ? [
                  {
                    section: tNav('secReservations'),
                    badge: tNav('badgeNew'),
                    items: [
                      { href: '/app/reservations', label: tNav('todaysAgenda'), icon: 'calendar' as const },
                      { href: '/app/reservations/plano', label: tNav('tableMap'), icon: 'menu' as const },
                      { href: '/app/reservations/eventos', label: tNav('events'), icon: 'spark' as const },
                      { href: '/app/reservations/online', label: tNav('onlineBooking'), icon: 'qr' as const },
                      { href: '/app/reservations/reportes', label: tNav('reports'), icon: 'spark' as const },
                    ],
                  },
                ]
              : []),
            // Reservas de SERVICIOS (citas) — PDF245 P7. Gateado por
            // Tenant.serviceReservationsEnabled.
            ...(tenantInfo?.serviceReservationsEnabled
              ? [
                  {
                    section: tNav('secServices'),
                    badge: tNav('badgeNew'),
                    items: [
                      { href: '/app/servicios', label: tNav('servicesAgenda'), icon: 'calendar' as const },
                    ],
                  },
                ]
              : []),
            {
              section: tNav('secMarketing'),
              items: [
                // QR de la sección principal — siempre visible. La categoría
                // del negocio solo cambia el label ("Menú" / "Servicios" /
                // "Tratamientos"), no la visibilidad del item.
                { href: '/app/marketing/qr-menu', label: `QR ${menuLabel}` , icon: 'menu' },
                { href: '/app/marketing/qr-counter', label: tNav('qrCounter'), icon: 'card' },
                { href: '/app/marketing/qr-discount', label: tNav('qrDiscount'), icon: 'gift' },
                { href: '/app/marketing/qr-reviews', label: tNav('qrReviews'), icon: 'spark' },
                { href: '/app/marketing/qr-infolink', label: tNav('qrInfoLink'), icon: 'spark' },
              ],
            },
            {
              section: catalogSectionName,
              items: [
                // Sección principal del catálogo — SIEMPRE visible. El label
                // y el QR adaptan al rubro pero el módulo no se oculta por
                // categoría (cualquier negocio puede usar el menú digital).
                { href: '/app/menu', label: menuLabel, icon: 'menu' },
                { href: '/app/menu-book', label: tNav('bookMenu'), icon: 'book' },
                // InfoLink vive aquí, no como botón dentro del Menú (Javier,
                // 2026-09-18). Es una mini-página propia del negocio, no una
                // parte del catálogo, y metida entre los botones del menú no
                // la encontraba nadie. Va SIN `module` a propósito: el botón
                // que sustituye tampoco estaba gateado, así que moverlo no
                // cambia quién lo ve. (El cartel es «QR InfoLink», en
                // Marketing; esto es el editor de la mini-página.)
                { href: '/app/info-links', label: tNav('infoLink'), icon: 'spark' },
                { href: '/app/translations', label: tNav('translations'), icon: 'spark' },
                { href: '/app/orders', label: tNav('orders'), icon: 'shopping-bag', module: 'orders' },
                { href: '/app/analytics', label: tNav('analytics'), icon: 'history', module: 'analytics' },
              ],
            },
            {
              section: tNav('secAccount'),
              items: [
                { href: '/app/staff', label: tNav('staff'), icon: 'users', module: 'staff' },
                // Suscripción ya no va aquí: es el último apartado de
                // Configuración (/app/billing sigue existiendo). Quien está en
                // prueba llega por el banner «Activar ahora →» y quien está
                // suspendido cae allí solo (lib/api.ts), sin pasar por la barra.
                { href: '/app/settings', label: tNav('settings'), icon: 'gear' },
                // "Referidos" se gatea por el módulo REFERRALS de la MARCA del
                // negocio. Si la marca lo tiene apagado (ej. Sellea) no aparece.
                ...(tenantInfo?.referralsEnabled !== false
                  ? [{ href: '/app/referrals', label: tNav('referrals'), icon: 'gift' as const }]
                  : []),
              ],
            },
            // La sección «Comunidad» (Lab + Academy) se quitó del panel del negocio
            // el 2026-11-07, a pedido de Javier. Las rutas /lab y la academia de
            // cada marca siguen existiendo; solo dejan de ofrecerse en este menú.
          ];

          // Mientras tenantInfo no llegó (primer paint), mostramos todos los
          // items para no flickear. Una vez carga, se filtran.
          // Personalizado: solo sus secciones, sin el inicio. Mientras no
          // llegan sus permisos no se enseña nada (no parpadear el menú
          // entero para luego recortarlo).
          if (user?.role === 'TENANT_CUSTOM') {
            const suyos = permisos ?? [];
            return all
              .map((g) => ({
                ...g,
                items: g.items.filter(
                  (it) =>
                    paginaPermitida(it.href, suyos) &&
                    (!tenantInfo || !it.module || has(it.module)),
                ),
              }))
              .filter((g) => g.items.length > 0);
          }

          if (!tenantInfo) return all;

          // #3 módulo Reseñas: si la marca lo apaga, ocultar los items de
          // reseñas (panel + QR). reviewsEnabled default true.
          const reviewsHidden = tenantInfo.reviewsEnabled === false;
          const reviewHrefs = new Set([
            '/app/reviews',
            '/app/marketing/qr-reviews',
          ]);

          return all
            .map((g) => ({
              ...g,
              items: g.items.filter(
                (it) =>
                  (!it.module || has(it.module)) &&
                  !(reviewsHidden && reviewHrefs.has(it.href)),
              ),
            }))
            .filter((g) => g.items.length > 0);
        })();

  if (!user) return null;

  // Lockscreen: tenant aún no completó el pago. Hay 3 caminos posibles:
  //   1. Trial nuevo (/prueba) activo → trialEndsAt > now → NO lockscreen,
  //      el dueño accede al panel + TrialBanner muestra countdown.
  //   2. Trial nuevo expirado → trialEndsAt < now + sin hotmart code →
  //      TrialExpiredLockscreen ("Tu prueba terminó · Activar").
  //   3. Signup legacy Hotmart (sin trialEndsAt set) → flujo viejo:
  //      CardVerificationLockscreen ("Falta confirmar tu pago").
  // Solo aplica a TENANT_OWNER (staff entra con tenant ya activo) y solo
  // cuando tenantInfo ya cargó (no parpadear lockscreen pre-fetch).
  if (
    variant === 'app' &&
    user.role === 'TENANT_OWNER' &&
    tenantInfo &&
    // El flujo de pago Hotmart (estos lockscreens dicen "pago en Hotmart") es
    // SOLO de Clubify. Una marca blanca cobra por su propia pasarela; mostrarle
    // este lockscreen delataría la plataforma. Clubify = slug null o 'clubify'.
    (!tenantInfo.whiteLabelSlug || tenantInfo.whiteLabelSlug === 'clubify') &&
    !tenantInfo.hotmartSubscriberCode &&
    !tenantInfo.whiteLabelCreditsUnlimited &&
    planName === 'Elite'
  ) {
    const trialEnd = tenantInfo.trialEndsAt
      ? new Date(tenantInfo.trialEndsAt)
      : null;
    const trialActive = trialEnd && trialEnd.getTime() > Date.now();
    const trialExpired = trialEnd && trialEnd.getTime() <= Date.now();
    if (trialExpired) {
      return (
        <TrialExpiredLockscreen
          brandName={tenantInfo.brandName}
          trialEndsAt={tenantInfo.trialEndsAt ?? null}
          brandGateway={tenantInfo.brandGateway ?? null}
        />
      );
    }
    if (!trialActive) {
      // Sin trial set Y sin hotmart → signup legacy (lockscreen Hotmart).
      return (
        <CardVerificationLockscreen
          brandName={tenantInfo.brandName}
          planName={planName}
          brandGateway={tenantInfo.brandGateway ?? null}
        />
      );
    }
    // Trial activo: dejamos pasar al panel. El TrialBanner abajo muestra
    // el countdown de días restantes.
  }

  // Marca blanca activa: branding desde la pila de impersonación (PLATFORM_OWNER
  // que "entró" a una marca) o, en su defecto, resuelto por slug de la URL
  // (login directo a /admin/<slug>). El panel /admin se pinta con esa
  // identidad, NO con la de Clubify.
  // `icon` = logo DASHBOARD cuadrado (preferido para el sidebar); `logo` = logo
  // HEADER ancho (fallback). El render elige según cuál exista para no
  // deformar un lockup ancho dentro de un cuadrado.
  // Marca del panel del NEGOCIO (/app): hereda el branding de la marca blanca
  // del tenant (no Clubify). Solo para marcas ≠ clubify con branding cargado.
  const appWlBrand =
    variant === 'app' &&
    tenantInfo?.whiteLabelSlug &&
    tenantInfo.whiteLabelSlug !== 'clubify' &&
    tenantInfo.whiteLabelBranding
      ? {
          name: tenantInfo.whiteLabelName || tenantInfo.brandName || 'Marca',
          color: tenantInfo.whiteLabelBranding.primaryColor || null,
          icon: tenantInfo.whiteLabelBranding.iconUrl || null,
          logo: tenantInfo.whiteLabelBranding.logoUrl || null,
        }
      : null;

  // Marca del panel /app derivada del SEED de impersonation (leído pre-paint).
  // Se usa mientras /tenants/me aún no responde → evita el flash. Solo marcas
  // ≠ clubify con branding propio (Clubify = verde, es el default correcto).
  const appSeedBrand =
    variant === 'app' &&
    appSeed?.whiteLabelSlug &&
    appSeed.whiteLabelSlug !== 'clubify' &&
    (appSeed.color || appSeed.icon || appSeed.logo)
      ? {
          name: appSeed.name || appSeed.brandName || 'Marca',
          color: appSeed.color || null,
          icon: appSeed.icon || null,
          logo: appSeed.logo || null,
        }
      : null;

  // Marca efectiva del panel /app: lo confirmado por /tenants/me tiene
  // prioridad; si aún no cargó, el seed de impersonation (primer paint).
  const appBrand = appWlBrand ?? appSeedBrand;

  const activeBrand =
    variant === 'app'
      ? appBrand
      : variant !== 'admin'
        ? null
        : impersonation?.tenant?.brandName?.trim()
          ? {
              name: impersonation.tenant.brandName.trim(),
              color: impersonation.tenant.primaryColor || brandFetched?.color || null,
              icon: brandFetched?.iconUrl ?? null,
              logo: brandFetched?.logoUrl ?? null,
            }
          : brandFetched
            ? {
                name: brandFetched.name,
                color: brandFetched.color,
                icon: brandFetched.iconUrl,
                logo: brandFetched.logoUrl,
              }
            : null;

  // (brandSlug + brandModules se declaran arriba, antes de `groups`, para
  // evitar el TDZ — ver comentario allí.)

  // Color de tema del panel: solo para marcas distintas de Clubify con color
  // propio. Inyecta el override que vuelve coral (o lo que sea) todo el verde.
  const panelThemeColor =
    (variant === 'admin' && brandSlug && brandSlug !== 'clubify' && activeBrand?.color
      ? activeBrand.color
      : // Panel del negocio (/app) de una marca blanca → su color propio
        // (confirmado o del seed de impersonation → primer paint sin flash).
        variant === 'app' && appBrand?.color
        ? appBrand.color
        : null) ||
    // Fallback al color resuelto en server (host) → primer paint sin flash.
    serverBrandColor ||
    null;

  // Fondo propio del sidebar (backgroundColor de la marca). Si está definido, el
  // sidebar usa ESE tono (ej. #1A1033) en vez del derivado del acento; si no,
  // queda null → panelBrandCss deriva del acento (comportamiento histórico).
  // Fuente: /admin → brandFetched (branding por slug/host); /app →
  // whiteLabelBranding (/tenants/me); anti-flash SSR → serverBrandBackground.
  const panelSidebarColor =
    (variant === 'admin'
      ? brandFetched?.backgroundColor
      : variant === 'app'
        ? tenantInfo?.whiteLabelBranding?.backgroundColor
        : null) ||
    serverBrandBackground ||
    null;

  // Prefija un href de /admin con el slug de marca activo (/admin/tenants →
  // /admin/<slug>/tenants). El middleware reescribe de vuelta a /admin.
  const brandHref = (href: string) => {
    if (!brandSlug) return href;
    if (href === '/admin') return `/admin/${brandSlug}`;
    if (href.startsWith('/admin/'))
      return `/admin/${brandSlug}${href.slice('/admin'.length)}`;
    return href;
  };

  // Pathname normalizado (sin el prefijo de marca) para detectar el item de
  // nav activo contra los hrefs originales.
  const navPathname =
    brandSlug && pathname.startsWith(`/admin/${brandSlug}`)
      ? '/admin' + pathname.slice(`/admin/${brandSlug}`.length)
      : pathname;

  const brandTitle =
    variant === 'admin'
      ? // Prioridad: marca confirmada por el cliente → marca resuelta en SSR
        //   (host/slug, sin flash) → Clubify.
        activeBrand?.name || serverBrandName || 'Admin Clubify'
      : // Panel /app: nombre del NEGOCIO confirmado → seed de impersonation →
        //   marca por host (SSR) → placeholder.
        tenantInfo?.brandName?.trim() ||
        appSeed?.brandName?.trim() ||
        serverBrandName ||
        'Mi Negocio';

  // Parte B (skeleton neutro): en /app, si el nombre del negocio aún NO se
  // conoce (sin /tenants/me, sin seed, sin marca por host) mostramos un
  // placeholder neutro en vez del texto "Mi Negocio" — que nunca es el nombre
  // real de ningún negocio. Así no se ve una identidad equivocada.
  const appNameLoading =
    variant === 'app' &&
    !tenantInfo?.brandName?.trim() &&
    !appSeed?.brandName?.trim() &&
    !serverBrandName;

  const renderBrandMark = (size: number) => {
    // 1) Logo DASHBOARD cuadrado → caja size×size (encaja perfecto, sin deformar).
    if (activeBrand?.icon) {
      return (
        <img
          src={activeBrand.icon}
          alt={activeBrand.name}
          className="bg-white rounded-input object-contain flex-none"
          style={{ width: size, height: size }}
        />
      );
    }
    // 2) Solo hay logo HEADER (ancho) → render por ALTURA con ancho automático
    //    (NO lo metemos en un cuadrado: un lockup 3:1 se vería diminuto). Se
    //    limita el ancho para no romper el layout del sidebar.
    if (activeBrand?.logo) {
      return (
        <img
          src={activeBrand.logo}
          alt={activeBrand.name}
          className="bg-white rounded-input object-contain flex-none"
          style={{ height: size, width: 'auto', maxWidth: size * 3.4 }}
        />
      );
    }
    // 3) Marca activa sin logo → avatar con su inicial y color (nunca el logo
    //    de Clubify dentro del panel de otra marca).
    if (activeBrand) {
      return (
        <div
          className="rounded-input flex items-center justify-center flex-none font-bold text-white"
          style={{
            width: size,
            height: size,
            background: activeBrand.color || '#16a34a',
            fontSize: Math.round(size * 0.45),
          }}
        >
          {activeBrand.name.charAt(0).toUpperCase()}
        </div>
      );
    }
    // 4) Marca aún no confirmada por el cliente pero resuelta en el SERVIDOR
    //    (host/slug). Usa su logo en el primer paint → sin flash del logo
    //    Clubify. El client-side solo confirma después.
    if (serverBrandLogo) {
      return (
        <img
          src={serverBrandLogo}
          alt={serverBrandName || 'Logo'}
          className="bg-white rounded-input object-contain flex-none"
          style={{ height: size, width: 'auto', maxWidth: size * 3.4 }}
        />
      );
    }
    return branding.appLogoUrl ? (
      <img
        src={branding.appLogoUrl}
        alt="Logo"
        width={size}
        height={size}
        className="bg-white rounded-input object-contain flex-none"
        style={{ width: size, height: size }}
      />
    ) : (
      <Logo variant="mark" size={size} className="bg-white" />
    );
  };

  const sidebar = (
    <aside className="bg-sidebar-bg text-sidebar-ink p-4 flex flex-col gap-1.5 h-full w-[260px] lg:w-[240px] flex-none">
      <div className="flex items-center gap-3 px-1.5 pt-2 pb-4">
        {/* Con el interruptor de producto el encabezado va con las medidas del
            diseño de Jhon (opción 1); sin él, como siempre. */}
        {conInterruptor ? (
          <span className="flex-none overflow-hidden bg-white" style={{ width: 44, height: 44, borderRadius: 11 }}>
            {renderBrandMark(44)}
          </span>
        ) : (
          renderBrandMark(42)
        )}
        <div className="flex-1 min-w-0">
          <div
            className={`leading-tight truncate ${conInterruptor ? 'text-[15px] font-extrabold' : 'font-bold text-white text-[15px]'}`}
            style={conInterruptor ? { color: '#F1F5F3' } : undefined}
          >
            {appNameLoading ? (
              <span className="inline-block h-3.5 w-28 max-w-full rounded bg-white/20 animate-pulse align-middle" />
            ) : (
              brandTitle
            )}
          </div>
          <div
            className={conInterruptor ? 'text-[12.5px]' : 'text-[11px] text-sidebar-mute'}
            style={conInterruptor ? { color: '#8EA197' } : undefined}
          >
            {tNav('controlPanel')}
          </div>
        </div>
        <button
          onClick={() => setNavOpen(false)}
          className="lg:hidden w-8 h-8 rounded-lg flex items-center justify-center text-sidebar-mute hover:bg-sidebar-hover hover:text-white transition"
          title="Cerrar"
        >
          ✕
        </button>
      </div>

      {/* Clubify Fidelización ↔ Facturación. Solo se pinta si el backend dice
          que este negocio la ve (piloto: Nudo Session); para el resto, nada. */}
      {conInterruptor && (
        <div className="px-1.5 pb-3">
          <SelectorDeProducto />
        </div>
      )}

      {/* Switcher de subcuentas — solo super admin */}
      {variant === 'admin' && (
        <div className="px-1.5 pb-3">
          <TenantSwitcher />
        </div>
      )}

      {/* En Facturación, bajo el interruptor va el menú del POS (que el POS
          esconde de su lado cuando esta barra está a la vista). */}
      {conInterruptor && pathname?.startsWith('/app/facturacion') ? (
        <MenuFacturacion />
      ) : (
      <div className="flex-1 overflow-y-auto sidebar-scroll -mx-1 px-1 pr-2 overscroll-contain">
        {(() => {
          // Mantenemos una lista actualizada de nombres de sección para
          // que toggleSection sepa cuáles colapsar al primer click.
          return null;
        })()}
        {(() => {
          // Calcula el href más específico que matchea el pathname.
          // Si dos items (parent y child) ambos matchean, solo el child
          // queda activo. Evita el bug "Agenda" + "Eventos" iluminadas
          // al estar en /app/reservations/eventos.
          // Inline en lugar de useMemo porque groups se recalcula cada
          // render y la lista es chica (~30 items).
          const allHrefs = groups.flatMap((g) => g.items.map((n) => n.href));
          bestActiveHrefRef.current = findBestActiveHref(allHrefs, navPathname);
          return null;
        })()}
        {groups.map((g, gi) => {
          const bestActiveHref = bestActiveHrefRef.current;
          // Si el path activo está dentro de esta sección, fuerza expand para
          // que el usuario vea dónde está parado.
          const hasActive = g.items.some((n) => n.href === bestActiveHref);
          // Cerrada salvo que el usuario la haya abierto. La sección donde
          // esta parado se expande igual, para que vea donde esta.
          const collapsed = !hasActive && !openSections.has(g.section);
          // Sección sin nombre = items principales sin header colapsable.
          const noHeader = !g.section;

          return (
            <div key={g.section || `_${gi}`}>
              {!noHeader && (
                <button
                  type="button"
                  onClick={() => toggleSection(g.section)}
                  className="w-full text-left text-[10px] tracking-[0.18em] uppercase text-sidebar-section font-semibold opacity-85 pt-3.5 px-3 pb-1.5 flex items-center justify-between hover:opacity-100 transition"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {g.section}
                    {g.badge && (
                      <span
                        className="text-[8px] font-extrabold px-1.5 py-0.5 rounded tracking-wider"
                        style={{ background: '#22C55E', color: 'white' }}
                      >
                        {g.badge}
                      </span>
                    )}
                  </span>
                  <span className="text-[9px] opacity-60">
                    {collapsed ? '▸' : '▾'}
                  </span>
                </button>
              )}
              {(noHeader || !collapsed) &&
                g.items.map((n) => {
                  // Active solo si este es el href más específico que
                  // matchea el pathname (no si es solo prefijo).
                  const active = !n.external && n.href === bestActiveHref;
                  const className = `flex items-center gap-2.5 px-3 py-2.5 rounded-[10px] text-[13.5px] transition cursor-pointer ${
                    active
                      ? 'bg-sidebar-active text-white shadow-active'
                      : 'text-gray-300 hover:bg-sidebar-hover hover:text-white'
                  }`;
                  // Links externos (Tutoriales/Academia) abren en nueva pestaña.
                  if (n.external) {
                    return (
                      <a
                        key={n.href}
                        href={brandHref(n.href)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={className}
                      >
                        <Icon
                          name={n.icon}
                          size={18}
                          className="opacity-90 flex-none"
                        />
                        <span>{n.label}</span>
                      </a>
                    );
                  }
                  return (
                    <Link
                      key={n.href}
                      href={brandHref(n.href)}
                      className={className}
                    >
                      <Icon
                        name={n.icon}
                        size={18}
                        className="opacity-90 flex-none"
                      />
                      <span className="flex-1">{n.label}</span>
                      {n.badge && (
                        <span className="flex-none text-[10px] font-bold leading-none px-1.5 py-1 rounded-full bg-amber-400 text-amber-950">
                          {n.badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
            </div>
          );
        })}
      </div>
      )}

      <div className="flex items-center gap-1.5 px-2 pt-4 pb-1 border-t border-[#172534]">
        <div className={`avatar ${avatarColor(user.email || 'X')}`}>
          {initials(user.fullName || user.email || 'U')}
        </div>
        <div className="text-[13px] text-white font-semibold leading-tight flex-1 min-w-0">
          <div className="truncate">{user.fullName || 'Usuario'}</div>
          <small className="block text-sidebar-mute font-normal text-[11px] mt-0.5 truncate">
            {user.email}
          </small>
        </div>
        {variant === 'app' && <NotificationBell />}
        <button
          onClick={() => {
            clearSession();
            router.push('/login');
          }}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-sidebar-mute hover:bg-sidebar-hover hover:text-white transition flex-none"
          title={tNav('logOut')}
        >
          <Icon name="out" size={16} />
        </button>
      </div>
    </aside>
  );

  return (
    <div className={`min-h-screen bg-bg ${panelThemeColor ? 'brand-panel' : ''}`}>
      {panelThemeColor && (
        <style dangerouslySetInnerHTML={{ __html: panelBrandCss(panelThemeColor, panelSidebarColor) }} />
      )}
      {/* Sidebar fijo en lg+, drawer overlay en mobile */}
      {barraOculta ? (
        // Barra guardada: queda solo una pestaña con la flecha para desplegarla,
        // por encima del POS (que va en z-[100]). Abajo, donde el riel del POS
        // no tiene botones que tapar.
        <button
          type="button"
          onClick={() => guardarBarra(false)}
          className="hidden lg:flex fixed left-0 bottom-6 z-[110] w-6 h-12 items-center justify-center rounded-r-xl bg-sidebar-bg text-sidebar-mute hover:text-white shadow-lg transition"
          title="Desplegar el menú"
          aria-label="Desplegar el menú"
        >
          <FlechaBarra hacia="derecha" />
        </button>
      ) : (
        <>
          <div className="hidden lg:flex fixed inset-y-0 left-0">{sidebar}</div>
          {/* Pestaña pegada al borde de la barra, en el mismo sitio que la de
              desplegar. En el encabezado cortaba el nombre del negocio. */}
          {enFacturacion && (
            <button
              type="button"
              onClick={() => guardarBarra(true)}
              className="hidden lg:flex fixed left-[240px] bottom-6 z-[110] w-6 h-12 items-center justify-center rounded-r-xl bg-sidebar-bg text-sidebar-mute hover:text-white shadow-lg transition"
              title="Guardar el menú"
              aria-label="Guardar el menú"
            >
              <FlechaBarra hacia="izquierda" />
            </button>
          )}
        </>
      )}

      {/* Drawer mobile */}
      {navOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={() => setNavOpen(false)}
          />
          <div className="cajon-lateral relative shadow-2xl">{sidebar}</div>
        </div>
      )}

      {/* Topbar mobile (con botón hamburger) */}
      <header className="barra-superior lg:hidden sticky top-0 z-30 bg-sidebar-bg text-white px-4 py-3 flex items-center gap-3 border-b border-[#172534]">
        <button
          onClick={() => setNavOpen(true)}
          className="w-9 h-9 rounded-lg flex items-center justify-center hover:bg-sidebar-hover transition"
          title={tNav('menu')}
        >
          <Icon name="menu" size={20} />
        </button>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          {renderBrandMark(28)}
          <div className="font-semibold text-sm truncate">
            {appNameLoading ? (
              <span className="inline-block h-3 w-24 max-w-full rounded bg-white/25 animate-pulse align-middle" />
            ) : (
              brandTitle
            )}
          </div>
        </div>
        {variant === 'app' && <NotificationBell />}
      </header>

      {/* Contenido */}
      <div className="lg:ml-[240px] min-w-0">
        {/* Banner cuando un admin (SUPER_ADMIN) impersona un tenant — variant=app */}
        {variant === 'app' && impersonation && impersonation.user?.role !== 'PLATFORM_OWNER' && (
          <div className="bg-amber-500 text-amber-950 px-4 py-2 text-[13px] flex items-center gap-2 flex-wrap">
            <span className="font-semibold">🛡 Modo admin</span>
            <span className="opacity-80">
              Estás dentro de <b>{impersonation.tenant?.brandName ?? 'este negocio'}</b> como{' '}
              {impersonation.user?.email ?? 'super admin'}.
            </span>
            <button
              onClick={() => {
                stopImpersonation();
                router.push('/admin');
              }}
              className="ml-auto bg-amber-950 text-amber-100 px-3 py-1 rounded-md text-xs font-semibold hover:bg-amber-900 transition"
              title={tNav('backToAdmin')}
            >
              ← Volver al admin
            </button>
          </div>
        )}
        {/* Banner cuando un PLATFORM_OWNER impersona una marca — visible en admin y app */}
        {impersonation && impersonation.user?.role === 'PLATFORM_OWNER' && (
          <div className="bg-emerald-700 text-emerald-50 px-4 py-2 text-[13px] flex items-center gap-2 flex-wrap">
            <span className="font-semibold">🏛 Modo plataforma · Fidelity</span>
            <span className="opacity-90">
              Estás dentro de <b>{impersonation.tenant?.brandName ?? 'esta marca'}</b> como super admin.
            </span>
            <button
              onClick={() => {
                stopImpersonation();
                router.push('/superadmin');
              }}
              className="ml-auto bg-emerald-900 text-emerald-100 px-3 py-1 rounded-md text-xs font-semibold hover:bg-emerald-950 transition"
              title={tNav('backToBrandPanel', { brand: 'Fidelity' })}
            >
              ← Volver a Fidelity
            </button>
          </div>
        )}
        {variant === 'app' && tenantInfo?.isLocked && (
          <div className="bg-violet-600 text-white px-4 py-2 text-[13px] flex items-center gap-2 flex-wrap">
            <span className="font-semibold">🔒 Cuenta demo · solo lectura</span>
            <span className="opacity-90">
              Esta cuenta está bloqueada para demostración. Puedes navegar todo el panel
              pero no se puede modificar ni eliminar contenido.
            </span>
          </div>
        )}
        {variant === 'app' && <TrialBanner />}
        {/* Franja superior: título de la sección + «Ver tutorial» a la
            izquierda (los pone la página con <PanelHeader>) y el buscador a
            la derecha. En celular solo aparece si la página trae cabecera;
            si no, sería un hueco vacío encima del contenido. */}
        <div
          className={`${headerCount > 0 ? 'flex' : 'hidden lg:flex'} items-center gap-x-3 gap-y-2 px-4 sm:px-6 lg:px-7 pt-4 sm:pt-5 lg:pt-4 min-w-0`}
        >
          <div
            ref={setHeaderSlot}
            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2"
          />
          <div ref={setTutorialSlot} className="flex shrink-0 items-center empty:hidden" />
          <CommandHint />
        </div>
        <main className="bg-bg p-4 sm:p-6 lg:p-7 lg:pt-4">
          <PanelHeaderSlotContext.Provider value={headerCtx}>
            {user.role === 'TENANT_CUSTOM' && variant === 'app' && permisos && permisos.length === 0 ? (
              <div className="card card-pad text-center py-10 max-w-md mx-auto mt-6">
                <div className="font-semibold">Todavía no tienes secciones asignadas</div>
                <p className="text-sm text-mute mt-1">
                  Pídele al administrador del negocio que te dé acceso desde Equipo.
                </p>
              </div>
            ) : user.role === 'TENANT_CUSTOM' && variant === 'app' && (!permisos || !paginaPermitida(pathname, permisos)) ? null : (
              children
            )}
          </PanelHeaderSlotContext.Provider>
        </main>
      </div>

      <CommandPalette variant={variant} />
      {variant === 'app' && (
        <>
          {/* Asistente IA: solo en negocios de Clubify. Su prompt/knowledge
              habla de Clubify, así que NO se muestra en negocios de otras
              marcas blancas (Sellea, etc.). */}
          {(!tenantInfo?.whiteLabelSlug || tenantInfo.whiteLabelSlug === 'clubify') && (
            <SupportWidget brandName={tenantInfo?.whiteLabelName ?? undefined} />
          )}
          <QuickCreateFAB />
        </>
      )}
      {/* Difusión interna: popup global de comunicación. El componente
          consulta el endpoint por su cuenta y solo se muestra si hay
          una pieza pendiente para este user. */}
      <LoginPopupBroadcast />
    </div>
  );
}

/** Flecha doble («/») para guardar y desplegar la barra lateral en Facturación. */
function FlechaBarra({ hacia }: { hacia: 'izquierda' | 'derecha' }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={hacia === 'derecha' ? { transform: 'scaleX(-1)' } : undefined}
    >
      <path d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />
    </svg>
  );
}
