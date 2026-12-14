'use client';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { PanelHeader } from '@/components/PanelHeader';
import { EtiquetasVistaPrevia, type EstiloDeMenu } from '@/components/menu/EtiquetasVistaPrevia';
import { resolveMainSectionLabel } from '@/lib/business-categories';
import { Icon } from '@/components/Icon';
import { ImageUploader } from '@/components/ImageUploader';
import { SortableList, DragHandle } from '@/components/Sortable';
import { toast } from '@/components/Toast';
import { ConfirmDeleteModal } from '@/components/ConfirmDeleteModal';
import { ResizableHeader } from '@/components/ResizableHeader';
import { useColumnResize } from '@/lib/useColumnResize';
import { SectionCoverEditor } from '@/components/menu/SectionCoverEditor';
import { SectionCoverPreview } from '@/components/menu/SectionCoverPreview';
import type { SectionCoverConfig } from '@/lib/menu/section-cover-config';
import { uploadCoverImage } from '@/lib/menu/upload-cover-image';
import { formatPrice, parsePriceInput } from '@/lib/money';
import {
  leerAjustesAgendado,
  validarAjustesAgendado,
} from '@/lib/pedidos-agendados.mjs';

/** `Storefront.theme.pedidosAgendados`. Ver `lib/pedidos-agendados.mjs`. */
type AjustesAgendado = {
  activo: boolean;
  anticipacionHoras: number;
  diasMaximos: number;
};

type Category = {
  id: string;
  name: string;
  _count?: { products: number };
  imageUrl?: string | null;
  tagline?: string | null;
  coverConfig?: SectionCoverConfig | null;
  popupConfig?: PopupConfig | null;
  parentId?: string | null;
  children?: Category[];
  /** false = oculta en el menú público (con sus subsecciones y productos). */
  isActive?: boolean;
};

export type PopupConfig = {
  enabled: boolean;
  imageUrl?: string | null;
  title?: string | null;
  description?: string | null;
  buttonText?: string | null;
  buttonUrl?: string | null;
  buttonColor?: string | null;
  /** auto = se abre solo al entrar a la sección. click = el banner es
   *  tappable y muestra una pulse animation. */
  trigger?: 'auto' | 'click';
  /** Si true, sessionStorage flag evita reabrirlo en la misma visita. */
  oncePerSession?: boolean;
  /** Segundos a esperar tras activarse antes de mostrar (auto trigger). */
  delaySeconds?: number;
  /** Si true (auto trigger), fire en cuanto cualquier parte entra al
   *  viewport — no espera a que esté centrada. */
  triggerImmediate?: boolean;
};
type Variant = { id?: string; name: string; priceDelta: number; isDefault?: boolean; groupName?: string };
type Extra = { id?: string; name: string; price: number };
type Adicional = { id: string; name: string; price: number; isActive: boolean };
type Product = {
  id: string;
  name: string;
  description: string;
  basePrice: number;
  priceMode?: 'FIXED' | 'RANGE';
  priceMax?: number | null;
  /** DELTA: variantes suman al base. ABSOLUTE: cada variante su precio propio. */
  variantPriceMode?: 'DELTA' | 'ABSOLUTE';
  /** Cuantas variantes puede marcar el cliente. null/1 = una sola. */
  maxVariantsTotal?: number | null;
  /** Tope de extras EN TOTAL. null/undefined = sin tope. */
  maxExtrasTotal?: number | null;
  imageUrl: string | null;
  tags: string[];
  /** De qué producto salió, si esta carta se creó duplicando otra. */
  sourceProductId?: string | null;
  sourceProduct?: { id: string; name: string } | null;
  /** Sigue al original: precio, nombre y foto se propagan desde allá. */
  syncWithSource?: boolean;
  isAvailable: boolean;
  availableForMesa?: boolean;
  availableForDelivery?: boolean;
  isRecommended?: boolean;
  categoryId: string | null;
  stock: number | null;
  stockAlert: number | null;
  variants: Variant[];
  extras: Extra[];
  /** TODAS = también las sedes que se abran mañana. */
  locationMode?: 'TODAS' | 'SELECCIONADAS';
  /** Lo que este producto tiene distinto en cada sede. */
  productLocations?: {
    locationId: string;
    selected: boolean;
    price: number | string | null;
    isAvailable: boolean | null;
    stock: number | null;
    /** Foto y texto propios de la sede. null = los del producto. */
    imageUrl: string | null;
    description: string | null;
  }[];
};

// Métodos de pago que puede declarar el cliente en el checkout público.
// Orden canónico = el orden en que se pintan allá; la lista guardada en
// theme.paymentMethods siempre se normaliza a este orden.
const PAY_METHOD_ORDER = [
  'EFECTIVO',
  'TARJETA',
  'TRANSFERENCIA',
  'OTRO',
] as const;
const PAY_METHOD_LABEL_KEY: Record<string, string> = {
  EFECTIVO: 'payMethodCash',
  TARJETA: 'payMethodCard',
  TRANSFERENCIA: 'payMethodTransfer',
  OTRO: 'payMethodOther',
};

// Fix 2026-06-10: el formato monetario ahora usa el helper centralizado
// `formatPrice` que respeta decimales por moneda. Antes hardcoded a COP
// + maximumFractionDigits=0 → redondeaba 13.50 USD a 14 USD
// silenciosamente. El currency se lee de /tenants/me y se inyecta en
// el componente via state (`tenantCurrency`).
function fmt(n: number, currency = 'COP', symbolOverride?: string | null) {
  // Wrapper liviano para compat con los ~15 callsites locales que
  // llaman `fmt(x)` directo. Para usar moneda dinámica, pasarle
  // currency explícito o usar `fmtT` definido dentro del componente.
  // `symbolOverride` permite mostrar una palabra (ej "Ref.") en lugar
  // del signo de moneda — mismo override que usa el storefront público.
  return formatPrice(n, currency, { symbolOverride });
}

type MenuResumen = {
  id: string | null;
  name: string;
  locationId: string | null;
  locationName: string | null;
  esPrincipal: boolean;
  categorias: number;
  productos: number;
};
type MenusResp = {
  habilitado: boolean;
  /** Cartas extra permitidas por el admin, y cuántas quedan libres. */
  topeExtras?: number;
  /** null = sin tope. */
  cupoLibre?: number | null;
  menus: MenuResumen[];
};
/**
 * Lo que se pierde al borrar una carta, contado por el backend justo antes de
 * enseñar el aviso. Los números NO se sacan de lo que la pantalla tenga
 * cargado: entre que se abrió el panel y se pulsa «Eliminar» pueden haber
 * cambiado, y el aviso tiene que decir lo que de verdad se va a borrar.
 */
type ResumenDeBorrado = {
  id: string;
  nombre: string;
  /** Carta sin sede: tiene enlace propio (`?oficina=`) y QR repartidos. */
  esOficina: boolean;
  productos: number;
  categorias: number;
  pedidos: number;
  /**
   * Productos de OTRAS cartas que siguen a los de esta. No se borran, pero se
   * quedan sin origen y dejan de recibir precios. Se lee en el aviso.
   */
  copiasQueLaSiguen: number;
  sede: string | null;
  /** Las líneas del aviso, ya redactadas por quien contó. */
  avisos: string[];
};

export default function MenuEditor() {
  // Carta que se esta editando. null = menu principal.
  const [menuActivo, setMenuActivo] = useState<string | null>(null);
  const [menus, setMenus] = useState<MenusResp | null>(null);
  // Sedes del negocio. Se usan para DOS cosas: asignarle una sede a cada
  // carta, y pintar un enlace público por sede en la tarjeta de arriba.
  //
  // Sedes y cartas NO son lo mismo, y confundirlas es lo que dejaba a Slata
  // sin enlaces: tenía sus dos sedes creadas desde el Onboarding y un solo
  // catálogo, así que no había ninguna carta por sede que enseñar. Un negocio
  // con 2 sedes igual necesita un enlace por sede — el `?sede=` es lo que ata
  // el pedido y lo manda al WhatsApp de ESA sede.
  const [sedes, setSedes] = useState<
    { id: string; name: string; address?: string | null; isActive?: boolean }[]
  >([]);
  const [creandoCarta, setCreandoCarta] = useState(false);
  // Renombrar y eliminar la carta que está seleccionada. `borrando` guarda el
  // resumen que devolvió el backend —cuántos productos se pierden, si es una
  // oficina, cuántos pedidos salieron de su enlace— para que el aviso enseñe
  // números contados y no los de la pantalla.
  const [renombrando, setRenombrando] = useState<MenuResumen | null>(null);
  const [borrando, setBorrando] = useState<ResumenDeBorrado | null>(null);
  const t = useTranslations('app_menu');
  const [cats, setCats] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<Product> | null>(null);
  const [showCatForm, setShowCatForm] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [adicionales, setAdicionales] = useState<Adicional[]>([]);
  const [showAdicionales, setShowAdicionales] = useState(false);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [coverCat, setCoverCat] = useState<Category | null>(null);
  const [popupCat, setPopupCat] = useState<Category | null>(null);
  const [coverRecommendedOpen, setCoverRecommendedOpen] = useState(false);
  const [ordersDeliveryEnabled, setOrdersDeliveryEnabled] = useState<boolean | null>(null);
  const [togglingOrders, setTogglingOrders] = useState(false);
  // PDF1145: fulfillment por negocio (pickup / mesa). Domicilio = ordersDelivery.
  const [pickupEnabled, setPickupEnabled] = useState<boolean | null>(null);
  const [dineInEnabled, setDineInEnabled] = useState<boolean | null>(null);
  const [togglingPickup, setTogglingPickup] = useState(false);
  const [togglingDineIn, setTogglingDineIn] = useState(false);
  // «Mostrar precios» (theme.showPrices). null = /storefront aún no respondió.
  const [showPrices, setShowPrices] = useState<boolean | null>(null);
  const [togglingPrices, setTogglingPrices] = useState(false);
  // «Promociones» (theme.showPromotions): la pestaña del menú público.
  const [showPromos, setShowPromos] = useState<boolean | null>(null);
  const [togglingPromos, setTogglingPromos] = useState(false);
  // PEDIDOS AGENDADOS (theme.pedidosAgendados). null = /storefront aún no
  // respondió: no se enseña el interruptor, para no guardar a ciegas encima de
  // unos ajustes que no conocemos (mismo criterio que los métodos de pago).
  const [agendados, setAgendados] = useState<AjustesAgendado | null>(null);
  const [agendadosMenuOpen, setAgendadosMenuOpen] = useState(false);
  const [savingAgendados, setSavingAgendados] = useState(false);
  // Borrador del panel de ajustes. La anticipación se escribe en días u horas
  // —«2 días» se piensa así, «4 horas» también— y se guarda siempre en horas.
  const [antCantidad, setAntCantidad] = useState('2');
  const [antUnidad, setAntUnidad] = useState<'dias' | 'horas'>('dias');
  const [maxDias, setMaxDias] = useState('30');
  const [errAgendados, setErrAgendados] = useState<string | null>(null);
  // Métodos de pago aceptados en el checkout (theme.paymentMethods).
  // null = /storefront aún no respondió → el botón no se muestra (no
  // dejamos tocar la config sin saber la actual: se pisaría a ciegas).
  const [payMethods, setPayMethods] = useState<string[] | null>(null);
  const [payMenuOpen, setPayMenuOpen] = useState(false);
  const [savingPayMethods, setSavingPayMethods] = useState(false);
  const [tenantSlug, setTenantSlug] = useState<string | null>(null);
  // Estilo de la carta y color del negocio: los usa la vista previa de las
  // etiquetas del producto para pintarlas como las verá el cliente.
  const [estiloMenu, setEstiloMenu] = useState<EstiloDeMenu | null>(null);
  const [colorNegocio, setColorNegocio] = useState<string>('#22C55E');
  // Fix 2026-06-10: moneda del tenant para mostrar precios correctos.
  // Default COP para fallback histórico mientras /tenants/me carga.
  const [tenantCurrency, setTenantCurrency] = useState<string>('COP');
  // Interruptor del menu por sede. Lo enciende casa desde el panel de admin,
  // negocio por negocio, antes de mandarle el onboarding.
  const [sedeMenuEnabled, setSedeMenuEnabled] = useState(false);
  // Override opcional del símbolo (ej "Ref." para Venezuela). null = usar
  // el símbolo automático de la moneda.
  const [tenantCurrencySymbol, setTenantCurrencySymbol] = useState<
    string | null
  >(null);
  const [mainLabel, setMainLabel] = useState<string>('Menú');

  // Columnas redimensionables estilo Excel para que nombres largos de
  // productos no se corten irrecuperablemente. Cada scope persiste su
  // layout en localStorage.
  const productCols = useColumnResize('clubify:menu-product-cols', {
    name: 360,
    price: 120,
    variants: 120,
    available: 120,
    actions: 140,
  });
  const sidebarCols = useColumnResize('clubify:menu-sidebar', {
    width: 260,
  });

  // Solo aplicamos el resize del sidebar en desktop (≥1024px = lg). En
  // mobile el layout colapsa a una sola columna y el handle estorbaría.
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  /**
   * Carga el catalogo de la CARTA activa.
   *
   * `menuActivo = null` es el menu principal, que es donde vive todo lo de
   * siempre. Sin el filtro, un negocio con dos cartas veria los productos de
   * ambas mezclados.
   */
  async function load(preserveActive = true, menuId = menuActivo) {
    const q = menuId ? `?menuId=${encodeURIComponent(menuId)}` : '';
    const c = await api<Category[]>(`/catalog/categories${q}`);
    setCats(c);
    if ((!preserveActive || !activeCat) && c.length) setActiveCat(c[0].id);
    const p = await api<Product[]>(`/catalog/products${q}`);
    setProducts(p);
  }

  /** Las cartas del negocio. Vacio / no habilitado = solo el principal. */
  async function loadMenus() {
    try {
      const r = await api<MenusResp>('/catalog/menus');
      setMenus(r);
    } catch {
      // Negocio sin la funcion habilitada o backend viejo: se sigue como
      // siempre, con una sola carta y sin selector.
      setMenus(null);
    }
  }
  async function loadAdicionales() {
    try {
      const a = await api<Adicional[]>('/catalog/adicionales');
      setAdicionales(a);
    } catch {
      // tabla puede no existir todavía en deploys viejos — silencioso
    }
  }
  useEffect(() => {
    void loadMenus();
    void api<{ id: string; name: string; address?: string | null; isActive?: boolean }[]>('/locations')
      .then((r) => setSedes(r ?? []))
      .catch(() => setSedes([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cambiar de carta recarga el catalogo entero: son productos distintos.
  useEffect(() => {
    if (menus) void load(false, menuActivo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuActivo]);

  useEffect(() => {
    load(false);
    loadAdicionales();
    loadOrdersEnabled();
    api<{
      slug?: string;
      mainSectionLabelOverride?: string | null;
      businessCategorySlug?: string | null;
      currency?: string;
      currencySymbol?: string | null;
      sedeMenuEnabled?: boolean;
      primaryColor?: string | null;
    }>('/tenants/me')
      .then((me) => {
        setTenantSlug(me?.slug ?? null);
        if (me?.primaryColor) setColorNegocio(me.primaryColor);
        setSedeMenuEnabled(me?.sedeMenuEnabled === true);
        if (me?.currency) setTenantCurrency(me.currency.toUpperCase());
        setTenantCurrencySymbol(me?.currencySymbol ?? null);
        setMainLabel(
          resolveMainSectionLabel(
            me?.mainSectionLabelOverride,
            me?.businessCategorySlug,
          ),
        );
      })
      .catch(() => null);
  }, []);

  async function loadOrdersEnabled() {
    try {
      const sf = await api<{
        ordersEnabled: boolean;
        ordersDeliveryEnabled?: boolean;
        menuLayout?: EstiloDeMenu | null;
        theme?: {
          fulfillment?: { pickup?: boolean; dineIn?: boolean };
          showPrices?: boolean;
          showPromotions?: boolean;
          paymentMethods?: string[];
          pedidosAgendados?: unknown;
        };
      }>('/storefront');
      // Tolerante igual que el backend: lo que no se entienda vuelve a 48 h /
      // 30 días, que es lo que se le mostraría al cliente.
      setEstiloMenu(sf.menuLayout ?? 'CLASSIC');
      const ag = leerAjustesAgendado(sf.theme) as AjustesAgendado;
      setAgendados(ag);
      cargarBorradorAgendados(ag);
      // Backend devuelve ordersDeliveryEnabled gateado por ordersEnabled.
      // Fallback al master para storefronts viejos sin la columna nueva.
      setOrdersDeliveryEnabled(
        sf.ordersDeliveryEnabled ?? sf.ordersEnabled ?? true,
      );
      // PDF1145: pickup/dineIn viven en theme.fulfillment (default false).
      setPickupEnabled(!!sf.theme?.fulfillment?.pickup);
      setDineInEnabled(!!sf.theme?.fulfillment?.dineIn);
      // Sin la clave = se muestran: es lo que veía todo negocio antes del botón.
      setShowPrices(sf.theme?.showPrices !== false);
      setShowPromos(sf.theme?.showPromotions !== false);
      // Métodos de pago del checkout: sin configurar = todos activos.
      const rawPay = sf.theme?.paymentMethods;
      const validPay = Array.isArray(rawPay)
        ? PAY_METHOD_ORDER.filter((m) => rawPay.includes(m))
        : [];
      setPayMethods(validPay.length > 0 ? validPay : [...PAY_METHOD_ORDER]);
    } catch {
      setOrdersDeliveryEnabled(true);
      setPickupEnabled(false);
      setDineInEnabled(false);
      // payMethods queda en null a propósito: sin leer la config real no
      // mostramos el editor (guardar a ciegas pisaría lo configurado).
    }
  }

  async function toggleOrdersDelivery() {
    if (ordersDeliveryEnabled === null) return;
    const next = !ordersDeliveryEnabled;
    if (
      !next &&
      !confirm(t('confirmDisableDelivery'))
    ) {
      return;
    }
    setTogglingOrders(true);
    setOrdersDeliveryEnabled(next);
    try {
      // Mantenemos ordersEnabled (master) en sync con delivery para que
      // checks legacy (`ordersEnabled !== false`) sigan funcionando.
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({
          ordersDeliveryEnabled: next,
          ordersEnabled: next,
        }),
      });
      toast(
        next
          ? t('deliveryOnToast', { label: mainLabel.toLowerCase() })
          : t('deliveryOffToast'),
        'success',
      );
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      setOrdersDeliveryEnabled(!next);
    } finally {
      setTogglingOrders(false);
    }
  }

  function cargarBorradorAgendados(a: AjustesAgendado) {
    const enDias = a.anticipacionHoras % 24 === 0;
    setAntUnidad(enDias ? 'dias' : 'horas');
    setAntCantidad(String(enDias ? a.anticipacionHoras / 24 : a.anticipacionHoras));
    setMaxDias(String(a.diasMaximos));
    setErrAgendados(null);
  }

  /**
   * Guarda los ajustes de pedidos agendados (encendido + anticipación +
   * máximo). Optimista con vuelta atrás si falla, como recoger y mesa. Los
   * rangos se comprueban AQUÍ con la misma función que el backend para
   * decirlo antes de mandar nada; el backend vuelve a validar.
   */
  async function guardarAgendados(siguiente: AjustesAgendado, aviso: string) {
    const v = validarAjustesAgendado(siguiente);
    if (!v.ok) {
      setErrAgendados(v.error ?? null);
      return false;
    }
    const antes = agendados;
    setSavingAgendados(true);
    setErrAgendados(null);
    setAgendados(v.ajustes as AjustesAgendado);
    try {
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({ pedidosAgendados: v.ajustes }),
      });
      toast(aviso, 'success');
      return true;
    } catch (e: any) {
      setErrAgendados(e.message || t('error'));
      setAgendados(antes);
      return false;
    } finally {
      setSavingAgendados(false);
    }
  }

  async function toggleAgendados() {
    if (agendados === null || savingAgendados) return;
    const activo = !agendados.activo;
    const ok = await guardarAgendados(
      { ...agendados, activo },
      activo ? t('scheduledOnToast') : t('scheduledOffToast'),
    );
    // Al encenderlo se abren los ajustes: el dueño tiene que ver con qué
    // anticipación lo está ofreciendo antes de que le llegue el primero.
    if (ok && activo) setAgendadosMenuOpen(true);
    if (ok && !activo) setAgendadosMenuOpen(false);
  }

  async function guardarAjustesAgendados() {
    if (agendados === null) return;
    const cantidad = Number(antCantidad);
    const horas = antUnidad === 'dias' ? cantidad * 24 : cantidad;
    const ok = await guardarAgendados(
      {
        activo: agendados.activo,
        anticipacionHoras: horas,
        diasMaximos: Number(maxDias),
      },
      t('scheduledSavedToast'),
    );
    if (ok) setAgendadosMenuOpen(false);
  }

  // PDF1145: toggles de Pick Up y Pedido en mesa. Persisten en
  // theme.fulfillment vía PATCH /storefront (sin migración).
  async function togglePickup() {
    if (pickupEnabled === null) return;
    const next = !pickupEnabled;
    setTogglingPickup(true);
    setPickupEnabled(next);
    try {
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({ fulfillmentPickupEnabled: next }),
      });
      toast(next ? t('pickupOnToast') : t('pickupOffToast'), 'success');
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      setPickupEnabled(!next);
    } finally {
      setTogglingPickup(false);
    }
  }

  async function toggleShowPrices() {
    if (showPrices === null) return;
    const next = !showPrices;
    setTogglingPrices(true);
    setShowPrices(next);
    try {
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({ showPrices: next }),
      });
      toast(next ? t('pricesOnToast') : t('pricesOffToast'), 'success');
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      setShowPrices(!next);
    } finally {
      setTogglingPrices(false);
    }
  }

  async function toggleShowPromos() {
    if (showPromos === null) return;
    const next = !showPromos;
    setTogglingPromos(true);
    setShowPromos(next);
    try {
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({ showPromotions: next }),
      });
      toast(next ? t('promosOnToast') : t('promosOffToast'), 'success');
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      setShowPromos(!next);
    } finally {
      setTogglingPromos(false);
    }
  }

  async function toggleDineIn() {
    if (dineInEnabled === null) return;
    const next = !dineInEnabled;
    setTogglingDineIn(true);
    setDineInEnabled(next);
    try {
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({ fulfillmentDineInEnabled: next }),
      });
      toast(next ? t('dineinOnToast') : t('dineinOffToast'), 'success');
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      setDineInEnabled(!next);
    } finally {
      setTogglingDineIn(false);
    }
  }

  // Prende/apaga un método de pago del checkout. Guarda la lista completa
  // vía PATCH /storefront (theme.paymentMethods) con update optimista +
  // revert si falla, igual que los toggles de fulfillment.
  async function togglePayMethod(method: string) {
    if (payMethods === null || savingPayMethods) return;
    const active = payMethods.includes(method);
    // Nunca dejar la lista en cero: un checkout sin métodos de pago sería
    // una caída de ventas silenciosa para el negocio.
    if (active && payMethods.length === 1) {
      toast(t('payMethodsAtLeastOne'), 'error');
      return;
    }
    const next = active
      ? payMethods.filter((m) => m !== method)
      : PAY_METHOD_ORDER.filter(
          (m) => payMethods.includes(m) || m === method,
        );
    const prev = payMethods;
    setSavingPayMethods(true);
    setPayMethods(next);
    try {
      await api('/storefront', {
        method: 'PATCH',
        body: JSON.stringify({ acceptedPaymentMethods: next }),
      });
      const label = t(PAY_METHOD_LABEL_KEY[method] ?? 'payMethodOther');
      toast(
        active
          ? t('payMethodOffToast', { method: label })
          : t('payMethodOnToast', { method: label }),
        'success',
      );
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      setPayMethods(prev);
    } finally {
      setSavingPayMethods(false);
    }
  }

  async function createCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;
    try {
      await api('/catalog/categories', {
        method: 'POST',
        // Nace en la carta que se esta editando.
        body: JSON.stringify({ name: newCatName, menuId: menuActivo }),
      });
      setNewCatName('');
      setShowCatForm(false);
      load();
    } catch (e: any) {
      toast(e.message || t('couldNotCreateCategory'), 'error');
    }
  }

  async function createSubsection(parentId: string) {
    const name = prompt(t('subsectionNamePrompt'));
    if (!name?.trim()) return;
    try {
      await api('/catalog/categories', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), parentId }),
      });
      load();
      toast(t('subsectionCreated'), 'success');
    } catch (e: any) {
      toast(e.message || t('couldNotCreate'), 'error');
    }
  }

  async function deleteCategory(id: string) {
    if (!confirm(t('confirmDeleteCategory'))) return;
    try {
      await api(`/catalog/categories/${id}`, { method: 'DELETE' });
      if (activeCat === id) setActiveCat(null);
      load(false);
      toast(t('categoryDeleted'), 'success');
    } catch (e: any) {
      toast(e.message || t('couldNotDelete'), 'error');
    }
  }

  async function renameCategory(id: string, newName: string) {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const original = cats.find((c) => c.id === id);
    if (original?.name === trimmed) return;
    setCats((prev) => prev.map((c) => (c.id === id ? { ...c, name: trimmed } : c))); // optimistic
    try {
      await api(`/catalog/categories/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      toast(t('categoryRenamed'), 'success');
    } catch (e: any) {
      toast(e.message || t('couldNotRename'), 'error');
      load(false); // rollback desde server
    }
  }

  // Ocultar no borra: la categoría, sus subsecciones y sus productos siguen
  // aquí para volver a mostrarlos con un clic. El menú público ya filtraba
  // `isActive`; solo faltaba el botón.
  async function toggleCategoryVisible(c: Category) {
    const next = c.isActive === false;
    setCats((prev) => prev.map((x) => (x.id === c.id ? { ...x, isActive: next } : x)));
    try {
      await api(`/catalog/categories/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: next }),
      });
      toast(next ? t('categoryShownToast') : t('categoryHiddenToast'), 'success');
    } catch (e: any) {
      toast(e.message || t('error'), 'error');
      load(false);
    }
  }

  async function reorderCategories(next: Category[]) {
    setCats(next); // optimistic
    await api('/catalog/categories/reorder', {
      method: 'PATCH',
      body: JSON.stringify({ ids: next.map((c) => c.id) }),
    }).catch(() => load());
  }

  async function reorderProducts(next: Product[]) {
    // Replace only this category's products in state
    const others = products.filter((p) => p.categoryId !== activeCat);
    setProducts([...others, ...next]); // optimistic
    await api('/catalog/products/reorder', {
      method: 'PATCH',
      body: JSON.stringify({ ids: next.map((p) => p.id) }),
    }).catch(() => load());
  }

  async function toggle(p: Product) {
    try {
      await api(`/catalog/products/${p.id}/availability`, {
        method: 'PATCH',
        body: JSON.stringify({ isAvailable: !p.isAvailable }),
      });
      load();
    } catch (e: any) {
      toast(e.message || t('couldNotChangeAvailability'), 'error');
    }
  }

  /** El negocio tiene más de una carta. Con una sola no se pregunta nada. */
  const variasCartas = !!menus?.habilitado && (menus?.menus.length ?? 0) > 1;

  async function deleteProduct(id: string) {
    // Con varias cartas se pregunta si se elimina solo aquí o de todas. Cuáles
    // lo tienen lo dice el backend justo ahora: solo cuentan las que lo
    // recibieron duplicando o con «guardar en todas»; un producto creado a
    // mano en una sola carta no está en las demás y se borra como siempre.
    if (variasCartas) {
      const otras = await api<{ count: number; cartas: string[] }>(
        `/catalog/products/${id}/en-otras-cartas`,
      ).catch(() => null);
      if (otras && otras.count > 0) {
        setPreguntaAlcance({ accion: 'eliminar', payload: null, id, cartas: otras.cartas });
        return;
      }
    }
    if (!confirm(t('confirmDeleteProduct'))) return;
    await eliminarProducto(id);
  }

  async function eliminarProducto(id: string, alcance?: 'solo-esta' | 'todas') {
    try {
      const q = alcance === 'todas' ? '?alcance=todas' : '';
      await api(`/catalog/products/${id}${q}`, { method: 'DELETE' });
      setPreguntaAlcance(null);
      load();
      if (alcance === 'todas') void loadMenus();
      toast(t('productDeleted'), 'success');
    } catch (e: any) {
      toast(e.message || t('couldNotDeleteProduct'), 'error');
    }
  }

  function newProduct() {
    // Bloque 2 (2026-06-12): si NO hay categorías creadas, permitimos
    // crear productos sin categoría (categoryId=null). Antes este return
    // bloqueaba la creación silenciosamente — el usuario veía el botón
    // pero no pasaba nada.
    setEditing({
      categoryId: activeCat ?? undefined,
      name: '',
      description: '',
      basePrice: 0,
      priceMode: 'FIXED',
      priceMax: null,
      imageUrl: '',
      tags: [],
      isAvailable: true,
      availableForMesa: true,
      availableForDelivery: true,
      isRecommended: false,
      variants: [],
      extras: [],
    });
  }

  /**
   * Pregunta pendiente de alcance: qué guardar y a cuántas cartas afecta.
   *
   * Hasta hoy, cambiar un producto del menú principal cambiaba el producto en
   * TODAS las cartas del negocio, en silencio (Javier, 2026-09-18). Quien
   * corregía una errata le movía el precio a las 10 oficinas sin enterarse.
   */
  /**
   * La misma pregunta sirve para tres cosas, con el mismo diálogo:
   *  · editar en el menú principal → ¿cambiar también en las cartas que lo siguen?
   *  · crear con varias cartas     → ¿guardar en todas o solo en esta?
   *  · eliminar algo que está en otras cartas → ¿de todas o solo de esta?
   */
  const [preguntaAlcance, setPreguntaAlcance] = useState<{
    accion: 'editar' | 'crear' | 'eliminar';
    payload: any;
    id?: string;
    cartas: string[];
  } | null>(null);

  /** Guarda de verdad, ya con el alcance decidido. */
  async function guardarProducto(payload: any, id: string | undefined, alcance?: 'solo-esta' | 'todas') {
    try {
      let creado: { enTodas?: { categoriasCreadas: { carta: string; categoria: string }[] } } | null = null;
      if (id) {
        await api(`/catalog/products/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(alcance ? { ...payload, alcance } : payload),
        });
      } else {
        creado = await api('/catalog/products', {
          method: 'POST',
          body: JSON.stringify(alcance ? { ...payload, alcance } : payload),
        });
      }
      setEditing(null);
      setPreguntaAlcance(null);
      load();
      if (!id && alcance === 'todas') void loadMenus();
      toast(id ? t('productUpdated') : t('productCreated'), 'success');
      // Si alguna carta no tenía la categoría, se creó: que el negocio lo sepa
      // en vez de encontrarse una sección nueva sin explicación.
      const nuevas = creado?.enTodas?.categoriasCreadas ?? [];
      if (nuevas.length) {
        toast(
          t('scopeCategoriesCreated', {
            categoria: nuevas[0].categoria,
            cartas: nuevas.map((c) => c.carta).join(', '),
          }),
          'success',
        );
      }
    } catch (e: any) {
      toast(e.message || t('couldNotSave'), 'error');
    }
  }

  async function saveProduct(p: Partial<Product>) {
    // Validar rango antes de mandar: si máximo <= mínimo, fmtProductPrice
    // cae silencioso a FIXED en el storefront (condición `priceMax > basePrice`).
    // Mejor avisar al dueño en lugar de guardar config rota.
    if (
      p.priceMode === 'RANGE' &&
      (p.priceMax == null ||
        Number(p.priceMax) <= Number(p.basePrice ?? 0))
    ) {
      toast(t('priceMaxMustBeGreater'), 'error');
      return;
    }
    // El backend usa ValidationPipe con forbidNonWhitelisted=true — manda
    // solo los campos del DTO. Sino el GET trae `id`, `tenantId`,
    // `createdAt`, `timesOrdered`, relación `category`, etc., que el
    // PATCH rechaza con 400.
    const payload = {
      // Nace en la carta que se esta editando.
      menuId: menuActivo,
      // null explícito → producto sin categoría (Bloque 2 2026-06-12).
      // undefined → no tocar en update (backend respeta).
      categoryId: p.categoryId ?? null,
      name: p.name,
      description: p.description ?? '',
      basePrice: Number(p.basePrice ?? 0),
      priceMode: p.priceMode ?? 'FIXED',
      priceMax:
        p.priceMode === 'RANGE' && p.priceMax != null
          ? Number(p.priceMax)
          : null,
      variantPriceMode: p.variantPriceMode ?? 'DELTA',
      maxVariantsTotal: p.maxVariantsTotal ?? null,
      maxExtrasTotal: p.maxExtrasTotal ?? null,
      imageUrl: p.imageUrl || undefined,
      tags: p.tags ?? [],
      isAvailable: p.isAvailable ?? true,
      availableForMesa: p.availableForMesa ?? true,
      availableForDelivery: p.availableForDelivery ?? true,
      isRecommended: p.isRecommended ?? false,
      stock: p.stock ?? null,
      stockAlert: p.stockAlert ?? null,
      // Variants/extras: limpiar también — el GET devuelve cada uno con
      // `id`, `productId`, `position`, `isDefault`, etc. El DTO acepta
      // any[] pero el service hace deleteMany+createMany, así que solo
      // necesita los campos editables. Evitamos mandar IDs que se
      // re-generan de todos modos.
      variants: (p.variants ?? []).map((v) => ({
        name: v.name,
        priceDelta: Number(v.priceDelta ?? 0),
        groupName: v.groupName,
        isDefault: v.isDefault ?? false,
      })),
      extras: (p.extras ?? []).map((e) => ({
        name: e.name,
        price: Number(e.price ?? 0),
      })),
      // Solo se manda si el editor lo tocó. Una pantalla que no conoce las
      // sedes no puede borrarle al negocio lo que configuró.
      ...(p.locationMode || p.productLocations
        ? {
            sedes: {
              modo: p.locationMode ?? 'TODAS',
              filas: (p.productLocations ?? []).map((f) => ({
                locationId: f.locationId,
                selected: f.selected,
                price: f.price === null || f.price === '' ? null : Number(f.price),
                isAvailable: f.isAvailable,
                stock: f.stock,
                imageUrl: f.imageUrl,
                description: f.description,
              })),
            },
          }
        : {}),
    };
    // Editando en el MENÚ PRINCIPAL y con cartas que siguen a este producto:
    // se pregunta antes. El número lo da el backend justo ahora, no lo que
    // tuviéramos cargado: otra pestaña pudo enganchar o desenganchar una copia.
    if (p.id && menuActivo === null) {
      const copias = await api<{ count: number; cartas: string[] }>(
        `/catalog/products/${p.id}/copias-enganchadas`,
      ).catch(() => null);
      if (copias && copias.count > 0) {
        setPreguntaAlcance({ accion: 'editar', payload, id: p.id, cartas: copias.cartas });
        return;
      }
    }
    // Producto NUEVO con varias cartas: ¿en todas o solo en esta? (Nudo,
    // 2026-10-12). Las cartas son las que el negocio ve en el selector.
    if (!p.id && variasCartas && menus) {
      setPreguntaAlcance({
        accion: 'crear',
        payload,
        cartas: menus.menus.filter((m) => m.id !== menuActivo).map((m) => m.name),
      });
      return;
    }
    await guardarProducto(payload, p.id);
  }

  // Bloque 2 (2026-06-12): si no hay categorías, mostramos TODOS los
  // productos juntos. Si hay categoría activa pero === null (categoría
  // virtual "Sin categoría"), mostramos los productos con categoryId null.
  const visibleProducts = cats.length === 0
    ? products
    : activeCat === null
      ? products.filter((p) => p.categoryId === null)
      : products.filter((p) => p.categoryId === activeCat);

  const cartaActual = menus?.menus.find((m) => m.id === menuActivo) ?? null;

  return (
    <div>
      {/* Selector de cartas. Solo aparece si el negocio tiene la funcion
          habilitada — la inmensa mayoria tiene un menu y no ve nada de esto.

          Aqui habia un aviso ambar que le explicaba al admin como habilitar la
          funcion. Fuera (2026-08-26, decision de Javier): el panel del negocio
          no es sitio para instrucciones de navegacion internas, y el negocio
          no tiene por que enterarse de que existe una funcion que no tiene.
          Cuando haya algo que ofrecer aqui, sera una invitacion, no un aviso. */}
      {menus?.habilitado && (
        <div className="card card-pad mb-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <div className="text-xs uppercase tracking-wider text-mute font-semibold">
                Cartas
              </div>
              <div className="text-[11px] text-mute mt-0.5 leading-snug max-w-md">
                Cada sede puede tener la suya, con su propio QR. Los productos
                duplicados <b>siguen al menú principal</b> hasta que los
                desenganches: cambias un precio una vez y cambia en todas.
              </div>
            </div>
            {/* Sin cupo no se ofrece el boton: mejor que no aparezca a que
                el negocio lo pulse y el backend le diga que no.

                El mensaje del limite es el MISMO para todos. Antes, si quien
                miraba era de casa, se le indicaba la ruta interna para ampliar
                el cupo; esas instrucciones no van en el panel del negocio. */}
            {menus.cupoLibre === null || (menus.cupoLibre ?? 1) > 0 ? (
              <button
                type="button"
                onClick={() => setCreandoCarta(true)}
                className="btn-ghost text-xs"
              >
                + Nueva carta
              </button>
            ) : (
              <span className="text-[11px] text-mute text-right leading-snug max-w-[200px]">
                Llegaste al límite de {menus.topeExtras} carta
                {menus.topeExtras === 1 ? '' : 's'}. Pídenos ampliarlo.
              </span>
            )}
          </div>

          <div className="flex gap-2 flex-wrap mt-3">
            {menus.menus.map((m) => (
              <button
                key={m.id ?? 'principal'}
                type="button"
                onClick={() => setMenuActivo(m.id)}
                className={`px-3 py-2 rounded-lg border text-left transition ${
                  menuActivo === m.id
                    ? 'border-brand bg-brand/5'
                    : 'border-line hover:bg-bg2'
                }`}
              >
                <div className="text-sm font-semibold">{m.name}</div>
                <div className="text-[11px] text-mute">
                  {m.productos} producto{m.productos === 1 ? '' : 's'}
                  {m.locationName ? ` · ${m.locationName}` : ''}
                  {!m.esPrincipal && !m.locationName ? ' · sin sede' : ''}
                </div>
              </button>
            ))}
          </div>

          {cartaActual && !cartaActual.esPrincipal && (
            <div className="mt-3 flex items-center gap-2 flex-wrap">
              <span className="text-[11px] text-mute">Sede que usa esta carta:</span>
              <select
                className="input text-xs py-1.5 w-auto"
                value={cartaActual.locationId ?? ''}
                onChange={async (e) => {
                  try {
                    await api(`/catalog/menus/${cartaActual.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({
                        locationId: e.target.value || null,
                      }),
                    });
                    await loadMenus();
                    toast('Sede asignada', 'success');
                  } catch (err: any) {
                    toast(err?.message || 'No se pudo asignar', 'error');
                  }
                }}
              >
                <option value="">Sin asignar</option>
                {sedes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              {/* Decía «Sin sede, ningún QR abre esta carta», y ahora sería
                  falso: una carta sin sede es la de una oficina y tiene su
                  enlace y su QR en la tarjeta de enlaces. */}
              {!cartaActual.locationId && (
                <span className="text-[11px] text-mute">
                  {t('officeWithoutLocation')}
                </span>
              )}
            </div>
          )}

          {/* Renombrar y eliminar van AQUÍ, colgando de la carta que está
              seleccionada, y no arriba junto a «+ Nueva carta»: un botón de
              borrar suelto al lado del de crear se pulsa por error, y lo que
              se lleva son los productos de esa carta.

              El menú principal no los ve nunca — no es una carta, es el
              catálogo de siempre del negocio— y el backend también los niega
              para él: el candado no es esconder el botón. */}
          {cartaActual && !cartaActual.esPrincipal && (
            <div className="mt-3 pt-3 border-t border-line2 flex items-center gap-2 flex-wrap">
              <button
                type="button"
                className="btn-ghost text-xs"
                onClick={() => setRenombrando(cartaActual)}
              >
                Renombrar
              </button>
              <button
                type="button"
                className="btn-ghost text-xs text-bad"
                onClick={async () => {
                  // Se piden los números ANTES de abrir el aviso: si la carta
                  // ya no está, o el negocio perdió el permiso, se entera aquí
                  // y no después de haber escrito el nombre para confirmar.
                  try {
                    const r = await api<ResumenDeBorrado>(
                      `/catalog/menus/${cartaActual.id}/borrado`,
                    );
                    setBorrando(r);
                  } catch (err: any) {
                    toast(
                      err?.message || 'No se pudo consultar esta carta',
                      'error',
                    );
                  }
                }}
              >
                Eliminar carta
              </button>
              <span className="text-[11px] text-mute">
                Al eliminarla se pierden sus {cartaActual.productos} producto
                {cartaActual.productos === 1 ? '' : 's'}. El menú principal no
                se toca.
              </span>
            </div>
          )}
        </div>
      )}

      {creandoCarta && (
        <NuevaCartaModal
          menus={menus?.menus ?? []}
          onClose={() => setCreandoCarta(false)}
          onCreada={async (id) => {
            setCreandoCarta(false);
            await loadMenus();
            setMenuActivo(id);
          }}
        />
      )}

      {renombrando && renombrando.id && (
        <RenombrarCartaModal
          carta={renombrando}
          onClose={() => setRenombrando(null)}
          onGuardada={async () => {
            setRenombrando(null);
            await loadMenus();
          }}
        />
      )}

      {/* El aviso de borrado. Pide escribir el nombre exacto de la carta, que
          es lo mismo que exige el backend: sin eso, un clic de más se lleva el
          catálogo de una sede y no hay deshacer. */}
      {borrando && (
        <ConfirmDeleteModal
          title={`Eliminar «${borrando.nombre}»`}
          confirmLabel="Eliminar carta"
          requireText={borrando.nombre}
          description={
            <ul className="list-disc pl-4 space-y-1.5">
              {borrando.avisos.map((aviso) => (
                <li key={aviso}>{aviso}</li>
              ))}
            </ul>
          }
          onConfirm={async () => {
            try {
              await api(`/catalog/menus/${borrando.id}`, {
                method: 'DELETE',
                body: JSON.stringify({ confirmacion: borrando.nombre }),
              });
              toast(`Carta «${borrando.nombre}» eliminada`, 'success');
              setBorrando(null);
              // Vuelta al menú principal: la carta que se estaba editando ya no
              // existe, y dejarla seleccionada pediría un catálogo muerto.
              setMenuActivo(null);
              await loadMenus();
            } catch (err: any) {
              toast(err?.message || 'No se pudo eliminar la carta', 'error');
            }
          }}
          onClose={() => setBorrando(null)}
        />
      )}

      <PanelHeader
        title={mainLabel}
        // El texto ya trae su «/»: con otro delante salía «/ / 2 categorías».
        crumb={t('crumbCounts', { cats: cats.length, products: products.length })}
        tutorial="menu"
      />
      <div className="page-head justify-end">
        <div className="flex gap-2 flex-wrap">
          {ordersDeliveryEnabled !== null && (
            <button
              type="button"
              onClick={toggleOrdersDelivery}
              disabled={togglingOrders}
              className={`btn-ghost ${ordersDeliveryEnabled ? 'text-ok' : 'text-amber-600'}`}
              title={
                ordersDeliveryEnabled
                  ? t('deliveryOnTitle')
                  : t('deliveryOffTitle')
              }
            >
              {ordersDeliveryEnabled
                ? t('deliveryOnBtn')
                : t('deliveryOffBtn')}
            </button>
          )}
          {/* PDF1145: canales de entrega configurables por negocio. */}
          {pickupEnabled !== null && (
            <button
              type="button"
              onClick={togglePickup}
              disabled={togglingPickup}
              className={`btn-ghost ${pickupEnabled ? 'text-ok' : 'text-mute'}`}
              title={t('pickupTitle')}
            >
              {pickupEnabled ? t('pickupOnBtn') : t('pickupOffBtn')}
            </button>
          )}
          {showPrices !== null && (
            <button
              type="button"
              onClick={toggleShowPrices}
              disabled={togglingPrices}
              className={`btn-ghost ${showPrices ? 'text-ok' : 'text-mute'}`}
              title={t('pricesTitle')}
            >
              {showPrices ? t('pricesOnBtn') : t('pricesOffBtn')}
            </button>
          )}
          {showPromos !== null && (
            <button
              type="button"
              onClick={toggleShowPromos}
              disabled={togglingPromos}
              className={`btn-ghost ${showPromos ? 'text-ok' : 'text-mute'}`}
              title={t('promosTitle')}
            >
              {showPromos ? t('promosOnBtn') : t('promosOffBtn')}
            </button>
          )}
          {dineInEnabled !== null && (
            <button
              type="button"
              onClick={toggleDineIn}
              disabled={togglingDineIn}
              className={`btn-ghost ${dineInEnabled ? 'text-ok' : 'text-mute'}`}
              title={t('dineinTitle')}
            >
              {dineInEnabled ? t('dineinOnBtn') : t('dineinOffBtn')}
            </button>
          )}
          {/* PEDIDOS AGENDADOS: mismo patrón que Recoger/Mesa. Encendido,
              al lado van los ajustes que el negocio puede tocar ahí mismo. */}
          {agendados !== null && (
            <div className="relative flex items-center gap-1">
              <button
                type="button"
                onClick={toggleAgendados}
                disabled={savingAgendados}
                className={`btn-ghost ${agendados.activo ? 'text-ok' : 'text-mute'}`}
                title={t('scheduledTitle')}
                data-interruptor-agendados
              >
                {agendados.activo ? t('scheduledOnBtn') : t('scheduledOffBtn')}
              </button>
              {agendados.activo && (
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  onClick={() => {
                    if (!agendadosMenuOpen) cargarBorradorAgendados(agendados);
                    setAgendadosMenuOpen((o) => !o);
                  }}
                  title={t('scheduledTitle')}
                >
                  ⚙ {t('scheduledSettingsBtn')}
                </button>
              )}
              {agendadosMenuOpen && agendados.activo && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setAgendadosMenuOpen(false)}
                  />
                  <div className="card absolute left-0 top-full z-20 mt-1 w-72 p-3 space-y-3">
                    <div className="text-xs text-mute leading-snug">
                      {t('scheduledSettingsHint')}
                    </div>
                    <div>
                      <label className="label">{t('scheduledMinNotice')}</label>
                      <div className="flex gap-2">
                        <input
                          type="number"
                          min={0}
                          max={antUnidad === 'dias' ? 30 : 720}
                          step={1}
                          inputMode="numeric"
                          className="input w-20"
                          value={antCantidad}
                          onChange={(e) => setAntCantidad(e.target.value)}
                        />
                        <select
                          className="input flex-1"
                          value={antUnidad}
                          onChange={(e) => setAntUnidad(e.target.value as 'dias' | 'horas')}
                        >
                          <option value="dias">{t('scheduledUnitDays')}</option>
                          <option value="horas">{t('scheduledUnitHours')}</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="label">{t('scheduledMaxDays')}</label>
                      <input
                        type="number"
                        min={1}
                        max={90}
                        step={1}
                        inputMode="numeric"
                        className="input w-20"
                        value={maxDias}
                        onChange={(e) => setMaxDias(e.target.value)}
                      />
                    </div>
                    {errAgendados && (
                      <div className="rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad-ink">
                        {errAgendados}
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn-primary w-full text-sm"
                      disabled={savingAgendados}
                      onClick={guardarAjustesAgendados}
                    >
                      {t('scheduledSave')}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          {/* Métodos de pago que acepta el negocio en el checkout público.
              Solo aparece cuando /storefront ya respondió (payMethods !==
              null): editar sin conocer la config real la pisaría a ciegas. */}
          {payMethods !== null && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setPayMenuOpen((o) => !o)}
                className="btn-ghost"
                title={t('payMethodsTitle')}
              >
                💳{' '}
                {t('payMethodsBtn', {
                  count: payMethods.length,
                  total: PAY_METHOD_ORDER.length,
                })}
              </button>
              {payMenuOpen && (
                <>
                  {/* Backdrop invisible: clic fuera cierra el dropdown. */}
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setPayMenuOpen(false)}
                  />
                  <div className="card absolute left-0 z-20 mt-1 w-64 p-3 space-y-1">
                    <div className="text-xs text-mute pb-1">
                      {t('payMethodsHint')}
                    </div>
                    {PAY_METHOD_ORDER.map((m) => {
                      const active = payMethods.includes(m);
                      return (
                        <label
                          key={m}
                          className="flex items-center gap-2 py-1.5 px-1 rounded-md hover:bg-bg2 cursor-pointer text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={active}
                            disabled={savingPayMethods}
                            onChange={() => togglePayMethod(m)}
                          />
                          <span className={active ? '' : 'text-mute'}>
                            {t(PAY_METHOD_LABEL_KEY[m])}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
          <button className="btn-ghost" onClick={() => setShowCatForm(!showCatForm)}>
            <Icon name="plus" /> {t('category')}
          </button>
          {/* Fix 2026-06-08: separación de rutas /m vs /d. El botón
              "Ver mesa" ahora apunta a /m/<slug> (sin ?mesa=1 legacy) y
              el botón "Ver delivery" apunta a /d/<slug>. Antes ambos
              caían en /m/ (mesa) y abría el menú equivocado. */}
          <Link
            href={tenantSlug ? `/m/${tenantSlug}` : '#'}
            target="_blank"
            className={`btn-ghost ${!tenantSlug ? 'pointer-events-none opacity-50' : ''}`}
            title={t('viewMesaTitle', { label: mainLabel.toLowerCase() })}
          >
            🍽 {t('viewMesaBtn', { label: mainLabel.toLowerCase() })}
          </Link>
          <Link
            href={tenantSlug ? `/d/${tenantSlug}` : '#'}
            target="_blank"
            className={`btn-ghost ${!tenantSlug ? 'pointer-events-none opacity-50' : ''}`}
            title={t('viewDeliveryTitle', { label: mainLabel.toLowerCase() })}
          >
            🛵 {t('viewDeliveryBtn', { label: mainLabel.toLowerCase() })}
          </Link>
          <Link
            href="/app/storefront"
            className="btn-ghost"
            title={t('configureStorefrontTitle', { label: mainLabel.toLowerCase() })}
          >
            🎨 {t('configureStorefrontBtn', { label: mainLabel.toLowerCase() })}
          </Link>
          {/* InfoLinks se fue de aquí al menú lateral, bajo «Menú libro»
              (Javier, 2026-09-18): es una mini-página del negocio, no una
              parte del catálogo, y en esta fila de botones no la veía nadie.
              Ver `AppShell.tsx`, sección del catálogo. */}
          <button className="btn-ghost" onClick={() => setShowAdicionales(true)}>
            <Icon name="plus" /> {t('addons')}
          </button>
          <Link
            href="/app/promos"
            className="btn-ghost"
            title={t('promosTitle', { label: mainLabel.toLowerCase() })}
          >
            <Icon name="spark" /> {t('promotions')}
          </Link>
          <button
            className="btn-primary"
            onClick={newProduct}
            // Bloque 2 (2026-06-12): habilitar siempre. Antes pedía
            // categoría activa, ahora permite producto sin categoría
            // cuando el tenant todavía no creó ninguna.
            title={!activeCat && cats.length > 0
              ? t('chooseCategoryFirst')
              : t('createProduct')}
          >
            <Icon name="plus" /> {t('product')}
          </button>
        </div>
      </div>

      {/* M1.2: identificación clara entre Menú Mesa (informativo) y Menú
          Delivery (con carrito + WhatsApp). Misma data de productos pero
          rutas distintas — cada una con su propósito. */}
      {tenantSlug && (
        <PublicMenuLinks
          slug={tenantSlug}
          mainLabel={mainLabel}
          carta={cartaActual}
          sedes={sedes}
          cartas={menus?.habilitado ? menus.menus : []}
        />
      )}

      {showCatForm && (
        <form onSubmit={createCategory} className="card card-pad mb-4 flex gap-2">
          <input
            className="input flex-1 min-w-0"
            placeholder={t('categoryNamePlaceholder')}
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            autoFocus
          />
          <button className="btn-primary">{t('create')}</button>
        </form>
      )}

      <div
        className="grid grid-cols-1 gap-4"
        style={{
          // En mobile: una columna (sidebar arriba, productos abajo).
          // En desktop ≥1024px: dos columnas con la primera redimensionable.
          gridTemplateColumns: isDesktop
            ? `${sidebarCols.widths.width}px 1fr`
            : undefined,
        }}
      >
        {/* Categorías */}
        <div className="card p-2 self-start relative">
          {/* Handle para arrastrar el borde derecho del sidebar y dar
              más espacio a nombres largos de categorías. */}
          <div
            onMouseDown={(e) => {
              e.preventDefault();
              sidebarCols.startResize(
                'width',
                e.clientX,
                sidebarCols.widths.width,
              );
            }}
            className="hidden lg:block absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-brand/40 active:bg-brand/60 transition-colors z-10"
            title={t('dragSidebarTitle')}
          />
          {cats.length === 0 && (
            <div className="text-mute text-sm text-center py-6">
              {t('noCategories')}
            </div>
          )}
          {/* Sección virtual "Recomendados" — solo aparece si hay al
              menos un producto marcado como isRecommended. No se puede
              renombrar/eliminar/asignar productos directamente; se
              alimenta automáticamente del flag de cada producto. Solo
              expone el editor de portada (vive en Storefront, no en
              Category). */}
          {products.some((p) => p.isRecommended) && (
            <div className="mb-1 flex items-center gap-2 px-2.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200">
              <span className="text-base">⭐</span>
              <div className="flex-1 min-w-0">
                <div className="font-medium text-sm truncate">{t('recommended')}</div>
                <div className="text-xs text-mute">
                  {t('productsCount', { count: products.filter((p) => p.isRecommended).length })}
                </div>
              </div>
              <button
                className="text-mute hover:text-brand p-1"
                onClick={() => setCoverRecommendedOpen(true)}
                title={t('designRecommendedCover')}
              >
                🎨
              </button>
            </div>
          )}
          {/* Filtramos a roots para el sortable. Las hijas se renderean
              dentro de cada root como sub-lista no-sortable (drag/drop
              de hijas se puede agregar después si hace falta — por
              ahora orden por createdAt). */}
          <SortableList
            items={cats.filter((c) => !c.parentId)}
            onReorder={reorderCategories}
          >
            {(c, { dragHandleProps }) => {
              const subs = cats.filter((s) => s.parentId === c.id);
              return (
              <div>
              <div
                onClick={() => setActiveCat(c.id)}
                className={`flex items-center gap-2 px-2.5 py-2.5 rounded-lg cursor-pointer transition ${
                  activeCat === c.id
                    ? 'bg-brand-soft text-brand-700'
                    : 'hover:bg-bg2'
                } ${c.isActive === false ? 'opacity-60' : ''}`}
              >
                <DragHandle {...dragHandleProps} />
                <div className="flex-1 min-w-0">
                  {editingCatId === c.id ? (
                    <input
                      autoFocus
                      className="input py-1 text-sm"
                      value={editingCatName}
                      onChange={(e) => setEditingCatName(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => {
                        renameCategory(c.id, editingCatName);
                        setEditingCatId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          (e.target as HTMLInputElement).blur();
                        } else if (e.key === 'Escape') {
                          setEditingCatId(null);
                        }
                      }}
                    />
                  ) : (
                    <>
                      <div className="font-medium text-sm truncate">{c.name}</div>
                      <div className="text-xs text-mute">
                        {c.isActive === false && `${t('hiddenLabel')} · `}
                        {t('productsCount', { count: c._count?.products ?? 0 })}
                        {subs.length > 0 && ` · ${t('subCount', { count: subs.length })}`}
                      </div>
                    </>
                  )}
                </div>
                <button
                  className="text-mute hover:text-brand p-1"
                  onClick={(e) => {
                    e.stopPropagation();
                    createSubsection(c.id);
                  }}
                  title={t('addSubsection')}
                >
                  ＋
                </button>
                <button
                  className={`p-1 ${c.isActive === false ? 'text-bad' : 'text-mute hover:text-brand'}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCategoryVisible(c);
                  }}
                  title={c.isActive === false ? t('showCategory') : t('hideCategory')}
                  aria-pressed={c.isActive === false}
                >
                  {c.isActive === false ? '🙈' : '👁'}
                </button>
                <button
                  className="text-mute hover:text-brand p-1"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCoverCat(c);
                  }}
                  title={t('designCover')}
                >
                  🎨
                </button>
                <button
                  className={`p-1 ${
                    c.popupConfig?.enabled
                      ? 'text-amber-500 hover:text-amber-600'
                      : 'text-mute hover:text-brand'
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPopupCat(c);
                  }}
                  title={
                    c.popupConfig?.enabled
                      ? t('editPopupActive')
                      : t('addOptionalPopup')
                  }
                >
                  🔔
                </button>
                <button
                  className="text-mute hover:text-brand p-1"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingCatId(c.id);
                    setEditingCatName(c.name);
                  }}
                  title={t('rename')}
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  className="text-mute hover:text-bad p-1"
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteCategory(c.id);
                  }}
                  title={t('delete')}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>

              {/* Subsecciones (hijas) — indentadas, no sortable.
                  Cada una es clickeable como cualquier categoría:
                  selecciona y muestra sus productos en el panel
                  derecho. Botones de editar nombre, portada y
                  eliminar funcionan idénticos. */}
              {subs.length > 0 && (
                <div className="ml-5 mt-1 border-l-2 border-line2 pl-2 space-y-1">
                  {subs.map((s) => (
                    <div
                      key={s.id}
                      onClick={() => setActiveCat(s.id)}
                      className={`flex items-center gap-1.5 px-2 py-1.5 rounded-md cursor-pointer transition text-xs ${
                        activeCat === s.id
                          ? 'bg-brand-soft text-brand-700'
                          : 'hover:bg-bg2'
                      } ${s.isActive === false ? 'opacity-60' : ''}`}
                    >
                      <span className="text-mute">↳</span>
                      <div className="flex-1 min-w-0">
                        {editingCatId === s.id ? (
                          <input
                            autoFocus
                            className="input py-0.5 text-xs"
                            value={editingCatName}
                            onChange={(e) => setEditingCatName(e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            onBlur={() => {
                              renameCategory(s.id, editingCatName);
                              setEditingCatId(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              else if (e.key === 'Escape') setEditingCatId(null);
                            }}
                          />
                        ) : (
                          <>
                            <div className="font-medium truncate">{s.name}</div>
                            <div className="text-[10px] text-mute">
                              {s.isActive === false && `${t('hiddenLabel')} · `}
                              {t('productsCount', { count: s._count?.products ?? 0 })}
                            </div>
                          </>
                        )}
                      </div>
                      <button
                        className={`p-0.5 ${s.isActive === false ? 'text-bad' : 'text-mute hover:text-brand'}`}
                        onClick={(e) => { e.stopPropagation(); toggleCategoryVisible(s); }}
                        title={s.isActive === false ? t('showCategory') : t('hideCategory')}
                        aria-pressed={s.isActive === false}
                      >
                        {s.isActive === false ? '🙈' : '👁'}
                      </button>
                      <button
                        className="text-mute hover:text-brand p-0.5"
                        onClick={(e) => { e.stopPropagation(); setCoverCat(s); }}
                        title={t('designCover')}
                      >
                        🎨
                      </button>
                      <button
                        className={`p-0.5 ${
                          s.popupConfig?.enabled
                            ? 'text-amber-500 hover:text-amber-600'
                            : 'text-mute hover:text-brand'
                        }`}
                        onClick={(e) => { e.stopPropagation(); setPopupCat(s); }}
                        title={
                          s.popupConfig?.enabled
                            ? t('editPopupActive')
                            : t('addOptionalPopup')
                        }
                      >
                        🔔
                      </button>
                      <button
                        className="text-mute hover:text-brand p-0.5"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingCatId(s.id);
                          setEditingCatName(s.name);
                        }}
                        title={t('rename')}
                      >
                        <Icon name="edit" size={12} />
                      </button>
                      <button
                        className="text-mute hover:text-bad p-0.5"
                        onClick={(e) => { e.stopPropagation(); deleteCategory(s.id); }}
                        title={t('delete')}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              </div>
              );
            }}
          </SortableList>

          {/* Sección virtual "Sin categoría" — productos huérfanos (categoryId
              null). Antes solo se veían en el storefront ("Otros") pero no en el
              panel de edición. Aparece si hay al menos un producto sin categoría;
              al clickear muestra esos productos para editarlos / asignarles
              categoría. (PDF Software Clubify 2026-06-29). */}
          {cats.length > 0 && products.some((p) => p.categoryId === null) && (
            <div
              onClick={() => setActiveCat(null)}
              className={`mt-1 flex items-center gap-2 px-2.5 py-2.5 rounded-lg cursor-pointer transition ${
                activeCat === null
                  ? 'bg-brand-soft text-brand-700'
                  : 'hover:bg-bg2'
              }`}
            >
              <span className="text-base">📦</span>
              <div className="flex-1 min-w-0">
                <div className="font-medium text-sm truncate">
                  {t('uncategorized')}
                </div>
                <div className="text-xs text-mute">
                  {t('productsCount', {
                    count: products.filter((p) => p.categoryId === null).length,
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Productos */}
        <div className="card overflow-hidden">
         <div className="overflow-x-auto">
          {(() => {
            // Layout dinámico: 40px fijo (drag) + las 5 columnas
            // redimensionables. Reusamos el mismo string en header y
            // rows para mantener alineación exacta.
            const w = productCols.widths;
            const gridTemplate = `40px ${w.name}px ${w.price}px ${w.variants}px ${w.available}px ${w.actions}px`;
            const totalMin = 40 + w.name + w.price + w.variants + w.available + w.actions;
            return (
          <div style={{ minWidth: totalMin }}>
          <div className="flex items-center justify-between bg-bg2/60 px-3 py-1.5 border-b border-line2">
            <div className="text-[10px] uppercase tracking-wider text-mute">
              {t('dragColumnHint')}
            </div>
            <button
              type="button"
              onClick={productCols.reset}
              className="text-[11px] text-mute hover:text-ink underline"
              title={t('resetColumnsTitle')}
            >
              {t('resetColumns')}
            </button>
          </div>
          <div
            className="grid bg-bg2 px-3 py-2.5 text-[11px] uppercase tracking-[0.1em] text-mute font-semibold"
            style={{ gridTemplateColumns: gridTemplate }}
          >
            <div></div>
            <ResizableHeader
              label={t('colProduct')}
              width={w.name}
              onResizeStart={(e) =>
                productCols.startResize('name', e.clientX, w.name)
              }
            />
            <ResizableHeader
              label={t('colPrice')}
              width={w.price}
              onResizeStart={(e) =>
                productCols.startResize('price', e.clientX, w.price)
              }
            />
            <ResizableHeader
              label={t('colVariants')}
              width={w.variants}
              onResizeStart={(e) =>
                productCols.startResize('variants', e.clientX, w.variants)
              }
            />
            <ResizableHeader
              label={t('colAvailable')}
              width={w.available}
              onResizeStart={(e) =>
                productCols.startResize('available', e.clientX, w.available)
              }
            />
            <ResizableHeader
              label={t('colActions')}
              width={w.actions}
              align="right"
              onResizeStart={(e) =>
                productCols.startResize('actions', e.clientX, w.actions)
              }
            />
          </div>
          {visibleProducts.length === 0 ? (
            <div className="text-center p-12">
              <div className="text-3xl mb-1">🍴</div>
              <div className="font-semibold text-sm">
                {t('noProductsInCategory')}
              </div>
              <div className="text-mute text-xs mt-1">
                {t('useNewProductButton')}
              </div>
            </div>
          ) : (
            <SortableList items={visibleProducts} onReorder={reorderProducts}>
              {(p, { dragHandleProps }) => (
                <div
                  className="grid items-center px-3 py-3 border-t border-line2 text-sm"
                  style={{ gridTemplateColumns: gridTemplate }}
                >
                  <div className="flex items-center justify-center">
                    <DragHandle {...dragHandleProps} />
                  </div>
                  <div
                    style={{ width: w.name, maxWidth: w.name }}
                    className="min-w-0"
                  >
                    <div className="font-medium flex items-center gap-1.5 truncate">
                      {p.isRecommended && (
                        <span title="Recomendado" className="text-amber-500 flex-none">
                          ⭐
                        </span>
                      )}
                      <span className="truncate" title={p.name}>{p.name}</span>
                    </div>
                    {(() => {
                      // Badges de visibilidad por canal — separación menú
                      // mesa vs delivery (2026-06-06). Productos creados
                      // antes de la migration tienen los flags en true por
                      // defecto. Si ambos están OFF, mostramos warning rojo.
                      const onMesa = p.availableForMesa ?? true;
                      const onDelivery = p.availableForDelivery ?? true;
                      const noChannels = !onMesa && !onDelivery;
                      return (
                        <div className="flex gap-1 mt-1 flex-wrap items-center">
                          {noChannels ? (
                            <span
                              className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-red-100 text-red-800"
                              title={t('noChannelWarningTitle')}
                            >
                              ⚠️ {t('noMenuBadge')}
                            </span>
                          ) : (
                            <>
                              {onMesa && (
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800"
                                  title={t('visibleMesaTitle')}
                                >
                                  🍽️ {t('mesaBadge')}
                                </span>
                              )}
                              {onDelivery && (
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800"
                                  title={t('visibleDeliveryTitle')}
                                >
                                  🚚 {t('deliveryBadge')}
                                </span>
                              )}
                            </>
                          )}
                          {p.tags.map((tag) => (
                            <span key={tag} className="badge badge-info text-[10px]">
                              {tag}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                  <div
                    style={{ width: w.price, maxWidth: w.price }}
                    className="font-medium truncate"
                  >
                    {fmt(Number(p.basePrice), tenantCurrency, tenantCurrencySymbol)}
                  </div>
                  <div
                    style={{ width: w.variants, maxWidth: w.variants }}
                    className="text-mute text-xs truncate"
                  >
                    {t('variantsExtrasShort', { v: p.variants.length, e: p.extras.length })}
                  </div>
                  <div
                    style={{ width: w.available, maxWidth: w.available }}
                    className="flex flex-col gap-1 items-start min-w-0"
                  >
                    <button
                      onClick={() => toggle(p)}
                      className={`badge ${
                        p.isAvailable ? 'badge-ok' : 'badge-mute'
                      } cursor-pointer`}
                    >
                      {p.isAvailable ? t('visible') : t('hidden')}
                    </button>
                    {p.stock !== null && p.stock !== undefined && (
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                          p.stock === 0
                            ? 'bg-red-100 text-red-800'
                            : p.stockAlert !== null && p.stock <= p.stockAlert
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-bg2 text-mute'
                        }`}
                        title={t('stockAvailable')}
                      >
                        📦 {p.stock}
                      </span>
                    )}
                  </div>
                  <div
                    style={{ width: w.actions, maxWidth: w.actions }}
                    className="text-right truncate"
                  >
                    <button
                      className="btn-link text-xs mr-3"
                      onClick={() => setEditing(p)}
                    >
                      {t('edit')}
                    </button>
                    <button
                      className="text-bad text-xs underline"
                      onClick={() => deleteProduct(p.id)}
                    >
                      {t('delete')}
                    </button>
                  </div>
                </div>
              )}
            </SortableList>
          )}
          </div>
            );
          })()}
         </div>
        </div>
      </div>

      {/* A cuántas cartas va el cambio. Sale solo al editar en el MENÚ
          PRINCIPAL y solo si de verdad hay cartas enganchadas: si el negocio
          tiene una sola carta, o el producto está desenganchado, no molesta. */}
      {/* El mismo diálogo pregunta también al CREAR con varias cartas y al
          ELIMINAR un producto que está en otras cartas. */}
      {preguntaAlcance && (() => {
        const n = preguntaAlcance.cartas.length;
        const decidir = (alcance: 'solo-esta' | 'todas') =>
          preguntaAlcance.accion === 'eliminar'
            ? void eliminarProducto(preguntaAlcance.id!, alcance)
            : void guardarProducto(preguntaAlcance.payload, preguntaAlcance.id, alcance);
        const textos = {
          editar: {
            title: t('scopeTitle', { n }),
            help: t('scopeHelp'),
            label: t('scopeCardsLabel'),
            all: t('scopeAll', { n }),
            only: t('scopeOnlyThis'),
          },
          crear: {
            title: t('scopeCreateTitle'),
            help: t('scopeCreateHelp'),
            label: t('scopeCreateCardsLabel'),
            all: t('scopeCreateAll', { n: n + 1 }),
            only: t('scopeCreateOnlyThis'),
          },
          eliminar: {
            title: t('scopeDeleteTitle'),
            help: t('scopeDeleteHelp'),
            label: t('scopeDeleteCardsLabel'),
            all: t('scopeDeleteAll', { n: n + 1 }),
            only: t('scopeDeleteOnlyThis'),
          },
        }[preguntaAlcance.accion];
        return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="p-5 border-b border-line">
              <h2 className="font-bold text-lg m-0">
                {textos.title}
              </h2>
              <p className="text-xs text-mute mt-1 mb-0 leading-relaxed">
                {textos.help}
              </p>
            </div>
            <div className="p-5">
              <div className="text-[11px] uppercase tracking-wider text-mute font-semibold mb-1.5">
                {textos.label}
              </div>
              <div className="text-xs text-ink leading-relaxed max-h-28 overflow-auto">
                {preguntaAlcance.cartas.join(' · ')}
              </div>
            </div>
            <div className="p-5 pt-0 grid gap-2">
              <button
                className={preguntaAlcance.accion === 'eliminar' ? 'btn-ghost text-bad' : 'btn-primary'}
                onClick={() => decidir('todas')}
              >
                {textos.all}
              </button>
              <button
                className="btn-ghost"
                onClick={() => decidir('solo-esta')}
              >
                {textos.only}
              </button>
              <button
                className="text-xs text-mute hover:underline mt-1"
                onClick={() => setPreguntaAlcance(null)}
              >
                {t('cancel')}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {editing && (
        <ProductDrawer
          value={editing}
          onSyncChanged={() => void load()}
          sedes={sedes}
          sedeMenuEnabled={sedeMenuEnabled}
          estiloMenu={estiloMenu}
          colorNegocio={colorNegocio}
          categories={cats}
          adicionales={adicionales}
          mainLabel={mainLabel}
          tenantCurrency={tenantCurrency}
          tenantCurrencySymbol={tenantCurrencySymbol}
          onCancel={() => setEditing(null)}
          onSave={saveProduct}
        />
      )}

      {showAdicionales && (
        <AdicionalesModal
          items={adicionales}
          onClose={() => setShowAdicionales(false)}
          onChange={() => {
            // Editar o borrar un adicional cambia también los productos que lo
            // tienen: sin recargarlos, el editor seguía mostrando el precio viejo.
            void loadAdicionales();
            void load(false, menuActivo);
          }}
          tenantCurrency={tenantCurrency}
          tenantCurrencySymbol={tenantCurrencySymbol}
        />
      )}

      {coverCat && (
        <CoverEditorModal
          target={{
            title: coverCat.name,
            endpoint: `/catalog/categories/${coverCat.id}`,
            initialConfig: coverCat.coverConfig ?? null,
            initialTagline: coverCat.tagline ?? '',
          }}
          onClose={() => setCoverCat(null)}
          onSaved={() => {
            setCoverCat(null);
            load();
            toast(t('coverSaved'), 'success');
          }}
        />
      )}

      {coverRecommendedOpen && (
        <RecommendedCoverModal
          onClose={() => setCoverRecommendedOpen(false)}
          onSaved={() => {
            setCoverRecommendedOpen(false);
            toast(t('recommendedCoverSaved'), 'success');
          }}
        />
      )}

      {popupCat && (
        <PopupEditorModal
          category={popupCat}
          onClose={() => setPopupCat(null)}
          onSaved={() => {
            setPopupCat(null);
            load();
            toast(t('popupSaved'), 'success');
          }}
        />
      )}
    </div>
  );
}

/** CoverEditorModal genérico — sirve para categorías reales y para la
 *  sección virtual "Recomendados". El caller pasa el target con su
 *  endpoint y los valores iniciales; el modal maneja la edición y el
 *  PATCH. Antes era hard-coded a /catalog/categories/:id. */
type CoverTarget = {
  /** Display title en el header del modal. */
  title: string;
  /** Endpoint que recibe el PATCH con `{ coverConfig, tagline }` o el
   *  shape custom resuelto por `payloadShape`. */
  endpoint: string;
  /** Si está, mapea (config, tagline) → body. Default: { coverConfig, tagline }. */
  payloadShape?: (config: SectionCoverConfig | null, tagline: string | null) => any;
  initialConfig: SectionCoverConfig | null;
  initialTagline: string;
};

function CoverEditorModal({
  target,
  onClose,
  onSaved,
}: {
  target: CoverTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('app_menu');
  const [config, setConfig] = useState<SectionCoverConfig | null>(
    target.initialConfig,
  );
  const [tagline, setTagline] = useState(target.initialTagline);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const body = target.payloadShape
        ? target.payloadShape(config, tagline.trim() || null)
        : { coverConfig: config, tagline: tagline.trim() || null };
      await api(target.endpoint, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      onSaved();
    } catch (e: any) {
      toast(e.message || t('couldNotSave'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center overflow-y-auto p-4"
      onClick={onClose}
    >
      <div
        className="bg-bg w-full max-w-5xl rounded-2xl shadow-xl my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-line">
          <div>
            <div className="text-xs text-mute">{t('sectionCover')}</div>
            <h2 className="font-semibold text-lg m-0">{target.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-mute hover:text-ink p-1"
            aria-label={t('close')}
          >
            ✕
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="label">{t('taglineLabel')}</label>
            <input
              type="text"
              className="input"
              placeholder={t('taglinePlaceholder')}
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              maxLength={200}
            />
            <p className="text-[11px] text-mute mt-1">
              {t('taglineHint')}
            </p>
          </div>

          <SectionCoverEditor
            title={target.title}
            tagline={tagline || null}
            value={config}
            onChange={setConfig}
            onUpload={uploadCoverImage}
          />
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line">
          <button
            type="button"
            onClick={() => setConfig(null)}
            className="btn-ghost text-xs"
            title={t('resetToDefaultTitle')}
          >
            {t('resetToDefault')}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="btn-primary"
          >
            {saving ? t('saving') : t('saveCover')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Wrapper que carga el storefront actual para obtener la config inicial
 *  de la sección Recomendados y guarda los cambios contra el endpoint
 *  /storefront (no /catalog/categories). Reutiliza CoverEditorModal vía
 *  su prop `target` genérica. */
function RecommendedCoverModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('app_menu');
  const [initial, setInitial] = useState<{
    config: SectionCoverConfig | null;
    tagline: string;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const sf = await api<{
          recommendedCoverConfig?: SectionCoverConfig | null;
          recommendedTagline?: string | null;
        }>('/storefront');
        setInitial({
          config: sf.recommendedCoverConfig ?? null,
          tagline: sf.recommendedTagline ?? '',
        });
      } catch (e: any) {
        setErr(e?.message || t('couldNotLoadConfig'));
      }
    })();
  }, []);

  if (err) {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        onClick={onClose}
      >
        <div
          className="bg-bg rounded-2xl p-6 max-w-sm text-center space-y-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-2xl">⚠️</div>
          <div className="text-sm">{err}</div>
          <button onClick={onClose} className="btn-primary">
            {t('close')}
          </button>
        </div>
      </div>
    );
  }
  if (!initial) {
    return (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center">
        <div className="text-white text-sm">{t('loading')}</div>
      </div>
    );
  }
  return (
    <CoverEditorModal
      target={{
        title: t('recommended'),
        endpoint: '/storefront',
        // El endpoint /storefront acepta nombres específicos
        // (recommendedCoverConfig + recommendedTagline) en lugar del
        // shape default (coverConfig + tagline). Mapeamos aquí.
        payloadShape: (config, tagline) => ({
          recommendedCoverConfig: config,
          recommendedTagline: tagline,
        }),
        initialConfig: initial.config,
        initialTagline: initial.tagline,
      }}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

// =============================================================
//                 Popup editor modal por categoría
// =============================================================

/** Editor del popup opcional por sección del menú. PATCH al endpoint
 *  /catalog/categories/:id con `{ popupConfig }`. Si todos los campos
 *  están vacíos y el toggle off, manda null para "limpiar" el popup. */
function PopupEditorModal({
  category,
  onClose,
  onSaved,
}: {
  category: Category;
  onClose: () => void;
  onSaved: () => void;
}) {
  const initial: PopupConfig = category.popupConfig ?? {
    enabled: false,
    imageUrl: null,
    title: '',
    description: '',
    buttonText: '',
    buttonUrl: '',
    buttonColor: '#22C55E',
    trigger: 'auto',
    oncePerSession: true,
  };
  const t = useTranslations('app_menu');
  const [cfg, setCfg] = useState<PopupConfig>(initial);
  const [saving, setSaving] = useState(false);

  function patch<K extends keyof PopupConfig>(k: K, v: PopupConfig[K]) {
    setCfg((c) => ({ ...c, [k]: v }));
  }

  async function save() {
    setSaving(true);
    try {
      // Limpieza: si está deshabilitado y sin imagen/texto, mandamos
      // null para borrar el JSON entero. Sino guardamos el shape.
      const isEmpty =
        !cfg.enabled &&
        !cfg.imageUrl &&
        !cfg.title?.trim() &&
        !cfg.description?.trim();
      const body = { popupConfig: isEmpty ? null : cfg };
      await api(`/catalog/categories/${category.id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      onSaved();
    } catch (e: any) {
      toast(e.message || t('couldNotSavePopup'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center overflow-y-auto p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl max-w-3xl w-full my-8 shadow-2xl overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-line flex items-center justify-between gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-mute font-semibold">
              {t('optionalPopup')}
            </div>
            <div className="font-bold text-lg leading-tight">
              {category.name}
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-mute hover:text-ink text-xl leading-none px-2"
          >
            ✕
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-0">
          {/* Form */}
          <div className="p-5 space-y-4 border-r-0 md:border-r border-line">
            <label className="flex items-center gap-3 cursor-pointer p-3 rounded-lg bg-bg2/40">
              <input
                type="checkbox"
                checked={cfg.enabled}
                onChange={(e) => patch('enabled', e.target.checked)}
                className="w-5 h-5 accent-brand"
              />
              <div>
                <div className="font-semibold text-sm">{t('enablePopup')}</div>
                <div className="text-[11px] text-mute leading-snug">
                  {t('enablePopupHint')}
                </div>
              </div>
            </label>

            <div>
              <label className="label">{t('image')}</label>
              <ImageUploader
                value={cfg.imageUrl ?? ''}
                onChange={(url) => patch('imageUrl', url || null)}
                folder="category-popup"
              />
              <div className="text-[10px] text-mute mt-1">
                {t('imageHint')}
              </div>
            </div>

            <div>
              <label className="label">{t('title')}</label>
              <input
                type="text"
                className="input"
                placeholder={t('popupTitlePlaceholder')}
                maxLength={80}
                value={cfg.title ?? ''}
                onChange={(e) => patch('title', e.target.value)}
              />
            </div>

            <div>
              <label className="label">{t('description')}</label>
              <textarea
                className="input min-h-[80px]"
                placeholder={t('popupDescriptionPlaceholder')}
                maxLength={400}
                value={cfg.description ?? ''}
                onChange={(e) => patch('description', e.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label">{t('buttonText')}</label>
                <input
                  type="text"
                  className="input"
                  placeholder={t('buttonTextPlaceholder')}
                  maxLength={30}
                  value={cfg.buttonText ?? ''}
                  onChange={(e) => patch('buttonText', e.target.value)}
                />
              </div>
              <div>
                <label className="label">{t('buttonColor')}</label>
                <div className="flex gap-2 items-center">
                  <input
                    type="color"
                    value={cfg.buttonColor || '#22C55E'}
                    onChange={(e) => patch('buttonColor', e.target.value)}
                    className="w-10 h-10 rounded-md border border-line cursor-pointer flex-none"
                  />
                  <input
                    type="text"
                    className="input font-mono text-xs"
                    value={cfg.buttonColor ?? ''}
                    onChange={(e) => patch('buttonColor', e.target.value)}
                    placeholder="#22C55E"
                    maxLength={20}
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="label">{t('buttonUrl')}</label>
              <input
                type="url"
                className="input"
                placeholder={t('buttonUrlPlaceholder')}
                value={cfg.buttonUrl ?? ''}
                onChange={(e) => patch('buttonUrl', e.target.value)}
              />
              <div className="text-[10px] text-mute mt-1">
                {t('buttonUrlHint')}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-line">
              <div className="text-xs font-semibold uppercase tracking-wider text-mute">
                {t('behavior')}
              </div>
              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  name="trigger"
                  checked={(cfg.trigger ?? 'auto') === 'auto'}
                  onChange={() => patch('trigger', 'auto')}
                  className="mt-1 accent-brand"
                />
                <div>
                  <div className="font-medium">{t('openAutomatically')}</div>
                  <div className="text-[11px] text-mute">
                    {t('openAutomaticallyHint')}
                  </div>
                </div>
              </label>
              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  name="trigger"
                  checked={cfg.trigger === 'click'}
                  onChange={() => patch('trigger', 'click')}
                  className="mt-1 accent-brand"
                />
                <div>
                  <div className="font-medium">{t('onlyOnTapBanner')}</div>
                  <div className="text-[11px] text-mute">
                    {t('onlyOnTapBannerHint')}
                  </div>
                </div>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-sm pt-2">
                <input
                  type="checkbox"
                  checked={cfg.oncePerSession ?? true}
                  onChange={(e) => patch('oncePerSession', e.target.checked)}
                  className="w-4 h-4 accent-brand"
                />
                <span>{t('oncePerSession')}</span>
              </label>

              {(cfg.trigger ?? 'auto') === 'auto' && (
                <>
                  <label className="flex items-start gap-2 cursor-pointer text-sm pt-2">
                    <input
                      type="checkbox"
                      checked={cfg.triggerImmediate ?? false}
                      onChange={(e) => patch('triggerImmediate', e.target.checked)}
                      className="mt-1 w-4 h-4 accent-brand"
                    />
                    <div>
                      <div className="font-medium">{t('appearImmediately')}</div>
                      <div className="text-[11px] text-mute">
                        {t('appearImmediatelyHint')}
                      </div>
                    </div>
                  </label>

                  <div className="pt-2">
                    <label className="label text-xs">
                      {t('delayLabel', { seconds: cfg.delaySeconds ?? 0 })}
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={20}
                      step={1}
                      value={cfg.delaySeconds ?? 0}
                      onChange={(e) => patch('delaySeconds', Number(e.target.value))}
                      className="w-full"
                    />
                    <div className="text-[11px] text-mute">
                      {t('delayHint')}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Preview */}
          <div className="bg-gradient-to-b from-bg2/50 to-bg2 p-5 flex flex-col items-center">
            <div className="text-[10px] uppercase tracking-wider text-mute font-semibold mb-3">
              {t('preview')}
            </div>
            <PopupPreview cfg={cfg} />
            {!cfg.enabled && (
              <div className="mt-3 text-[10px] text-mute italic text-center">
                {t('popupDisabledNotice')}
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-3 border-t border-line flex items-center justify-end gap-2 bg-bg2/30">
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost text-sm"
            disabled={saving}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="btn-primary text-sm"
          >
            {saving ? t('saving') : t('savePopup')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Mock visual del popup tal como se verá en el storefront público.
 *  Frame mini-iPhone para dar contexto del tamaño. */
function PopupPreview({ cfg }: { cfg: PopupConfig }) {
  const t = useTranslations('app_menu');
  const hasContent =
    cfg.imageUrl ||
    cfg.title?.trim() ||
    cfg.description?.trim();
  return (
    <div className="bg-white rounded-2xl shadow-xl max-w-[260px] w-full overflow-hidden">
      {cfg.imageUrl ? (
        <img
          src={cfg.imageUrl}
          alt=""
          className="w-full max-h-[180px] object-cover"
        />
      ) : (
        <div className="w-full h-[120px] bg-bg2 flex items-center justify-center text-mute text-xs">
          {t('noImagePlaceholder')}
        </div>
      )}
      <div className="p-4 space-y-2">
        {cfg.title?.trim() ? (
          <div className="font-bold text-sm leading-tight">{cfg.title}</div>
        ) : (
          <div className="font-bold text-sm text-mute italic">
            {t('popupTitlePreviewPlaceholder')}
          </div>
        )}
        {cfg.description?.trim() && (
          <div className="text-xs text-mute leading-snug whitespace-pre-line">
            {cfg.description}
          </div>
        )}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button className="text-[11px] px-2 py-1.5 rounded-md text-mute" disabled>
            {t('close')}
          </button>
          {cfg.buttonText?.trim() && cfg.buttonUrl?.trim() && (
            <button
              className="text-[11px] font-semibold px-3 py-1.5 rounded-md text-white shadow-sm"
              style={{ background: cfg.buttonColor || '#22C55E' }}
              disabled
            >
              {cfg.buttonText}
            </button>
          )}
        </div>
      </div>
      {!hasContent && (
        <div className="px-4 pb-3 text-[10px] text-mute italic text-center">
          {t('completeFieldsToPreview')}
        </div>
      )}
    </div>
  );
}

function AdicionalesModal({
  items,
  onClose,
  onChange,
  tenantCurrency,
  tenantCurrencySymbol,
}: {
  items: Adicional[];
  onClose: () => void;
  onChange: () => void;
  tenantCurrency: string;
  tenantCurrencySymbol: string | null;
}) {
  const t = useTranslations('app_menu');
  // editingId === null → form de creación; con id → form de edición
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', price: 0 });
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return;
    setBusy(true);
    try {
      if (editingId) {
        const r = await api<{ productosActualizados?: number }>(`/catalog/adicionales/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(form),
        });
        // El cambio también llega a los productos que ya lo tenían: decir en
        // cuántos, para que el negocio no tenga que ir a revisarlos uno a uno.
        const n = r?.productosActualizados ?? 0;
        toast(n > 0 ? t('addonUpdatedInProducts', { count: n }) : t('addonUpdated'), 'success');
      } else {
        await api('/catalog/adicionales', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        toast(t('addonCreated'), 'success');
      }
      setForm({ name: '', price: 0 });
      setEditingId(null);
      onChange();
    } catch (e: any) {
      toast(e.message || t('couldNotSave'), 'error');
    } finally {
      setBusy(false);
    }
  }

  function startEdit(a: Adicional) {
    setEditingId(a.id);
    setForm({ name: a.name, price: Number(a.price) });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm({ name: '', price: 0 });
  }

  async function remove(id: string) {
    if (!confirm(t('confirmDeleteAddon'))) return;
    try {
      await api(`/catalog/adicionales/${id}`, { method: 'DELETE' });
      if (editingId === id) cancelEdit();
      onChange();
    } catch (e: any) {
      toast(e.message || t('couldNotDelete'), 'error');
    }
  }

  return (
    <div
      className="fixed inset-0 bg-ink/50 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-bg rounded-2xl shadow-xl max-w-md w-full max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-line flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-base m-0">{t('addons')}</h3>
            <p className="text-xs text-mute mt-0.5">
              {t('addonsLibraryHint')}
            </p>
          </div>
          <button onClick={onClose} className="text-mute hover:text-ink p-1" title={t('close')}>
            ✕
          </button>
        </div>

        <form onSubmit={submit} className="px-5 py-3 border-b border-line flex gap-2">
          <input
            className="input flex-1 min-w-0"
            placeholder={t('addonNamePlaceholder')}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <input
            type="text"
            inputMode="decimal"
            className="input w-28"
            placeholder={t('price')}
            value={form.price}
            onChange={(e) =>
              setForm({ ...form, price: parsePriceInput(e.target.value) ?? 0 })
            }
          />
          <button className="btn-primary" disabled={busy} title={editingId ? t('saveChanges') : t('add')}>
            <Icon name={editingId ? 'check' : 'plus'} />
          </button>
          {editingId && (
            <button type="button" className="btn-ghost" onClick={cancelEdit} title={t('cancelEdit')}>
              ✕
            </button>
          )}
        </form>

        <div className="flex-1 overflow-y-auto px-5 py-2">
          {items.length === 0 ? (
            <div className="text-center text-mute text-sm py-8">
              {t('noAddonsYet')}
            </div>
          ) : (
            items.map((a) => (
              <div
                key={a.id}
                className={`flex items-center gap-2 py-2 border-b border-line2 last:border-0 ${
                  editingId === a.id ? 'bg-brand-soft/40 -mx-5 px-5' : ''
                }`}
              >
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{a.name}</div>
                  <div className="text-xs text-mute">{fmt(Number(a.price), tenantCurrency, tenantCurrencySymbol)}</div>
                </div>
                <button
                  className="text-mute hover:text-brand p-1"
                  onClick={() => startEdit(a)}
                  title={t('edit')}
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  className="text-mute hover:text-bad p-1"
                  onClick={() => remove(a.id)}
                  title={t('delete')}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function ProductDrawer({
  value,
  categories,
  adicionales,
  mainLabel,
  tenantCurrency,
  tenantCurrencySymbol,
  onCancel,
  onSave,
  onSyncChanged,
  sedes,
  sedeMenuEnabled,
  estiloMenu,
  colorNegocio,
}: {
  /** Estilo de la carta pública (null mientras carga). */
  estiloMenu: EstiloDeMenu | null;
  /** Color del negocio, el mismo que pinta el menú público. */
  colorNegocio: string;
  value: Partial<Product>;
  /** Se llama tras enganchar/desenganchar, para recargar el catalogo. */
  onSyncChanged?: () => void;
  /** Las sedes del negocio. Con menos de dos, el bloque ni se pinta. */
  sedes: { id: string; name: string }[];
  /** Interruptor del menu por sede. Lo enciende casa, negocio por negocio. */
  sedeMenuEnabled: boolean;
  categories: Category[];
  adicionales: Adicional[];
  mainLabel: string;
  tenantCurrency: string;
  tenantCurrencySymbol: string | null;
  onCancel: () => void;
  onSave: (p: Partial<Product>) => void;
}) {
  const t = useTranslations('app_menu');
  const [form, setForm] = useState<Partial<Product>>(value);
  /**
   * El TEXTO de las etiquetas mientras se escribe.
   *
   * EL FALLO (2026-09-14, Humberto): «en etiquetas separadas por coma no deja
   * poner la coma». El input pintaba `tags.join(', ')` y en cada tecla
   * reconstruía el array con `.filter(Boolean)`. Al escribir la coma, el
   * `split` daba `['NEW','']`, el filtro tiraba el hueco y el valor volvía a
   * pintarse como «NEW» — la coma desaparecía en el mismo momento de
   * escribirla, y nunca se llegaba a la segunda etiqueta.
   *
   * Se separa lo que se ESCRIBE de lo que se GUARDA: el input enseña el texto
   * tal cual, y `form.tags` sigue recibiendo el array ya limpio para guardar.
   */
  const [tagsTexto, setTagsTexto] = useState<string>(
    (value.tags ?? []).join(', '),
  );

  const [sincronizando, setSincronizando] = useState(false);

  function update<K extends keyof Product>(k: K, v: any) {
    setForm({ ...form, [k]: v });
  }

  /**
   * Engancha o desengancha del original.
   *
   * Se guarda al instante, no al pulsar «Guardar»: al enganchar el backend
   * trae los datos del original, y el formulario tiene que reflejarlos ya —
   * si no, guardar despues volveria a pisarlos con lo que habia en pantalla.
   */
  async function cambiarSync(sync: boolean) {
    if (!form.id) return;
    setSincronizando(true);
    try {
      const r = await api<Product>(`/catalog/products/${form.id}/sync`, {
        method: 'PATCH',
        body: JSON.stringify({ sync }),
      });
      setForm(r);
      toast(
        sync
          ? 'Sincronizado: ahora sigue al menú principal'
          : 'Desenganchado: este producto va por libre',
        'success',
      );
      onSyncChanged?.();
    } catch (e: any) {
      toast(e?.message || 'No se pudo cambiar', 'error');
    } finally {
      setSincronizando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex">
      <div className="flex-1 bg-ink/50" onClick={onCancel} />
      <div className="w-full max-w-md bg-white h-full overflow-auto p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">
            {form.id ? t('editProduct') : t('newProduct')}
          </h2>
          <button onClick={onCancel} className="text-mute hover:text-ink">
            ✕
          </button>
        </div>

        <div className="space-y-3">
          {/* Sincronia con el menu original.
              Solo aparece en productos que salieron de duplicar otra carta.
              Va ARRIBA porque cambia el significado de todo lo de abajo: si
              esta sincronizado, editar el precio aqui lo pisa el original en
              el proximo cambio. */}
          {form.sourceProductId && (
            <div
              className={`rounded-lg border p-3 ${
                form.syncWithSource
                  ? 'border-brand/40 bg-brand/5'
                  : 'border-line bg-bg2'
              }`}
            >
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!form.syncWithSource}
                  disabled={sincronizando}
                  onChange={(e) => void cambiarSync(e.target.checked)}
                  className="mt-0.5"
                />
                <div className="min-w-0">
                  <div className="text-sm font-semibold">
                    Sigue al menú principal
                  </div>
                  <div className="text-[11px] text-mute leading-snug mt-0.5">
                    {form.syncWithSource ? (
                      <>
                        El <b>nombre, precio, foto, variantes y extras</b> se
                        copian solos desde «{form.sourceProduct?.name ?? 'el original'}».
                        Lo que cambies aquí de eso se perderá en el próximo
                        cambio de allá.
                        <div className="mt-1">
                          Lo que <b>sí</b> es de esta carta: si está visible,
                          mesa/domicilio, destacado, orden y stock.
                        </div>
                      </>
                    ) : (
                      <>
                        Este producto va por libre. Los cambios del menú
                        principal ya no le llegan.
                      </>
                    )}
                  </div>
                </div>
              </label>
            </div>
          )}

          <div>
            <label className="label">{t('name')}</label>
            <input
              className="input"
              value={form.name ?? ''}
              onChange={(e) => update('name', e.target.value)}
            />
          </div>
          <div>
            <label className="label">{t('categoryOptional')}</label>
            <select
              className="input"
              value={form.categoryId ?? ''}
              onChange={(e) =>
                update('categoryId', e.target.value === '' ? null : e.target.value)
              }
            >
              {/* Bloque 2 (2026-06-12): "" = sin categoría. El storefront
                  renderiza productos sin categoría en una sección "Otros"
                  al final, sin layout especial. */}
              <option value="">{t('noCategoryOption')}</option>
              {categories
                .filter((c) => !c.parentId)
                .flatMap((root) => {
                  const subs = categories.filter((s) => s.parentId === root.id);
                  return [
                    <option key={root.id} value={root.id}>
                      {root.name}
                    </option>,
                    ...subs.map((s) => (
                      <option key={s.id} value={s.id}>
                        ↳ {root.name} / {s.name}
                      </option>
                    )),
                  ];
                })}
            </select>
            {form.categoryId &&
              categories.find((c) => c.id === form.categoryId)?.parentId && (
                <div className="text-[11px] text-mute mt-1">
                  {t('subsectionAssignedHint')}
                </div>
              )}
          </div>
          <div>
            <label className="label">{t('priceType')}</label>
            <div className="grid grid-cols-2 gap-2 mb-3">
              {(['FIXED', 'RANGE'] as const).map((mode) => {
                const active = (form.priceMode ?? 'FIXED') === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      update('priceMode', mode);
                      if (mode === 'FIXED') update('priceMax', null);
                    }}
                    className={`px-3 py-2 rounded-md text-sm font-semibold border-2 transition ${
                      active
                        ? 'border-brand bg-brand/10 text-brand'
                        : 'border-line bg-white text-mute hover:border-mute'
                    }`}
                  >
                    {mode === 'FIXED' ? t('fixedPrice') : t('rangePrice')}
                  </button>
                );
              })}
            </div>
            {(form.priceMode ?? 'FIXED') === 'FIXED' ? (
              <div>
                <label className="label">{t('basePrice')}</label>
                <input
                  type="text"
                  inputMode="decimal"
                  className="input"
                  value={form.basePrice ?? 0}
                  onChange={(e) =>
                    update('basePrice', parsePriceInput(e.target.value) ?? 0)
                  }
                />
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">{t('minimum')}</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="input"
                    value={form.basePrice ?? 0}
                    onChange={(e) =>
                      update('basePrice', parsePriceInput(e.target.value) ?? 0)
                    }
                  />
                </div>
                <div>
                  <label className="label">{t('maximum')}</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="input"
                    value={form.priceMax ?? ''}
                    onChange={(e) =>
                      update(
                        'priceMax',
                        e.target.value === '' ? null : parsePriceInput(e.target.value),
                      )
                    }
                    placeholder={t('upToPlaceholder')}
                  />
                </div>
                <div className="col-span-2 text-[11px] text-mute">
                  {t('shownAs')}{' '}
                  <strong>
                    {fmt(Number(form.basePrice ?? 0), tenantCurrency, tenantCurrencySymbol)} —{' '}
                    {form.priceMax != null
                      ? fmt(Number(form.priceMax), tenantCurrency, tenantCurrencySymbol)
                      : '?'}
                  </strong>
                  {t('cartUsesMinimum')}
                </div>
              </div>
            )}
          </div>
          <div>
            <label className="label">{t('description')}</label>
            <textarea
              className="input"
              value={form.description ?? ''}
              onChange={(e) => update('description', e.target.value)}
            />
          </div>
          <div>
            <label className="label">{t('productImage')}</label>
            <ImageUploader
              value={form.imageUrl}
              onChange={(url) => update('imageUrl', url)}
              folder="products"
            />
          </div>
          <div>
            {/* div y no <label>: un <label> con un botón dentro le pasa el
                clic al botón, y tocar el texto abría la vista previa. */}
            <div className="label flex items-center">
              {t('tagsLabel')}
              <EtiquetasVistaPrevia
                tags={form.tags ?? []}
                estilo={estiloMenu}
                color={colorNegocio}
                destacado={!!form.isRecommended}
                nombre={form.name ?? ''}
                precio={fmt(Number(form.basePrice) || 0, tenantCurrency, tenantCurrencySymbol)}
                imagen={form.imageUrl ?? null}
              />
            </div>
            <input
              className="input"
              value={tagsTexto}
              onChange={(e) => {
                // Lo escrito se conserva tal cual —comas y espacios incluidos—
                // y en paralelo se guarda el array ya limpio.
                setTagsTexto(e.target.value);
                update(
                  'tags',
                  e.target.value
                    .split(',')
                    .map((tag) => tag.trim())
                    .filter(Boolean),
                );
              }}
              // Al salir del campo se ordena lo escrito: sin comas de más ni
              // espacios sueltos. Durante la escritura no se toca nada.
              onBlur={() => setTagsTexto((form.tags ?? []).join(', '))}
              placeholder={t('tagsPlaceholder')}
            />
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 cursor-pointer hover:bg-amber-100 transition">
            <input
              type="checkbox"
              checked={!!form.isRecommended}
              onChange={(e) => update('isRecommended', e.target.checked)}
              className="mt-0.5"
            />
            <div className="flex-1">
              <div className="text-sm font-semibold flex items-center gap-1.5">
                ⭐ {t('highlightAsRecommended')}
              </div>
              <div className="text-xs text-mute mt-0.5">
                {t('recommendedHint', { label: mainLabel.toLowerCase() })}
              </div>
            </div>
          </label>

          {/* Visibilidad por canal (separación menú mesa vs delivery, 2026-06-06). */}
          <fieldset className="border border-line rounded-lg p-3">
            <legend className="px-1 text-xs font-semibold text-mute">
              {t('visibilityInPublicMenus')}
            </legend>
            {(() => {
              const onMesa = form.availableForMesa ?? true;
              const onDelivery = form.availableForDelivery ?? true;
              const noChannels = !onMesa && !onDelivery;
              return (
                <>
                  <label className="flex items-start gap-2.5 py-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onMesa}
                      onChange={(e) =>
                        update('availableForMesa', e.target.checked)
                      }
                      className="mt-0.5"
                    />
                    <div className="flex-1">
                      <div className="text-sm font-semibold">
                        🍽️ {t('availableInMesaMenu')}
                      </div>
                      <div className="text-xs text-mute mt-0.5">
                        {t('availableInMesaHintPre')} <code>/m/&lt;slug&gt;</code> {t('availableInMesaHintPost')}
                      </div>
                    </div>
                  </label>
                  <label className="flex items-start gap-2.5 py-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={onDelivery}
                      onChange={(e) =>
                        update('availableForDelivery', e.target.checked)
                      }
                      className="mt-0.5"
                    />
                    <div className="flex-1">
                      <div className="text-sm font-semibold">
                        🚚 {t('availableInDeliveryMenu')}
                      </div>
                      <div className="text-xs text-mute mt-0.5">
                        {t('availableInDeliveryHintPre')} <code>/d/&lt;slug&gt;</code> {t('availableInDeliveryHintPost')}
                      </div>
                    </div>
                  </label>
                  {noChannels && (
                    <div className="mt-2 rounded-md bg-red-50 border border-red-200 px-2.5 py-1.5 text-xs text-red-800">
                      ⚠️ {t('noChannelWarning')}
                    </div>
                  )}
                </>
              );
            })()}
          </fieldset>

          {/* SEDES. Solo si el negocio tiene más de una: los 69 de un solo
              local no tienen por qué ver esto, y de los que tienen varias,
              25 de 26 comparten carta y les vale «Todas las sedes» sin tocar
              nada nunca. */}
          {sedeMenuEnabled && sedes.length > 1 && (
            <fieldset className="border border-line rounded-lg p-3">
              <legend className="px-1 text-xs font-semibold text-mute">
                ¿En qué sedes se vende?
              </legend>
              {(() => {
                const modo = form.locationMode ?? 'TODAS';
                const filas = form.productLocations ?? [];
                const filaDe = (id: string) =>
                  filas.find((f) => f.locationId === id);
                const cambiar = (
                  id: string,
                  campo:
                    | 'selected'
                    | 'price'
                    | 'isAvailable'
                    | 'imageUrl'
                    | 'description',
                  valor: unknown,
                ) => {
                  const otras = filas.filter((f) => f.locationId !== id);
                  const actual = filaDe(id) ?? {
                    locationId: id,
                    selected: true,
                    price: null,
                    isAvailable: null,
                    stock: null,
                    imageUrl: null,
                    description: null,
                  };
                  update('productLocations', [
                    ...otras,
                    { ...actual, [campo]: valor },
                  ] as never);
                };
                return (
                  <>
                    <label className="flex items-start gap-2.5 py-1.5 cursor-pointer">
                      <input
                        type="radio"
                        checked={modo === 'TODAS'}
                        onChange={() => update('locationMode', 'TODAS' as never)}
                        className="mt-0.5"
                      />
                      <div className="flex-1">
                        <div className="text-sm font-semibold">Todas las sedes</div>
                        <div className="text-xs text-mute mt-0.5">
                          También las que abras más adelante. No tendrás que
                          acordarte de añadirlo.
                        </div>
                      </div>
                    </label>
                    <label className="flex items-start gap-2.5 py-1.5 cursor-pointer">
                      <input
                        type="radio"
                        checked={modo === 'SELECCIONADAS'}
                        onChange={() =>
                          update('locationMode', 'SELECCIONADAS' as never)
                        }
                        className="mt-0.5"
                      />
                      <div className="flex-1">
                        <div className="text-sm font-semibold">
                          Solo en las que marque
                        </div>
                        <div className="text-xs text-mute mt-0.5">
                          Una sede nueva no lo venderá hasta que la marques.
                        </div>
                      </div>
                    </label>

                    <div className="mt-2 space-y-1.5">
                      {sedes.map((sede) => {
                        const f = filaDe(sede.id);
                        const marcada =
                          modo === 'TODAS' ? true : (f?.selected ?? false);
                        return (
                          <div
                            key={sede.id}
                            className="rounded-md border border-line px-2.5 py-1.5"
                          >
                            <div className="flex items-center gap-2">
                            {modo === 'SELECCIONADAS' && (
                              <input
                                type="checkbox"
                                checked={marcada}
                                onChange={(e) =>
                                  cambiar(sede.id, 'selected', e.target.checked)
                                }
                              />
                            )}
                            <span
                              className={`flex-1 text-sm truncate ${
                                marcada ? '' : 'text-mute line-through'
                              }`}
                              title={sede.name}
                            >
                              {sede.name}
                            </span>
                            {marcada && (
                              <>
                                <input
                                  type="number"
                                  className="input h-8 w-28 text-sm"
                                  placeholder="mismo precio"
                                  value={
                                    f?.price === null || f?.price === undefined
                                      ? ''
                                      : String(f.price)
                                  }
                                  onChange={(e) =>
                                    cambiar(
                                      sede.id,
                                      'price',
                                      e.target.value === ''
                                        ? null
                                        : Number(e.target.value),
                                    )
                                  }
                                />
                                <label
                                  className="flex items-center gap-1 text-xs text-mute cursor-pointer whitespace-nowrap"
                                  title="Marcar como agotado solo en esta sede"
                                >
                                  <input
                                    type="checkbox"
                                    checked={f?.isAvailable === false}
                                    onChange={(e) =>
                                      cambiar(
                                        sede.id,
                                        'isAvailable',
                                        e.target.checked ? false : null,
                                      )
                                    }
                                  />
                                  agotado
                                </label>
                              </>
                            )}
                            </div>

                            {/* La misma hamburguesa se sirve en cesta en una
                                sede y en plato en la otra. Va plegado porque
                                casi nadie lo usa y Revent tiene 18 sedes:
                                desplegado, el modal no cabe en la pantalla. */}
                            {marcada && (
                              <details className="mt-1.5">
                                <summary className="text-xs text-mute cursor-pointer select-none">
                                  Foto y texto propios de esta sede
                                  {f?.imageUrl || f?.description
                                    ? ' · personalizado'
                                    : ''}
                                </summary>
                                <div className="grid gap-3 mt-2 sm:grid-cols-2">
                                  <div>
                                    <label className="label">Foto</label>
                                    <ImageUploader
                                      value={f?.imageUrl ?? ''}
                                      onChange={(url) =>
                                        cambiar(sede.id, 'imageUrl', url || null)
                                      }
                                      folder="products"
                                    />
                                    <p className="text-xs text-mute mt-1">
                                      Sin foto aquí se usa la del producto.
                                    </p>
                                  </div>
                                  <div>
                                    <label className="label">Descripción</label>
                                    <textarea
                                      className="input"
                                      rows={3}
                                      placeholder="la misma del producto"
                                      value={f?.description ?? ''}
                                      onChange={(e) =>
                                        cambiar(
                                          sede.id,
                                          'description',
                                          e.target.value,
                                        )
                                      }
                                    />
                                    <p className="text-xs text-mute mt-1">
                                      Bórrala para volver a la del producto.
                                    </p>
                                  </div>
                                </div>
                              </details>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div className="text-xs text-mute mt-2">
                      Deja el precio en blanco para cobrar el mismo de arriba.
                      Los cambios en el menú tardan hasta 3 minutos en verse.
                    </div>
                  </>
                );
              })()}
            </fieldset>
          )}

          <fieldset className="border border-line rounded-lg p-3">
            <legend className="px-1 text-xs font-semibold text-mute">
              {t('inventoryOptional')}
            </legend>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={form.stock !== null && form.stock !== undefined}
                onChange={(e) =>
                  update('stock', e.target.checked ? 0 : null)
                }
              />
              <span>{t('trackStock')}</span>
            </label>
            {form.stock !== null && form.stock !== undefined && (
              <div className="grid grid-cols-2 gap-2 mt-3">
                <div>
                  <label className="label">{t('stockAvailable')}</label>
                  <input
                    type="number"
                    min="0"
                    className="input"
                    value={form.stock ?? 0}
                    onChange={(e) =>
                      update('stock', Math.max(0, Number(e.target.value)))
                    }
                  />
                </div>
                <div>
                  <label className="label">{t('alertAtLabel')}</label>
                  <input
                    type="number"
                    min="0"
                    className="input"
                    placeholder={t('optional')}
                    value={form.stockAlert ?? ''}
                    onChange={(e) =>
                      update(
                        'stockAlert',
                        e.target.value === '' ? null : Number(e.target.value),
                      )
                    }
                  />
                </div>
                <div className="col-span-2 text-[11px] text-mute">
                  💡 {t('stockAutoDeductHint')}
                </div>
              </div>
            )}
          </fieldset>

          <fieldset className="border border-line rounded-lg p-3">
            <legend className="px-1 text-xs font-semibold text-mute flex items-center gap-1.5">
              {t('variants')} (
              <input
                className="bg-transparent border-b border-dashed border-line focus:border-brand outline-none text-xs font-semibold w-24 px-0.5"
                placeholder={t('sizesPlaceholder')}
                value={form.variants?.[0]?.groupName ?? ''}
                onChange={(e) => {
                  const label = e.target.value;
                  const arr = (form.variants ?? []).map((v) => ({
                    ...v,
                    groupName: label,
                  }));
                  update('variants', arr);
                }}
                title={t('editGroupNameTitle')}
              />
              )
            </legend>

            {/* Toggle: cómo se interpreta el precio de cada opción/tamaño.
                DELTA (default) = suma al base · ABSOLUTE = precio propio total. */}
            <div className="mb-2">
              <div className="text-[11px] font-semibold text-mute mb-1">
                {t('variantPriceModeLabel')}
              </div>
              <div className="inline-flex rounded-lg border border-line overflow-hidden text-xs">
                <button
                  type="button"
                  className={`px-3 py-1.5 transition ${
                    (form.variantPriceMode ?? 'DELTA') === 'DELTA'
                      ? 'bg-brand text-white'
                      : 'bg-white text-mute hover:bg-bg2'
                  }`}
                  onClick={() => update('variantPriceMode', 'DELTA')}
                >
                  {t('variantModeDelta')}
                </button>
                <button
                  type="button"
                  className={`px-3 py-1.5 transition border-l border-line ${
                    (form.variantPriceMode ?? 'DELTA') === 'ABSOLUTE'
                      ? 'bg-brand text-white'
                      : 'bg-white text-mute hover:bg-bg2'
                  }`}
                  onClick={() => update('variantPriceMode', 'ABSOLUTE')}
                >
                  {t('variantModeAbsolute')}
                </button>
              </div>
              <p className="text-[10px] text-mute mt-1 leading-snug">
                {(form.variantPriceMode ?? 'DELTA') === 'ABSOLUTE'
                  ? t('variantModeAbsoluteHint')
                  : t('variantModeDeltaHint')}
              </p>
            </div>

            {(form.variants ?? []).map((v, i) => (
              <div key={i} className="flex gap-2 mb-2">
                <input
                  className="input flex-1 min-w-0"
                  placeholder={t('variantNamePlaceholder')}
                  value={v.name}
                  onChange={(e) => {
                    const arr = [...(form.variants ?? [])];
                    arr[i] = { ...v, name: e.target.value };
                    update('variants', arr);
                  }}
                />
                <input
                  type="text"
                  inputMode="decimal"
                  className="input w-28"
                  placeholder={
                    (form.variantPriceMode ?? 'DELTA') === 'ABSOLUTE'
                      ? t('absolutePricePlaceholder')
                      : t('plusPricePlaceholder')
                  }
                  value={v.priceDelta}
                  onChange={(e) => {
                    const arr = [...(form.variants ?? [])];
                    arr[i] = {
                      ...v,
                      priceDelta: parsePriceInput(e.target.value) ?? 0,
                    };
                    update('variants', arr);
                  }}
                />
                <button
                  className="btn-danger px-3"
                  onClick={() => {
                    const arr = [...(form.variants ?? [])];
                    arr.splice(i, 1);
                    update('variants', arr);
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
            <button
              className="btn-link text-xs"
              onClick={() => {
                const groupName = form.variants?.[0]?.groupName ?? 'Tamaño';
                update('variants', [
                  ...(form.variants ?? []),
                  { name: '', priceDelta: 0, groupName },
                ]);
              }}
            >
              {t('addVariant')}
            </button>

            {/* Cuantas variantes puede marcar el cliente.
                Por defecto elige UNA (tamano: pequeno / mediano / grande).
                Subiendolo, las variantes pasan a ser casillas: "elige 2 salsas
                de estas 5". Solo tiene sentido cuando las opciones SUMAN al
                precio base: si cada una define su precio final, sumar dos no
                significa nada, y por eso ahi no se ofrece. */}
            {(form.variantPriceMode ?? 'DELTA') === 'DELTA' ? (
              <div className="mt-3 pt-3 border-t border-line">
                <label className="text-[11px] font-semibold text-mute block mb-1">
                  {t('maxVariantsLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    step={1}
                    className="input w-24"
                    placeholder="1"
                    value={form.maxVariantsTotal ?? ''}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      // Vacio o 1 = "elige una", que es el comportamiento por
                      // defecto. Se manda null para que el backend lo limpie.
                      const n = Math.max(1, Math.floor(Number(v) || 1));
                      update('maxVariantsTotal', v === '' || n <= 1 ? null : n);
                    }}
                  />
                  <span className="text-[11px] text-mute">
                    {form.maxVariantsTotal && form.maxVariantsTotal > 1
                      ? t('maxVariantsMulti', { n: form.maxVariantsTotal })
                      : t('maxVariantsSingle')}
                  </span>
                </div>
              </div>
            ) : (
              <p className="mt-3 pt-3 border-t border-line text-[11px] text-mute leading-snug">
                {t('maxVariantsAbsoluteHint')}
              </p>
            )}
          </fieldset>

          <fieldset className="border border-line rounded-lg p-3">
            <legend className="px-1 text-xs font-semibold text-mute">{t('extras')}</legend>

            {adicionales.length > 0 && (
              <div className="mb-3 p-2 rounded-lg bg-bg2">
                <div className="text-[10px] uppercase tracking-wider text-mute font-semibold mb-1.5">
                  {t('fromLibrary')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {adicionales.map((a) => {
                    const checked = (form.extras ?? []).some(
                      (e) => e.name === a.name && Number(e.price) === Number(a.price),
                    );
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => {
                          const arr = [...(form.extras ?? [])];
                          if (checked) {
                            const idx = arr.findIndex(
                              (e) => e.name === a.name && Number(e.price) === Number(a.price),
                            );
                            if (idx >= 0) arr.splice(idx, 1);
                          } else {
                            arr.push({ name: a.name, price: Number(a.price) });
                          }
                          update('extras', arr);
                        }}
                        className={`px-2.5 py-1 rounded-full text-xs border transition ${
                          checked
                            ? 'bg-brand text-white border-brand'
                            : 'bg-white border-line hover:border-brand'
                        }`}
                      >
                        {checked ? '✓ ' : '+ '}
                        {a.name}{' '}
                        <span className={checked ? 'opacity-80' : 'text-mute'}>
                          {fmt(Number(a.price), tenantCurrency, tenantCurrencySymbol)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {(form.extras ?? []).map((e, i) => (
              <div key={i} className="flex gap-2 mb-2">
                <input
                  className="input flex-1 min-w-0"
                  placeholder={t('extraNamePlaceholder')}
                  value={e.name}
                  onChange={(ev) => {
                    const arr = [...(form.extras ?? [])];
                    arr[i] = { ...e, name: ev.target.value };
                    update('extras', arr);
                  }}
                />
                <input
                  type="number"
                  className="input w-28"
                  placeholder={t('price')}
                  value={e.price}
                  onChange={(ev) => {
                    const arr = [...(form.extras ?? [])];
                    arr[i] = { ...e, price: Number(ev.target.value) };
                    update('extras', arr);
                  }}
                />
                <button
                  className="btn-danger px-3"
                  onClick={() => {
                    const arr = [...(form.extras ?? [])];
                    arr.splice(i, 1);
                    update('extras', arr);
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
            <button
              className="btn-link text-xs"
              onClick={() =>
                update('extras', [...(form.extras ?? []), { name: '', price: 0 }])
              }
            >
              {t('addExtra')}
            </button>

            {/* Tope de extras. Un producto puede ofrecer 20 ingredientes y
                permitir solo 5: sin este limite el cliente elige 10 y al
                negocio le toca explicarle por telefono por que no.
                SIEMPRE visible, aunque el producto no tenga extras todavia:
                si solo aparecia con extras ya cargados, el negocio no lo
                encontraba al montar el producto — que es justo cuando
                quiere fijar el tope.
                Cubre extras Y adicionales: un adicional de la biblioteca del
                negocio se convierte en un extra del producto al marcarlo, o
                sea que son la misma lista. Las variantes no entran porque se
                elige UNA (radio), no varias. */}
            {(
              <div className="mt-3 pt-3 border-t border-line">
                <label className="text-[11px] font-semibold text-mute block mb-1">
                  {t('maxExtrasLabel')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    step={1}
                    className="input w-24"
                    placeholder={t('maxExtrasNoLimit')}
                    value={form.maxExtrasTotal ?? ''}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      // Vacio = sin tope. Se manda null explicito para que el
                      // backend lo borre; undefined dejaria el valor anterior.
                      update(
                        'maxExtrasTotal',
                        v === '' ? null : Math.max(1, Math.floor(Number(v) || 1)),
                      );
                    }}
                  />
                  <span className="text-[11px] text-mute">
                    {form.maxExtrasTotal
                      ? t('maxExtrasSet', { n: form.maxExtrasTotal })
                      : t('maxExtrasNoLimitHint')}
                  </span>
                </div>
              </div>
            )}
          </fieldset>
        </div>

        <div className="mt-6 flex gap-2">
          <button className="btn-ghost flex-1 justify-center" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button className="btn-primary flex-1 justify-center" onClick={() => onSave(form)}>
            <Icon name="check" /> {t('save')}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * M1.2 (2026-06-04): card con identificación clara de los dos links públicos
 * del menú — Mesa (informativo, ?mesa=1) y Delivery (con carrito + WhatsApp,
 * sin query). Misma data de productos, distinto propósito. Cada uno con
 * botón para copiar el link y abrir en pestaña nueva.
 */
function PublicMenuLinks({
  slug,
  mainLabel,
  carta,
  sedes = [],
  cartas = [],
}: {
  slug: string;
  mainLabel: string;
  /** Carta activa. El menú principal no lleva parámetro. */
  carta?: { id: string | null; name: string; locationId: string | null } | null;
  /** Sedes del negocio. */
  sedes?: Array<{ id: string; name: string; address?: string | null; isActive?: boolean }>;
  /** Cartas del negocio; vacío si no tiene la función. Las que no tienen sede
   *  son las oficinas. */
  cartas?: MenuResumen[];
}) {
  const t = useTranslations('app_menu');
  const [origin, setOrigin] = useState<string>('');
  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin);
  }, []);
  // Cada carta tiene su propio enlace y su propio QR: el de la sede lleva
  // `?sede=`, y el backend resuelve que carta servir. El menú principal va sin
  // parámetro, así que los QR ya impresos siguen funcionando igual.
  const sedeQ =
    carta && carta.id ? `?sede=${encodeURIComponent(carta.locationId ?? carta.id)}` : '';
  const mesaUrl = `${origin}/m/${slug}${sedeQ}`;
  const deliveryUrl = `${origin}/d/${slug}${sedeQ}`;
  const labelLower = mainLabel.toLowerCase();

  /**
   * Cuándo se enseñan los enlaces por sede: **2 o más sedes activas**.
   *
   * Estuvo un rato pidiendo además «varias cartas», y era un error mío: di por
   * hecho que repartir productos entre sedes exigía una carta por sede. NO.
   * Hay DOS mecanismos y el más usado es el otro:
   *
   *   · `Product.locationMode = SELECCIONADAS` + `ProductLocation` — el
   *     producto vive en el menú principal y se enseña solo en las sedes
   *     elegidas. Es lo que usa el Onboarding, y lo que tiene Slata.
   *   · Una carta por sede (`multiMenuEnabled`) — catálogos separados de
   *     verdad. Mucho menos común.
   *
   * Con el primero, las sedes comparten carta y aun así cada enlace enseña
   * cosas distintas. Pedir «varias cartas» escondía los enlaces justo a quien
   * los necesitaba.
   */
  const sedesActivas = sedes.filter((s) => s.isActive !== false);
  const haySedes = sedesActivas.length >= 2;

  // Plegables. Abiertos de entrada: la flecha está para poder cerrar, no para
  // esconder de salida algo que antes se veía.
  const [abierto, setAbierto] = useState(true);
  const [abiertoSedes, setAbiertoSedes] = useState(true);
  const [abiertoOficinas, setAbiertoOficinas] = useState(true);

  /**
   * Oficinas = cartas SIN sede.
   *
   * Una carta con sede ya sale por su sede. Una sin sede no tenía ningún
   * enlace que atara el pedido a nada, y es justo lo que un coworking crea
   * para cada oficina (Nudo Estudio). Cada una lleva `?oficina=`: abre su carta
   * con carrito, no pide dirección y el pedido llega con su nombre.
   *
   * Todas a la vista, no solo la carta activa: quien reparte un QR por oficina
   * los necesita juntos, sin ir cambiando de carta para sacar cada uno.
   */
  const oficinas = cartas.filter(
    (c): c is MenuResumen & { id: string } =>
      !c.esPrincipal && !!c.id && !c.locationId,
  );

  async function copy(url: string, label: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast(t('linkCopied', { label }), 'success');
    } catch {
      toast(t('couldNotCopy'), 'error');
    }
  }

  return (
    <div className="card card-pad mb-4">
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        aria-expanded={abierto}
        className="w-full flex items-center gap-2 text-left"
      >
        <h2 className="text-base font-semibold m-0 flex items-center gap-2">
          🔗 {t('publicLinksTitle', { label: labelLower })}
        </h2>
        <span className="ml-auto text-mute text-sm select-none" aria-hidden>
          {abierto ? '▾' : '▸'}
        </span>
      </button>
      {abierto && (
      <p className="text-xs text-mute mt-1 leading-relaxed">
        {t('publicLinksIntro')}
      </p>
      )}
      <div className={`mt-4 grid md:grid-cols-2 gap-3 ${abierto ? '' : 'hidden'}`}>
        {/* Mesa */}
        <div className="rounded-input border border-line2 bg-bg2/30 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="text-lg">🍽</span>
            <span>{t('mesaMenu')}</span>
            <span className="ml-auto text-[10px] uppercase tracking-wider font-bold bg-bg2 text-mute px-1.5 py-0.5 rounded">
              {t('informative')}
            </span>
          </div>
          <p className="text-[11px] text-mute mt-1 leading-snug">
            {t('mesaMenuDesc')}
          </p>
          <div className="mt-3 rounded-input bg-white border border-line px-2.5 py-2 text-[11px] font-mono break-all">
            {mesaUrl || '—'}
          </div>
          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              className="btn-ghost text-xs flex-1 justify-center"
              onClick={() => copy(mesaUrl, t('mesaLabel'))}
              disabled={!origin}
            >
              📋 {t('copy')}
            </button>
            {/* Con la sede: antes abría el menú principal aunque la URL de
                arriba llevara `?sede=`, así que copiar y abrir daban cosas
                distintas. */}
            <Link
              href={`/m/${slug}${sedeQ}`}
              target="_blank"
              className="btn-ghost text-xs flex-1 justify-center"
            >
              ↗ {t('open')}
            </Link>
          </div>
        </div>
        {/* Delivery */}
        <div className="rounded-input border-2 border-brand/30 bg-brand-soft/30 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="text-lg">🛵</span>
            <span>{t('deliveryMenu')}</span>
            <span className="ml-auto text-[10px] uppercase tracking-wider font-bold bg-brand text-white px-1.5 py-0.5 rounded">
              {t('withCart')}
            </span>
          </div>
          <p className="text-[11px] text-mute mt-1 leading-snug">
            {t('deliveryMenuDesc')}
          </p>
          <div className="mt-3 rounded-input bg-white border border-line px-2.5 py-2 text-[11px] font-mono break-all">
            {deliveryUrl || '—'}
          </div>
          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              className="btn-ghost text-xs flex-1 justify-center"
              onClick={() => copy(deliveryUrl, t('deliveryLabel'))}
              disabled={!origin}
            >
              📋 {t('copy')}
            </button>
            <Link
              href={`/d/${slug}${sedeQ}`}
              target="_blank"
              className="btn-ghost text-xs flex-1 justify-center"
            >
              ↗ {t('open')}
            </Link>
          </div>
        </div>
      </div>

      {haySedes && (
        <div className="mt-5 border-t border-line2 pt-4">
          <button
            type="button"
            onClick={() => setAbiertoSedes((v) => !v)}
            aria-expanded={abiertoSedes}
            className="w-full flex items-center gap-2 text-left"
          >
            <h3 className="text-sm font-semibold m-0 flex items-center gap-2">
              📍 {t('sedeLinksTitle')}
              <span className="text-[10px] font-bold uppercase tracking-wider bg-bg2 text-mute px-1.5 py-0.5 rounded">
                {sedesActivas.length}
              </span>
            </h3>
            <span className="ml-auto text-mute text-sm select-none" aria-hidden>
              {abiertoSedes ? '▾' : '▸'}
            </span>
          </button>
          {abiertoSedes && (
          <p className="text-[11px] text-mute mt-1 leading-snug">
            {t('sedeLinksIntro')}
          </p>
          )}
          <div className={`mt-3 space-y-2 ${abiertoSedes ? '' : 'hidden'}`}>
            {sedesActivas.map((sede) => {
              const q = `?sede=${encodeURIComponent(sede.id)}`;
              const mesa = `${origin}/m/${slug}${q}`;
              const delivery = `${origin}/d/${slug}${q}`;
              return (
                <div
                  key={sede.id}
                  className="rounded-input border border-line2 bg-bg2/30 p-3"
                >
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-sm font-semibold">{sede.name}</span>
                    {sede.address ? (
                      <span className="text-[11px] text-mute truncate">
                        {sede.address}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-2 grid md:grid-cols-2 gap-2">
                    {[
                      { icono: '🍽', titulo: t('mesaMenu'), url: mesa, ruta: `/m/${slug}${q}`, etiqueta: t('mesaLabel') },
                      { icono: '🛵', titulo: t('deliveryMenu'), url: delivery, ruta: `/d/${slug}${q}`, etiqueta: t('deliveryLabel') },
                    ].map((x) => (
                      <div key={x.ruta}>
                        <div className="text-[11px] font-semibold flex items-center gap-1.5">
                          <span>{x.icono}</span>
                          <span>{x.titulo}</span>
                        </div>
                        <div className="mt-1 rounded-input bg-white border border-line px-2 py-1.5 text-[10px] font-mono break-all">
                          {x.url || '—'}
                        </div>
                        <div className="mt-1.5 flex gap-1.5">
                          <button
                            type="button"
                            className="btn-ghost text-[11px] flex-1 justify-center"
                            onClick={() => copy(x.url, `${x.etiqueta} · ${sede.name}`)}
                            disabled={!origin}
                          >
                            📋 {t('copy')}
                          </button>
                          <Link
                            href={x.ruta}
                            target="_blank"
                            className="btn-ghost text-[11px] flex-1 justify-center"
                          >
                            ↗ {t('open')}
                          </Link>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {oficinas.length > 0 && (
        <div className="mt-5 border-t border-line2 pt-4">
          <button
            type="button"
            onClick={() => setAbiertoOficinas((v) => !v)}
            aria-expanded={abiertoOficinas}
            className="w-full flex items-center gap-2 text-left"
          >
            <h3 className="text-sm font-semibold m-0 flex items-center gap-2">
              🏢 {t('officeLinksTitle')}
              <span className="text-[10px] font-bold uppercase tracking-wider bg-bg2 text-mute px-1.5 py-0.5 rounded">
                {oficinas.length}
              </span>
            </h3>
            <span className="ml-auto text-mute text-sm select-none" aria-hidden>
              {abiertoOficinas ? '▾' : '▸'}
            </span>
          </button>
          {abiertoOficinas && (
          <p className="text-[11px] text-mute mt-1 leading-snug">
            {t('officeLinksIntro')}
          </p>
          )}
          <div className={`mt-3 grid md:grid-cols-2 gap-2 ${abiertoOficinas ? '' : 'hidden'}`}>
            {oficinas.map((oficina) => {
              const ruta = `/d/${slug}?oficina=${encodeURIComponent(oficina.id)}`;
              const url = `${origin}${ruta}`;
              return (
                <div
                  key={oficina.id}
                  className="rounded-input border border-line2 bg-bg2/30 p-3"
                >
                  <div className="text-sm font-semibold flex items-center gap-1.5">
                    <span>🛵</span>
                    <span>{oficina.name}</span>
                  </div>
                  <div className="mt-1.5 rounded-input bg-white border border-line px-2 py-1.5 text-[10px] font-mono break-all">
                    {origin ? url : '—'}
                  </div>
                  <div className="mt-1.5 flex gap-1.5">
                    <button
                      type="button"
                      className="btn-ghost text-[11px] flex-1 justify-center"
                      onClick={() => copy(url, oficina.name)}
                      disabled={!origin}
                    >
                      📋 {t('copy')}
                    </button>
                    <Link
                      href={ruta}
                      target="_blank"
                      className="btn-ghost text-[11px] flex-1 justify-center"
                    >
                      ↗ {t('open')}
                    </Link>
                    {/* El cartel sale ya elegido: esta oficina y en modo
                        oficina. Sin eso habría que buscar la carta y acordarse
                        de marcarlo, y un cartel de delivery normal pediría
                        dirección. */}
                    <Link
                      href={`/app/marketing/qr-menu?oficina=${encodeURIComponent(oficina.id)}`}
                      className="btn-ghost text-[11px] flex-1 justify-center"
                    >
                      ▦ {t('officeQr')}
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Alta de una carta nueva.
 *
 * Lo importante es el duplicado: montar 545 productos a mano otra vez no es
 * una opcion. Al duplicar, cada producto queda SIGUIENDO al original — cambiar
 * un precio en el menu principal lo cambia aqui tambien — hasta que el negocio
 * lo desenganche para esa sede.
 */
function NuevaCartaModal({
  menus,
  onClose,
  onCreada,
}: {
  menus: MenuResumen[];
  onClose: () => void;
  onCreada: (id: string) => void;
}) {
  const t = useTranslations('app_menu');
  const [nombre, setNombre] = useState('');
  const [duplicar, setDuplicar] = useState(true);
  const [origen, setOrigen] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const elegido = menus.find((m) => m.id === origen) ?? menus[0] ?? null;

  async function crear() {
    if (nombre.trim().length < 2) {
      toast(t('needMenuName'), 'error');
      return;
    }
    setGuardando(true);
    try {
      const r = await api<{ id: string }>('/catalog/menus', {
        method: 'POST',
        body: JSON.stringify({
          name: nombre.trim(),
          duplicar,
          // null = duplicar el menu principal, que no es una fila sino todo lo
          // que no tiene carta asignada.
          duplicarDe: origen,
        }),
      });
      toast('Carta creada', 'success');
      onCreada(r.id);
    } catch (e: any) {
      toast(e?.message || 'No se pudo crear la carta', 'error');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.5)' }}
      onClick={() => !guardando && onClose()}
    >
      <div
        className="bg-bg rounded-2xl p-4 w-full max-w-sm shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="font-semibold text-sm mb-3">Nueva carta</div>

        <label className="block text-xs text-mute mb-1">Nombre</label>
        <input
          className="input w-full mb-3"
          placeholder="Carta sede Norte"
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          autoFocus
        />

        <label className="flex items-start gap-2 cursor-pointer mb-2">
          <input
            type="checkbox"
            checked={duplicar}
            onChange={(e) => setDuplicar(e.target.checked)}
            className="mt-0.5"
          />
          <div>
            <div className="text-sm font-semibold">{t('copyExistingMenu')}</div>
            <div className="text-[11px] text-mute leading-snug">
              Trae categorías, productos, variantes y extras. Después ocultas o
              cambias lo que no aplique en esa sede.
            </div>
          </div>
        </label>

        {duplicar && menus.length > 1 && (
          <select
            className="input w-full mb-2"
            value={origen ?? ''}
            onChange={(e) => setOrigen(e.target.value || null)}
          >
            {menus.map((m) => (
              <option key={m.id ?? 'principal'} value={m.id ?? ''}>
                Copiar de: {m.name} ({m.productos} productos)
              </option>
            ))}
          </select>
        )}

        {duplicar && elegido && (
          <div className="text-[11px] text-mute mb-3 leading-snug">
            Se copiarán <b>{elegido.productos} productos</b>. Quedarán
            sincronizados con «{elegido.name}»: los cambios de precio, nombre y
            foto se propagan solos. Lo que ocultes aquí no afecta allá.
            {/* El stock no viaja: es fisico de cada sede. */}
            <div className="mt-1">
              El <b>stock no se copia</b>: el inventario es de cada sede.
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <button
            className="btn-ghost flex-1 text-sm justify-center"
            onClick={onClose}
            disabled={guardando}
          >
            Cancelar
          </button>
          <button
            className="btn flex-1 text-sm justify-center"
            onClick={crear}
            disabled={guardando}
          >
            {guardando ? 'Creando…' : 'Crear carta'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Renombrar una carta.
 *
 * El nombre no se queda en el panel: si la carta es una oficina, es lo que el
 * cliente ve como destino al pedir y lo que llega al WhatsApp del negocio
 * («▸ Oficina: Sala de Juntas»). Por eso se avisa de qué cambia.
 *
 * Lo que NO cambia son los pedidos ya hechos: cada uno guardó una copia del
 * nombre con el que se pidió, así que quien audite un pedido de ayer sigue
 * viendo lo que vio el cliente. El enlace y el QR tampoco cambian — van por el
 * id de la carta, no por su nombre.
 */
function RenombrarCartaModal({
  carta,
  onClose,
  onGuardada,
}: {
  carta: MenuResumen;
  onClose: () => void;
  onGuardada: () => void | Promise<void>;
}) {
  const [nombre, setNombre] = useState(carta.name);
  const [guardando, setGuardando] = useState(false);
  const esOficina = !carta.locationId;

  async function guardar() {
    const limpio = nombre.trim();
    if (limpio.length < 2) {
      toast('Ponle un nombre a la carta.', 'error');
      return;
    }
    if (limpio === carta.name) {
      onClose();
      return;
    }
    setGuardando(true);
    try {
      await api(`/catalog/menus/${carta.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: limpio }),
      });
      toast('Carta renombrada', 'success');
      await onGuardada();
    } catch (e: any) {
      toast(e?.message || 'No se pudo renombrar la carta', 'error');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.5)' }}
      onClick={() => !guardando && onClose()}
    >
      <div
        className="bg-bg rounded-2xl p-4 w-full max-w-sm shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="font-semibold text-sm mb-3">Renombrar carta</div>

        <label className="block text-xs text-mute mb-1">Nombre</label>
        <input
          className="input w-full mb-2"
          value={nombre}
          onChange={(e) => setNombre(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !guardando) void guardar();
          }}
          autoFocus
        />

        <div className="text-[11px] text-mute mb-3 leading-snug">
          {esOficina ? (
            <>
              Esta carta es una <b>oficina</b>: su nombre es lo que el cliente
              ve como destino al pedir y lo que le llega al negocio con el
              pedido. Los pedidos que ya se hicieron <b>no cambian</b>, y su
              enlace y su QR siguen funcionando igual.
            </>
          ) : (
            <>
              Es el nombre con el que verás esta carta en el panel. Su enlace y
              su QR no cambian.
            </>
          )}
        </div>

        <div className="flex gap-2">
          <button
            className="btn-ghost flex-1 text-sm justify-center"
            onClick={onClose}
            disabled={guardando}
          >
            Cancelar
          </button>
          <button
            className="btn flex-1 text-sm justify-center"
            onClick={guardar}
            disabled={guardando}
          >
            {guardando ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>
    </div>
  );
}
