import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { aplicarEstiloDelOnboarding } from './estilo-del-onboarding';
import {
  TOPE_POR_DEFECTO,
  conTopeNormalizado,
} from '../cards/tope-del-carton';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { sanearPremiosIntermedios } from '../cards/premios-intermedios';
import { validarEstiloDeTarjeta } from '../wallet/estilo-de-tarjeta';
import { datosDePlanDeClub, datosDeConvenio } from './sync-club-convenio';
import { ClubService } from '../club/club.service';
import { ConveniosService } from '../convenios/convenios.service';
import type { AuthUser } from '../common/decorators/current-user.decorator';
import { resolveWalletAdvanced } from '../common/white-label/wallet-advanced.util';
import { cobrarCreditoDeActivacion } from '../common/creditos-de-marca';
import { OnboardingWebhookService } from './onboarding-webhook.service';
import {
  indexarSedes,
  llaveDeSede,
  resolverOverridesDeProducto,
  resolverSede,
  resolverSedesDeProducto,
  type OverrideDeSede,
  type SedesDeProducto,
} from './sedes-del-onboarding';
import {
  adicionesDeProducto,
  modoDePrecioDeVariantes,
  variantesDeProducto,
} from './variantes-del-onboarding';

// Onboarding Sync API — Fase C. Escrituras por entidad, TODAS scoped al
// tenantId que resuelve el token (nunca del body). Upsert NO destructivo: crea
// o actualiza, nunca borra lo que el negocio agregó a mano (excepto horarios,
// que son un set completo intencional). Idempotencia por llaves estables:
// categorías por slug(name), productos por (name, categoría), cupones por name.

function slugify(input: string): string {
  const s = (input || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'item';
}
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : v == null ? undefined : String(v);
}
function money(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) {
    throw new BadRequestException('Precio inválido (número >= 0).');
  }
  return n;
}
function decimal(v: unknown, label: string): Prisma.Decimal {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException(`${label} inválido.`);
  return new Prisma.Decimal(n);
}
function dateOrNull(v: unknown): Date | null {
  if (v == null || v === '') return null;
  const d = new Date(String(v));
  if (isNaN(d.getTime())) throw new BadRequestException('Fecha inválida (ISO).');
  return d;
}


/**
 * Los campos de una tarjeta de sellos que llegan del Onboarding.
 *
 * Vive fuera de la clase para que lo usen las dos vías —la de una tarjeta y la
 * de varias— sin duplicar el mapeo. Cuando estaba escrito dos veces era
 * cuestión de tiempo que una ganara un campo y la otra no.
 */
export function datosDeTarjetaDeSellos(b: any): Record<string, any> {
  const data: Record<string, any> = {};
  const name = str(b?.name)?.trim();
  if (name) data.name = name;
  if (b?.stampsRequired !== undefined)
    data.stampsRequired =
      b.stampsRequired == null
        ? null
        : Math.max(1, Math.floor(Number(b.stampsRequired)));
  for (const k of [
    'rewardText',
    'rewardDescText',
    'description',
    'rewardEarnedMessage',
    'stampEarnedMessage',
    'stampIcon',
  ]) {
    if (b?.[k] !== undefined && b[k] != null) data[k] = String(b[k]);
  }
  for (const k of ['primaryColor', 'secondaryColor']) {
    // Sin validar, cualquier texto se guardaba como color y rompía la interfaz
    // en silencio. Mismo motivo que en syncBranding.
    const v = esHex(b?.[k]);
    if (v) data[k] = v;
  }
  // Fondo de la tarjeta (photo_card_android). Al poner imagen se activa
  // stampBgType=IMAGE para que se pinte detrás de los sellos; al limpiarla NO
  // se toca el tipo (se queda en su default anterior).
  if (b?.stampBgImageUrl !== undefined) {
    const url = b.stampBgImageUrl ? String(b.stampBgImageUrl) : null;
    data.stampBgImageUrl = url;
    if (url) data.stampBgType = 'IMAGE';
  }
  // PREMIOS INTERMEDIOS («Premios Free»): el café al sello 3, la galleta al 5.
  //
  // Hasta ahora este mapeo ni miraba el campo, así que el Onboarding no tenía
  // forma de mandarlos: el cliente los configuraba y no aparecían en ningún
  // sitio. Se sanean con la MISMA regla que el panel —posición dentro del
  // rango, una por sello, colores hex— para que las dos puertas no diverjan.
  //
  // `undefined` = «no los toques» (un sync que no habla del tema no puede
  // borrar los que el negocio ya configuró a mano). `[]` = «bórralos todos».
  if (b?.freeRewards !== undefined) {
    data.freeRewards = (sanearPremiosIntermedios(
      b.freeRewards,
      data.stampsRequired ?? null,
    ) ?? []) as any;
  }
  // ESTILO DE LA FRANJA («Taza que se llena», «Anillo»…). El Onboarding ya lo
  // mandaba y esta lista blanca lo tiraba: el cliente elegía estilo y su
  // tarjeta salía clásica. Misma validación que el panel (cards.service).
  //
  // Ausente = no tocar; `null` = volver al clásico (en Json, vacío es DbNull).
  // Diferencia con el panel: un estilo inválido NO tumba la tarjeta. Allí hay
  // alguien delante que corrige el 400; aquí no, y perder colores, tope y
  // premios por una opción de estilo desconocida es peor. Se deja el estilo
  // que ya tenía y queda en el log.
  if (b && typeof b === 'object' && 'stripStyle' in b) {
    try {
      data.stripStyle =
        (validarEstiloDeTarjeta(b.stripStyle) as any) ?? Prisma.DbNull;
    } catch (e: any) {
      console.warn(
        `Sync de tarjeta «${name ?? '?'}»: stripStyle ignorado (${e?.message ?? e}).`,
      );
    }
  }
  return data;
}

/**
 * Las filas de horario que llegan del Onboarding, validadas UNA a UNA.
 *
 * Antes un solo tramo malo lanzaba 400 y tumbaba el PUT entero: el negocio se
 * quedaba sin horario, incluidos los días correctos. Le pasaba a 13 de 63,
 * casi todos bares que cierran después de medianoche (22:00–02:00 llegaba como
 * end < start).
 *
 * - Tramo que cruza medianoche (endMin < startMin): se parte en dos, el resto
 *   del día y la madrugada del día SIGUIENTE (sábado → domingo da la vuelta).
 *   Así se guarda igual que si el Onboarding ya lo mandara partido.
 * - `endMin: 0` con `startMin > 0` es «hasta medianoche»: se guarda como 1440.
 * - Lo inválido se devuelve en `rechazados` con su índice y el motivo.
 * - Duplicados exactos (p. ej. la madrugada que ya venía aparte) se funden.
 */
export function filasDeHorario(items: any[]): {
  filas: { weekday: number; startMin: number; endMin: number }[];
  rechazados: { item: number; motivo: string }[];
  partidos: number;
} {
  const filas: { weekday: number; startMin: number; endMin: number }[] = [];
  const rechazados: { item: number; motivo: string }[] = [];
  const vistas = new Set<string>();
  let partidos = 0;
  const poner = (weekday: number, startMin: number, endMin: number) => {
    const k = `${weekday}:${startMin}:${endMin}`;
    if (vistas.has(k)) return;
    vistas.add(k);
    filas.push({ weekday, startMin, endMin });
  };
  items.forEach((h: any, i: number) => {
    const weekday = Number(h?.weekday);
    const startMin = Number(h?.startMin);
    let endMin = Number(h?.endMin);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      rechazados.push({ item: i, motivo: 'weekday inválido (0=domingo … 6=sábado).' });
      return;
    }
    if (
      !Number.isInteger(startMin) || !Number.isInteger(endMin) ||
      startMin < 0 || startMin >= 1440 || endMin < 0 || endMin > 1440
    ) {
      rechazados.push({ item: i, motivo: 'startMin/endMin deben ser enteros entre 0 y 1440.' });
      return;
    }
    if (endMin === 0 && startMin > 0) endMin = 1440;
    if (endMin === startMin) {
      rechazados.push({ item: i, motivo: 'Tramo vacío (startMin = endMin).' });
      return;
    }
    if (endMin > startMin) {
      poner(weekday, startMin, endMin);
      return;
    }
    partidos++;
    poner(weekday, startMin, 1440);
    poner((weekday + 1) % 7, 0, endMin);
  });
  return { filas, rechazados, partidos };
}

// Estilo/plantilla del menú: los 8 nombres del onboarding → enum MenuLayout de
// Clubify. Acepta también los valores nativos (uppercase). Desconocido → null
// (se ignora, no rompe el sync).
const MENU_LAYOUT_MAP: Record<string, string> = {
  classic: 'CLASSIC',
  grid: 'GRID',
  hero: 'CAROUSELS',
  clean: 'CLEAN',
  compact: 'COMPACT',
  dark: 'CLUVI',
  premium: 'SECTIONS',
  flipbook: 'FLIPBOOK',
  // alias directos a los valores nativos de Clubify
  carousels: 'CAROUSELS',
  cluvi: 'CLUVI',
  sections: 'SECTIONS',
};
function mapMenuLayout(v: unknown): string | null {
  if (!v) return null;
  return MENU_LAYOUT_MAP[String(v).trim().toLowerCase()] ?? null;
}

// Saneo de URL para botones del infolink: solo http(s). Un dominio pelado se
// promueve a https://. Esquemas peligrosos (javascript:, data:) → ''.
function safeUrl(u: unknown): string {
  const s = String(u ?? '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|\?|#|$)/i.test(s)) return 'https://' + s;
  return '';
}
function extractPhone(u: unknown): string | null {
  const d = String(u ?? '').replace(/\D/g, '');
  return d.length >= 7 ? d : null;
}

// Mapea un botón del onboarding { label, type, url | popup_message } al shape de
// botón de Clubify (JSON en InfoLink.buttons). Los tipos nativos de Clubify que
// NO leen `url` (MENU/MAPS) solo se usan si NO viene url; con url se degrada a
// EXTERNAL para honrar el destino que mandó el onboarding. Devuelve null si el
// botón no tiene destino válido (se descarta).
function mapInfolinkButton(raw: any): Record<string, any> | null {
  const label = (str(raw?.label) ?? '').trim() || 'Ver';
  const type = String(raw?.type ?? 'link').trim().toLowerCase();
  const url = safeUrl(raw?.url);
  const popupMsg = raw?.popup_message ?? raw?.popupMessage;
  if (type === 'popup') {
    return {
      label,
      type: 'POPUP',
      popup: {
        title: label,
        description: popupMsg != null ? String(popupMsg) : '',
        imageUrl: null,
        ctaText: '',
        ctaUrl: '',
      },
    };
  }
  if (type === 'whatsapp') {
    const phone = extractPhone(raw?.url);
    if (phone) return { label, type: 'WHATSAPP', waPhone: phone, waMessage: '' };
    return url ? { label, type: 'EXTERNAL', url } : null;
  }
  if (type === 'menu' && !url) return { label, type: 'MENU', menuVariant: 'DELIVERY' };
  if (type === 'maps' && !url) return { label, type: 'MAPS' };
  // link | reviews | social | reserva | (menu/maps con url) → EXTERNAL
  return url ? { label, type: 'EXTERNAL', url } : null;
}

// Push automáticas por evento → AutomationRule. trigger.type + título/cuerpo
// por defecto (del motor); el `message` del onboarding pisa el body.
const AUTOMATION_EVENT_MAP: Record<
  string,
  { trigger: Record<string, any>; nombre: string; title: string; defaultBody: string }
> = {
  welcome: {
    trigger: { type: 'PASS_CREATED' },
    nombre: 'Bienvenida',
    title: '¡Bienvenido/a {{customerName}}! 🎉',
    defaultBody: 'Tu tarjeta {{cardName}} está activa. Empieza a sumar.',
  },
  birthday: {
    trigger: { type: 'BIRTHDAY' },
    nombre: 'Cumpleaños del cliente',
    title: '🎉 Feliz cumpleaños {{customerName}}',
    defaultBody: 'Ven a {{businessName}}, tenemos un obsequio para ti 🎁',
  },
  stamp: {
    trigger: { type: 'STAMP_ADDED' },
    nombre: 'Sello agregado',
    title: '¡Sumaste un sello! ⭐',
    defaultBody: '¡Vas muy bien! Sigue sumando para tu recompensa.',
  },
  reward: {
    trigger: { type: 'PASS_COMPLETED' },
    nombre: 'Tarjeta completada',
    title: '🎁 ¡Premio desbloqueado!',
    defaultBody: '{{rewardText}} es tuyo. Canjéalo en tu próxima visita.',
  },
  inactivity: {
    trigger: { type: 'INACTIVITY', days: 30 },
    nombre: 'Cliente inactivo 30 días',
    title: 'Te extrañamos {{customerName}} 💌',
    defaultBody: 'Hace un mes que no nos vemos. ¡Te esperamos!',
  },
};

@Injectable()
export class OnboardingSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhook: OnboardingWebhookService,
    // Los servicios del PANEL. El sync no reimplementa sus reglas: las llama.
    private readonly club: ClubService,
    private readonly convenios: ConveniosService,
  ) {}

  // ── 1. Datos del negocio ──────────────────────────────────────────────
  async syncBusiness(tenantId: string, b: any) {
    const data: Record<string, any> = {};
    // Requeridos-no-nulos: solo se setean si viene un valor no vacío.
    if (b.name && String(b.name).trim()) data.name = String(b.name).trim();
    if (b.brandName && String(b.brandName).trim())
      data.brandName = String(b.brandName).trim();
    if (b.email && String(b.email).trim()) data.email = String(b.email).trim();
    if (b.businessCategorySlug !== undefined)
      data.businessCategorySlug = b.businessCategorySlug
        ? slugify(String(b.businessCategorySlug))
        : null;
    if (b.country !== undefined && b.country)
      data.country = String(b.country).toUpperCase().slice(0, 2);
    for (const k of [
      'phone',
      'whatsappPhone',
      'whatsappOrdersPhone',
      'whatsappDeliveryPhone',
      'whatsappReservationsPhone',
      'city', // ju1053 Fase 3
    ]) {
      if (b[k] !== undefined) data[k] = b[k] ? String(b[k]) : null;
    }
    const updated = Object.keys(data);
    if (updated.length) {
      await this.prisma.tenant.update({
        where: { id: tenantId },
        data: data as Prisma.TenantUpdateInput,
      });
    }
    // description (descripción corta del negocio) vive en Storefront (1:1), no
    // en Tenant. Se mapea acá para que el onboarding la mande junto al negocio.
    if (b.description !== undefined) {
      const desc = b.description ? String(b.description) : '';
      await this.prisma.storefront.upsert({
        where: { tenantId },
        create: { tenantId, description: desc },
        update: { description: desc },
      });
      updated.push('description');
    }
    return { ok: true, updated };
  }

  // ── 2. Branding ───────────────────────────────────────────────────────
  async syncBranding(tenantId: string, b: any) {
    const data: Record<string, any> = {};
    for (const k of ['logoUrl', 'walletLogoUrl', 'pushLogoUrl']) {
      if (b[k] !== undefined) data[k] = b[k] ? String(b[k]) : null;
    }
    for (const k of ['primaryColor', 'secondaryColor']) {
      // Se VALIDA que sea un hex. Este `String(...)` sin comprobar dejó entrar
      // «Degodoy cocina» en el color de un negocio: el navegador ignoraba el
      // `background`, y en la página de reservas el botón seleccionado quedaba
      // blanco sobre blanco. El cliente vioó que «no marcaba» y que no podía
      // avanzar. Un color inválido se descarta y se deja el anterior.
      const v = esHex(b[k]);
      if (v) data[k] = v;
      else if (b[k]) {
        // Ruidoso a propósito: un color descartado en silencio es un branding
        // que «no se aplica» sin que nadie sepa por qué.
        console.warn(
          `[onboarding-sync] tenant=${tenantId}: ${k}="${String(b[k]).slice(0, 40)}" no es un color — se ignora.`,
        );
      }
    }
    if (Object.keys(data).length) {
      await this.prisma.tenant.update({
        where: { id: tenantId },
        data: data as Prisma.TenantUpdateInput,
      });
    }
    // Presentación de la vitrina (Storefront 1:1): portada del menú
    // (photo_menu_banner=heroImageUrl), estilo/plantilla del menú (menuLayout,
    // 8 valores) e imagen del popup del menú (photo_popup=popupImageUrl).
    const sf: Record<string, any> = {};
    if (b.heroImageUrl !== undefined)
      sf.heroImageUrl = b.heroImageUrl ? String(b.heroImageUrl) : null;
    if (b.menuLayout !== undefined) {
      const layout = mapMenuLayout(b.menuLayout);
      if (layout) {
        // «libro» no es un diseño de la carta: ver estilo-del-onboarding.ts.
        const actual = await this.prisma.storefront.findUnique({
          where: { tenantId },
          select: { menuLayout: true },
        });
        Object.assign(sf, aplicarEstiloDelOnboarding(layout, actual?.menuLayout ?? null));
      }
    }
    if (b.popupImageUrl !== undefined)
      sf.popupImageUrl = b.popupImageUrl ? String(b.popupImageUrl) : null;
    if (Object.keys(sf).length) {
      await this.prisma.storefront.upsert({
        where: { tenantId },
        create: { tenantId, ...sf },
        update: sf,
      });
    }
    return { ok: true };
  }

  // ── 3. Redes / contacto ───────────────────────────────────────────────
  async syncContact(tenantId: string, b: any) {
    const data: Record<string, any> = {};
    for (const k of [
      'instagramUrl',
      'facebookUrl',
      'mapsUrl',
      'whatsappPhone',
      'tiktokUrl', // ju1053 Fase 3
      'websiteUrl', // ju1053 Fase 3
    ]) {
      if (b[k] !== undefined) data[k] = b[k] ? String(b[k]) : null;
    }
    if (!Object.keys(data).length) return { ok: true, updated: [] };
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: data as Prisma.TenantUpdateInput,
    });
    return { ok: true, updated: Object.keys(data) };
  }

  // ── 4. Google Reviews ─────────────────────────────────────────────────
  async syncReviews(tenantId: string, b: any) {
    const data: Record<string, any> = {};
    if (b.googleReviewUrl !== undefined)
      data.googleReviewUrl = b.googleReviewUrl ? String(b.googleReviewUrl) : null;
    // alert_phone: número que recibe el aviso cuando un cliente califica 1-3★
    // (las 4-5★ van a Google). Acepta reviewAlertsPhone o alertPhone. Al llegar
    // un número se activa el aviso; al limpiarlo, se desactiva.
    if (b.reviewAlertsPhone !== undefined || b.alertPhone !== undefined) {
      const raw = b.reviewAlertsPhone ?? b.alertPhone;
      data.reviewAlertsPhone = raw ? String(raw) : null;
      data.reviewAlertsEnabled = !!raw;
    }
    if (b.reviewAlertsThreshold !== undefined && b.reviewAlertsThreshold !== null) {
      const th = Math.min(5, Math.max(1, Math.floor(Number(b.reviewAlertsThreshold))));
      if (Number.isFinite(th)) data.reviewAlertsThreshold = th;
    }
    if (!Object.keys(data).length) return { ok: true, updated: [] };
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: data as Prisma.TenantUpdateInput,
    });
    return { ok: true, updated: Object.keys(data) };
  }

  // ── 5. Sede / ubicación (la primera del negocio) ──────────────────────
  async syncLocation(tenantId: string, b: any) {
    const existing = await this.prisma.location.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    const data: Record<string, any> = {};
    if (b.address !== undefined) data.address = String(b.address ?? '');
    if (b.mapsUrl !== undefined) data.mapsUrl = b.mapsUrl ? String(b.mapsUrl) : null;
    if (b.latitude !== undefined && b.latitude !== null)
      data.latitude = decimal(b.latitude, 'latitude');
    if (b.longitude !== undefined && b.longitude !== null)
      data.longitude = decimal(b.longitude, 'longitude');
    if (existing) {
      await this.prisma.location.update({ where: { id: existing.id }, data });
      return { ok: true, location_id: existing.id, created: false };
    }
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { brandName: true },
    });
    const created = await this.prisma.location.create({
      data: {
        tenantId,
        name: (b.name ? String(b.name) : '') || t?.brandName || 'Principal',
        address: data.address ?? '',
        latitude: data.latitude ?? new Prisma.Decimal(0),
        longitude: data.longitude ?? new Prisma.Decimal(0),
        mapsUrl: data.mapsUrl ?? null,
      },
    });
    return { ok: true, location_id: created.id, created: true };
  }

  // ── 5b. Sedes del negocio (varias) — upsert por externalId, no destructivo ──
  //
  // El Onboarding multisede manda la lista entera cada vez, con SU id
  // (`externalId`) en cada sede. Se casa por ese id y, de respaldo, por nombre:
  // las sedes que ya existen en producción se crearon antes de que el id
  // existiera. Al casarlas por nombre se les graba el id, y a partir de ahí
  // renombrar la sede en el formulario es un cambio de nombre y no una sede
  // nueva (ver `sedes-del-onboarding.ts`).
  //
  // **No borra.** Una sede que ya no está en la lista se informa en `sobrantes`
  // y se queda: tiene pedidos, sellos y tarjetas colgando, y un formulario al
  // que alguien le quitó una línea sin querer no puede llevarse eso por delante.
  async syncLocations(tenantId: string, items: any) {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Se espera un arreglo de sedes.');
    }
    const existentes = await this.prisma.location.findMany({
      where: { tenantId },
      select: { id: true, name: true, externalId: true },
      orderBy: { createdAt: 'asc' },
    });
    const idx = indexarSedes(existentes);
    const yaConId = new Set(
      existentes.filter((l) => l.externalId).map((l) => l.id),
    );

    const out: any[] = [];
    const usadas = new Set<string>();
    for (const s of items) {
      const name = str(s?.name)?.trim();
      if (!name) throw new BadRequestException('Cada sede requiere `name`.');
      const externalId = str(s?.externalId)?.trim() || null;

      const data: Record<string, any> = { name };
      if (s.address !== undefined) data.address = String(s.address ?? '');
      if (s.mapsUrl !== undefined) data.mapsUrl = s.mapsUrl ? String(s.mapsUrl) : null;
      if (s.latitude !== undefined && s.latitude !== null)
        data.latitude = decimal(s.latitude, 'latitude');
      if (s.longitude !== undefined && s.longitude !== null)
        data.longitude = decimal(s.longitude, 'longitude');
      if (s.state !== undefined) data.state = s.state ? String(s.state) : null;
      if (s.ordersWhatsappPhone !== undefined)
        data.ordersWhatsappPhone = s.ordersWhatsappPhone
          ? String(s.ordersWhatsappPhone)
          : null;

      const existente = resolverSede({ externalId, name }, idx);

      // Una sede ya casada en esta misma pasada no se vuelve a casar: dos
      // líneas del formulario que apuntan a la misma sede son un error del
      // formulario, y dejar que la segunda pise a la primera renombraría una
      // sede real con el nombre de otra.
      if (existente && !usadas.has(existente)) {
        usadas.add(existente);
        // El id solo se graba si la sede no tenía uno. Sobrescribir el de una
        // sede que ya venía identificada la robaría de otro registro.
        if (externalId && !yaConId.has(existente)) {
          data.externalId = externalId;
          idx.porExterno.set(externalId, existente);
          yaConId.add(existente);
        }
        await this.prisma.location.update({ where: { id: existente }, data });
        out.push({ name, externalId, id: existente, created: false });
        continue;
      }

      // latitude/longitude son obligatorias en el modelo y el formulario no
      // siempre pide mapa. 0/0 es el mismo relleno que usa `syncLocation`: la
      // sede existe y se completa después desde el panel.
      const creada = await this.prisma.location.create({
        data: {
          tenantId,
          externalId,
          name,
          address: data.address ?? '',
          latitude: data.latitude ?? new Prisma.Decimal(0),
          longitude: data.longitude ?? new Prisma.Decimal(0),
          mapsUrl: data.mapsUrl ?? null,
          state: data.state ?? null,
          ordersWhatsappPhone: data.ordersWhatsappPhone ?? null,
        },
      });
      usadas.add(creada.id);
      if (externalId) {
        idx.porExterno.set(externalId, creada.id);
        yaConId.add(creada.id);
      }
      const k = llaveDeSede(name);
      if (k && !idx.porNombre.has(k)) idx.porNombre.set(k, creada.id);
      out.push({ name, externalId, id: creada.id, created: true });
    }

    // Sedes que el negocio tiene y el formulario ya no menciona. Se informan
    // para que el operador las revise en el panel — típicamente la «Principal»
    // que creó el alta del negocio antes de que hubiera nombres de verdad.
    const sobrantes = existentes
      .filter((l) => !usadas.has(l.id))
      .map((l) => ({ id: l.id, name: l.name }));

    return { ok: true, locations: out, sobrantes };
  }

  // ── 6. Programa de sellos (la tarjeta STAMPS del negocio) ─────────────
  /**
   * Candado de marca para los premios intermedios.
   *
   * Si la marca apagó «Premios Free» en Wallet Avanzado, el Onboarding NO
   * puede saltárselo. El panel ya tiene este mismo candado
   * (`gateCardWalletFeatures`); sin él aquí, el sync seria la puerta de atras
   * de un permiso que alguien decidio cerrar.
   */
  private async quitarPremiosSiLaMarcaNoLosPermite(
    tenantId: string,
    data: Record<string, any>,
  ) {
    if (data.freeRewards === undefined) return;
    if (Array.isArray(data.freeRewards) && data.freeRewards.length === 0) return;
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { whiteLabel: { select: { walletAdvanced: true } } },
    });
    if (!resolveWalletAdvanced(t?.whiteLabel?.walletAdvanced).freeRewards) {
      data.freeRewards = [];
    }
  }

  async syncLoyaltyCard(tenantId: string, b: any) {
    const name = str(b.name)?.trim();
    const data = datosDeTarjetaDeSellos(b);
    await this.quitarPremiosSiLaMarcaNoLosPermite(tenantId, data);

    // clubPlanId/convenioId: null — las tarjetas de CLUB y de ALIANZA también
    // son type STAMPS; sin el filtro, una de ellas creada antes que la de sellos
    // recibiría encima el branding de fidelización del onboarding (colores,
    // fondo, sellos). En la alianza eso además pisaría el logo del aliado.
    const existing = await this.prisma.card.findFirst({
      where: { tenantId, type: 'STAMPS', clubPlanId: null, convenioId: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (existing) {
      await this.prisma.card.update({ where: { id: existing.id }, data });
      return { ok: true, card_id: existing.id, created: false };
    }
    if (!name) {
      throw new BadRequestException(
        'Para crear la tarjeta de sellos se requiere `name`.',
      );
    }
    // POR AQUÍ ENTRARON LAS DOS TARJETAS ROTAS de producción: si el
    // Onboarding no manda `stampsRequired` —el contrato lo permite—, el cartón
    // nace sin tope y sus clientes ven un «/10» que nadie eligió sobre una
    // tarjeta que no se puede completar nunca. Ver `cards/tope-del-carton.ts`.
    //
    // Aquí se RELLENA en vez de rechazar: del otro lado no hay nadie mirando,
    // y tumbar un alta que por lo demás está bien es peor. Queda en el log.
    const { datos, rellenado } = conTopeNormalizado('STAMPS', { ...data, name });
    if (rellenado) {
      // `console.warn` y no un Logger de Nest: es lo que ya usa este archivo.
      console.warn(
        `Tarjeta de sellos de ${tenantId} sin \`${rellenado}\`: se guarda con ${TOPE_POR_DEFECTO}, que es lo que el pase ya enseña.`,
      );
    }
    const created = await this.prisma.card.create({
      // `as any` por el spread: `datos` es un Record y Prisma no puede ver que
      // `name` va dentro. Se comprueba justo arriba con el 400 de `!name`.
      data: { tenantId, type: 'STAMPS', ...datos } as any,
    });
    return { ok: true, card_id: created.id, created: true };
  }

  // ── 6c. Plan de CLUB y CONVENIO (alianza) ─────────────────────────────
  //
  // Los dos delegan en los servicios que ya usa el panel (`ClubService`,
  // `ConveniosService`) en vez de escribir en Prisma directo. Ahí viven las
  // reglas que no se pueden perder: tramos que no se solapen, topes coherentes
  // con el cupo, slug único dentro del negocio, la plantilla de billetera del
  // convenio y el módulo encendido. Reimplementarlas aquí es cómo el panel y el
  // sync acaban aplicando criterios distintos.
  //
  // El usuario sintético es el patrón de `tid(user, override)`: SUPER_ADMIN con
  // el tenant por override. No abre nada — el token del Onboarding ya resolvió
  // a QUÉ negocio pertenece esta llamada.
  private usuarioDeSync(): AuthUser {
    return { id: 'onboarding-sync', role: 'SUPER_ADMIN', tenantId: null } as any;
  }

  /**
   * Plan de club. UPSERT por nombre, como las tarjetas de sellos.
   *
   * Casa por nombre y no «el primero»: un negocio puede tener varios planes, y
   * pisar el primero borraría la configuración de otro.
   */
  async syncClubPlan(tenantId: string, b: any) {
    const datos = datosDePlanDeClub(b);
    if (!datos.name) {
      throw new BadRequestException('Para el plan de club se requiere `name`.');
    }
    const user = this.usuarioDeSync();
    const existente = await this.prisma.clubPlan.findFirst({
      where: { tenantId, name: datos.name },
      select: { id: true },
    });
    if (existente) {
      await this.club.actualizarPlan(user, existente.id, datos as any, tenantId);
      return { ok: true, plan_id: existente.id, created: false };
    }
    if (datos.beneficiosPorMes === undefined) {
      throw new BadRequestException(
        'Para crear el plan de club se requiere `beneficiosPorMes`.',
      );
    }
    const creado = await this.club.crearPlan(user, datos as any, tenantId);
    return { ok: true, plan_id: (creado as any)?.id ?? null, created: true };
  }

  /**
   * Convenio (alianza). UPSERT por nombre de la empresa aliada.
   *
   * Los cupones se crean SOLO al crear el convenio. En un convenio que ya
   * existe no se tocan: sus cupones llevan canjes colgando y un tope por
   * persona ya consumido, así que rehacerlos desde el formulario le borraría
   * al negocio el histórico sin avisar.
   */
  async syncConvenio(tenantId: string, b: any) {
    const datos = datosDeConvenio(b);
    if (!datos.name) {
      throw new BadRequestException('Para el convenio se requiere `name`.');
    }
    const user = this.usuarioDeSync();
    const existente = await this.prisma.convenio.findFirst({
      where: { tenantId, name: datos.name },
      select: { id: true },
    });
    const { cupones, ...cabecera } = datos;
    if (existente) {
      await this.convenios.update(user, existente.id, cabecera as any, tenantId);
      return {
        ok: true,
        convenio_id: existente.id,
        created: false,
        cupones_ignorados: cupones?.length ?? 0,
      };
    }
    // `create` acepta UN beneficio inicial; el resto se añaden después.
    const [primero, ...resto] = cupones ?? [];
    const creado: any = await this.convenios.create(
      user,
      { ...cabecera, beneficio: primero } as any,
      tenantId,
    );
    const convenioId = creado?.id ?? creado?.convenio?.id ?? null;
    let creados = primero ? 1 : 0;
    if (convenioId) {
      for (const c of resto) {
        await this.convenios.crearCupon(user, convenioId, c as any, tenantId);
        creados++;
      }
    }
    return { ok: true, convenio_id: convenioId, created: true, cupones: creados };
  }

  // ── 6b. Varias tarjetas de sellos (upsert por nombre, no destructivo) ──
  //
  // El Onboarding deja crear VARIAS tarjetas y hasta ahora solo cabía una: el
  // endpoint singular hace `findFirst` y la pisa, así que mandar la segunda
  // borraba la primera. Café Momento tiene dos y por eso solo se veía una.
  //
  // Casa por NOMBRE, y con eso el negocio que ya tenía su tarjeta creada por el
  // endpoint singular no acaba con una duplicada: aquella se creó con el nombre
  // de la primera tarjeta del formulario, que es el mismo que llega aquí.
  //
  // No borra las que no vengan en la lista: una tarjeta tiene sellos y clientes
  // colgando, y quitar una línea del formulario no puede llevárselos.
  async upsertLoyaltyCards(tenantId: string, items: any) {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Se espera un arreglo de tarjetas.');
    }
    const out: any[] = [];
    const vistas = new Set<string>();
    for (const b of items) {
      const name = str(b?.name)?.trim();
      if (!name) {
        throw new BadRequestException('Cada tarjeta de sellos requiere `name`.');
      }
      const llave = name.toLowerCase();
      if (vistas.has(llave)) continue; // dos líneas con el mismo nombre = una tarjeta
      vistas.add(llave);

      const data = datosDeTarjetaDeSellos(b);
      data.name = name;
      await this.quitarPremiosSiLaMarcaNoLosPermite(tenantId, data);

      // clubPlanId/convenioId null: las tarjetas de CLUB y de ALIANZA también
      // son type STAMPS. Sin el filtro, el branding del onboarding caería encima
      // de una de ellas — y en la alianza pisaría el logo del aliado.
      const existing = await this.prisma.card.findFirst({
        where: {
          tenantId,
          type: 'STAMPS',
          clubPlanId: null,
          convenioId: null,
          name,
        },
        select: { id: true },
      });
      if (existing) {
        await this.prisma.card.update({ where: { id: existing.id }, data });
        out.push({ name, id: existing.id, created: false });
      } else {
        const created = await this.prisma.card.create({
          data: { tenantId, type: 'STAMPS', ...data, name } as any,
        });
        out.push({ name, id: created.id, created: true });
      }
    }
    return { ok: true, cards: out };
  }

  // ── 7. Horarios (set completo a nivel negocio) ────────────────────────
  async syncHours(tenantId: string, items: any) {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Se espera un arreglo de horarios.');
    }
    const { filas, rechazados, partidos } = filasDeHorario(items);
    // Llegó horario y NADA sirvió: no se borra el que había. Borrarlo dejaría
    // al negocio «cerrado» toda la semana por un envío malo, que es justo lo
    // que pasaba antes. El arreglo vacío sí sigue significando «sin horario».
    if (items.length > 0 && filas.length === 0) {
      return { ok: false, count: 0, partidos: 0, rechazados };
    }
    const rows = filas.map((f) => ({ tenantId, ...f }));
    await this.prisma.$transaction([
      this.prisma.serviceAvailability.deleteMany({
        where: { tenantId, providerId: null },
      }),
      ...(rows.length
        ? [this.prisma.serviceAvailability.createMany({ data: rows })]
        : []),
    ]);
    return { ok: true, count: rows.length, partidos, rechazados };
  }

  // ── 8. Módulos / funcionalidades ──────────────────────────────────────
  async syncModules(tenantId: string, b: any) {
    const tData: Record<string, any> = {};
    if (b.reservations !== undefined) tData.reservationsEnabled = !!b.reservations;
    if (b.serviceReservations !== undefined)
      tData.serviceReservationsEnabled = !!b.serviceReservations;
    // Los tres que se asignan ANTES de mandarle el onboarding al negocio.
    // Van aqui y no en el panel de admin a mano porque quien los decide es
    // quien hace el alta, y lo decide mientras habla con el cliente.
    //
    // Los tres estan apagados por defecto y encenderlos NO crea nada: abren
    // la seccion en el panel del negocio para que la monte el mismo.
    // Apagarlos tampoco borra — lo configurado se queda esperando.
    if (b.club !== undefined) tData.clubEnabled = !!b.club;
    if (b.convenios !== undefined) tData.conveniosEnabled = !!b.convenios;
    // Menu por sede: precio y disponibilidad propios de cada local sobre UN
    // solo catalogo. Solo tiene sentido con dos sedes o mas, y solo si el
    // negocio lo pide: 25 de los 26 que tienen varias usan la misma carta.
    if (b.sedeMenu !== undefined) tData.sedeMenuEnabled = !!b.sedeMenu;
    if (Object.keys(tData).length) {
      await this.prisma.tenant.update({
        where: { id: tenantId },
        data: tData as Prisma.TenantUpdateInput,
      });
    }
    const sData: Record<string, any> = {};
    if (b.digitalMenu !== undefined) sData.digitalMenuEnabled = !!b.digitalMenu;
    if (b.orders !== undefined) sData.ordersEnabled = !!b.orders;
    if (b.ordersDelivery !== undefined)
      sData.ordersDeliveryEnabled = !!b.ordersDelivery;
    if (b.published !== undefined) sData.isPublished = !!b.published;
    if (Object.keys(sData).length) {
      await this.prisma.storefront.upsert({
        where: { tenantId },
        create: { tenantId, ...sData },
        update: sData,
      });
    }
    return { ok: true };
  }

  // ── 9. Categorías del menú (upsert por slug, no destructivo) ──────────
  async upsertCategories(tenantId: string, items: any) {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Se espera un arreglo de categorías.');
    }
    const out: any[] = [];
    for (const c of items) {
      const name = str(c?.name)?.trim();
      if (!name) throw new BadRequestException('Cada categoría requiere `name`.');
      const slug = slugify(name);
      const data: Record<string, any> = { name };
      if (c.description !== undefined)
        data.description = c.description ? String(c.description) : null;
      if (c.imageUrl !== undefined)
        data.imageUrl = c.imageUrl ? String(c.imageUrl) : null;
      if (c.position !== undefined) data.position = Math.floor(Number(c.position)) || 0;
      const existing = await this.prisma.category.findFirst({
        where: { tenantId, parentId: null, slug },
        select: { id: true },
      });
      if (existing) {
        await this.prisma.category.update({ where: { id: existing.id }, data });
        out.push({ name, slug, id: existing.id, created: false });
      } else {
        const created = await this.prisma.category.create({
          data: { tenantId, slug, ...data } as Prisma.CategoryUncheckedCreateInput,
        });
        out.push({ name, slug, id: created.id, created: true });
      }
    }
    return { ok: true, categories: out };
  }

  // ── 10. Productos del menú (upsert por name+categoría, no destructivo) ─
  //
  // Con `locationMode` / `locationNames` el producto es UNO y cada sede solo
  // guarda lo que cambia. El Onboarding multisede manda el catálogo entero una
  // vez y marca dónde se vende cada cosa; no duplica productos por sede.
  async upsertProducts(tenantId: string, items: any) {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Se espera un arreglo de productos.');
    }

    // Las sedes se leen UNA vez, no por producto: un catálogo de onboarding
    // trae cientos de líneas (Licores El Amanecer tiene 545) y una consulta
    // por cada una convierte un guardado en una espera.
    const hablaDeSedes = items.some(
      (p: any) =>
        p?.locationMode !== undefined ||
        p?.locationNames !== undefined ||
        p?.locationExternalIds !== undefined ||
        p?.locationOverrides !== undefined,
    );
    let sedes: { id: string; name: string }[] = [];
    let sedeMenuEnabled = false;
    if (hablaDeSedes) {
      const [negocio, locs] = await Promise.all([
        this.prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { sedeMenuEnabled: true },
        }),
        this.prisma.location.findMany({
          where: { tenantId },
          select: { id: true, name: true, externalId: true },
        }),
      ]);
      sedeMenuEnabled = negocio?.sedeMenuEnabled === true;
      sedes = locs;
    }

    const out: any[] = [];
    const desconocidas = new Set<string>();
    for (const p of items) {
      const name = str(p?.name)?.trim();
      if (!name) throw new BadRequestException('Cada producto requiere `name`.');
      // Resuelve la categoría por slug (de categorySlug o categoryName).
      let categoryId: string | null = null;
      const catRef = p.categorySlug || p.categoryName;
      if (catRef) {
        const cat = await this.prisma.category.findFirst({
          where: { tenantId, slug: slugify(String(catRef)) },
          select: { id: true },
        });
        categoryId = cat?.id ?? null;
      }
      const data: Record<string, any> = { name };
      if (p.description !== undefined)
        data.description = p.description ? String(p.description) : '';
      if (p.basePrice !== undefined)
        data.basePrice = new Prisma.Decimal(money(p.basePrice));
      if (p.imageUrl !== undefined)
        data.imageUrl = p.imageUrl ? String(p.imageUrl) : null;
      if (p.isAvailable !== undefined) data.isAvailable = !!p.isAvailable;
      if (p.isRecommended !== undefined) data.isRecommended = !!p.isRecommended;
      if (p.position !== undefined) data.position = Math.floor(Number(p.position)) || 0;
      // Los precios de las variantes del formulario son FINALES, no deltas.
      // Ver `variantes-del-onboarding.ts`: tratarlos como delta cobraría el
      // base más el de la variante.
      if (Array.isArray(p.variants) || p.variantPriceMode !== undefined) {
        data.variantPriceMode = modoDePrecioDeVariantes(p);
      }
      if (p.maxVariantsTotal !== undefined)
        data.maxVariantsTotal =
          p.maxVariantsTotal == null ? null : Math.max(1, Math.floor(Number(p.maxVariantsTotal)));
      if (p.maxExtrasTotal !== undefined)
        data.maxExtrasTotal =
          p.maxExtrasTotal == null ? null : Math.max(1, Math.floor(Number(p.maxExtrasTotal)));
      const existing = await this.prisma.product.findFirst({
        where: { tenantId, name, categoryId },
        select: { id: true },
      });
      let productId: string;
      if (existing) {
        await this.prisma.product.update({
          where: { id: existing.id },
          data: { ...data, categoryId },
        });
        productId = existing.id;
        out.push({ name, id: existing.id, created: false });
      } else {
        if (p.basePrice === undefined) {
          throw new BadRequestException(
            `El producto "${name}" requiere \`basePrice\` para crearse.`,
          );
        }
        const created = await this.prisma.product.create({
          data: { tenantId, categoryId, ...data } as Prisma.ProductUncheckedCreateInput,
        });
        productId = created.id;
        out.push({ name, id: created.id, created: true });
      }

      await this.guardarVariantes(productId, p);

      // El interruptor manda, y se comprueba AQUÍ y no solo en el Onboarding:
      // un negocio al que no se le habilitó la función no puede acabar con
      // media carta escondida porque alguien llamó a la API a mano.
      if (hablaDeSedes && sedeMenuEnabled) {
        const donde = resolverSedesDeProducto(p, sedes);
        const cambios = resolverOverridesDeProducto(p, sedes);
        for (const d of cambios.desconocidas) desconocidas.add(d);
        if (donde) {
          await this.guardarSedesDeProducto(
            productId,
            donde,
            cambios.overrides,
          );
          for (const d of donde.desconocidas) desconocidas.add(d);
        } else if (cambios.overrides.length) {
          // El producto no dice dónde se vende pero sí qué cambia en una
          // sede. Son cosas independientes: en TODAS las filas sirven para
          // el precio propio, no para decidir dónde se vende.
          await this.aplicarOverrides(productId, cambios.overrides);
        }
      }
    }

    const resumen: Record<string, any> = { ok: true, products: out };
    if (hablaDeSedes) {
      // Callarse aquí sería el peor resultado posible: el cliente marcó sedes
      // en el formulario y el menú saldría igual en todas sin que nadie sepa
      // por qué. El log del push del Onboarding enseña esto.
      resumen.sedes = {
        aplicado: sedeMenuEnabled,
        ...(sedeMenuEnabled
          ? {}
          : { motivo: 'El negocio no tiene el menú por sede habilitado (sedeMenu).' }),
        ...(desconocidas.size ? { nombres_sin_sede: [...desconocidas] } : {}),
      };
    }
    return resumen;
  }

  /**
   * Variantes y adiciones del producto.
   *
   * Se REEMPLAZAN cuando llegan, igual que en el panel: son un conjunto, no
   * campos sueltos, y no hay forma de casar una variante vieja con una nueva
   * sin un id que el formulario no tiene.
   *
   * Que no lleguen NO es lo mismo que que lleguen vacías: sin la clave no se
   * toca nada —un onboarding viejo no puede borrarle al negocio los tamaños
   * que configuró a mano— y con la clave vacía se quitan a propósito.
   */
  private async guardarVariantes(productId: string, p: any) {
    const variantes = variantesDeProducto(p);
    if (variantes) {
      await this.prisma.productVariant.deleteMany({ where: { productId } });
      if (variantes.length) {
        await this.prisma.productVariant.createMany({
          data: variantes.map((v) => ({ productId, ...v })),
        });
      }
    }

    const adiciones = adicionesDeProducto(p);
    if (adiciones) {
      await this.prisma.productExtra.deleteMany({ where: { productId } });
      if (adiciones.length) {
        await this.prisma.productExtra.createMany({
          data: adiciones.map((e) => ({ productId, ...e })),
        });
      }
    }
  }

  /**
   * En qué sedes se vende un producto y qué cambia en cada una.
   *
   * El ORDEN de las escrituras no es indiferente:
   *
   *  · **Lo primero son los cambios de cada sede** (precio, foto, texto). Así,
   *    cuando toca decidir qué filas sobran, una sede que cambia algo ya no
   *    parece vacía y no se borra para volver a crearse.
   *  · A SELECCIONADAS el **modo va al final**. Si algo falla en medio, el
   *    producto se queda en TODAS —visible— en vez de quedar en «solo en las
   *    sedes marcadas» con cero sedes marcadas, que lo esconde de todas las
   *    cartas y no se nota hasta que un cliente escanea el QR.
   *  · A TODAS el **modo va primero**, por lo mismo: lo primero que ocurre es
   *    que el producto vuelve a verse.
   *
   * Las filas que guardan algo propio de una sede —precio, agotado, stock, foto
   * o texto— NUNCA se borran: eso lo puso el negocio en el panel, no el
   * formulario, y repetir un sync no puede llevárselo.
   */
  private async guardarSedesDeProducto(
    productId: string,
    donde: SedesDeProducto,
    overrides: OverrideDeSede[] = [],
  ) {
    const vacia = {
      price: null,
      isAvailable: null,
      stock: null,
      imageUrl: null,
      description: null,
    };

    if (donde.modo === 'TODAS') {
      await this.prisma.product.update({
        where: { id: productId },
        data: { locationMode: 'TODAS' },
      });
      await this.aplicarOverrides(productId, overrides);
      // «Sin filas = en todas las sedes». Una fila que solo dice `selected`
      // sobra aquí, y dejarla oxida esa regla: mañana alguien cuenta filas
      // para saber si un producto está personalizado y le sale que sí.
      await this.prisma.productLocation.deleteMany({
        where: { productId, ...vacia },
      });
      return;
    }

    const elegidas = donde.locationIds;
    if (elegidas.length === 0) {
      // El helper no lo permite; red de seguridad. Los cambios de sede sí se
      // guardan: no dependen de dónde se venda.
      await this.aplicarOverrides(productId, overrides);
      return;
    }

    await this.aplicarOverrides(productId, overrides);

    for (const locationId of elegidas) {
      await this.prisma.productLocation.upsert({
        where: { productId_locationId: { productId, locationId } },
        create: { productId, locationId, selected: true },
        update: { selected: true },
      });
    }
    // Las sedes que salen de la selección: si no guardaban nada propio se
    // borran; si guardaban precio, foto o texto se quedan con `selected` en
    // false, porque ese dato es del negocio.
    await this.prisma.productLocation.deleteMany({
      where: { productId, locationId: { notIn: elegidas }, ...vacia },
    });
    await this.prisma.productLocation.updateMany({
      where: { productId, locationId: { notIn: elegidas } },
      data: { selected: false },
    });

    await this.prisma.product.update({
      where: { id: productId },
      data: { locationMode: 'SELECCIONADAS' },
    });
  }

  /**
   * Lo que cada sede cambia del producto.
   *
   * Escribe SOLO los campos que llegaron con valor. Un reenvío del módulo del
   * Onboarding —que el cliente rellenó una vez, al principio— no puede vaciarle
   * a una sede el precio que el negocio lleva meses cobrando. Vaciar se hace
   * desde el panel, que es donde se ve lo que hay.
   */
  private async aplicarOverrides(
    productId: string,
    overrides: OverrideDeSede[],
  ) {
    for (const o of overrides) {
      const campos: Record<string, any> = {};
      if (o.price !== undefined) campos.price = new Prisma.Decimal(o.price);
      if (o.imageUrl !== undefined) campos.imageUrl = o.imageUrl;
      if (o.description !== undefined) campos.description = o.description;
      if (o.isAvailable !== undefined) campos.isAvailable = o.isAvailable;
      if (!Object.keys(campos).length) continue;

      await this.prisma.productLocation.upsert({
        where: {
          productId_locationId: { productId, locationId: o.locationId },
        },
        create: { productId, locationId: o.locationId, ...campos },
        update: campos,
      });
    }
  }

  // ── 11. Cupones (Card type COUPON, upsert por name, no destructivo) ───
  async upsertCoupons(tenantId: string, items: any) {
    if (!Array.isArray(items)) {
      throw new BadRequestException('Se espera un arreglo de cupones.');
    }
    const out: any[] = [];
    for (const c of items) {
      const name = str(c?.name)?.trim();
      if (!name) throw new BadRequestException('Cada cupón requiere `name`.');
      const data: Record<string, any> = { name };
      if (c.description !== undefined)
        data.description = c.description ? String(c.description) : '';
      if (c.terms !== undefined) data.terms = c.terms ? String(c.terms) : '';
      if (c.imageUrl !== undefined)
        data.heroImageUrl = c.imageUrl ? String(c.imageUrl) : null;
      // ju1053 Fase 3: código canjeable + cantidad disponible (antes iban en
      // `terms`; ahora en campos reales). Acepta code/couponCode y
      // quantity/couponQuantity. quantity null/inválido = sin límite declarado.
      if (c.couponCode !== undefined || c.code !== undefined) {
        const code = c.couponCode ?? c.code;
        data.couponCode = code ? String(code) : null;
      }
      if (c.couponQuantity !== undefined || c.quantity !== undefined) {
        const q = c.couponQuantity ?? c.quantity;
        const n = q == null ? null : Math.max(0, Math.floor(Number(q)));
        data.couponQuantity = Number.isFinite(n) ? n : null;
      }
      if (c.validFrom !== undefined) data.validFrom = dateOrNull(c.validFrom);
      if (c.validUntil !== undefined) data.validUntil = dateOrNull(c.validUntil);
      const existing = await this.prisma.card.findFirst({
        where: { tenantId, type: 'COUPON', name },
        select: { id: true },
      });
      if (existing) {
        await this.prisma.card.update({ where: { id: existing.id }, data });
        out.push({ name, id: existing.id, created: false });
      } else {
        const created = await this.prisma.card.create({
          data: { tenantId, type: 'COUPON', ...data, name },
        });
        out.push({ name, id: created.id, created: true });
      }
    }
    return { ok: true, coupons: out };
  }

  // ── 11b. Infolink (link-in-bio) — upsert por negocio, reemplaza botones ──
  async syncInfolink(tenantId: string, b: any) {
    const data: Record<string, any> = {};
    if (b.title !== undefined) data.title = b.title ? String(b.title) : '';
    // description del onboarding → subtitle; cover → heroImageUrl.
    if (b.subtitle !== undefined)
      data.subtitle = b.subtitle ? String(b.subtitle) : null;
    else if (b.description !== undefined)
      data.subtitle = b.description ? String(b.description) : null;
    if (b.cover !== undefined || b.heroImageUrl !== undefined) {
      const cover = b.cover ?? b.heroImageUrl;
      data.heroImageUrl = cover ? String(cover) : null;
    }
    // Un boton sin URL valida —y que no sea popup/menu/maps— no se puede pintar,
    // asi que se descarta. Antes se iba en silencio con `.filter(Boolean)`: el
    // cliente escribia cinco botones, le llegaban tres, y nadie tenia forma de
    // saber cuales ni por que.
    const descartados: string[] = [];
    if (Array.isArray(b.buttons)) {
      const mapeados: any[] = [];
      for (const raw of b.buttons as any[]) {
        const btn = mapInfolinkButton(raw);
        if (btn) mapeados.push(btn);
        else descartados.push(String(raw?.label ?? '(sin nombre)').trim() || '(sin nombre)');
      }
      data.buttons = mapeados;
    }
    const existing = await this.prisma.infoLink.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (existing) {
      await this.prisma.infoLink.update({ where: { id: existing.id }, data });
      return {
        ok: true,
        infolink_id: existing.id,
        created: false,
        ...(descartados.length ? { botones_descartados: descartados } : {}),
      };
    }
    const created = await this.prisma.infoLink.create({
      data: {
        tenantId,
        slug: 'infolink',
        title: data.title ?? '',
        subtitle: data.subtitle ?? null,
        heroImageUrl: data.heroImageUrl ?? null,
        buttons: (data.buttons ?? []) as any,
      },
    });
    return {
      ok: true,
      infolink_id: created.id,
      created: true,
      ...(descartados.length ? { botones_descartados: descartados } : {}),
    };
  }

  // ── 11c. Push automáticas por evento → AutomationRule (upsert por trigger) ──
  async syncAutomations(tenantId: string, b: any) {
    const updated: string[] = [];
    for (const key of Object.keys(AUTOMATION_EVENT_MAP)) {
      const incoming = b?.[key];
      if (incoming === undefined || incoming === null) continue;
      const def = AUTOMATION_EVENT_MAP[key];
      const enabled = !!incoming.enabled;
      const msg = incoming.message != null ? String(incoming.message).trim() : '';
      const actions = [
        { type: 'SEND_PUSH', title: def.title, body: msg || def.defaultBody },
      ];
      // Buscar la regla existente de ESE evento (por trigger.type) para no
      // duplicar. El onboarding es la fuente de verdad de estos mensajes.
      const existing = await this.prisma.automationRule.findFirst({
        where: {
          tenantId,
          trigger: { path: ['type'], equals: def.trigger.type },
        },
        select: { id: true },
      });
      if (existing) {
        await this.prisma.automationRule.update({
          where: { id: existing.id },
          data: {
            isActive: enabled,
            trigger: def.trigger as any,
            actions: actions as any,
          },
        });
      } else {
        await this.prisma.automationRule.create({
          data: {
            tenantId,
            // Nombre en español: la clave del evento («inactivity») le salía
            // en inglés al negocio. El panel traduce las que ya existen así.
            name: def.nombre,
            description: 'Sincronizado desde el onboarding.',
            trigger: def.trigger as any,
            conditions: [] as any,
            actions: actions as any,
            isActive: enabled,
          },
        });
      }
      updated.push(key);
    }
    return { ok: true, updated };
  }

  // ── 12. Publicar / activar el negocio ─────────────────────────────────
  /**
   * ESTA ES UNA PUERTA DE ACTIVACIÓN, no solo un «publicar».
   *
   * Hasta el 2026-09-10 ponía el negocio en ACTIVE y no cobraba el crédito de
   * la marca. Las tres acciones del panel sí lo cobraban, así que la regla
   * «marca blanca sin créditos NO activa negocios» se saltaba entera por aquí,
   * que es justo por donde Sellea da de alta a sus clientes. Smart Solutions
   * quedó activo sin descontarle nada a Humberto.
   *
   * El cobro va ANTES del update: si la marca no tiene créditos, esto lanza
   * 403 y el negocio no se publica — igual que en el panel. Si el update
   * falla después, se devuelve el crédito.
   */
  async activate(tenantId: string) {
    const previo = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        whiteLabelId: true,
        status: true,
        brandName: true,
        businessType: true,
        infolinkTier: true,
        planPeriodicity: true,
      },
    });
    if (!previo) throw new NotFoundException('Negocio no encontrado');

    const credito = await cobrarCreditoDeActivacion(this.prisma, previo, 'onboarding');

    let t: { id: string; brandName: string; phone: string | null; slug: string };
    try {
      t = await this.prisma.tenant.update({
        where: { id: tenantId },
        data: { status: 'ACTIVE' },
        select: { id: true, brandName: true, phone: true, slug: true },
      });
    } catch (e) {
      await credito.rollback();
      throw e;
    }
    await credito.commit();

    await this.prisma.storefront.upsert({
      where: { tenantId },
      create: { tenantId, isPublished: true },
      update: { isPublished: true },
    });
    // Fase D: webhook saliente `business.activated` (fire-and-forget, best-effort).
    void this.webhook.emitBusinessActivated(tenantId);
    return {
      ok: true,
      business_id: t.id,
      name: t.brandName,
      phone: t.phone,
      slug: t.slug,
      status: 'ACTIVE',
    };
  }
}

/**
 * Devuelve el color si es un hex válido (#rgb o #rrggbb), o null.
 *
 * Existe porque el onboarding es una fuente EXTERNA: manda lo que le escriban
 * en su formulario, y aquí no se puede confiar en que sea un color.
 */
function esHex(v: unknown): string | null {
  const c = String(v ?? '').trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(c) ? c : null;
}
