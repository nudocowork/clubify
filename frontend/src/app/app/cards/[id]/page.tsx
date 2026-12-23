'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '@/lib/api';
import { Icon } from '@/components/Icon';
import { toast } from '@/components/Toast';
import { StampIconPicker } from '@/components/StampIconPicker';
import { CardExpiryPicker } from '@/components/CardExpiryPicker';
import { ImageUploader } from '@/components/ImageUploader';
import {
  LOGO_SHAPES,
  type LogoShape,
} from '@/components/WalletPassPreview';
import { VistaPreviaPorPlataforma } from '@/components/VistaPreviaPorPlataforma';
import { EstiloDeLaFranja } from '@/components/EstiloDeLaFranja';
import type { EstiloDeTarjeta } from '@/lib/cards/estilos-de-franja';
import { nivelesDeLaTarjeta } from '@/lib/cards/franja-de-tarjeta';
import { FreeRewardsEditor, type FreeReward } from '@/components/FreeRewardsEditor';
import { WalletStylesGallery } from '@/components/WalletStylesGallery';
import { TiersEditor, type Tier, type TierMetric } from '@/components/TiersEditor';

type CardType =
  | 'STAMPS'
  | 'POINTS'
  | 'DISCOUNT'
  | 'MEMBERSHIP'
  | 'CASHBACK'
  | 'VISITS'
  | 'HYBRID'
  | 'COUPON'
  | 'GIFT'
  | 'MULTI'
  | 'INFO';

type Card = {
  id: string;
  name: string;
  description?: string;
  type: CardType;
  rewardText: string;
  terms: string;
  termsEnabled?: boolean;
  // PDF Software(8): casilla de políticas de datos en el registro público.
  dataPolicyEnabled?: boolean;
  primaryColor: string;
  secondaryColor: string;
  stampActiveColor?: string | null;
  stampInactiveColor?: string | null;
  stampContourColor?: string | null;
  centerBgColor?: string | null;
  logoBgColor?: string | null;
  textColor?: string | null;
  labelColor?: string | null;
  logoShape?: LogoShape | null;
  stampBgType?: 'GRADIENT' | 'SOLID' | 'IMAGE';
  stampBgImageUrl?: string | null;
  stampIconImageUrl?: string | null;
  stampsRequired: number | null;
  welcomeStamps?: number;
  stampIcon?: string;
  heroImageUrl?: string | null;
  discountPercent?: number | null;
  pointsPerCurrency?: number | string | null;
  cashbackPercent?: number | null;
  // Decimal en la base: llega como string desde la API.
  cashbackMinPurchase?: number | string | null;
  minAmountPerStamp?: number | string | null;
  visitsRequired?: number | null;
  tiers?: Tier[];
  tierMetric?: TierMetric | null;
  validUntil?: string | null;
  validDaysAfterIssue?: number | null;
  locationId?: string | null;
  howToEarnText?: string;
  businessName?: string;
  rewardDescText?: string;
  stampEarnedMessage?: string;
  rewardEarnedMessage?: string;
  multiRewards?: Array<{ at: number; reward: string }>;
  freeRewards?: FreeReward[];
  activeLinks?: Array<{ type: string; url: string; label: string }>;
  utmLinks?: Array<{
    id: string;
    source: string;
    slug: string;
    welcomeStamps: number | null;
    welcomePoints: number | string | null;
    bonusExpiresAt: string | null;
    useCount: number;
  }>;
  isActive: boolean;
  /**
   * Puesto = es la plantilla de una ALIANZA. Por dentro es `STAMPS` porque
   * hereda toda la maquinaria de billetera, así que sin este campo se ve aquí
   * como una tarjeta de sellos cualquiera — con su enlace de alta público, que
   * es justo el que NO debe repartirse.
   */
  convenioId?: string | null;
  /** Plantilla de un plan de club: su cartón es el del plan, sin estilos. */
  clubPlanId?: string | null;
  /** Estilo de la franja (taza, cono, anillo…). null = cartón clásico. */
  stripStyle?: EstiloDeTarjeta | null;
  /**
   * El logo propio de ESTA tarjeta. Gana sobre el del negocio en el pase que se
   * instala (`wallet.service`, nivel 1), así que la vista previa tiene que
   * mirarlo o enseña un logo distinto del que acaba en el teléfono.
   */
  logoUrl?: string | null;
  _count?: { passes: number };
};

type TenantInfo = {
  brandName?: string;
  walletLogoUrl?: string | null;
  logoUrl?: string | null;
  // Wallet V3 — permisos "Wallet Avanzado" de la marca (gating de funciones).
  walletAdvanced?: Record<string, boolean>;
};

type Customer = {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
};

type Pass = {
  id: string;
  serialNumber: string;
  status: string;
  stampsCount: number;
  pointsBalance: number;
  issuedAt: string;
  cardId: string;
  customer: { id: string; fullName: string };
};

const STATUS_LABEL_KEY: Record<string, string> = {
  ACTIVE: 'statusActive',
  COMPLETED: 'statusCompleted',
  EXPIRED: 'statusExpired',
  REVOKED: 'statusRevoked',
};

export default function CardDetail() {
  const t = useTranslations('app_cards_id');
  const { id } = useParams<{ id: string }>();
  const [card, setCard] = useState<Card | null>(null);
  const [tenant, setTenant] = useState<TenantInfo | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [allPasses, setAllPasses] = useState<Pass[]>([]);
  const [issuing, setIssuing] = useState(false);
  const [issuedPass, setIssuedPass] = useState<any>(null);
  const [search, setSearch] = useState('');

  async function load() {
    try {
      const [c, cs, ps, t] = await Promise.all([
        api<Card>(`/cards/${id}`),
        api<Customer[]>('/customers'),
        api<Pass[]>('/passes'),
        api<TenantInfo>('/tenants/me').catch(() => null),
      ]);
      setCard(c);
      setCustomers(cs);
      setAllPasses(ps);
      setTenant(t);
    } catch (e: any) {
      toast(e.message || t('loadError'), 'error');
    }
  }
  useEffect(() => {
    load();
  }, [id]);

  async function issue(customerId: string) {
    setIssuing(true);
    try {
      const p = await api<any>('/passes', {
        method: 'POST',
        body: JSON.stringify({ cardId: id, customerId }),
      });
      setIssuedPass(p);
      toast(t('passIssued'), 'success');
      load();
    } catch (e: any) {
      toast(e.message || t('passIssueFailed'), 'error');
    } finally {
      setIssuing(false);
    }
  }

  function copyLink() {
    if (!issuedPass) return;
    // Se copia el MENSAJE de invitación completo (con el enlace dentro); si
    // el backend no lo pudo armar, al menos el enlace.
    const texto =
      issuedPass.entrega?.whatsapp?.texto ??
      `${window.location.origin}/w/${issuedPass.id}`;
    navigator.clipboard.writeText(texto).then(
      () => toast(t('linkCopied'), 'success'),
      () => toast(t('copyFailed'), 'error'),
    );
  }

  const passesOfCard = useMemo(
    () => allPasses.filter((p) => p.cardId === id),
    [allPasses, id],
  );

  const [passSearch, setPassSearch] = useState('');
  const [stampingPassId, setStampingPassId] = useState<string | null>(null);
  // Modal "Más sellos" (cantidad + PIN) para un pase concreto.
  const [moreTarget, setMoreTarget] = useState<string | null>(null);
  const [moreAmt, setMoreAmt] = useState(2);
  const [morePin, setMorePin] = useState('');
  const [morePurchase, setMorePurchase] = useState('');
  const [editing, setEditing] = useState(false);
  const [activeTab, setActiveTab] = useState<'detail' | 'analytics'>('detail');
  const filteredPasses = useMemo(() => {
    const q = passSearch.trim().toLowerCase();
    if (!q) return passesOfCard;
    return passesOfCard.filter((p) =>
      p.customer.fullName.toLowerCase().includes(q),
    );
  }, [passesOfCard, passSearch]);

  async function changeStamps(passId: string, action: 'STAMP' | 'REFUND', amount = 1) {
    // Fix 2026-06-10: el backend exige `purchaseAmount` cuando
    // action='STAMP' en cards STAMPS/VISITS/HYBRID. Sin esto devolvía
    // "Monto de compra requerido para registrar el sello" y parecía
    // que el botón no funcionaba. REFUND no requiere monto.
    const payload: Record<string, unknown> = { passId, action, amount };
    if (action === 'STAMP') {
      const raw = window.prompt(
        t('stampPurchasePrompt'),
        '',
      );
      if (raw === null) return; // cancelado
      const purchaseAmount = Number(raw.replace(',', '.'));
      if (!Number.isFinite(purchaseAmount) || purchaseAmount <= 0) {
        toast(t('invalidAmount'), 'error');
        return;
      }
      payload.purchaseAmount = purchaseAmount;
    }
    setStampingPassId(passId);
    try {
      await api('/stamps', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast(action === 'STAMP' ? t('stampPlusOne') : t('stampMinusOne'), 'success');
      load();
    } catch (e: any) {
      toast(e.message || t('updateFailed'), 'error');
    } finally {
      setStampingPassId(null);
    }
  }

  // "Más sellos": agrega N sellos (2-30) con el PIN del escáner (backend lo
  // exige cuando amount > 1). Igual que la app móvil.
  async function addMoreStampsFor(passId: string) {
    const amount = Math.floor(Number(moreAmt));
    if (!Number.isFinite(amount) || amount < 2 || amount > 30) {
      toast(t('moreStampsInvalid'), 'error');
      return;
    }
    // El backend exige `purchaseAmount` para STAMPS/VISITS/HYBRID (igual que
    // 1 sello). Sin monto no agregaba los sellos y "Más sellos" parecía no
    // funcionar (PDF454).
    const purchaseAmount = Number(morePurchase.replace(',', '.'));
    if (!Number.isFinite(purchaseAmount) || purchaseAmount <= 0) {
      toast(t('invalidAmount'), 'error');
      return;
    }
    setStampingPassId(passId);
    try {
      await api('/stamps', {
        method: 'POST',
        body: JSON.stringify({
          passId,
          action: 'STAMP',
          amount,
          purchaseAmount,
          ...(morePin.trim() ? { pin: morePin.trim() } : {}),
        }),
      });
      toast(t('moreStampsAdded'), 'success');
      setMoreTarget(null);
      setMorePin('');
      setMoreAmt(2);
      setMorePurchase('');
      load();
    } catch (e: any) {
      toast(e.message || t('updateFailed'), 'error');
    } finally {
      setStampingPassId(null);
    }
  }

  // Redimir: premio de tarjeta de sellos o cupón (mismo endpoint REDEEM).
  async function redeemPass(passId: string, coupon: boolean) {
    if (!confirm(coupon ? t('redeemCouponConfirm') : t('redeemConfirm'))) return;
    setStampingPassId(passId);
    try {
      await api('/stamps', {
        method: 'POST',
        body: JSON.stringify({
          passId,
          action: 'REDEEM',
          note: coupon ? t('noteCouponRedeemed') : t('notePanelRedeem'),
        }),
      });
      toast(coupon ? t('couponRedeemed') : t('rewardRedeemed'), 'success');
      load();
    } catch (e: any) {
      toast(e.message || t('redeemFailed'), 'error');
    } finally {
      setStampingPassId(null);
    }
  }

  const stats = useMemo(() => {
    const total = passesOfCard.length;
    const active = passesOfCard.filter((p) => p.status === 'ACTIVE').length;
    const completed = passesOfCard.filter((p) => p.status === 'COMPLETED').length;
    const stampsTotal = passesOfCard.reduce(
      (s, p) => s + (p.stampsCount ?? 0),
      0,
    );
    return { total, active, completed, stampsTotal };
  }, [passesOfCard]);

  // Customers que ya tienen pase de esta tarjeta — los ocultamos del picker
  const issuedCustomerIds = useMemo(
    () => new Set(passesOfCard.map((p) => p.customer.id)),
    [passesOfCard],
  );
  const filteredCustomers = useMemo(() => {
    const term = search.trim().toLowerCase();
    return customers
      .filter((c) => !issuedCustomerIds.has(c.id))
      .filter((c) => {
        if (!term) return true;
        const hay = `${c.fullName} ${c.email ?? ''} ${c.phone ?? ''}`.toLowerCase();
        return hay.includes(term);
      });
  }, [customers, issuedCustomerIds, search]);

  if (!card) return <div className="text-mute">{t('loading')}</div>;
  const required = card.stampsRequired ?? 10;
  const isCoupon = ['COUPON', 'DISCOUNT', 'GIFT'].includes(card.type);

  return (
    <div>
      <div className="page-head">
        <h1 className="page-title">
          <Link href="/app/cards" className="text-mute hover:text-ink">
            {t('cards')}
          </Link>{' '}
          <span className="page-crumb">/ {card.name}</span>
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`badge ${card.isActive ? 'badge-ok' : 'badge-mute'}`}
          >
            {card.isActive ? t('statusActive') : t('statusPaused')}
          </span>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="btn"
            title={t('editTitle')}
          >
            <Icon name="edit" /> {t('edit')}
          </button>
          <ToggleActiveButton card={card} onChange={load} />
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 mb-5 border-b border-line">
        <TabBtn active={activeTab === 'detail'} onClick={() => setActiveTab('detail')}>
          📋 {t('tabDetail')}
        </TabBtn>
        <TabBtn active={activeTab === 'analytics'} onClick={() => setActiveTab('analytics')}>
          📊 {t('tabAnalytics')}
        </TabBtn>
      </div>

      {activeTab === 'analytics' && <CardAnalytics cardId={String(id)} />}
      {activeTab === 'detail' && (
        <>

      {/* KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
        <Kpi label={t('kpiPassesIssued')} value={stats.total} />
        <Kpi label={t('kpiActive')} value={stats.active} accent="brand" />
        <Kpi label={t('kpiCompleted')} value={stats.completed} accent="ok" />
        <Kpi label={t('kpiTotalStamps')} value={stats.stampsTotal} accent="amber" />
      </div>

      {/* La plantilla de una ALIANZA no se reparte por este enlace: el alta de
          `/c/<id>` es el «Únete al programa» de una tarjeta de sellos y NO pide
          el código de la empresa, ni el documento, ni mira la lista. Cualquiera
          con el enlace se llevaba el beneficio del aliado. Su puerta es la de
          la ficha de la alianza. El backend ya lo rechaza; aquí ni se ofrece. */}
      {card.convenioId ? (
        <div className="card card-pad">
          <div className="font-medium">Enlace de esta tarjeta</div>
          <p className="mt-1 text-sm text-mute">
            Esta es la tarjeta de una alianza con una empresa, y no se reparte
            desde aquí: quien la activa tiene que escribir el código que su
            empresa le dio. El enlace bueno está en{' '}
            <Link href="/app/alianzas" className="underline">
              Alianzas
            </Link>
            .
          </p>
        </div>
      ) : (
        <EnrollLinkCard cardId={String(id)} cardName={card.name} />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Preview grande — mismo componente que el wizard y el wallet del cliente */}
        <div className="space-y-4">
          <div className="flex justify-center">
            <VistaPreviaPorPlataforma
              brandName={
                tenant?.brandName ||
                card.businessName ||
                card.name.split('—')[0].trim() ||
                t('yourBrand')
              }
              // EL LOGO DE LA TARJETA VA PRIMERO, igual que en el pase real:
              // el backend lo pone de nivel 1 desde 2026-06-16 (bug Valmont —
              // cambiar el logo de la tarjeta no se reflejaba). Aquí faltaba,
              // así que la vista previa enseñaba el logo del NEGOCIO y el
              // teléfono instalaba el de la TARJETA.
              //
              // Con un cartón se notaba poco: es un sello de 28 px en la
              // esquina. En una credencial el logo pasa a ser lo único que se
              // ve en el centro, y la discrepancia salta a la vista.
              brandLogoUrl={
                card.logoUrl ?? tenant?.walletLogoUrl ?? tenant?.logoUrl ?? null
              }
              primaryColor={card.primaryColor}
              secondaryColor={card.secondaryColor}
              cardName={card.name}
              cardType={card.type}
              stampsRequired={card.stampsRequired}
              stampsCount={Math.min(3, card.stampsRequired ?? 10)}
              visitsRequired={card.visitsRequired}
              visitsCount={3}
              cashbackBalance={15000}
              pointsBalance={120}
              discountPercent={card.discountPercent}
              currentTier={card.tiers?.[0]?.name}
              tiers={card.tiers}
              stampIcon={card.stampIcon}
              stampActiveColor={card.stampActiveColor}
              stampInactiveColor={card.stampInactiveColor}
              stampContourColor={card.stampContourColor}
              centerBgColor={card.centerBgColor}
              logoBgColor={card.logoBgColor}
              textColor={card.textColor}
              labelColor={card.labelColor}
              logoShape={card.logoShape}
              stampBgType={card.stampBgType}
              stampBgImageUrl={card.stampBgImageUrl}
              stampIconImageUrl={card.stampIconImageUrl}
              stripStyle={card.convenioId || card.clubPlanId ? null : card.stripStyle}
              cashbackPercent={card.cashbackPercent}
              tierMetric={card.tierMetric}
              freeRewards={card.freeRewards}
              showNextReward={tenant?.walletAdvanced?.showNextReward !== false}
              rewardText={card.rewardText}
            />
          </div>

          {card.terms && (
            <div className="card card-pad text-xs text-mute leading-relaxed">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-ink mb-2">
                {t('termsAndConditions')}
              </div>
              {card.terms}
            </div>
          )}

          {/* Pases recientes — con buscador y +/- sellos */}
          <div className="card card-pad">
            <div className="font-semibold mb-2 text-sm">
              {t('passesCount', { count: passesOfCard.length })}
            </div>
            {passesOfCard.length > 0 && (
              <div className="flex items-center gap-2 bg-white border border-line rounded-pill px-3 py-1.5 mb-2.5">
                <Icon name="search" size={14} className="text-mute" />
                <input
                  className="border-0 outline-none text-sm flex-1 bg-transparent"
                  placeholder={t('searchCustomer')}
                  value={passSearch}
                  onChange={(e) => setPassSearch(e.target.value)}
                />
              </div>
            )}
            {passesOfCard.length === 0 ? (
              <div className="text-xs text-mute italic py-3 text-center">
                {t('noPassesIssued')}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-80 overflow-auto">
                {filteredPasses.slice(0, 30).map((p) => {
                  const busyRow = stampingPassId === p.id;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center gap-2 text-sm py-1.5 px-2 rounded hover:bg-bg2"
                    >
                      <Link
                        href={`/app/customers/${p.customer.id}`}
                        className="min-w-0 flex-1 hover:text-brand"
                      >
                        <div className="font-medium truncate">
                          {p.customer.fullName}
                        </div>
                        <div className="text-[10px] text-mute font-mono">
                          {p.serialNumber}
                        </div>
                      </Link>
                      {card.type === 'STAMPS' && (
                        <>
                          <div className="text-xs text-mute font-semibold tabular-nums">
                            {p.stampsCount}/{required}
                          </div>
                          <button
                            type="button"
                            onClick={() => changeStamps(p.id, 'REFUND', 1)}
                            disabled={busyRow || p.stampsCount <= 0}
                            className="w-7 h-7 rounded-full border border-line text-mute hover:text-bad hover:border-bad disabled:opacity-30"
                            title={t('removeStampTitle')}
                          >
                            −
                          </button>
                          <button
                            type="button"
                            onClick={() => changeStamps(p.id, 'STAMP', 1)}
                            disabled={busyRow}
                            className="w-7 h-7 rounded-full bg-ok text-white hover:bg-ok/90 disabled:opacity-50"
                            title={t('addStampTitle')}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMoreAmt(2);
                              setMorePin('');
                              setMoreTarget(p.id);
                            }}
                            disabled={busyRow}
                            className="h-7 px-2 rounded-full border border-line text-mute text-[11px] font-semibold hover:text-brand hover:border-brand disabled:opacity-30"
                            title={t('moreStampsTitle')}
                          >
                            {t('moreStampsTitleShort')}
                          </button>
                          {p.stampsCount >= required && (
                            <button
                              type="button"
                              onClick={() => redeemPass(p.id, false)}
                              disabled={busyRow}
                              className="h-7 px-2.5 rounded-full bg-ok text-white text-[11px] font-semibold hover:bg-ok/90 disabled:opacity-50"
                              title={t('redeemBtn')}
                            >
                              {t('redeemShort')}
                            </button>
                          )}
                        </>
                      )}
                      {isCoupon &&
                        (p.status === 'COMPLETED' ? (
                          <span className="text-[11px] text-mute font-semibold">
                            {t('couponAlreadyRedeemed')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => redeemPass(p.id, true)}
                            disabled={busyRow}
                            className="h-7 px-2.5 rounded-full bg-ok text-white text-[11px] font-semibold hover:bg-ok/90 disabled:opacity-50"
                            title={t('redeemCouponBtn')}
                          >
                            {t('redeemShort')}
                          </button>
                        ))}
                      <span
                        className={`badge text-[10px] ${
                          p.status === 'ACTIVE'
                            ? 'badge-ok'
                            : p.status === 'COMPLETED'
                            ? 'badge-info'
                            : 'badge-mute'
                        }`}
                      >
                        {STATUS_LABEL_KEY[p.status] ? t(STATUS_LABEL_KEY[p.status]) : p.status}
                      </span>
                    </div>
                  );
                })}
                {filteredPasses.length === 0 && passSearch && (
                  <div className="text-xs text-mute italic py-3 text-center">
                    {t('noResultsFor', { query: passSearch })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Emitir pase */}
        <div className="card card-pad">
          {/* La nota del pase emitido va ARRIBA del título (pedido de Javier,
              2026-09-29): abajo, tras una lista de 460px, nadie la veía. */}
          {issuedPass && (
            <div className="mb-4 rounded-lg bg-ok-soft px-4 py-3 text-sm">
              <div className="flex items-center gap-2 font-semibold text-ok-ink">
                <Icon name="check" /> {t('passIssuedTo', { name: issuedPass.customer?.fullName ?? t('customerFallback') })}
              </div>
              {/* LA VERDAD DE LA ENTREGA. Un pase no puede meterse solo en el
                  teléfono: el cliente instala el enlace. El correo lo manda la
                  marca; el WhatsApp lo manda EL NEGOCIO con el botón — ninguna
                  línea de la casa escribe al cliente final. */}
              <div className="mt-2 text-ok-ink text-xs">
                {issuedPass.entrega?.via === 'ya-existia' && (
                  <>Este cliente <b>ya tenía esta tarjeta</b>: es el mismo enlace de siempre. </>
                )}
                {issuedPass.entrega?.correo === 'enviado' && (
                  <>Le llegó la invitación por <b>correo</b> a {issuedPass.entrega.email}. </>
                )}
                {issuedPass.entrega?.correo === 'fallo' && (
                  <>El correo de invitación <b>no salió</b>. </>
                )}
                {issuedPass.entrega?.whatsapp ? (
                  <>Envíale tú la invitación: el botón abre su WhatsApp con este mensaje listo. La tarjeta aparecerá en su teléfono cuando abra el enlace y la instale.</>
                ) : (
                  <>Este cliente <b>no tiene teléfono</b> en su ficha: cópiale el mensaje y házselo llegar — la tarjeta solo aparece en su teléfono si él la instala.</>
                )}
              </div>
              {/* flex-wrap: en celular los tres botones (sin salto de línea)
                  empujaban la fila fuera de la caja. */}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="flex-1 min-w-[10rem] text-[11px] bg-white/60 px-2 py-1.5 rounded truncate">
                  {issuedPass.entrega?.whatsapp?.texto ??
                    `${typeof window !== 'undefined' ? window.location.origin : ''}/w/${issuedPass.id}`}
                </code>
                <button
                  onClick={copyLink}
                  className="btn-ghost text-xs whitespace-nowrap"
                >
                  {t('copy')}
                </button>
                <a
                  href={`/w/${issuedPass.id}`}
                  target="_blank"
                  className="btn-ghost text-xs whitespace-nowrap"
                >
                  {t('open')}
                </a>
                {issuedPass.entrega?.whatsapp && (
                  <a
                    href={`https://wa.me/${issuedPass.entrega.whatsapp.telefono}?text=${encodeURIComponent(issuedPass.entrega.whatsapp.texto)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-primary text-xs whitespace-nowrap"
                  >
                    Invitar o enviar pase
                  </a>
                )}
              </div>
            </div>
          )}

          <h2 className="text-base font-semibold m-0">{t('issueNewPass')}</h2>
          <p className="text-sm text-mute mt-1">
            {t('issueNewPassHelp')}
          </p>

          <div className="mt-3 flex items-center gap-2 bg-white border border-line rounded-pill px-3 py-1.5">
            <Icon name="search" size={14} className="text-mute" />
            <input
              className="border-0 outline-none text-sm flex-1 bg-transparent"
              placeholder={t('searchCustomer')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                className="text-mute hover:text-ink text-sm"
              >
                ✕
              </button>
            )}
          </div>

          <div className="mt-3 max-h-[460px] overflow-auto rounded-lg border border-line2 divide-y divide-line2">
            {filteredCustomers.length === 0 && (
              <div className="p-6 text-sm text-center text-mute">
                {customers.length === 0 ? (
                  t.rich('noCustomersYet', {
                    link: (chunks) => (
                      <Link className="text-brand hover:underline" href="/app/customers">
                        {chunks}
                      </Link>
                    ),
                  })
                ) : search ? (
                  t('noResultsFor', { query: search })
                ) : (
                  t('allCustomersHaveCard')
                )}
              </div>
            )}
            {filteredCustomers.map((c) => (
              <button
                key={c.id}
                disabled={issuing}
                onClick={() => issue(c.id)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-sm hover:bg-bg2 transition disabled:opacity-50"
              >
                <span className="min-w-0 flex-1">
                  <span className="font-medium block truncate">
                    {c.fullName}
                  </span>
                  <span className="text-mute text-xs block truncate">
                    {c.email ?? c.phone ?? '—'}
                  </span>
                </span>
                <span className="text-brand text-xs font-medium ml-2 whitespace-nowrap">
                  {t('issueArrow')}
                </span>
              </button>
            ))}
          </div>

        </div>
      </div>

      {editing && (
        <EditCardModal
          card={card}
          allowCustomBg={tenant?.walletAdvanced?.customBackgrounds !== false}
          allowFreeRewards={tenant?.walletAdvanced?.freeRewards !== false}
          showNextReward={tenant?.walletAdvanced?.showNextReward !== false}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            load();
          }}
        />
      )}
      {moreTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.5)' }}
          onClick={() => setMoreTarget(null)}
        >
          <div
            className="bg-bg rounded-2xl p-4 w-full max-w-xs shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="font-semibold text-sm mb-3">
              {t('moreStampsTitle')}
            </div>
            <label className="block text-xs text-mute mb-1">
              {t('moreStampsCount')}
            </label>
            <input
              type="number"
              min={2}
              max={30}
              value={moreAmt}
              onChange={(e) => setMoreAmt(Number(e.target.value))}
              className="input w-full mb-3"
              autoFocus
            />
            <label className="block text-xs text-mute mb-1">
              {t('moreStampsAmount')}
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={morePurchase}
              onChange={(e) => setMorePurchase(e.target.value)}
              className="input w-full mb-3"
              placeholder="0"
            />
            <label className="block text-xs text-mute mb-1">
              {t('moreStampsPin')}
            </label>
            <input
              type="password"
              inputMode="numeric"
              value={morePin}
              onChange={(e) => setMorePin(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addMoreStampsFor(moreTarget);
              }}
              className="input w-full mb-4"
              placeholder="••••"
            />
            <div className="flex gap-2">
              <button
                onClick={() => setMoreTarget(null)}
                className="flex-1 btn-ghost text-xs justify-center"
              >
                {t('cancel')}
              </button>
              <button
                onClick={() => addMoreStampsFor(moreTarget)}
                disabled={stampingPassId === moreTarget}
                className="flex-1 text-xs justify-center font-semibold rounded-pill px-3 py-2 bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {t('moreStampsSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}

function Kpi({
  label,
  value,
  accent,
}: {
  label: string;
  value: number | string;
  accent?: 'brand' | 'ok' | 'amber';
}) {
  const cls: Record<string, string> = {
    brand: 'text-brand',
    ok: 'text-ok',
    amber: 'text-amber-700',
  };
  return (
    <div className="card p-4">
      <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">
        {label}
      </div>
      <div className={`text-xl font-bold mt-1 ${accent ? cls[accent] : ''}`}>
        {value}
      </div>
    </div>
  );
}

// ============================================================
//                 ENROLL LINK + QR (público)
// ============================================================

function EnrollLinkCard({ cardId, cardName }: { cardId: string; cardName: string }) {
  const t = useTranslations('app_cards_id');
  const [appUrl, setAppUrl] = useState('');
  useEffect(() => {
    if (typeof window !== 'undefined') setAppUrl(window.location.origin);
  }, []);
  const enrollUrl = `${appUrl}/c/${cardId}`;

  function copy() {
    if (!enrollUrl || typeof navigator === 'undefined') return;
    navigator.clipboard.writeText(enrollUrl).then(
      () => toast(t('linkCopied'), 'success'),
      () => toast(t('copyFailed'), 'error'),
    );
  }

  function downloadQR() {
    const svg = document.querySelector<SVGElement>('#enroll-qr-svg');
    if (!svg) return;
    const xml = new XMLSerializer().serializeToString(svg);
    const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 800;
      canvas.height = 800;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, 800, 800);
      ctx.drawImage(img, 100, 100, 600, 600);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tarjeta-${cardName.replace(/\s+/g, '-').toLowerCase()}-qr.png`;
        a.click();
        URL.revokeObjectURL(url);
      }, 'image/png');
    };
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
  }

  return (
    <div className="card card-pad mb-5">
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
        <div className="bg-white border border-line p-3 rounded-xl flex items-center justify-center self-center sm:self-auto sm:flex-none">
          {enrollUrl ? (
            <QRCodeSVG
              id="enroll-qr-svg"
              value={enrollUrl}
              size={132}
              level="M"
              includeMargin={false}
            />
          ) : (
            <div className="w-[132px] h-[132px] bg-bg2 rounded animate-pulse" />
          )}
        </div>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          <div className="text-[11px] uppercase tracking-[0.18em] text-mute font-semibold mb-1">
            {t('enrollQr')}
          </div>
          <h3 className="font-semibold text-sm sm:text-base text-ink leading-snug">
            {t('enrollLinkTitle')}
          </h3>
          <div className="mt-3 flex items-center gap-2 bg-bg2 border border-line rounded-input px-3 py-2 text-[11px] sm:text-xs font-mono text-mute overflow-hidden">
            <span className="truncate flex-1 text-left" title={enrollUrl}>
              {enrollUrl}
            </span>
          </div>
          <div className="mt-3 grid grid-cols-3 sm:flex sm:flex-wrap gap-2">
            <button
              onClick={copy}
              className="btn-ghost text-xs justify-center px-2"
            >
              {t('copy')}
            </button>
            <button
              onClick={downloadQR}
              className="btn-ghost text-xs justify-center px-2"
            >
              {t('qrPng')}
            </button>
            <a
              href={enrollUrl}
              target="_blank"
              rel="noreferrer"
              className="btn-ghost text-xs justify-center px-2"
            >
              {t('preview')}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

function ToggleActiveButton({
  card,
  onChange,
}: {
  card: { id: string; isActive: boolean; name: string };
  onChange: () => void;
}) {
  const t = useTranslations('app_cards_id');
  const [busy, setBusy] = useState(false);
  async function toggle() {
    const next = !card.isActive;
    if (
      !next &&
      !confirm(t('pauseConfirm', { name: card.name }))
    ) {
      return;
    }
    setBusy(true);
    try {
      await api(`/cards/${card.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: next }),
      });
      toast(next ? t('cardActivated') : t('cardPaused'), 'success');
      onChange();
    } catch (e: any) {
      toast(e.message || t('genericError'), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      onClick={toggle}
      disabled={busy}
      className={card.isActive ? 'btn' : 'btn-primary'}
    >
      {busy ? '…' : card.isActive ? t('pauseBtn') : t('activateBtn')}
    </button>
  );
}

function EditCardModal({
  card,
  allowCustomBg,
  allowFreeRewards,
  showNextReward,
  onClose,
  onSaved,
}: {
  card: Card;
  allowCustomBg: boolean;
  allowFreeRewards: boolean;
  showNextReward: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('app_cards_id');
  // Los campos de cashback y niveles reutilizan los textos del asistente.
  const tn = useTranslations('app_cards_new');
  const [form, setForm] = useState({
    name: card.name,
    // #24 (2026-06-16): nombre de marca mostrado en el pase (independiente del
    // nombre del negocio que ve el dashboard). Vacío = usa el del negocio.
    walletBrandName: (card as any).walletBrandName ?? '',
    description: card.description ?? '',
    rewardText: card.rewardText ?? '',
    terms: card.terms ?? '',
    termsEnabled: card.termsEnabled ?? true,
    dataPolicyEnabled: card.dataPolicyEnabled ?? true,
    primaryColor: card.primaryColor,
    secondaryColor: card.secondaryColor,
    stampActiveColor: card.stampActiveColor ?? (null as string | null),
    stampInactiveColor: card.stampInactiveColor ?? (null as string | null),
    stampContourColor: card.stampContourColor ?? (null as string | null),
    centerBgColor: card.centerBgColor ?? (null as string | null),
    logoBgColor: card.logoBgColor ?? (null as string | null),
    textColor: card.textColor ?? (null as string | null),
    labelColor: card.labelColor ?? (null as string | null),
    logoShape: (card.logoShape ?? 'ROUNDED') as LogoShape,
    stampBgType: (card.stampBgType ?? 'GRADIENT') as 'GRADIENT' | 'SOLID' | 'IMAGE',
    stampBgImageUrl: card.stampBgImageUrl ?? (null as string | null),
    stampIconImageUrl: card.stampIconImageUrl ?? (null as string | null),
    stripStyle: (card.stripStyle ?? null) as EstiloDeTarjeta | null,
    freeRewards: (card.freeRewards ?? []) as FreeReward[],
    stampsRequired: card.stampsRequired ?? 10,
    welcomeStamps: card.welcomeStamps ?? 0,
    minAmountPerStamp:
      card.minAmountPerStamp == null
        ? (null as number | null)
        : Number(card.minAmountPerStamp),
    discountPercent: card.discountPercent ?? 10,
    pointsPerCurrency: Number(card.pointsPerCurrency ?? 0.001),
    cashbackPercent: card.cashbackPercent ?? 5,
    // null = sin mínimo: cualquier compra gana cashback.
    cashbackMinPurchase:
      card.cashbackMinPurchase == null || Number(card.cashbackMinPurchase) <= 0
        ? (null as number | null)
        : Number(card.cashbackMinPurchase),
    tiers: (Array.isArray(card.tiers) ? card.tiers : []) as Tier[],
    tierMetric: (card.tierMetric || 'spend') as TierMetric,
    stampIcon: card.stampIcon ?? '☕',
    heroImageUrl: card.heroImageUrl ?? (null as string | null),
    validUntil: card.validUntil
      ? card.validUntil.split('T')[0]
      : (null as string | null),
    validDaysAfterIssue: card.validDaysAfterIssue ?? (null as number | null),
    locationId: card.locationId ?? (null as string | null),
    howToEarnText: card.howToEarnText ?? '',
    businessName: card.businessName ?? '',
    rewardDescText: card.rewardDescText ?? '',
    stampEarnedMessage: card.stampEarnedMessage ?? '',
    rewardEarnedMessage: card.rewardEarnedMessage ?? '',
    multiRewards: card.multiRewards ?? [],
    activeLinks: card.activeLinks ?? [],
    // COUPON/DISCOUNT/GIFT: tarjeta de sellos destino a la que se transforma el
    // cupón al redimirse. null = auto (primera tarjeta de sellos activa).
    transformIntoCardId: (card as any).transformIntoCardId ?? (null as string | null),
    // false = el cupón no se convierte en nada: se canjea y queda usado.
    // Los cupones anteriores a este campo vienen en true, que es lo que el
    // sistema hacía siempre.
    transformOnRedeem: (card as any).transformOnRedeem !== false,
    // El cupón que NO se gasta: se puede canjear en cada visita. La opción
    // existía en el asistente de creación pero no aquí, así que una tarjeta ya
    // creada no había forma de pasarla a indefinido (Javier, 2026-09-18). En
    // producción eso dejó 77 cupones y NINGUNO indefinido.
    couponIndefinido: (card as any).couponIndefinido === true,
  });
  // Buffer raw del input de multiRewards: el array `form.multiRewards`
  // solo guarda entradas válidas (at>0 + reward no vacío), pero mientras
  // el user escribe "5:" o "5", el input necesita preservar el texto
  // crudo sino se borra en cada keystroke. Sincronizamos los dos: el
  // raw refleja lo tipeado, form.multiRewards guarda lo parseado limpio
  // (que es lo que persiste el backend).
  const [multiRewardsRaw, setMultiRewardsRaw] = useState(
    (card.multiRewards ?? [])
      .map((m) => `${m.at}:${m.reward}`)
      .join(', '),
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showAdvancedColors, setShowAdvancedColors] = useState(false);
  const [locations, setLocations] = useState<Array<{ id: string; name: string }>>([]);
  const [utmLinks, setUtmLinks] = useState(card.utmLinks ?? []);

  useEffect(() => {
    api<any[]>('/locations')
      .then((rows) =>
        setLocations((rows ?? []).map((r) => ({ id: r.id, name: r.name }))),
      )
      .catch(() => {});
  }, []);

  // Cupones (COUPON/DISCOUNT/GIFT): opciones de tarjeta de sellos destino para
  // el selector "Al redimirse, transformar en:".
  const isCouponType =
    card.type === 'COUPON' || card.type === 'DISCOUNT' || card.type === 'GIFT';
  const [stampsCardOptions, setStampsCardOptions] = useState<
    Array<{ id: string; name: string }>
  >([]);
  useEffect(() => {
    if (!isCouponType) return;
    api<Array<{ id: string; name: string; type: string; isActive: boolean }>>('/cards')
      .then((all) =>
        setStampsCardOptions(
          (all ?? [])
            .filter((c) => c.type === 'STAMPS' && c.isActive)
            .map((c) => ({ id: c.id, name: c.name })),
        ),
      )
      .catch(() => setStampsCardOptions([]));
  }, [isCouponType]);

  // Alianzas y clubes son STAMPS por dentro pero dibujan su propia franja
  // (logo del aliado, cupo del plan): ahí un estilo no se vería.
  const admiteEstilo =
    (card.type === 'STAMPS' || card.type === 'CASHBACK' || card.type === 'MEMBERSHIP') &&
    !card.convenioId &&
    !card.clubPlanId;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const payload: any = {
        name: form.name.trim(),
        // #24: '' → null (usa el nombre del negocio en el pase).
        walletBrandName: form.walletBrandName.trim() || null,
        description: form.description,
        rewardText: form.rewardText,
        terms: form.terms,
        termsEnabled: form.termsEnabled,
        dataPolicyEnabled: form.dataPolicyEnabled,
        primaryColor: form.primaryColor,
        secondaryColor: form.secondaryColor,
        stampActiveColor: form.stampActiveColor,
        stampInactiveColor: form.stampInactiveColor,
        stampContourColor: form.stampContourColor,
        centerBgColor: form.centerBgColor,
        logoBgColor: form.logoBgColor,
        textColor: form.textColor,
        labelColor: form.labelColor,
        logoShape: form.logoShape,
        stampBgType: form.stampBgType,
        stampBgImageUrl: form.stampBgType === 'IMAGE' ? form.stampBgImageUrl : null,
        freeRewards: form.freeRewards,
        validUntil: form.validUntil,
        validDaysAfterIssue: form.validDaysAfterIssue,
        locationId: form.locationId,
        howToEarnText: form.howToEarnText,
        businessName: form.businessName,
        rewardDescText: form.rewardDescText,
        stampEarnedMessage: form.stampEarnedMessage,
        rewardEarnedMessage: form.rewardEarnedMessage,
        multiRewards: form.multiRewards,
        activeLinks: form.activeLinks,
        heroImageUrl: form.heroImageUrl,
      };
      if (card.type === 'STAMPS') {
        payload.stampsRequired = form.stampsRequired;
        payload.welcomeStamps = form.welcomeStamps;
        payload.stampIcon = form.stampIcon;
        payload.stampIconImageUrl = form.stampIconImageUrl || null;
        payload.minAmountPerStamp = form.minAmountPerStamp;
      }
      if (admiteEstilo) payload.stripStyle = form.stripStyle;
      if (card.type === 'DISCOUNT') payload.discountPercent = form.discountPercent;
      if (card.type === 'POINTS') payload.pointsPerCurrency = form.pointsPerCurrency;
      if (card.type === 'CASHBACK') {
        // El PATCH no pasa por el ValidationPipe del DTO (llega como Partial):
        // lo que se mande aquí es lo que se guarda, así que se manda ya entero
        // y dentro de 1–100.
        payload.cashbackPercent = Math.min(100, Math.max(1, Math.round(form.cashbackPercent || 5)));
        payload.cashbackMinPurchase = form.cashbackMinPurchase;
      }
      if (card.type === 'MEMBERSHIP') {
        payload.tiers = form.tiers
          .map((tier) => ({
            ...tier,
            name: tier.name.trim(),
            threshold: Math.max(0, Math.round(Number(tier.threshold) || 0)),
          }))
          .filter((tier) => tier.name !== '');
        payload.tierMetric = form.tierMetric;
      }
      if (isCouponType) {
        payload.transformIntoCardId = form.transformIntoCardId;
        payload.transformOnRedeem = form.transformOnRedeem;
        payload.couponIndefinido = form.couponIndefinido;
      }
      await api(`/cards/${card.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      toast(t('cardUpdated'), 'success');
      onSaved();
    } catch (e: any) {
      setErr(e.message || t('saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  function addLink() {
    setForm({
      ...form,
      activeLinks: [...form.activeLinks, { type: 'URL', url: '', label: '' }],
    });
  }
  function updateLink(i: number, patch: Partial<{ type: string; url: string; label: string }>) {
    const next = [...form.activeLinks];
    next[i] = { ...next[i], ...patch };
    setForm({ ...form, activeLinks: next });
  }
  function removeLink(i: number) {
    setForm({ ...form, activeLinks: form.activeLinks.filter((_, j) => j !== i) });
  }

  async function addUtm(source: string, welcomeStamps: number | null, welcomePoints: number | null) {
    if (!source.trim()) return;
    const created = await api<any>(`/cards/${card.id}/utm`, {
      method: 'POST',
      body: JSON.stringify({ source, welcomeStamps, welcomePoints }),
    });
    setUtmLinks([created, ...utmLinks]);
  }
  async function deleteUtm(utmId: string) {
    await api(`/cards/${card.id}/utm/${utmId}`, { method: 'DELETE' });
    setUtmLinks(utmLinks.filter((u) => u.id !== utmId));
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={save}
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl shadow-xl max-w-lg w-full max-h-[90vh] overflow-auto p-5"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold m-0">{t('editCard')}</h2>
          <button type="button" onClick={onClose} className="text-mute hover:text-ink text-xl leading-none">
            ×
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="label">{t('labelName')}</label>
            <input
              className="input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>

          {/* #24 (2026-06-16): nombre de marca en el pase, independiente del
              nombre del negocio (que se mantiene para el dashboard). */}
          <div>
            <label className="label">
              {t('labelWalletBrandName')}
              <span className="text-mute font-normal ml-1">{t('optional')}</span>
            </label>
            <input
              className="input"
              value={form.walletBrandName}
              onChange={(e) => setForm({ ...form, walletBrandName: e.target.value })}
              placeholder={t('walletBrandNamePlaceholder')}
            />
            <p className="text-[11px] text-mute mt-1">
              {t('walletBrandNameHelp')}
            </p>
          </div>

          <div>
            <label className="label">
              {t('labelLocation')}
              <span className="text-mute font-normal ml-1">{t('optional')}</span>
            </label>
            <select
              className="input"
              value={form.locationId ?? ''}
              onChange={(e) =>
                setForm({ ...form, locationId: e.target.value || null })
              }
            >
              <option value="">{t('allLocations')}</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">{t('labelDescription')}</label>
            <textarea
              className="input min-h-[80px]"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder={t('descriptionPlaceholder')}
            />
          </div>
          <div>
            <label className="label">{t('labelReward')}</label>
            <input
              className="input"
              value={form.rewardText}
              onChange={(e) => setForm({ ...form, rewardText: e.target.value })}
            />
          </div>

          {card.type === 'STAMPS' && (
            <>
              <div>
                <label className="label">{t('labelStampsRequired')}</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  className="input max-w-[160px]"
                  value={form.stampsRequired}
                  onChange={(e) =>
                    setForm({ ...form, stampsRequired: Number(e.target.value) })
                  }
                />
              </div>
              <div>
                <label className="label">{t('labelWelcomeStamps')}</label>
                <input
                  type="number"
                  min={0}
                  max={Math.max(0, (form.stampsRequired || 1) - 1)}
                  className="input max-w-[160px]"
                  value={form.welcomeStamps}
                  onChange={(e) => {
                    // El backend lo topa igual al emitir; aquí se topa para que
                    // el negocio no crea que configuró «10 de 10».
                    const n = Math.trunc(Number(e.target.value)) || 0;
                    const tope = Math.max(0, (form.stampsRequired || 1) - 1);
                    setForm({ ...form, welcomeStamps: Math.min(tope, Math.max(0, n)) });
                  }}
                />
                <div className="text-[11px] text-mute mt-1">
                  {t('welcomeStampsHelp')}
                </div>
              </div>
              <div>
                <label className="label">
                  {t('labelMinAmountPerStamp')}
                  <span className="text-mute font-normal ml-1">{t('optional')}</span>
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  placeholder={t('minAmountPlaceholder')}
                  className="input max-w-[200px]"
                  value={form.minAmountPerStamp ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setForm({
                      ...form,
                      minAmountPerStamp: v === '' ? null : Number(v),
                    });
                  }}
                />
                <div className="text-[11px] text-mute mt-1">
                  {t('minAmountHelp')}
                </div>
              </div>
              <div>
                <label className="label">{t('labelStampIcon')}</label>
                <StampIconPicker
                  value={form.stampIcon}
                  onSelect={(icon) => setForm({ ...form, stampIcon: icon })}
                  imageUrl={form.stampIconImageUrl}
                  onImageChange={(url) => setForm({ ...form, stampIconImageUrl: url })}
                />
              </div>
              <div>
                <label className="label">
                  {t('labelHeroImage')}
                </label>
                <p className="text-xs text-mute leading-relaxed -mt-1 mb-2.5">
                  {t.rich('heroImageHelp', { b: (chunks) => <b>{chunks}</b> })}
                </p>
                <ImageUploader
                  value={form.heroImageUrl}
                  onChange={(url) => setForm({ ...form, heroImageUrl: url })}
                  folder="card-hero"
                  crop={false}
                />
              </div>
              {/* Premios intermedios: aquí, con el editor que los dibuja en el
                  sello (antes: un campo de texto aquí y el editor en Diseño;
                  pedido de Javier, 2026-11-26). */}
              {allowFreeRewards && (
                <FreeRewardsEditor
                  value={form.freeRewards}
                  onChange={(v) => setForm({ ...form, freeRewards: v })}
                  maxPos={form.stampsRequired}
                />
              )}
              {/* El campo de texto viejo solo para las tarjetas que ya lo usan:
                  si se escondiera, nadie podría ver ni quitar esos premios. */}
              {(card.multiRewards?.length ?? 0) > 0 && (
              <div>
                <label className="label">
                  {t('labelIntermediateRewards')}
                  <span className="text-mute font-normal ml-1">{t('optional')}</span>
                </label>
                <input
                  className="input"
                  placeholder={t('intermediateRewardsPlaceholder')}
                  value={multiRewardsRaw}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setMultiRewardsRaw(raw);
                    // Parseo defensivo en paralelo: solo entradas válidas
                    // (at>0 + reward no vacío) terminan en form, que es
                    // lo que se persiste al guardar.
                    const parsed = raw
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
                      .map((s) => {
                        const [at, ...rest] = s.split(':');
                        return { at: Number(at) || 0, reward: rest.join(':').trim() };
                      })
                      .filter((m) => m.at > 0 && m.reward);
                    setForm({ ...form, multiRewards: parsed });
                  }}
                />
                <div className="text-[11px] text-mute mt-1">
                  {t.rich('intermediateRewardsSyntax', {
                    code: (chunks) => <code className="bg-bg2 px-1 rounded">{chunks}</code>,
                  })}
                </div>
              </div>
              )}
            </>
          )}

          {card.type === 'DISCOUNT' && (
            <div>
              <label className="label">{t('labelDiscountPercent')}</label>
              <input
                type="number"
                min={1}
                max={100}
                className="input"
                value={form.discountPercent}
                onChange={(e) =>
                  setForm({ ...form, discountPercent: Number(e.target.value) })
                }
              />
            </div>
          )}

          {isCouponType && (
            <div className="mt-1 pt-3 border-t border-line">
              <label className="label">
                {t('transformInto')}{' '}
                <span className="text-mute font-normal">{t('targetStampsCard')}</span>
              </label>
              {/* CUATRO estados, no dos: `transformIntoCardId = null` ya
                  significa "auto", así que "a ninguna" necesita su propio valor
                  (`transformOnRedeem`) y "se puede canjear siempre" el suyo
                  (`couponIndefinido`). Indefinido MANDA sobre los otros dos:
                  transformar un cupón indefinido sería justamente dejar de ser
                  un cupón, así que va con `transformOnRedeem` en false. Mismo
                  orden y mismos valores que el asistente de creación
                  (`cards/new/page.tsx`), para que la tarjeta se edite como se
                  creó. */}
              <select
                className="input"
                value={
                  form.couponIndefinido
                    ? '__indefinido__'
                    : !form.transformOnRedeem
                      ? '__none__'
                      : (form.transformIntoCardId ?? '')
                }
                onChange={(e) => {
                  const v = e.target.value;
                  setForm({
                    ...form,
                    transformIntoCardId:
                      v === '__none__' || v === '__indefinido__' ? null : v || null,
                    transformOnRedeem: v !== '__none__' && v !== '__indefinido__',
                    couponIndefinido: v === '__indefinido__',
                  });
                }}
              >
                <option value="">{t('autoFirstStampsCard')}</option>
                {stampsCardOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
                <option value="__none__">{t('noTransform')}</option>
                <option value="__indefinido__">{t('indefinite')}</option>
              </select>
              <div className="text-[11px] text-mute mt-1 leading-snug">
                {form.couponIndefinido
                  ? t('indefiniteHint')
                  : !form.transformOnRedeem
                    ? t('couponUsedHint')
                    : t('transformHint')}
              </div>
            </div>
          )}

          {card.type === 'POINTS' && (
            <div>
              <label className="label">{t('labelPointsPerCurrency')}</label>
              <input
                type="number"
                step={0.1}
                min={0.1}
                max={100}
                className="input"
                value={Number((form.pointsPerCurrency * 1000).toFixed(2))}
                onChange={(e) =>
                  setForm({
                    ...form,
                    pointsPerCurrency: Number(e.target.value) / 1000,
                  })
                }
              />
            </div>
          )}

          {/* Antes esta pantalla no tenía cómo cambiar el % ni los niveles: una
              tarjeta de cashback o VIP quedaba con lo que se eligió al crearla.
              Los textos son los del asistente para que se lea igual en los dos
              sitios. */}
          {card.type === 'CASHBACK' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="label">{tn('cashbackPercent')}</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  className="input"
                  value={form.cashbackPercent}
                  onChange={(e) =>
                    setForm({ ...form, cashbackPercent: Math.round(Number(e.target.value)) })
                  }
                />
                <div className="text-[11px] text-mute mt-1">{tn('cashbackPercentHint')}</div>
              </div>
              <div>
                <label className="label">
                  {tn('cashbackMinLabel')}
                  <span className="text-mute font-normal ml-1">{tn('optional')}</span>
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  className="input"
                  placeholder={tn('cashbackNoMinPlaceholder')}
                  value={form.cashbackMinPurchase ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setForm({
                      ...form,
                      cashbackMinPurchase: v === '' || Number(v) <= 0 ? null : Number(v),
                    });
                  }}
                />
                <div className="text-[11px] text-mute mt-1">{tn('cashbackMinOptionalHint')}</div>
              </div>
            </div>
          )}

          {card.type === 'MEMBERSHIP' && (
            <TiersEditor
              tiers={form.tiers}
              metric={form.tierMetric}
              onChangeTiers={(tiers) => setForm((f) => ({ ...f, tiers }))}
              onChangeMetric={(tierMetric) => setForm((f) => ({ ...f, tierMetric }))}
            />
          )}

          {/* Primero el ESTILO de la tarjeta; las paletas pre-armadas van al final
              de la parte de diseño porque solo ajustan colores (Javier, 2026-11-26). */}
          {admiteEstilo && (
            <div className="pt-1">
              <EstiloDeLaFranja
                tipo={card.type}
                tierMetric={form.tierMetric}
                tarjeta={{
                  primaryColor: form.primaryColor,
                  secondaryColor: form.secondaryColor,
                  stampActiveColor: form.stampActiveColor,
                  centerBgColor: form.centerBgColor,
                  stampIcon: form.stampIcon,
                  stampIconImageUrl: form.stampIconImageUrl,
                  requeridos: form.stampsRequired || 10,
                  premio: form.rewardText,
                  freeRewards: allowFreeRewards ? form.freeRewards : [],
                  porcentaje: form.cashbackPercent ?? 0,
                  niveles: nivelesDeLaTarjeta(form.tiers),
                }}
                estilo={form.stripStyle}
                onEstilo={(v) => setForm((f) => ({ ...f, stripStyle: v }))}
                onIconoImagen={(url) => setForm((f) => ({ ...f, stampIconImageUrl: url }))}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">{t('labelPrimaryColor')}</label>
              <input
                type="color"
                className="input h-11 p-1"
                value={form.primaryColor}
                onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
              />
            </div>
            <div>
              <label className="label">{t('labelSecondaryColor')}</label>
              <input
                type="color"
                className="input h-11 p-1"
                value={form.secondaryColor}
                onChange={(e) =>
                  setForm({ ...form, secondaryColor: e.target.value })
                }
              />
            </div>
          </div>

          {/* Aviso honesto: Apple/Google Wallet no renderizan degradados en
              el fondo del pase — que la config no prometa lo imposible. */}
          <p className="text-[11px] text-mute leading-relaxed m-0">
            {t('walletSolidBgNote')}
          </p>
          {/* Fondo/chip detrás del logo — da contraste a logos blancos o
              transparentes que quedaban invisibles sobre la tarjeta y el
              pase. Off por defecto (no cambia tarjetas existentes). */}
          <div className="rounded-lg border border-line p-3">
            <label className="label m-0">{t('logoBackground')}</label>
            <div className="text-[11px] text-mute mt-0.5 leading-snug">
              Si tu logo es blanco o se ve invisible, ponle un fondo detrás. Sin
              fondo, el logo va directo sobre el color de la tarjeta.
            </div>

            {/* Las cuatro opciones SIEMPRE a la vista, y marcada la que está
                puesta.

                Antes «sin fondo» solo existía como un «Quitar» en la esquina, y
                los colores aparecían únicamente si el fondo ya estaba activado.
                Quien buscaba «transparente» abría el selector de color del
                navegador —que no tiene transparencia, es un control del sistema
                y no lo pintamos nosotros— y se quedaba ahí. */}
            <div className="grid grid-cols-4 gap-1.5 mt-2">
              {[
                { id: null as string | null, texto: 'Sin fondo' },
                { id: '#FFFFFF', texto: 'Blanco' },
                { id: '#111111', texto: 'Oscuro' },
              ].map((o) => {
                const activa = (form.logoBgColor ?? null) === o.id;
                return (
                  <button
                    key={o.texto}
                    type="button"
                    onClick={() => setForm({ ...form, logoBgColor: o.id })}
                    className={`flex flex-col items-center gap-1 py-2 rounded-input border-2 transition ${
                      activa
                        ? 'border-brand bg-brand-soft'
                        : 'border-line hover:border-brand/40'
                    }`}
                  >
                    <span
                      className={`w-5 h-5 rounded-full border border-line ${
                        o.id === null ? 'bg-transparent' : ''
                      }`}
                      style={o.id ? { background: o.id } : undefined}
                    />
                    <span className="text-[10px] leading-none">{o.texto}</span>
                  </button>
                );
              })}

              {/* El color a medida. El input del navegador no sabe de
                  transparencia: por eso «Sin fondo» es un botón aparte y no un
                  valor dentro del selector. */}
              <label
                className={`flex flex-col items-center gap-1 py-2 rounded-input border-2 transition cursor-pointer ${
                  form.logoBgColor &&
                  form.logoBgColor !== '#FFFFFF' &&
                  form.logoBgColor !== '#111111'
                    ? 'border-brand bg-brand-soft'
                    : 'border-line hover:border-brand/40'
                }`}
              >
                <span
                  className="w-5 h-5 rounded-full border border-line"
                  style={{
                    background:
                      form.logoBgColor ??
                      'conic-gradient(red, yellow, lime, aqua, blue, magenta, red)',
                  }}
                />
                <span className="text-[10px] leading-none">Otro color</span>
                <input
                  type="color"
                  className="sr-only"
                  value={form.logoBgColor ?? '#FFFFFF'}
                  onChange={(e) =>
                    setForm({ ...form, logoBgColor: e.target.value })
                  }
                />
              </label>
            </div>

            {/* Forma del logo. Los logos que son una palabra se leen como una
                mancha en un cuadrado de 28 px — para esos está RECTANGULAR. */}
            <div className="mt-3">
              <div className="text-sm font-medium">Forma del logo</div>
              <div className="grid grid-cols-4 gap-1.5 mt-1.5">
                {LOGO_SHAPES.map((f) => {
                  const activa = (form.logoShape ?? 'ROUNDED') === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setForm({ ...form, logoShape: f.id })}
                      title={f.label}
                      className={`flex flex-col items-center gap-1 py-2 rounded-input border-2 transition ${
                        activa
                          ? 'border-brand bg-brand-soft'
                          : 'border-line hover:border-brand/40'
                      }`}
                    >
                      <span
                        className={`bg-ink/70 ${
                          f.id === 'SQUARE'
                            ? 'w-5 h-5 rounded-none'
                            : f.id === 'CIRCLE'
                              ? 'w-5 h-5 rounded-full'
                              : f.id === 'RECTANGLE'
                                ? 'w-8 h-5 rounded-[2px]'
                                : 'w-5 h-5 rounded-md'
                        }`}
                      />
                      <span className="text-[10px] leading-tight text-center px-0.5">
                        {f.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="text-[11px] text-mute mt-1 leading-snug">
                Solo cambia la tarjeta que ve el cliente en la web. El pase de
                Apple y Google lo dibuja cada plataforma a su manera.
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-line">
            <label className="label">Color de los textos</label>
            <div className="grid grid-cols-2 gap-3">
              <ModalAdvancedColor
                label="Textos"
                value={form.textColor}
                onChange={(v) => setForm({ ...form, textColor: v })}
              />
              <ModalAdvancedColor
                label="Títulos pequeños"
                value={form.labelColor}
                onChange={(v) => setForm({ ...form, labelColor: v })}
              />
            </div>
            <div
              className="mt-2 rounded-lg px-3 py-2 flex justify-between"
              style={{ background: form.primaryColor }}
            >
              <div>
                <div
                  className="text-[9px] tracking-[0.14em] uppercase font-semibold"
                  style={{ color: form.labelColor ?? 'rgb(245,241,232)' }}
                >
                  Recompensa
                </div>
                <div
                  className="text-sm font-semibold"
                  style={{ color: form.textColor ?? '#FFFFFF' }}
                >
                  {form.rewardText || 'Café gratis'}
                </div>
              </div>
              <div className="text-right">
                <div
                  className="text-[9px] tracking-[0.14em] uppercase font-semibold"
                  style={{ color: form.labelColor ?? 'rgb(245,241,232)' }}
                >
                  Cliente
                </div>
                <div
                  className="text-sm font-semibold"
                  style={{ color: form.textColor ?? '#FFFFFF' }}
                >
                  TU NOMBRE
                </div>
              </div>
            </div>
            <div className="text-[11px] text-mute mt-1 leading-snug">
              Sin elegir, los textos van en blanco. En iPhone se ve tal cual; en
              Android, Google elige solo el color del texto según el fondo.
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvancedColors((v) => !v)}
            className="text-xs text-brand hover:underline"
          >
            {showAdvancedColors ? t('hideAdvancedColors') : t('showAdvancedColors')}
          </button>
          {showAdvancedColors && (
            <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-bg2/40">
              <ModalAdvancedColor
                label={t('colorStampActive')}
                value={form.stampActiveColor}
                onChange={(v) => setForm({ ...form, stampActiveColor: v })}
              />
              <ModalAdvancedColor
                label={t('colorStampInactive')}
                value={form.stampInactiveColor}
                onChange={(v) => setForm({ ...form, stampInactiveColor: v })}
              />
              <ModalAdvancedColor
                label={t('colorContour')}
                value={form.stampContourColor}
                onChange={(v) => setForm({ ...form, stampContourColor: v })}
              />
              <ModalAdvancedColor
                label={t('colorCenterBg')}
                value={form.centerBgColor}
                onChange={(v) => setForm({ ...form, centerBgColor: v })}
              />
            </div>
          )}

          {/* El fondo del área es del cartón clásico; los estilos usan el color central. */}
          {(card.type === 'STAMPS' || card.type === 'HYBRID' || card.type === 'VISITS') && !form.stripStyle && (
            <div className="pt-3 border-t border-line">
              <label className="label">{t('stampAreaBackground')}</label>
              <div className="grid grid-cols-3 gap-2 mt-1">
                {([
                  { v: 'GRADIENT', label: 'Degradado', hint: 'Clásico' },
                  { v: 'SOLID', label: 'Color sólido', hint: 'Uniforme' },
                  ...(allowCustomBg
                    ? [{ v: 'IMAGE', label: 'Imagen', hint: 'Personalizada' }]
                    : []),
                ] as const).map((o) => {
                  const on = form.stampBgType === o.v;
                  return (
                    <button
                      key={o.v}
                      type="button"
                      onClick={() => setForm({ ...form, stampBgType: o.v as any })}
                      className={`rounded-lg px-2 py-2 text-center transition border-2 ${
                        on ? 'border-brand bg-brand/10' : 'border-line bg-transparent'
                      }`}
                    >
                      <div className={`text-xs font-semibold ${on ? 'text-brand' : 'text-ink'}`}>
                        {o.label}
                      </div>
                      <div className="text-[10px] text-mute">{o.hint}</div>
                    </button>
                  );
                })}
              </div>
              {form.stampBgType === 'IMAGE' && allowCustomBg && (
                <div className="mt-3">
                  <ImageUploader
                    value={form.stampBgImageUrl}
                    onChange={(url) => setForm({ ...form, stampBgImageUrl: url })}
                    folder="card-stamp-bg"
                  />
                  <div className="text-[11px] text-mute mt-2 leading-relaxed">
                    Resolución recomendada <b>1200×420 px</b> · PNG/JPG/WEBP · &lt;500 KB ·
                    relación <b>20:7</b> · se recorta en modo <b>cubrir</b> (centrado), nunca
                    se deforma ni se estira. Solo afecta el área de los sellos.
                  </div>
                </div>
              )}
            </div>
          )}


          <div className="pt-3 border-t border-line">
            <div className="text-[11px] uppercase tracking-[0.18em] text-mute font-semibold mb-2">
              ✨ {t('presetStyles')}
            </div>
            <WalletStylesGallery
              current={{
                primaryColor: form.primaryColor,
                secondaryColor: form.secondaryColor,
                stampActiveColor: form.stampActiveColor,
                stampInactiveColor: form.stampInactiveColor,
                stampContourColor: form.stampContourColor,
                centerBgColor: form.centerBgColor,
              }}
              onApply={(style) => {
                setForm({
                  ...form,
                  primaryColor: style.colors.primaryColor,
                  secondaryColor: style.colors.secondaryColor,
                  stampActiveColor: style.colors.stampActiveColor,
                  stampInactiveColor: style.colors.stampInactiveColor,
                  stampContourColor: style.colors.stampContourColor,
                  centerBgColor: style.colors.centerBgColor,
                });
              }}
            />
          </div>

          <div className="pt-3 border-t border-line">
            <div className="flex items-center justify-between">
              <label className="label m-0">{t('termsAndConditions')}</label>
              <button
                type="button"
                onClick={() => setForm({ ...form, termsEnabled: !form.termsEnabled })}
                className={`relative w-10 h-5 rounded-full transition ${
                  form.termsEnabled ? 'bg-brand' : 'bg-bg2 border border-line'
                }`}
                aria-label={t('toggleTermsAria')}
              >
                <span
                  className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition ${
                    form.termsEnabled ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </button>
            </div>
            {form.termsEnabled ? (
              <textarea
                className="input min-h-[80px] mt-2"
                value={form.terms}
                onChange={(e) => setForm({ ...form, terms: e.target.value })}
                placeholder={t('termsPlaceholder')}
              />
            ) : (
              <div className="text-xs text-mute mt-2">
                {t('noTermsShown')}
              </div>
            )}
          </div>

          {/* PDF Software(8): toggle de la casilla de políticas de datos. */}
          <div className="pt-3 border-t border-line">
            <div className="flex items-center justify-between">
              <label className="label m-0">{t('dataPolicyToggle')}</label>
              <button
                type="button"
                onClick={() => setForm({ ...form, dataPolicyEnabled: !form.dataPolicyEnabled })}
                className={`relative w-10 h-5 rounded-full transition ${
                  form.dataPolicyEnabled ? 'bg-brand' : 'bg-bg2 border border-line'
                }`}
                aria-label={t('dataPolicyToggle')}
              >
                <span
                  className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition ${
                    form.dataPolicyEnabled ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </button>
            </div>
            <p className="text-xs text-mute mt-2">{t('dataPolicyToggleHint')}</p>
          </div>

          <div className="pt-3 border-t border-line">
            <CardExpiryPicker
              value={{
                validUntil: form.validUntil,
                validDaysAfterIssue: form.validDaysAfterIssue,
              }}
              onChange={(v) =>
                setForm({
                  ...form,
                  validUntil: v.validUntil,
                  validDaysAfterIssue: v.validDaysAfterIssue,
                })
              }
            />
          </div>

          <div className="pt-3 border-t border-line space-y-2">
            <div className="text-xs uppercase tracking-wider text-mute font-semibold">
              {t('infoBack')}
            </div>
            {(() => {
              const isCoupon =
                card.type === 'COUPON' ||
                card.type === 'DISCOUNT' ||
                card.type === 'GIFT';
              return (
                <>
                  <input
                    className="input"
                    placeholder={
                      isCoupon
                        ? t('howToEarnCouponPlaceholder')
                        : t('howToEarnStampPlaceholder')
                    }
                    value={form.howToEarnText}
                    onChange={(e) =>
                      setForm({ ...form, howToEarnText: e.target.value })
                    }
                  />
                  <input
                    className="input"
                    placeholder={t('businessNamePlaceholder')}
                    value={form.businessName}
                    onChange={(e) =>
                      setForm({ ...form, businessName: e.target.value })
                    }
                  />
                  <input
                    className="input"
                    placeholder={t('rewardDescPlaceholder')}
                    value={form.rewardDescText}
                    onChange={(e) =>
                      setForm({ ...form, rewardDescText: e.target.value })
                    }
                  />
                  {/* Mensaje de sello ganado: oculto para cupones (no
                      hay "sello en progreso", se canjea una vez). */}
                  {!isCoupon && (
                    <input
                      className="input"
                      placeholder={t('stampEarnedMessagePlaceholder')}
                      value={form.stampEarnedMessage}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          stampEarnedMessage: e.target.value,
                        })
                      }
                    />
                  )}
                  <input
                    className="input"
                    placeholder={
                      isCoupon
                        ? t('rewardEarnedCouponPlaceholder')
                        : t('rewardEarnedMessagePlaceholder')
                    }
                    value={form.rewardEarnedMessage}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        rewardEarnedMessage: e.target.value,
                      })
                    }
                  />
                </>
              );
            })()}
          </div>

          <div className="pt-3 border-t border-line">
            <div className="text-xs uppercase tracking-wider text-mute font-semibold mb-2">
              {t('activeLinks')}
            </div>
            {form.activeLinks.map((link, i) => (
              <div key={i} className="grid grid-cols-[100px_minmax(0,1fr)_minmax(0,1fr)_24px] gap-2 mb-2 items-center">
                <select
                  className="input"
                  value={link.type}
                  onChange={(e) => updateLink(i, { type: e.target.value })}
                >
                  <option value="URL">{t('linkTypeUrl')}</option>
                  <option value="PHONE">{t('linkTypePhone')}</option>
                  <option value="EMAIL">{t('linkTypeEmail')}</option>
                  <option value="ADDRESS">{t('linkTypeAddress')}</option>
                </select>
                <input
                  className="input"
                  placeholder="https://..."
                  value={link.url}
                  onChange={(e) => updateLink(i, { url: e.target.value })}
                />
                <input
                  className="input"
                  placeholder={t('linkLabelPlaceholder')}
                  value={link.label}
                  onChange={(e) => updateLink(i, { label: e.target.value })}
                />
                <button
                  type="button"
                  onClick={() => removeLink(i)}
                  className="text-mute hover:text-bad"
                  aria-label={t('removeAria')}
                >
                  ×
                </button>
              </div>
            ))}
            <button type="button" onClick={addLink} className="btn-ghost w-full text-sm">
              {t('addLink')}
            </button>
          </div>

          <div className="pt-3 border-t border-line">
            <div className="text-xs uppercase tracking-wider text-mute font-semibold mb-2">
              {t('utmLinks')}
            </div>
            <UtmManager
              cardId={card.id}
              links={utmLinks}
              onAdd={addUtm}
              onDelete={deleteUtm}
            />
          </div>
        </div>

        {err && (
          <div className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad-ink">
            {err}
          </div>
        )}

        <div className="flex justify-end gap-2 mt-5">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            {t('cancel')}
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            <Icon name="check" /> {busy ? t('saving') : t('saveChanges')}
          </button>
        </div>
      </form>
    </div>
  );
}

function ModalAdvancedColor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  const t = useTranslations('app_cards_id');
  const enabled = value != null;
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="label m-0 text-xs">{label}</label>
        <button
          type="button"
          onClick={() => onChange(enabled ? null : '#000000')}
          className="text-[10px] text-brand hover:underline"
        >
          {enabled ? t('clear') : t('useCustom')}
        </button>
      </div>
      <input
        type="color"
        className="input h-9 p-1 w-full"
        disabled={!enabled}
        value={value ?? '#000000'}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function UtmManager({
  cardId,
  links,
  onAdd,
  onDelete,
}: {
  cardId: string;
  links: NonNullable<Card['utmLinks']>;
  onAdd: (source: string, welcomeStamps: number | null, welcomePoints: number | null) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const t = useTranslations('app_cards_id');
  const [source, setSource] = useState('');
  const [stamps, setStamps] = useState<string>('');
  const [points, setPoints] = useState<string>('');
  const [adding, setAdding] = useState(false);

  async function handleAdd() {
    if (!source.trim()) return;
    setAdding(true);
    try {
      await onAdd(
        source.trim(),
        stamps ? Number(stamps) : null,
        points ? Number(points) : null,
      );
      setSource('');
      setStamps('');
      setPoints('');
    } finally {
      setAdding(false);
    }
  }

  const baseUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/c/u/` : '/c/u/';

  return (
    <div className="space-y-2">
      <div className="text-[11px] text-mute">
        {t('utmHelp')}
      </div>
      {links.map((u) => (
        <div
          key={u.id}
          className="flex items-center justify-between gap-2 p-2 rounded bg-bg2 text-xs"
        >
          <div className="flex-1 min-w-0">
            <div className="font-medium truncate">{u.source}</div>
            <a
              href={`${baseUrl}${u.slug}`}
              target="_blank"
              rel="noreferrer"
              className="text-brand hover:underline truncate block"
            >
              {baseUrl}{u.slug}
            </a>
            <div className="text-mute mt-0.5">
              {t('bonusLabel')} {u.welcomeStamps ? t('bonusStamps', { count: u.welcomeStamps }) + ' ' : ''}
              {u.welcomePoints ? t('bonusPoints', { count: u.welcomePoints }) + ' ' : ''}
              {!u.welcomeStamps && !u.welcomePoints && t('noBonus')} ·{' '}
              {t('usesCount', { count: u.useCount })}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onDelete(u.id)}
            className="text-mute hover:text-bad text-lg leading-none"
            aria-label={t('deleteUtmAria')}
          >
            ×
          </button>
        </div>
      ))}
      <div className="grid grid-cols-[minmax(0,1fr)_70px_70px_auto] gap-2">
        <input
          className="input"
          placeholder={t('utmSourcePlaceholder')}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
        <input
          className="input"
          placeholder={t('utmStampsPlaceholder')}
          type="number"
          min={1}
          value={stamps}
          onChange={(e) => setStamps(e.target.value)}
        />
        <input
          className="input"
          placeholder={t('utmPointsPlaceholder')}
          type="number"
          min={1}
          value={points}
          onChange={(e) => setPoints(e.target.value)}
        />
        <button
          type="button"
          onClick={handleAdd}
          disabled={!source.trim() || adding}
          className="btn-primary disabled:opacity-50"
        >
          +
        </button>
      </div>
    </div>
  );
}

// ─── Tabs ───
function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition -mb-px ${
        active
          ? 'border-ink text-ink'
          : 'border-transparent text-mute hover:text-ink hover:border-line'
      }`}
    >
      {children}
    </button>
  );
}

// ═══════════════════════════════════════════════════════════
// Analytics dashboard granular por card
// ═══════════════════════════════════════════════════════════

type CardMetrics = {
  cardId: string;
  cardType: string;
  kpis: {
    totalPasses: number;
    activePasses: number;
    completedPasses: number;
    revokedPasses: number;
    activeLast30: number;
    inactiveLast30: number;
    newLast7: number;
    totalScans: number;
    scansLast30: number;
    redemptions: number;
    avgScansPerCustomer: number;
  };
  revenue: {
    total: number;
    last30: number;
    avgTicket: number;
    scansWithPurchase: number;
  };
  scansByDay: Array<{ date: string; count: number }>;
  newPassesByDay: Array<{ date: string; count: number }>;
  revenueByDay: Array<{ date: string; amount: number }>;
  funnel: Array<{ key: string; label: string; count: number; pct: number }>;
  topCustomers: Array<{
    customerId: string;
    fullName: string;
    scans: number;
    revenue: number;
    lastVisit: string | null;
  }>;
  topByRevenue: Array<{
    customerId: string;
    fullName: string;
    scans: number;
    revenue: number;
    lastVisit: string | null;
  }>;
  byType: {
    cashback?: { totalAdded: number; totalRedeemed: number; balanceOutstanding: number };
    points?: { totalAdded: number; totalRedeemed: number; balanceOutstanding: number };
    membership?: {
      distribution: Array<{ name: string; count: number }>;
      avgTierProgress: number;
    };
    progress?: { completionRate: number; avgDaysToComplete: number | null };
  };
};

function CardAnalytics({ cardId }: { cardId: string }) {
  const t = useTranslations('app_cards_id');
  const [data, setData] = useState<CardMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    api<CardMetrics>(`/metrics/cards/${cardId}`)
      .then(setData)
      .catch((e) => setErr(e.message || t('analyticsLoadError')))
      .finally(() => setLoading(false));
  }, [cardId]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <div className="h-3 w-20 bg-bg2 rounded animate-shimmer" />
              <div className="h-7 w-16 bg-bg2 rounded mt-2 animate-shimmer" />
            </div>
          ))}
        </div>
        <div className="card card-pad">
          <div className="h-32 bg-bg2 rounded animate-shimmer" />
        </div>
      </div>
    );
  }

  if (err || !data) {
    return (
      <div className="card card-pad text-center text-mute">
        {err || t('noData')}
      </div>
    );
  }

  const k = data.kpis;
  const isProgressType =
    data.cardType === 'STAMPS' ||
    data.cardType === 'HYBRID' ||
    data.cardType === 'VISITS';
  const retentionRate =
    k.totalPasses === 0 ? 0 : Math.round((k.activeLast30 / k.totalPasses) * 100);

  return (
    <div className="space-y-5">
      {/* KPIs principales */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Kpi2 label={t('kpiPassesIssued')} value={k.totalPasses} sub={t('subNewThisWeek', { count: k.newLast7 })} />
        <Kpi2
          label={t('kpiActive')}
          value={k.activeLast30}
          accent="ok"
          sub={t('subRetention30d', { rate: retentionRate })}
        />
        <Kpi2
          label={t('kpiInactive30d')}
          value={k.inactiveLast30}
          accent={k.inactiveLast30 > k.activeLast30 ? 'warn' : undefined}
          sub={t('subChurnRisk')}
        />
        <Kpi2
          label={t('kpiRedemptions')}
          value={k.redemptions}
          accent="brand"
          sub={t('subTotalScans', { count: k.totalScans })}
        />
      </div>

      {/* Gráfico de actividad */}
      <div className="card card-pad">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-sm font-semibold m-0">📈 {t('activity30d')}</h3>
            <p className="text-xs text-mute mt-0.5">
              {t('activity30dSub', { avg: k.avgScansPerCustomer })}
            </p>
          </div>
          <div className="text-xs text-mute">
            <span className="inline-block w-2 h-2 rounded-full bg-brand mr-1.5" />
            {t('legendScans')}
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 ml-3 mr-1.5" />
            {t('legendNewPasses')}
          </div>
        </div>
        <DualBarChart
          scans={data.scansByDay}
          newPasses={data.newPassesByDay}
        />
      </div>

      {/* Facturación de tarjetas fidelizadas */}
      {data.revenue.scansWithPurchase > 0 && (
        <div className="card card-pad">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-semibold m-0">💵 {t('revenueGenerated')}</h3>
              <p className="text-xs text-mute mt-0.5">
                {t('revenueGeneratedHelp')}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <Kpi2
              label={t('revenue30d')}
              value={`$${data.revenue.last30.toLocaleString('es-CO')}`}
              accent="ok"
            />
            <Kpi2
              label={t('revenueTotal')}
              value={`$${data.revenue.total.toLocaleString('es-CO')}`}
            />
            <Kpi2
              label={t('avgTicket')}
              value={`$${data.revenue.avgTicket.toLocaleString('es-CO')}`}
              accent="brand"
            />
            <Kpi2
              label={t('registeredPurchases')}
              value={data.revenue.scansWithPurchase}
              sub={t('subWithAmount')}
            />
          </div>
          <RevenueBarChart data={data.revenueByDay} />
        </div>
      )}

      {/* Top clientes por facturación */}
      {data.topByRevenue && data.topByRevenue.length > 0 && (
        <div className="card card-pad">
          <h3 className="text-sm font-semibold m-0 mb-3">
            💎 {t('topByRevenue')}
          </h3>
          <div className="space-y-1.5">
            {data.topByRevenue.map((c, i) => (
              <Link
                key={c.customerId}
                href={`/app/customers/${c.customerId}`}
                className="flex items-center gap-3 p-2 rounded-lg hover:bg-bg2 transition"
              >
                <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-xs font-bold text-emerald-700">
                  {i + 1}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-sm truncate">{c.fullName}</div>
                  <div className="text-[11px] text-mute">
                    {t('scansCount', { count: c.scans })}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-base font-bold text-emerald-700">
                    ${c.revenue.toLocaleString('es-CO')}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Embudo (solo progress types) */}
      {isProgressType && data.funnel.length > 0 && (
        <div className="card card-pad">
          <h3 className="text-sm font-semibold m-0 mb-3">🎯 {t('loyaltyFunnel')}</h3>
          <div className="space-y-2">
            {data.funnel.map((stage, i) => (
              <div key={stage.key}>
                <div className="flex items-center justify-between text-xs mb-1">
                  <div className="font-semibold">{stage.label}</div>
                  <div className="text-mute">
                    <strong className="text-ink">{stage.count}</strong>
                    <span className="ml-2">{stage.pct}%</span>
                  </div>
                </div>
                <div className="h-2 bg-bg2 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-brand to-violet-400"
                    style={{ width: `${stage.pct}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          {data.byType.progress && (
            <div className="mt-4 pt-3 border-t border-line grid grid-cols-2 gap-3 text-sm">
              <div>
                <div className="text-mute text-[11px] uppercase tracking-wider font-semibold">
                  {t('completionRate')}
                </div>
                <div className="text-lg font-bold mt-1">
                  {data.byType.progress.completionRate}%
                </div>
              </div>
              <div>
                <div className="text-mute text-[11px] uppercase tracking-wider font-semibold">
                  {t('avgTime')}
                </div>
                <div className="text-lg font-bold mt-1">
                  {data.byType.progress.avgDaysToComplete != null
                    ? t('daysCount', { count: data.byType.progress.avgDaysToComplete })
                    : '—'}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stats por tipo */}
      {data.byType.cashback && (
        <div className="card card-pad">
          <h3 className="text-sm font-semibold m-0 mb-3">💰 {t('cashback')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Kpi2
              label={t('totalIssued')}
              value={`$${data.byType.cashback.totalAdded.toLocaleString('es-CO')}`}
            />
            <Kpi2
              label={t('redeemed')}
              value={`$${data.byType.cashback.totalRedeemed.toLocaleString('es-CO')}`}
              accent="ok"
            />
            <Kpi2
              label={t('customerBalance')}
              value={`$${data.byType.cashback.balanceOutstanding.toLocaleString('es-CO')}`}
              accent="amber"
              sub={t('outstandingLiability')}
            />
          </div>
        </div>
      )}

      {data.byType.points && (
        <div className="card card-pad">
          <h3 className="text-sm font-semibold m-0 mb-3">⭐ {t('points')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Kpi2 label={t('issued')} value={data.byType.points.totalAdded} />
            <Kpi2
              label={t('redeemedPlural')}
              value={data.byType.points.totalRedeemed}
              accent="ok"
            />
            <Kpi2
              label={t('customerBalance')}
              value={data.byType.points.balanceOutstanding}
              accent="amber"
            />
          </div>
        </div>
      )}

      {data.byType.membership && (
        <div className="card card-pad">
          <h3 className="text-sm font-semibold m-0 mb-1">👑 {t('tierDistribution')}</h3>
          <p className="text-xs text-mute mb-3">
            {t.rich('avgTierProgress', {
              value: data.byType.membership.avgTierProgress,
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </p>
          <div className="space-y-2">
            {data.byType.membership.distribution.map((d) => {
              const max = Math.max(
                ...data.byType.membership!.distribution.map((x) => x.count),
                1,
              );
              const pct = Math.round((d.count / max) * 100);
              return (
                <div key={d.name}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-semibold">{d.name}</span>
                    <span className="text-mute">{t('customersCount', { count: d.count })}</span>
                  </div>
                  <div className="h-2 bg-bg2 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-amber-400 to-amber-600"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Top clientes */}
      <div className="card card-pad">
        <h3 className="text-sm font-semibold m-0 mb-3">🏆 {t('top10Customers')}</h3>
        {data.topCustomers.length === 0 ? (
          <div className="text-sm text-mute text-center py-6">
            {t('noActivityYet')}
          </div>
        ) : (
          <div className="space-y-1.5">
            {data.topCustomers.map((c, i) => (
              <Link
                key={c.customerId}
                href={`/app/customers/${c.customerId}`}
                className="flex items-center gap-3 p-2 rounded-lg hover:bg-bg2 transition"
              >
                <div className="w-8 h-8 rounded-full bg-bg2 flex items-center justify-center text-xs font-bold text-mute">
                  {i + 1}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-semibold text-sm truncate">{c.fullName}</div>
                  <div className="text-[11px] text-mute">
                    {c.lastVisit
                      ? t('lastVisit', { when: formatRelative(c.lastVisit, t) })
                      : t('noActivity')}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-base font-bold">{c.scans}</div>
                  <div className="text-[10px] uppercase tracking-wider text-mute">
                    {t('scansLabel')}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Dual bar chart inline (sin lib externa) ───
function DualBarChart({
  scans,
  newPasses,
}: {
  scans: Array<{ date: string; count: number }>;
  newPasses: Array<{ date: string; count: number }>;
}) {
  const t = useTranslations('app_cards_id');
  const max = Math.max(
    ...scans.map((s) => s.count),
    ...newPasses.map((p) => p.count),
    1,
  );
  // Combinamos por fecha para que las barras estén en pares (scans + new) por día
  const byDate = new Map<string, { scans: number; newPasses: number }>();
  for (const s of scans) {
    byDate.set(s.date, { scans: s.count, newPasses: 0 });
  }
  for (const p of newPasses) {
    const existing = byDate.get(p.date);
    if (existing) existing.newPasses = p.count;
    else byDate.set(p.date, { scans: 0, newPasses: p.count });
  }
  const sorted = Array.from(byDate.entries()).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return (
    <div className="flex items-end gap-1 h-32">
      {sorted.map(([date, vals]) => {
        const scanH = (vals.scans / max) * 100;
        const newH = (vals.newPasses / max) * 100;
        const day = new Date(date).getDate();
        return (
          <div
            key={date}
            className="flex-1 flex flex-col items-center gap-0.5 group relative"
            title={t('chartBarTooltip', { date, scans: vals.scans, passes: vals.newPasses })}
          >
            <div className="flex items-end gap-px h-full w-full">
              <div
                className="flex-1 bg-brand/80 rounded-sm group-hover:bg-brand transition"
                style={{ height: `${scanH}%`, minHeight: vals.scans > 0 ? 2 : 0 }}
              />
              <div
                className="flex-1 bg-emerald-500/80 rounded-sm group-hover:bg-emerald-500 transition"
                style={{ height: `${newH}%`, minHeight: vals.newPasses > 0 ? 2 : 0 }}
              />
            </div>
            {sorted.length <= 30 && day % 5 === 0 && (
              <div className="text-[8px] text-mute mt-0.5">{day}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Kpi2 con sub-texto ───
function Kpi2({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: number | string;
  sub?: string;
  accent?: 'brand' | 'ok' | 'amber' | 'warn';
}) {
  const cls: Record<string, string> = {
    brand: 'text-brand',
    ok: 'text-ok',
    amber: 'text-amber-600',
    warn: 'text-rose-500',
  };
  return (
    <div className="card p-4 min-w-0">
      <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">
        {label}
      </div>
      <div className={`text-xl font-bold mt-1 break-words ${accent ? cls[accent] : ''}`}>
        {value}
      </div>
      {sub && <div className="text-[11px] text-mute mt-1">{sub}</div>}
    </div>
  );
}

function formatRelative(
  iso: string,
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  const d = new Date(iso);
  const ms = Date.now() - d.getTime();
  const hours = ms / (1000 * 60 * 60);
  if (hours < 1) return t('relMinutesAgo');
  if (hours < 24) return t('relHoursAgo', { hours: Math.floor(hours) });
  const days = Math.floor(hours / 24);
  if (days < 30) return t('relDaysAgo', { days });
  return d.toLocaleDateString('es-CO');
}

// ─── Bar chart de facturación diaria (30d) ───
function RevenueBarChart({ data }: { data: Array<{ date: string; amount: number }> }) {
  const max = Math.max(...data.map((d) => d.amount), 1);
  return (
    <div>
      <div className="flex items-end gap-1 h-24">
        {data.map((d) => {
          const h = (d.amount / max) * 100;
          const day = new Date(d.date).getDate();
          return (
            <div
              key={d.date}
              className="flex-1 flex flex-col items-center gap-0.5 group"
              title={`${d.date} · $${d.amount.toLocaleString('es-CO')}`}
            >
              <div
                className="w-full bg-emerald-500/70 group-hover:bg-emerald-500 rounded-sm transition"
                style={{ height: `${h}%`, minHeight: d.amount > 0 ? 2 : 0 }}
              />
              {data.length <= 30 && day % 5 === 0 && (
                <div className="text-[8px] text-mute">{day}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
