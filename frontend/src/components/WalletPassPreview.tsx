'use client';
import { llevaCarton, textoDeLaCredencial } from '@/lib/credencial.mjs';
/**
 * Preview premium de tarjeta wallet — usado en:
 *   - /app/cards/new (wizard, vista en vivo de la tarjeta que se está creando)
 *   - /app/cards/[id] tab Detalle (preview de la card existente)
 *   - /w/[passId] (cliente final, antes de que instale en su wallet)
 *
 * Fidelidad ante todo: el pase INSTALADO (Apple .pkpass / Google Wallet)
 * solo admite un color de fondo sólido — el degradado únicamente existe en
 * la imagen del área de sellos (strip). Esta vista previa replica eso: no
 * promete efectos que la wallet no puede renderizar (PDF de peticiones
 * 2026-08: "la tarjeta instalada no se ve como la vista previa").
 *
 * Diseño inspirado en Apple Wallet / Starbucks Rewards:
 *   - Sombra de color (mismo tinte que primaryColor)
 *   - Border radius 24px
 *   - Header con logo del tenant + brand name
 *   - Side info (sellos / saldo / visitas / tier según card.type)
 *   - Strip dinámico: stamps grid para STAMPS/HYBRID/VISITS,
 *     balance card para CASHBACK/POINTS, tier display para MEMBERSHIP
 *   - Fields TITULAR / RECOMPENSA
 *   - Barcode opcional abajo
 *   - Pager dots estilo iOS
 */
import { Barcode } from '@/components/Barcode';
import { plural } from '@/lib/plural';
import type { EstiloDeTarjeta } from '@/lib/cards/estilos-de-franja';
import {
  estiloQueSeDibuja,
  franjaDeTarjeta,
  gastoDeMuestra,
  nivelesDeLaTarjeta,
} from '@/lib/cards/franja-de-tarjeta';

export type WalletPassPreviewProps = {
  brandName: string;
  brandLogoUrl?: string | null;
  primaryColor: string;
  secondaryColor: string;
  cardName: string;
  cardType:
    | 'STAMPS'
    | 'POINTS'
    | 'DISCOUNT'
    | 'MEMBERSHIP'
    | 'COUPON'
    | 'GIFT'
    | 'MULTI'
    | 'CASHBACK'
    | 'VISITS'
    | 'HYBRID'
    // Credencial que NO acumula nada. A diferencia de `club` y `alianza`,
    // que van como props aparte porque por dentro son `STAMPS`, esta es un
    // tipo de verdad: se reconoce sola.
    | 'INFO';
  /**
   * La credencial fue retirada. Lo que se pinta entonces NO lo decide este
   * componente: lo decide `textoDeLaCredencial`, que es el mismo espejo que
   * usan los dos pases. Ver `lib/credencial.mjs`.
   */
  revocada?: boolean;
  /** Cupón/descuento/regalo de un uso ya canjeado: arriba dice USADO. */
  usado?: boolean;
  /**
   * Tarjeta de CLUB. Por dentro es `STAMPS` —el saldo vive en el mismo
   * contador— así que sin esto se pinta como un cartón: «SELLOS 7/10», con el
   * número contando lo contrario de lo que significa. Aquí arranca llena y
   * baja: son los beneficios que le QUEDAN de los que pagó.
   */
  club?: { unidad: string; cupo: number } | null;
  /**
   * Tarjeta de ALIANZA (convenio con una empresa). También es `STAMPS` por
   * dentro, y sin esto se pintaba «SELLOS 0 / 1» — un contador congelado en
   * cero encima de un descuento permanente, en la misma página que el negocio
   * le manda al empleado para instalar la tarjeta.
   */
  alianza?: {
    estado: 'ACTIVO' | 'PAUSA' | 'FINALIZADO' | 'BLOQUEADA';
    empresa: string;
    vivos: string[];
  } | null;
  stampsRequired?: number | null;
  stampsCount?: number;
  visitsRequired?: number | null;
  visitsCount?: number;
  cashbackBalance?: number;
  pointsBalance?: number;
  discountPercent?: number | null;
  currentTier?: string | null;
  tiers?: Array<{ name: string; threshold?: number; perks?: string[] }>;
  /** Cashback: % de la tarjeta (sale en el estilo «Saldo»). */
  cashbackPercent?: number | null;
  /** VIP: métrica de los niveles; el estilo VIP solo se dibuja con «spend». */
  tierMetric?: string | null;
  stampIcon?: string;
  stampActiveColor?: string | null;
  stampInactiveColor?: string | null;
  stampContourColor?: string | null;
  centerBgColor?: string | null;
  /** Chip/fondo detrás del logo del header. null = sin chip (bg blanco 15%
   *  histórico). Un color da contraste a logos blancos/transparentes. */
  logoBgColor?: string | null;
  /** Color de los textos del pase (Apple foregroundColor). null = blanco. */
  textColor?: string | null;
  /** Color de las etiquetas (Apple labelColor). null = el de siempre. */
  labelColor?: string | null;
  /** Forma del logo. Ausente = 'ROUNDED', como se ha pintado siempre. */
  logoShape?: LogoShape | null;
  // Wallet V3 — modo de fondo del área de sellos.
  stampBgType?: 'GRADIENT' | 'SOLID' | 'IMAGE';
  stampBgImageUrl?: string | null;
  // Ícono de sello personalizado (imagen). Si está, prima sobre stampIcon.
  stampIconImageUrl?: string | null;
  /** Estilo de la franja elegido en el editor. null = cartón clásico. */
  stripStyle?: EstiloDeTarjeta | null;
  // Wallet V3 — Premios Free (dibujados en su posición) + "Próximo Premio".
  freeRewards?: Array<{
    pos: number;
    text?: string | null;
    emoji?: string | null;
    circleColor?: string | null;
    textColor?: string | null;
    active?: boolean;
  }>;
  showNextReward?: boolean;
  rewardText?: string;
  customerName?: string;
  barcodeValue?: string;
  /** Tamaño del frame iPhone. Default 260px de ancho. */
  size?: 'sm' | 'md' | 'lg';
  /** Si true, renderiza solo el pase sin el iPhone wrapper. */
  bare?: boolean;
  /**
   * En qué teléfono se ve. Ausente = iPhone, como se ha pintado siempre.
   *
   * ANDROID dibuja la tarjeta como la arma Google Wallet con lo que le manda
   * `google-wallet.service.ts`: logo REDONDO + `issuerName` arriba, el nombre de
   * la tarjeta (`programName`) en grande, titular y saldo, el código en una
   * caja blanca y, debajo, la misma imagen de sellos que en iPhone. No es la
   * distribución de Apple: el negocio la tenía que adivinar.
   */
  plataforma?: 'IPHONE' | 'ANDROID';
};

/**
 * Forma del logo en la cabecera de la tarjeta.
 *
 * `RECTANGLE` es más ancho que alto: hay logos que son una palabra y en un
 * cuadrado de 28 px se leen como una mancha.
 *
 * Ausente = 'ROUNDED', que es como se ha pintado siempre — ninguna tarjeta ya
 * publicada cambia de aspecto.
 */
export type LogoShape = 'SQUARE' | 'ROUNDED' | 'CIRCLE' | 'RECTANGLE';

export const LOGO_SHAPES: Array<{ id: LogoShape; label: string }> = [
  { id: 'SQUARE', label: 'Cuadrado' },
  { id: 'ROUNDED', label: 'Cuadrado redondeado' },
  { id: 'CIRCLE', label: 'Circular' },
  { id: 'RECTANGLE', label: 'Rectangular' },
];

/**
 * Con qué tamaño se pinta un nombre en la tarjeta, según lo largo que sea.
 *
 * Antes se cortaba con puntos suspensivos: «DEMO CLU…». El nombre del negocio es
 * lo único que dice de quién ES la tarjeta, así que recortarlo es lo último que
 * hay que hacer; y en la vista previa, además, le hace creer al negocio que su
 * tarjeta se instalará así de mocha.
 *
 * Encoge en tres escalones y no de forma continua: los saltos calzan con los
 * tamaños que ya usa el resto del pase, y así el nombre no acaba de un tamaño
 * distinto en cada tarjeta. De 9px no se baja aunque el nombre siga siendo
 * largo — dejaría de leerse, que es justo lo que se quería evitar.
 */
function claseSegunLargo(
  texto: string,
  [normal, medio, chico]: [string, string, string],
): string {
  const n = texto.trim().length;
  if (n > 22) return chico;
  if (n > 15) return medio;
  return normal;
}

export function logoShapeClass(shape?: LogoShape | null): string {
  switch (shape) {
    case 'SQUARE':
      return 'w-7 h-7 rounded-none';
    case 'CIRCLE':
      return 'w-7 h-7 rounded-full';
    case 'RECTANGLE':
      return 'w-11 h-7 rounded-[3px]';
    case 'ROUNDED':
    default:
      return 'w-7 h-7 rounded-md';
  }
}

export function WalletPassPreview(props: WalletPassPreviewProps) {
  const {
    brandName,
    brandLogoUrl,
    primaryColor,
    secondaryColor,
    cardName,
    cardType,
    revocada = false,
    usado = false,
    club = null,
    alianza = null,
    stampsRequired = 10,
    stampsCount = 0,
    visitsRequired = 10,
    visitsCount = 0,
    cashbackBalance = 0,
    pointsBalance = 0,
    discountPercent = 10,
    currentTier,
    tiers,
    stampIcon = '☕',
    stampActiveColor,
    stampInactiveColor,
    stampContourColor,
    centerBgColor,
    logoBgColor,
    textColor = null,
    labelColor = null,
    logoShape,
    stampBgType = 'GRADIENT',
    stampBgImageUrl,
    stampIconImageUrl,
    stripStyle = null,
    cashbackPercent = null,
    tierMetric = null,
    freeRewards = [],
    showNextReward = true,
    rewardText = '',
    customerName = 'TU NOMBRE',
    barcodeValue,
    size = 'md',
    bare = false,
    plataforma = 'IPHONE',
  } = props;

  const isProgressType =
    cardType === 'STAMPS' || cardType === 'HYBRID' || cardType === 'VISITS';
  const required = club
    ? club.cupo
    : cardType === 'VISITS'
      ? visitsRequired ?? 10
      : stampsRequired ?? 10;
  const current = cardType === 'VISITS' ? visitsCount : stampsCount;
  const previewStamps = Math.max(1, Math.min(required, 12));
  // El pase de verdad reparte en DOS FILAS a partir de 6 (10 = 5+5). La
  // miniatura los ponía todos en una, así que el cliente veía una tarjeta que
  // no era la que se iba a instalar — diez círculos diminutos en fila contra
  // los dos renglones que le llegan al móvil.
  const filasPreview = previewStamps > 6 ? 2 : 1;
  const porFilaPreview = Math.ceil(previewStamps / filasPreview);
  // Con cupos grandes el cartón deja de significar nada: doce círculos para un
  // plan de treinta clases es una foto que contradice al número de arriba. Es
  // el mismo corte que hace el pase de verdad.
  // La alianza NO lleva cartón: no acumula nada. Con `stampsRequired: 1`
  // dibujaba un círculo vacío suelto pegado a la izquierda, que se lee como
  // «te falta algo» encima de un beneficio que la persona ya tiene.
  // La INFORMATIVA tampoco: no hay nada que llenar. Si cayera al cartón, con
  // `stampsRequired` nulo dibujaría diez huecos vacíos en mitad de una
  // credencial — exactamente el «te falta algo» que se le quitó a la alianza.
  const dibujarCarton = llevaCarton({ tipo: cardType, alianza, club });
  /** Una credencial: ni cartón, ni contador, ni premio. */
  const credencial = cardType === 'INFO';

  // Wallet V3 — Premios Free por posición (1-based) + "Próximo Premio".
  const activePrizes = (freeRewards || []).filter(
    (p) => p && p.active !== false && Number(p.pos) >= 1,
  );
  const prizeByPos = new Map<number, (typeof activePrizes)[number]>();
  for (const p of activePrizes) prizeByPos.set(Math.floor(Number(p.pos)), p);
  const nextPrize = (() => {
    // Solo si hay Premios Free activos → tarjetas sin premios intermedios
    // conservan "Recompensa" (no cambia el aspecto de las existentes).
    if (!showNextReward || !isProgressType || activePrizes.length === 0) return null;
    const cands: Array<{ pos: number; label: string }> = [];
    for (const p of activePrizes) {
      const label = [p.emoji, p.text].map((s) => (s ?? '').trim()).filter(Boolean).join(' ');
      if (label) cands.push({ pos: Math.floor(Number(p.pos)), label });
    }
    if (required && (rewardText || '').trim()) {
      cands.push({ pos: Math.floor(required), label: (rewardText || '').trim() });
    }
    return cands.filter((c) => c.pos > current).sort((a, b) => a.pos - b.pos)[0] ?? null;
  })();

  // Colores resueltos — estilo premium tipo Starbucks/Apple Wallet:
  // filled = círculo blanco sólido con ícono en color de la marca;
  // empty = relleno sutil sin borde visible.
  const activeBg = stampActiveColor || '#FFFFFF';
  const activeFg = stampActiveColor ? '#FFFFFF' : primaryColor;
  const inactiveBg = stampInactiveColor || 'rgba(255,255,255,.13)';
  // Sólo dibujamos contorno si el usuario lo configura explícitamente,
  // si no, omitimos para evitar el look "marcado".
  const contourCol = stampContourColor || null;

  /** Qué va arriba a la derecha. `null` = nada: esa fila queda para el
   *  nombre del negocio, como en el pase de verdad. */
  const sideHeader: { lbl: string; val: string } | null = (() => {
    switch (cardType) {
      case 'CASHBACK':
        return {
          lbl: 'SALDO',
          val: `$${Math.round(cashbackBalance).toLocaleString('es-CO')}`,
        };
      case 'VISITS':
        return { lbl: 'VISITAS', val: `${visitsCount}/${required}` };
      case 'POINTS':
        return { lbl: 'PUNTOS', val: `${Math.round(pointsBalance)}` };
      case 'MEMBERSHIP':
        return {
          lbl: 'NIVEL',
          val: currentTier || tiers?.[0]?.name || 'Activa',
        };
      case 'DISCOUNT':
        if (usado) return { lbl: 'DESCUENTO', val: 'USADO' };
        return { lbl: 'OFF', val: `${discountPercent ?? 10}%` };
      case 'COUPON':
        if (usado) return { lbl: 'CUPÓN', val: 'USADO' };
        // CUPÓN no muestra conteo de sellos. Muestra el % SOLO si hay
        // discountPercent y NO hay premio custom (rewardText); si el negocio
        // definió un premio, ese es el beneficio → "DISPONIBLE" (matchea el
        // .pkpass de Apple y el Google Wallet real).
        return {
          lbl: 'CUPÓN',
          val:
            discountPercent && discountPercent > 0 && !rewardText?.trim()
              ? `${discountPercent}%`
              : 'DISPONIBLE',
        };
      case 'INFO':
        // NADA arriba a la derecha. El pase de verdad deja esa fila SOLO para
        // el nombre del negocio (`headerFields: []` en wallet.service.ts) y
        // pone el estado abajo. Poniéndolo aquí además salía DOS VECES —una
        // arriba y otra abajo etiquetada «Recompensa», en una tarjeta que no
        // da premios— y, siendo texto libre del negocio, un «Cliente
        // distinguido de la casa desde 2019» empujaba el nombre del negocio
        // hasta partirlo. Con «7/10» eso nunca pasaba.
        return null;
      case 'GIFT':
        // Gift tampoco es de progreso — mostramos label genérico para
        // que no caiga al default y muestre "SELLOS x/y".
        return { lbl: 'REGALO', val: 'DISPONIBLE' };
      default:
        if (alianza) {
          return {
            lbl: 'BENEFICIO',
            val:
              alianza.estado === 'ACTIVO'
                ? 'ACTIVO'
                : alianza.estado === 'FINALIZADO'
                  ? 'FINALIZADO'
                  : alianza.estado === 'BLOQUEADA'
                    ? 'DESACTIVADA'
                    : 'EN PAUSA',
          };
        }
        if (club) {
          return {
            lbl: (plural(club.unidad, 2) || 'BENEFICIOS').toUpperCase(),
            val: `${stampsCount}/${required}`,
          };
        }
        return { lbl: 'SELLOS', val: `${stampsCount}/${required}` };
    }
  })();

  const initial = (brandName?.[0] || 'C').toUpperCase();

  // Sombra con tinte del color primario para look premium
  const passShadow = `0 32px 64px -16px ${primaryColor}66, 0 12px 24px -8px rgba(0,0,0,.18), inset 0 0 0 1px rgba(255,255,255,.08)`;

  const sizeClass =
    size === 'sm'
      ? 'w-[200px]'
      : size === 'lg'
        ? 'w-[300px]'
        : 'w-[260px]';

  // El centro del pase (cartón de sellos, saldo, descuento…). Es el mismo en
  // iPhone y en Android: en los dos sale de la misma imagen que genera el
  // backend, así que se dibuja una sola vez y cada marco lo coloca donde va.
  // Con estilo, el centro es LA MISMA franja que dibuja el servidor (mismo
  // módulo), no una imitación en CSS. Solo tarjetas de sellos normales: el
  // club y la alianza tienen la suya.
  const estiloVisible = club || alianza ? null : estiloQueSeDibuja(cardType, stripStyle, tierMetric);
  const nivelesVip = nivelesDeLaTarjeta(tiers);
  const franjaConEstilo =
    estiloVisible && (cardType !== 'STAMPS' || dibujarCarton)
      ? franjaDeTarjeta(
          estiloVisible,
          {
            primaryColor,
            secondaryColor,
            stampActiveColor,
            centerBgColor,
            stampIcon,
            stampIconImageUrl,
            requeridos: required,
            premio: rewardText,
            freeRewards: (freeRewards ?? []).map((p) => ({
              pos: p.pos,
              text: p.text ?? undefined,
              emoji: p.emoji ?? undefined,
              active: p.active,
            })),
            saldo: cashbackBalance,
            porcentaje: cashbackPercent ?? 0,
            // La vista previa no tiene un cliente detrás: se enseña la barra
            // a medio camino del segundo nivel.
            gastado: gastoDeMuestra(nivelesVip),
            niveles: nivelesVip,
          },
          current,
        )
      : null;

  const centro = (
    <div className="px-4 pb-3 relative">
      {franjaConEstilo && (
        <div
          className="rounded-2xl overflow-hidden [&>svg]:w-full [&>svg]:h-auto [&>svg]:block"
          dangerouslySetInnerHTML={{ __html: franjaConEstilo }}
        />
      )}
      {isProgressType && dibujarCarton && !franjaConEstilo && (
        <div
          className="rounded-2xl px-3 py-3 relative overflow-hidden"
          style={
            // Wallet V3 — modo de fondo del área de sellos. Cada rama
            // replica EXACTAMENTE lo que pinta generateStampsStrip en el
            // backend (el strip real del pase) para que la vista previa
            // no prometa nada distinto de lo instalado:
            //  IMAGE  → imagen cover centrada (+ overlay oscuro para legibilidad)
            //  SOLID  → uniforme: centerBgColor o el color de la tarjeta
            //  GRADIENT (legacy) → centerBgColor sólido, o degradado
            //  primary→secondary — el ÚNICO lugar del pase real donde
            //  existe el degradado.
            stampBgType === 'IMAGE' && stampBgImageUrl
              ? {
                  backgroundImage: `url(${stampBgImageUrl})`,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                }
              : stampBgType === 'SOLID' || stampBgType === 'IMAGE'
                ? { background: centerBgColor || primaryColor }
                : {
                    background: centerBgColor
                      ? centerBgColor
                      : `linear-gradient(135deg, ${primaryColor}, ${secondaryColor})`,
                  }
          }
        >
          {/* Overlay: gloss sutil (GRADIENT) u oscuro para legibilidad (IMAGE).
              SOLID no lleva overlay → look completamente uniforme.
              Los valores calcan los gradientes #gloss y #heroOverlay del
              strip real (generateStampsStrip). */}
          {stampBgType === 'IMAGE' && stampBgImageUrl ? (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'linear-gradient(180deg, rgba(0,0,0,.30) 0%, rgba(0,0,0,.75) 100%)',
              }}
            />
          ) : stampBgType === 'GRADIENT' ? (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  'linear-gradient(180deg, rgba(255,255,255,.10) 0%, rgba(255,255,255,0) 55%, rgba(0,0,0,.10) 100%)',
              }}
            />
          ) : null}
          <div
            className="relative grid gap-1.5 justify-items-center"
            style={{
              gridTemplateColumns: `repeat(${porFilaPreview}, minmax(0, 1fr))`,
            }}
          >
            {Array.from({ length: previewStamps }).map((_, i) => {
              const filled = i < current;
              const prize = prizeByPos.get(i + 1);
              if (prize) {
                // Círculo de Premio Free: color propio + emoji/texto dentro +
                // badge 🎁 en la esquina superior derecha.
                const bg = prize.circleColor || (filled ? activeBg : inactiveBg);
                const fg = prize.textColor || (filled ? activeFg : '#FFFFFF');
                const label = (prize.text || '').trim();
                return (
                  <div
                    key={i}
                    className="relative aspect-square rounded-full flex flex-col items-center justify-center transition-all flex-1 overflow-visible"
                    style={{
                      maxWidth: previewStamps > 8 ? '32px' : '40px',
                      background: bg,
                      color: fg,
                      boxShadow:
                        '0 4px 10px -2px rgba(0,0,0,.28), inset 0 0 0 1px rgba(255,255,255,.35)',
                      lineHeight: 1,
                    }}
                  >
                    {prize.emoji ? (
                      <span style={{ fontSize: previewStamps > 8 ? '11px' : '14px' }}>{prize.emoji}</span>
                    ) : null}
                    {label ? (
                      <span
                        className="font-bold text-center px-[1px]"
                        style={{
                          fontSize: previewStamps > 8 ? '5px' : '6.5px',
                          lineHeight: 1.05,
                          maxWidth: '100%',
                          overflow: 'hidden',
                        }}
                      >
                        {label}
                      </span>
                    ) : null}
                    <span
                      className="absolute -top-1 -right-1 rounded-full flex items-center justify-center bg-white shadow"
                      style={{
                        width: previewStamps > 8 ? '11px' : '14px',
                        height: previewStamps > 8 ? '11px' : '14px',
                        fontSize: previewStamps > 8 ? '7px' : '9px',
                      }}
                    >
                      🎁
                    </span>
                  </div>
                );
              }
              return (
                <div
                  key={i}
                  className="aspect-square rounded-full flex items-center justify-center transition-all flex-1"
                  style={{
                    maxWidth: previewStamps > 8 ? '32px' : '40px',
                    background: filled ? activeBg : inactiveBg,
                    color: filled ? activeFg : 'transparent',
                    fontWeight: 600,
                    fontSize: previewStamps > 8 ? '13px' : '17px',
                    lineHeight: 1,
                    boxShadow: filled
                      ? '0 4px 10px -2px rgba(0,0,0,.22), inset 0 0 0 1px rgba(255,255,255,.55)'
                      : 'none',
                    border: contourCol ? `1px solid ${contourCol}` : 'none',
                  }}
                >
                  {stampIconImageUrl && stampIconImageUrl.trim() ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={stampIconImageUrl}
                      alt=""
                      // Llena el círculo COMPLETO (igual que el strip real del
                      // pase); recortada en círculo para que no se salga.
                      className="object-contain rounded-full"
                      style={{
                        width: '100%',
                        height: '100%',
                        opacity: filled ? 1 : 0.34,
                      }}
                    />
                  ) : filled ? (
                    stampIcon
                  ) : (
                    ''
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {cardType === 'CASHBACK' && !franjaConEstilo && (
        <div className="rounded-2xl bg-black/20 px-3 py-4 text-center">
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl">
            Saldo disponible
          </div>
          <div className="text-2xl font-extrabold mt-1">
            ${Math.round(cashbackBalance).toLocaleString('es-CO')}
          </div>
        </div>
      )}

      {cardType === 'POINTS' && (
        <div className="rounded-2xl bg-black/20 px-3 py-4 text-center">
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl">
            Acumulados
          </div>
          <div className="text-2xl font-extrabold mt-1">
            {Math.round(pointsBalance)} <span className="text-base">pts</span>
          </div>
        </div>
      )}

      {cardType === 'MEMBERSHIP' && !franjaConEstilo && (
        <div className="rounded-2xl bg-black/20 px-3 py-3 text-center">
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl">
            Niveles del programa
          </div>
          <div className="text-sm font-bold mt-1">
            {(tiers ?? []).slice(0, 3).map((t) => t.name).join(' · ') ||
              'Membresía premium'}
          </div>
        </div>
      )}

      {cardType === 'DISCOUNT' && (
        <div className="rounded-2xl bg-black/20 px-3 py-3 text-center">
          <div className="text-3xl font-black leading-none">
            {discountPercent ?? 10}%
          </div>
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl mt-1">
            Descuento permanente
          </div>
        </div>
      )}

      {/* LA CREDENCIAL: el logo del negocio, grande y centrado.

          En el pase real esto es una IMAGEN —la franja— porque Apple ancla
          `logo.png` arriba a la izquierda y no hay forma de centrarlo con un
          campo. Aquí se compone con CSS, pero la geometría es la misma que
          usa `generateCredentialStrip`: la franja mide 320×123 puntos y el
          logo ocupa como mucho el 62 % del ancho y el 58 % del alto.

          Sin fondo propio: el de la franja es el color de la tarjeta, el
          mismo que el del pase, para que no se vea dónde empieza la imagen.
          Por eso aquí NO va el `bg-black/20` que llevan los demás tipos.

          Sin logo no se pinta el hueco. El backend tampoco genera franja en
          ese caso, y una caja vacía se lee como una imagen que no cargó. */}
      {credencial && brandLogoUrl && (
        <div
          className="flex items-center justify-center"
          style={{ aspectRatio: '320 / 123' }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={brandLogoUrl}
            alt=""
            className="object-contain"
            style={{
              maxWidth: '62%',
              maxHeight: '58%',
              // El chip que el negocio haya elegido para su logo. Sin chip no
              // se pinta nada: el backend solo mete una plancha cuando MIDE
              // que el logo no contrastaría con el fondo, y eso no se puede
              // medir aquí sin leer los píxeles de una imagen remota.
              ...(logoBgColor
                ? {
                    background: logoBgColor,
                    padding: '4%',
                    // Mismos radios que `generateCredentialStrip`: redondo,
                    // a escuadra, o el 22 % por defecto.
                    borderRadius:
                      logoShape === 'CIRCLE'
                        ? '9999px'
                        : logoShape === 'SQUARE'
                          ? 0
                          : '11%',
                  }
                : null),
            }}
          />
        </div>
      )}

      {(cardType === 'GIFT' || cardType === 'COUPON') && (
        <div className="rounded-2xl bg-black/20 px-3 py-4 text-center">
          <div className="text-3xl">{cardType === 'GIFT' ? '🎁' : '🎟'}</div>
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl mt-1">
            {cardType === 'GIFT' ? 'Tarjeta regalo' : 'Cupón especial'}
          </div>
        </div>
      )}
    </div>
  );

  const passContent = (
    <div
      className={`rounded-[24px] text-white overflow-hidden flex flex-col relative ${
        labelColor ? '[&_.wallet-lbl]:[color:var(--wallet-lbl)] [&_.wallet-lbl]:opacity-100' : ''
      }`}
      style={{
        // Mismos colores que el pase de Apple (foregroundColor / labelColor).
        // Solo en la vista de iPhone: en Android el texto lo elige Google.
        ...(textColor ? { color: textColor } : {}),
        ...(labelColor ? ({ '--wallet-lbl': labelColor } as React.CSSProperties) : {}),
        // Fondo PLANO a propósito. Apple Wallet (backgroundColor) y Google
        // Wallet (hexBackgroundColor) solo aceptan UN color sólido — no hay
        // degradados ni efectos CSS en el pase instalado. Antes pintábamos
        // aquí un degradado primary→secondary y el cliente veía la tarjeta
        // "plana" al instalarla (PDF de peticiones 2026-08). El degradado
        // real solo existe en el área de sellos, que sí es una imagen
        // (strip) generada por el backend.
        background: primaryColor,
        boxShadow: passShadow,
      }}
    >
      {/* Header: brand + side metric.

          LA CREDENCIAL NO LLEVA CABECERA. Su logo va grande y centrado más
          abajo, así que pintarlo también aquí —diminuto, con el nombre escrito
          al lado— era la misma marca dos veces. En el pase instalado no existe:
          `wallet.service` le quita el `logoText` y le manda los `logo*.png`
          transparentes. Esta vista tiene que enseñar lo que el cliente va a
          ver, que es para lo que la mira el negocio antes de repartirla. */}
      {!credencial && (
      <div className="flex items-start justify-between gap-2.5 px-4 pt-3.5 pb-2 relative">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`${logoShapeClass(logoShape)} flex items-center justify-center font-bold text-[12px] shrink-0 overflow-hidden ${
              logoBgColor ? '' : 'bg-white/15 backdrop-blur'
            }`}
            style={logoBgColor ? { background: logoBgColor } : undefined}
          >
            {brandLogoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              // object-contain (no cover): así el logo no se recorta y calza
              // con el pase real (Apple usa fit:contain). Con chip, un pelín
              // de padding para que respire.
              <img
                src={brandLogoUrl}
                alt=""
                className={`w-full h-full object-contain ${logoBgColor ? 'p-0.5' : ''}`}
              />
            ) : (
              initial
            )}
          </div>
          {/* Se encoge y baja de renglón; NO se corta. `line-clamp-2` es solo
              el tope para un nombre disparatado: a dos renglones de 9px caben
              unos 60 caracteres, y a partir de ahí el problema es el nombre. */}
          <div
            className={`${claseSegunLargo(brandName || 'Tu marca', [
              'text-[12px] tracking-wide',
              'text-[10px] tracking-wide',
              'text-[9px] tracking-normal',
            ])} font-bold uppercase leading-[1.15] break-words line-clamp-2`}
          >
            {brandName || 'Tu marca'}
          </div>
        </div>
        {sideHeader && (
          <div className="text-right shrink-0">
            <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl">
              {sideHeader.lbl}
            </div>
            <div className="text-sm font-bold mt-0.5 leading-tight">
              {sideHeader.val}
            </div>
          </div>
        )}
      </div>
      )}

      {centro}

      {/* Los campos de abajo. En una tarjeta de CLUB el pase real no dice
          «Titular / Recompensa» sino «Te quedan / Cliente»: no hay premio al
          final que anunciar, y lo que le importa al socio es cuánto le queda de
          lo que pagó. La miniatura decía otra cosa que la tarjeta instalada. */}
      <div className="px-4 pt-1 pb-3 grid grid-cols-[1fr_auto] gap-3 items-end relative">
        <div className="min-w-0">
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl">
            {club ? 'Te quedan' : credencial ? 'Cliente' : 'Titular'}
          </div>
          {/* Mismo criterio que el nombre del negocio: el del titular tampoco
              se corta. «MARÍA FERNANDA RO…» en su propia tarjeta se lee como un
              descuido del negocio, no del que la diseñó. */}
          <div
            className={`${claseSegunLargo(
              club
                ? `${stampsCount} ${plural(club.unidad, stampsCount)}`
                : customerName || '',
              [
                'text-[13px] tracking-wide',
                'text-[11px] tracking-wide',
                'text-[9px] tracking-normal',
              ],
            )} font-bold mt-0.5 uppercase leading-[1.15] break-words line-clamp-2`}
          >
            {club && !credencial
              ? `${stampsCount} ${plural(club.unidad, stampsCount)}`
              : customerName}
          </div>
        </div>
        <div className="text-right max-w-[55%]">
          <div className="text-[9px] tracking-[0.14em] uppercase opacity-80 font-semibold wallet-lbl">
            {credencial
              ? 'Estado'
              : club
                ? 'Cliente'
                : nextPrize
                  ? 'Próximo premio'
                  : 'Recompensa'}
          </div>
          <div className="text-[12px] font-semibold mt-0.5 leading-snug line-clamp-2">
            {credencial
              ? textoDeLaCredencial({ revocada, textoDelNegocio: rewardText })
              : club
                ? customerName
                : nextPrize
                  ? nextPrize.label
                  : rewardText || '—'}
          </div>
        </div>
      </div>

      {/* Barcode area */}
      {barcodeValue && (
        <div className="bg-white text-ink p-3 flex flex-col items-center gap-1.5 relative">
          <div className="rounded-md bg-white px-3 py-2 w-full max-w-[220px] flex justify-center">
            <Barcode
              value={barcodeValue}
              format="CODE128"
              height={52}
              width={1.3}
              displayValue={false}
            />
          </div>
          <div className="text-[10px] text-mute font-medium">
            Mostrar al cajero
          </div>
        </div>
      )}
    </div>
  );

  if (plataforma === 'ANDROID') {
    // Los dos campos que Google pinta bajo el título: el titular
    // (`accountName`) a la izquierda y el saldo (`loyaltyPoints`) a la derecha.
    const izquierda = {
      lbl: club ? 'Te quedan' : credencial ? 'Cliente' : 'Titular',
      val: club && !credencial ? `${stampsCount} ${plural(club.unidad, stampsCount)}` : customerName,
    };
    const derecha =
      sideHeader ??
      (credencial
        ? { lbl: 'Estado', val: textoDeLaCredencial({ revocada, textoDelNegocio: rewardText }) }
        : { lbl: nextPrize ? 'Próximo premio' : 'Recompensa', val: nextPrize ? nextPrize.label : rewardText || '—' });

    const googleContent = (
      <div
        className="rounded-[20px] text-white overflow-hidden flex flex-col"
        style={{
          // Mismo motivo que en iPhone: Google solo acepta `hexBackgroundColor`.
          background: primaryColor,
          boxShadow: '0 14px 30px -12px rgba(0,0,0,.35)',
        }}
      >
        <div className="flex items-center gap-2 px-4 pt-3.5">
          {/* Google recorta SIEMPRE el logo en círculo, elija el negocio la
              forma que elija: así se ve en el teléfono. */}
          <div
            className="w-7 h-7 rounded-full shrink-0 overflow-hidden flex items-center justify-center font-bold text-[12px]"
            style={{ background: logoBgColor || 'rgba(255,255,255,.18)' }}
          >
            {brandLogoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={brandLogoUrl} alt="" className="w-full h-full object-contain" />
            ) : (
              initial
            )}
          </div>
          <div className="text-[12px] font-medium leading-tight break-words line-clamp-2">
            {brandName || 'Tu marca'}
          </div>
        </div>
        <div className="px-4 pt-2.5 pb-3 text-[17px] font-semibold leading-snug break-words line-clamp-3">
          {cardName || 'Tu tarjeta'}
        </div>
        <div className="px-4 pb-3 grid grid-cols-[1fr_auto] gap-3 items-end">
          <div className="min-w-0">
            <div className="text-[10px] opacity-80">{izquierda.lbl}</div>
            <div className="text-[13px] font-medium mt-0.5 leading-tight break-words line-clamp-2">
              {izquierda.val}
            </div>
          </div>
          <div className="text-right max-w-[55%]">
            <div className="text-[10px] opacity-80">{derecha.lbl}</div>
            <div className="text-[13px] font-medium mt-0.5 leading-tight line-clamp-2">{derecha.val}</div>
          </div>
        </div>
        {barcodeValue && (
          <div className="mx-4 mb-3 rounded-xl bg-white text-ink px-3 pt-2.5 pb-1.5 flex flex-col items-center">
            <Barcode value={barcodeValue} format="CODE128" height={46} width={1.2} displayValue={false} />
            <div className="text-[10px] text-mute mt-1 tracking-wide">{barcodeValue}</div>
          </div>
        )}
        {/* Debajo del código va la imagen de sellos (el `imageModulesData`
            del pase de Google): la misma que se ve en iPhone. */}
        {centro}
      </div>
    );

    if (bare) return googleContent;

    return (
      <div
        className={`${sizeClass} mx-auto`}
        style={{
          background: '#1F2937',
          borderRadius: 34,
          padding: 7,
          boxShadow: '0 30px 60px -15px rgba(15, 23, 42, 0.35), 0 0 0 1px #374151',
          position: 'relative',
        }}
      >
        <div className="rounded-[28px] overflow-hidden" style={{ background: '#F1F3F4', minHeight: 500 }}>
          {/* Barra de estado con la cámara perforada en el centro, como un Android. */}
          <div className="relative flex items-center justify-between px-4 pt-2.5 pb-1.5 text-[10px] font-medium text-[#3C4043]">
            <span>11:42</span>
            <span
              aria-hidden
              className="absolute left-1/2 top-2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-[#1F2937]"
            />
            <span>▾ ▮ 100%</span>
          </div>
          <div className="flex items-center justify-between px-3.5 pb-2 text-[#3C4043]">
            <span className="text-base leading-none">←</span>
            <span className="text-base leading-none">⋮</span>
          </div>
          <div className="mx-2.5 mb-3">{googleContent}</div>
        </div>
      </div>
    );
  }

  if (bare) return passContent;

  return (
    <div
      className={`${sizeClass} mx-auto`}
      style={{
        background: '#0F172A',
        borderRadius: 38,
        padding: 8,
        boxShadow:
          '0 30px 60px -15px rgba(15, 23, 42, 0.35), 0 0 0 1px #1E293B, 0 0 0 4px #0B1220',
        position: 'relative',
      }}
    >
      {/* Notch */}
      <div
        style={{
          position: 'absolute',
          top: 6,
          left: '50%',
          transform: 'translateX(-50%)',
          width: 80,
          height: 18,
          background: '#0F172A',
          borderRadius: '0 0 12px 12px',
          zIndex: 5,
        }}
      />
      <div
        className="bg-white rounded-[30px] overflow-hidden"
        style={{ minHeight: 500 }}
      >
        {/* Status bar */}
        <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5 text-[10px] font-semibold text-ink">
          <span>11:42</span>
          <span className="text-[10px]">●●● 100%</span>
        </div>
        {/* Wallet header bar */}
        <div className="flex items-center justify-between px-3.5 pb-2">
          <span className="text-[13px] text-info font-medium">OK</span>
          <span className="text-mute text-xs">↑ ···</span>
        </div>
        {/* The pass itself */}
        <div className="mx-2 mb-2">{passContent}</div>
      </div>
    </div>
  );
}
