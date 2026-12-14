import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  Fulfillment,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TenantStatus,
} from '@prisma/client';
import { customAlphabet } from 'nanoid';
import { PrismaService } from '../common/prisma/prisma.service';
import { AppConfigService } from '../common/config/app-config.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { ChannelsService } from '../channels/channels.service';
import { PromotionsService } from '../promotions/promotions.service';
import { AutomationsService } from '../automations/automations.service';
import { OrdersGateway } from './orders.gateway';
import { variantUnitPrice } from './variant-price';
import { horasDelCambio, primeraVezEn, transicionPermitida } from './transiciones-del-tablero';
import { BrandEmailService } from '../email/brand-email.service';
import {
  estaAbierto,
  leerHorario,
  proximaApertura,
} from './horario-de-domicilios';
import { WalletService } from '../wallet/wallet.service';
import { GrowBusinessService } from '../integrations/grow-business.service';
import { CustomerOrderSmsService } from '../integrations/customer-order-sms.service';
import { AppPushService } from '../notifications/app-push.service';
import { OwnerOrderAlertService } from './owner-order-alert.service';
import { brandGrowCreds, BRAND_GROW_SELECT } from '../integrations/brand-sms-creds.util';
import { resolveBrandTemplate } from '../integrations/brand-message-templates';
import {
  customerPaymentLabel,
  isCustomerPaymentMethod,
  normalizeAcceptedPaymentMethods,
} from '../common/customer-payment';
import { WhitelabelBrandService } from '../whitelabel/whitelabel-brand.service';
import { DeliveryService } from '../delivery/delivery.service';
import {
  indexarFilas,
  resolverEnSede,
  seVendeEn,
} from '../catalog/producto-en-sede';
import {
  direccionDeOficina,
  oficinaDelPedido,
  type OficinaDelPedido,
} from './pedido-en-oficina';
import {
  orderConfirmedTemplate,
  orderCreatedTemplate,
  orderReadyTemplate,
} from '../email/templates/templates';
import { fechaValida, minutosLocalesAUtc } from '../common/franjas-horarias';
import {
  describirAgendado,
  ES_ID_DE_INTENTO,
  leerAjustesAgendado,
  rangoDelFiltro,
  validarAgendado,
  type FiltroAgendados,
} from './pedidos-agendados';
import { NEGOCIO_PARA_EL_DOMICILIARIO } from '../channels/channels.service';

/**
 * Código del pedido. Seis caracteres desde el 2026-09-08, antes cuatro.
 *
 * Por qué se subió: es la ÚNICA llave de las rutas públicas del pedido, y son
 * únicas en toda la plataforma, no por negocio. Con cuatro caracteres eran
 * 923.521 combinaciones y unos 450 pedidos vivos: **un acierto cada 1.808
 * intentos** —medido, no estimado— y sin límite de peticiones que funcione, un
 * bucle lo encontraba en segundos. Con eso se podía ver el pedido de otro,
 * quemarle la calificación y, lo peor, escribir en su chat **haciéndose pasar
 * por él** ante el negocio (P0-4).
 *
 * Con seis: 887.503.681 combinaciones. El mismo ataque pasa a un acierto cada
 * dos millones de intentos, y encima empeora mil veces más despacio a medida
 * que crecen los pedidos.
 *
 * Los códigos YA EMITIDOS siguen siendo de cuatro y siguen funcionando: no hay
 * validación de longitud en ninguna parte y la columna es `String`. Esto solo
 * afecta a los pedidos nuevos. Lo que NO arregla es el chat: ahí la llave
 * debería ser algo que solo tenga el cliente, no un código que se le enseña.
 */
const codeGen = customAlphabet('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 6);

export type OrderItem = {
  productId: string;
  variantId?: string | null;
  extras: { id: string; name: string; price: number }[];
  qty: number;
  name: string;
  unitPrice: number;
  lineTotal: number;
  note?: string;
  // Metadata cuando el item es una PROMOCIÓN (productId 'promo:<id>'). Se usa
  // para el mensaje de WhatsApp: nombre, precio anterior, precio de promo y
  // descripción. (PDF 1254)
  promo?: {
    name: string;
    originalPrice: number | null;
    promoPrice: number;
    description: string | null;
  } | null;
};

/**
 * Devuelve true si `addr` representa una dirección de entrega válida.
 * Acepta:
 *  - string no vacío (después de trim) — formato histórico
 *  - objeto con cualquiera de estas keys con contenido: `direccion`,
 *    `address`, `street` — frontend público manda `direccion`
 * (2026-06-08).
 */
/**
 * Extrae un string legible de la dirección de entrega, soportando
 * string libre o objeto con keys `direccion`/`address`/`street` más
 * `municipio` y `departamento` opcionales. Usado para SMS y display
 * (2026-06-08).
 */
function extractDeliveryAddressText(addr: unknown): string {
  if (addr == null) return '';
  if (typeof addr === 'string') return addr.trim();
  if (typeof addr === 'object') {
    const o = addr as Record<string, unknown>;
    const main =
      [o.direccion, o.address, o.street]
        .find((v) => typeof v === 'string' && v.trim().length > 0) ?? '';
    const muni =
      typeof o.municipio === 'string' ? o.municipio.trim() : '';
    const depto =
      typeof o.departamento === 'string' ? o.departamento.trim() : '';
    return [String(main).trim(), muni, depto].filter(Boolean).join(', ');
  }
  return '';
}

// PDF 1256 F3: línea "Pago:" para el aviso al domiciliario/empresa. Combina el
// método declarado por el cliente (efectivo/transferencia/…) con si el pedido
// ya está cobrado online (→ no cobrar) o hay que cobrarlo en la entrega.
// Devuelve string vacío si no hay nada útil (deja el mensaje idéntico al viejo).
// La etiqueta va humanizada («efectivo», no «EFECTIVO»); con OTRO va el texto
// libre del cliente — antes el mensaje decía literalmente «Pago: OTRO».
function courierPayLine(
  method: string | null | undefined,
  other: string | null | undefined,
  paymentStatus: string | null | undefined,
): string {
  const m = customerPaymentLabel(method, other);
  if (paymentStatus === 'PAID') {
    return `💳 Pago: ✅ Pagado online${m ? ` (${m})` : ''} — no cobrar\n`;
  }
  if (m) return `💵 Pago: ${m} — cobrar al cliente\n`;
  return '';
}

/** A lo que cae un negocio sin zona horaria, o con una que Intl no entiende. */
const ZONA_POR_DEFECTO = 'America/Bogota';

/**
 * Una zona horaria que `Intl` sepa usar. Un valor corrupto en la base no puede
 * tumbar el Historial de pedidos: se cae a Bogotá, donde están casi todos.
 */
function zonaUtilizable(zona: string | null | undefined): string {
  if (!zona) return ZONA_POR_DEFECTO;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zona });
    return zona;
  } catch {
    return ZONA_POR_DEFECTO;
  }
}

/**
 * El instante UTC en que EMPIEZA el día `YYYY-MM-DD` (+ `sumarDias`) en esa
 * zona, o null si la fecha no es válida.
 *
 * Para los filtros «desde / hasta» del Historial, que llegan de un
 * `<input type="date">`. Ver `list()` para el bug que esto arregla. El desfase
 * se mide en ese día concreto (`minutosLocalesAUtc`), así que vale también en
 * zonas con horario de verano, como Santiago.
 */
function inicioDelDiaEn(fecha: string, zona: string, sumarDias = 0): Date | null {
  const dia = String(fecha ?? '').trim().slice(0, 10);
  if (!fechaValida(dia)) return null;
  const [y, m, d] = dia.split('-').map(Number);
  const objetivo = new Date(Date.UTC(y, m - 1, d + sumarDias))
    .toISOString()
    .slice(0, 10);
  return minutosLocalesAUtc(objetivo, 0, zona);
}

function hasValidDeliveryAddress(addr: unknown): boolean {
  if (addr == null) return false;
  if (typeof addr === 'string') return addr.trim().length > 0;
  if (typeof addr === 'object') {
    const o = addr as Record<string, unknown>;
    for (const key of ['direccion', 'address', 'street']) {
      const v = o[key];
      if (typeof v === 'string' && v.trim().length > 0) return true;
    }
  }
  return false;
}

export type CreateOrderDto = {
  tenantSlug: string;
  customer: { fullName: string; phone: string; email?: string };
  items: {
    productId: string;
    variantId?: string;
    variantIds?: string[];
    extraIds?: string[];
    qty: number;
    note?: string;
  }[];
  fulfillment: Fulfillment;
  tableNumber?: string;
  deliveryAddress?: any;
  customerNote?: string;
  locationId?: string;
  // Menú público de origen ('MESA' | 'DELIVERY'). Lo manda el frontend
  // según la ruta. Se persiste como discriminator redundante para reportes.
  mode?: 'MESA' | 'DELIVERY';
  // Carta de la OFICINA desde cuyo enlace se pide (`?oficina=`). Con ella la
  // oficina es el destino y el cliente no escribe dirección. Ver
  // `pedido-en-oficina.ts`.
  oficinaId?: string;
  // Método de pago declarado por el cliente (informativo). PDF 2026-07-25.
  customerPaymentMethod?: string;
  customerPaymentOther?: string;
  // PEDIDO AGENDADO: instante ISO en que el cliente quiere el domicilio. Solo
  // si el negocio tiene la función encendida. Ver `pedidos-agendados.ts`.
  scheduledFor?: string;
  // Id del intento de compra (uno por apertura del checkout). Con él, el mismo
  // envío repetido devuelve el pedido ya creado en vez de crear otro.
  clientRequestId?: string;
};

/**
 * Resuelve las variantes elegidas y su efecto en el precio unitario.
 *
 * Por defecto se elige UNA (`variantId`), que es como funciona todo el
 * catálogo. Si el producto define `maxVariantsTotal >= 2`, el cliente puede
 * marcar varias y llegan en `variantIds`.
 *
 * El multi-selección solo aplica en modo DELTA: cada variante suma su delta
 * al precio base. En ABSOLUTE cada variante ES el precio final del producto,
 * y sumar dos precios finales no significa nada — por eso ahí se ignora el
 * multi y se respeta la primera, igual que siempre.
 *
 * Devuelve el precio unitario ya ajustado y el sufijo para el nombre.
 */
function resolverVariantes(
  p: {
    name: string;
    basePrice: unknown;
    variantPriceMode: string;
    maxVariantsTotal?: number | null;
    variants: { id: string; name: string; priceDelta: unknown }[];
  },
  unitBase: number,
  item: { variantId?: string | null; variantIds?: string[] | null },
): { unit: number; sufijo: string; ids: string[] } {
  const multiPermitido =
    (p.maxVariantsTotal ?? 1) > 1 && p.variantPriceMode === 'DELTA';

  const pedidos = multiPermitido
    ? (item.variantIds?.length ? item.variantIds : item.variantId ? [item.variantId] : [])
    : (item.variantId ? [item.variantId] : item.variantIds?.slice(0, 1) ?? []);

  if (!pedidos.length) return { unit: unitBase, sufijo: '', ids: [] };

  // Sin duplicados: marcar dos veces la misma variante no la cobra dos veces.
  const unicos = [...new Set(pedidos)];

  if (multiPermitido && unicos.length > (p.maxVariantsTotal ?? 1)) {
    throw new BadRequestException(
      `"${p.name}" admite hasta ${p.maxVariantsTotal} variantes y llegaron ${unicos.length}.`,
    );
  }

  let unit = unitBase;
  const nombres: string[] = [];
  for (const id of unicos) {
    const v = p.variants.find((x) => x.id === id);
    if (!v) throw new BadRequestException('Variante inválida');
    // DELTA vs ABSOLUTE: contrato fijado en variant-price.spec.ts. Con varias
    // en DELTA, cada delta se suma sobre el resultado anterior.
    unit = variantUnitPrice(unit, p.variantPriceMode, Number(v.priceDelta));
    nombres.push(v.name);
  }
  return { unit, sufijo: ` (${nombres.join(', ')})`, ids: unicos };
}

/**
 * Hace cumplir `Product.maxExtrasTotal` en el SERVIDOR.
 *
 * El storefront ya deshabilita los checkboxes al llegar al tope, pero eso es
 * comodidad, no defensa: un POST directo al endpoint de pedidos se la salta
 * entera. El negocio configura el tope para no tener que llamar despues al
 * cliente a explicarle que solo iban 5, asi que el limite tiene que valer
 * tambien cuando el pedido no viene de nuestra pantalla.
 *
 * `maxExtrasTotal` null o <= 0 = sin tope (comportamiento historico).
 */
function assertTopeDeExtras(
  p: { name: string; maxExtrasTotal?: number | null },
  extraIds?: string[] | null,
) {
  const tope = p.maxExtrasTotal ?? null;
  if (tope == null || tope <= 0) return;
  const elegidos = extraIds?.length ?? 0;
  if (elegidos > tope) {
    throw new BadRequestException(
      `"${p.name}" admite hasta ${tope} ${tope === 1 ? 'extra' : 'extras'} y llegaron ${elegidos}.`,
    );
  }
}

@Injectable()
export class OrdersService implements OnModuleInit {
  private logger = new Logger(OrdersService.name);

  constructor(
    private prisma: PrismaService,
    private channels: ChannelsService,
    private promotions: PromotionsService,
    private automations: AutomationsService,
    private gateway: OrdersGateway,
    private brandEmail: BrandEmailService,
    private wallet: WalletService,
    private appConfig: AppConfigService,
    private growBusiness: GrowBusinessService,
    private brand: WhitelabelBrandService,
    private delivery: DeliveryService,
    private customerOrderSms: CustomerOrderSmsService,
    private appPush: AppPushService,
    private ownerAlert: OwnerOrderAlertService,
  ) {}

  /**
   * Cuando el DOMICILIO se entrega (portal de la empresa o enlace del
   * domiciliario), el pedido pasa a entregado por aquí. Se registra al
   * arrancar porque DeliveryService no puede inyectar OrdersService (OrdersModule
   * ya importa DeliveryModule: sería circular).
   */
  onModuleInit() {
    this.delivery.alEntregarElDomicilio((orderId, quien) =>
      this.entregarDesdeElDomicilio(orderId, quien),
    );
  }

  /** Lista de eventos del pedido delivery que pueden disparar SMS al
   *  courier. El tenant elige cuáles activar desde su panel. */
  private readonly DELIVERY_EVENTS = [
    'created',
    'confirmed',
    'ready',
    'delivered',
  ] as const;

  /**
   * Dispara SMS a empresa(s) de domicilio cuando un pedido DELIVERY
   * pasa por un estado suscrito. Fire-and-forget: errores se loguean y
   * persisten como Event para audit. NUNCA bloquea el flujo del pedido.
   *
   * Eventos posibles: 'created' (al crearse el pedido), 'confirmed',
   * 'ready', 'delivered'. El tenant configura cuáles disparan.
   */
  private async maybeNotifyDeliveryAlert(
    tenantId: string,
    orderId: string,
    eventKey: 'created' | 'confirmed' | 'ready' | 'delivered',
  ) {
    try {
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: {
          id: true,
          whiteLabelId: true,
          brandName: true,
          currencySymbol: true,
          whatsappDeliveryPhone: true,
          deliveryAlertsEnabled: true,
          deliveryAlertsPhones: true,
          deliveryAlertsEvents: true,
          deliveryAlertsAccountId: true,
          growBusinessLocationId: true,
          growBusinessApiKey: true,
          growBusinessSwitchNumber: true,
          whiteLabel: { select: BRAND_GROW_SELECT },
        },
      });
      if (!tenant || !tenant.deliveryAlertsEnabled) return;

      // Eventos suscritos: si nada está configurado, default a ['created'].
      const events = Array.isArray(tenant.deliveryAlertsEvents)
        ? (tenant.deliveryAlertsEvents as string[])
        : ['created'];
      if (!events.includes(eventKey)) return;

      // Solo aplica a pedidos DELIVERY.
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        include: { customer: { select: { fullName: true, phone: true } } },
      });
      if (!order || order.fulfillment !== 'DELIVERY') return;
      // Un pedido a una OFICINA es DELIVERY porque sale del menú de domicilio,
      // pero se entrega andando dentro del coworking: ninguna empresa de
      // domicilios lo va a recoger. `delivery.service` ya no crea su
      // seguimiento ni avisa «listo para recoger»; este SMS se quedó fuera y
      // seguía mandando «NUEVO PEDIDO DELIVERY — Dirección: Sala de Juntas», que
      // además paga el negocio.
      if (oficinaDelPedido(order.deliveryAddress)) return;

      // Resolver teléfonos destino. Si nadie configuró el array nuevo,
      // fallback al whatsappDeliveryPhone histórico.
      const phones: string[] = Array.isArray(tenant.deliveryAlertsPhones)
        ? (tenant.deliveryAlertsPhones as string[]).filter(
            (p) => typeof p === 'string' && p.trim().length >= 6,
          )
        : [];
      if (phones.length === 0 && tenant.whatsappDeliveryPhone) {
        phones.push(tenant.whatsappDeliveryPhone);
      }
      if (phones.length === 0) return;

      // Resolver creds: subcuenta global > tenant.
      let creds: {
        locationId: string;
        apiKey: string;
        switchNumber: number | null;
      } | null = null;
      if (tenant.deliveryAlertsAccountId) {
        const acc = await this.prisma.growBusinessAccount.findFirst({
          where: { id: tenant.deliveryAlertsAccountId, deletedAt: null },
          select: { locationId: true, apiKey: true, switchNumber: true },
        });
        if (acc) {
          creds = {
            locationId: acc.locationId,
            apiKey: acc.apiKey,
            switchNumber: acc.switchNumber,
          };
        }
      }
      if (!creds && tenant.growBusinessLocationId && tenant.growBusinessApiKey) {
        creds = {
          locationId: tenant.growBusinessLocationId,
          apiKey: tenant.growBusinessApiKey,
          switchNumber: tenant.growBusinessSwitchNumber,
        };
      }
      // Capa MARCA: subcuenta GHL de la marca blanca (nunca la de Clubify).
      if (!creds) creds = brandGrowCreds(tenant.whiteLabel);
      if (!creds) {
        this.logger.warn(
          `[delivery-alert] tenant=${tenantId} enabled pero sin creds (ni subcuenta ni propias ni de la marca)`,
        );
        return;
      }

      // Fix 2026-06-08: el frontend público manda la key `direccion`,
      // no `address`. Soportar ambas + componer con depto/municipio si
      // el objeto los trae.
      const addr = extractDeliveryAddressText(order.deliveryAddress);

      const eventLabel: Record<typeof eventKey, string> = {
        created: '🛵 NUEVO PEDIDO DELIVERY',
        confirmed: '✅ Pedido CONFIRMADO',
        ready: '📦 Pedido LISTO PARA RECOGER',
        delivered: '✔️ Pedido ENTREGADO',
      };

      // Plantilla `op_delivery_alert` (personalizable por marca en Master Admin →
      // Automatizaciones). Los fragmentos condicionales van pre-calculados como
      // tokens `{...Line}` → sin override el texto queda idéntico al histórico.
      const body = await resolveBrandTemplate(this.prisma, {
        id: 'op_delivery_alert',
        whiteLabelId: tenant.whiteLabelId,
        vars: {
          eventLabel: eventLabel[eventKey],
          brandName: tenant.brandName ?? '',
          code: order.code,
          total: `${tenant.currencySymbol?.trim() || '$'}${Number(order.total).toLocaleString('es-CO')}`,
          customerName: order.customer?.fullName ?? 'Anónimo',
          telLine: order.customer?.phone ? `Tel: ${order.customer.phone}\n` : '',
          addrLine: addr ? `Dirección: ${addr}\n` : '',
          // PDF 1256 F3: método de pago + si el domiciliario debe cobrar.
          payLine: courierPayLine(
            order.customerPaymentMethod,
            order.customerPaymentOther,
            order.paymentStatus,
          ),
          noteLine:
            (order.customerNote ? `\nNota: ${order.customerNote}` : '') +
            // Si el cliente pidió factura, el negocio tiene que verlo en el
            // mismo mensaje: es lo que necesita ANTES de preparar el pedido.
            (order.customerBusinessName
              ? `\nFacturar a: ${order.customerBusinessName}`
              : '') +
            (order.customerTaxInfo
              ? `\nDatos fiscales: ${order.customerTaxInfo}`
              : ''),
        },
      });

      // Idempotencia: si ya mandamos ESTE eventKey para este order, skip.
      // El filtro en payload debe ser por (orderId AND eventKey) — sino el
      // findFirst trae cualquier event 'sent' del order y un chequeo
      // posterior `existing.eventKey === eventKey` puede fallar cuando
      // existing es de OTRO eventKey, permitiendo duplicados.
      const existing = await this.prisma.event.findFirst({
        where: {
          tenantId,
          type: 'delivery.sms_alert_sent',
          AND: [
            { payload: { path: ['orderId'], equals: orderId } },
            { payload: { path: ['eventKey'], equals: eventKey } },
          ],
        },
        select: { id: true },
      });
      if (existing) return;

      // Mandar a cada destino, registrar como un único evento con
      // resumen de éxitos/fallos para no inflar la tabla.
      const results = await Promise.all(
        phones.map(async (phone) => {
          const r = await this.growBusiness
            .sendSmsWithCreds(creds!, phone, body, {
              tenantId,
              whiteLabelId: tenant.whiteLabelId,
              templateId: 'op_delivery_alert',
              feature: 'orders',
            })
            .catch((e) => ({ ok: false as const, message: e?.message }));
          return { phone, ok: r.ok, message: !r.ok ? (r as any).message : null };
        }),
      );
      const okCount = results.filter((r) => r.ok).length;

      await this.prisma.event.create({
        data: {
          tenantId,
          type:
            okCount > 0
              ? 'delivery.sms_alert_sent'
              : 'delivery.sms_alert_failed',
          payload: {
            orderId,
            eventKey,
            results,
            okCount,
            total: results.length,
          },
        },
      });
    } catch (e: any) {
      this.logger.warn(
        `[delivery-alert] order=${orderId} ev=${eventKey} err=${e?.message}`,
      );
    }
  }

  private async broadcast(orderId: string) {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: { select: { fullName: true, phone: true, email: true } },
      },
    });
    if (o) this.gateway.broadcastOrderUpsert(o.tenantId, o);
  }

  // ============= público (cliente final) =============

  async createPublic(dto: CreateOrderDto) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: dto.tenantSlug },
      include: {
        // theme.paymentMethods = métodos de pago que el negocio acepta.
        // Se valida acá porque el selector filtrado del checkout NO es una
        // validación: un POST directo podría declarar «TARJETA» a un negocio
        // sin datáfono.
        storefront: { select: { theme: true } },
        // La marca, para que el «Ver pedido» del WhatsApp al negocio lleve el
        // dominio de SU marca y no el de Clubify. Sin cargarla, el enlace se
        // omite (ver `enlaceDelPedido` en channels.service).
        whiteLabel: { select: { slug: true, domain: true, appDomain: true } },
      },
    });
    if (!tenant || tenant.status === 'SUSPENDED')
      throw new NotFoundException('Negocio no disponible');

    // EL MISMO INTENTO NO CREA DOS PEDIDOS.
    //
    // El checkout manda un id por intento de compra, estable entre reintentos.
    // Si ya hay un pedido con ese id en ESTE negocio, se devuelve ese: el
    // cliente que tocó dos veces «Enviar» —o que reenvió porque la red se cortó
    // justo después de guardar— no le deja al negocio dos pedidos iguales.
    //
    // Va ANTES de cualquier validación a propósito: si el primer envío entró y
    // el reintento llega cuando el negocio ya cerró, la respuesta correcta es
    // «ya está», no «estamos cerrados». Sin id, todo es como antes.
    const idDeIntento =
      dto.clientRequestId && ES_ID_DE_INTENTO.test(dto.clientRequestId)
        ? dto.clientRequestId
        : null;
    if (idDeIntento) {
      const ya = await this.pedidoDelIntento(tenant.id, idDeIntento);
      if (ya) return ya;
    }

    if (!dto.items?.length) throw new BadRequestException('Carrito vacío');

    // PEDIDO AGENDADO (domicilio programado o para recoger; mesa no). Se valida AQUÍ con el reloj del
    // servidor aunque el selector del cliente solo ofrezca horas válidas: un
    // POST directo, o una página abierta desde hace horas, puede mandar
    // cualquier cosa. Ver `pedidos-agendados.ts`.
    let agendadoPara: Date | null = null;
    if (dto.scheduledFor != null && String(dto.scheduledFor).trim() !== '') {
      const ajustes = leerAjustesAgendado(tenant.storefront?.theme);
      if (!ajustes.activo) {
        // El negocio la apagó mientras el cliente tenía el menú abierto (se
        // cachea minutos). Decirlo claro: reintentar no lo va a arreglar.
        throw new BadRequestException(
          'Este negocio ya no recibe pedidos agendados. Puedes hacer tu pedido para ahora.',
        );
      }
      // Domicilio programado o para recoger (Javier, 2026-10-09: «si es
      // agendar, preguntar si es para recoger o para domicilio programado»).
      // En mesa el cliente ya está sentado: no tiene sentido agendar.
      if (dto.fulfillment !== 'DELIVERY' && dto.fulfillment !== 'PICKUP') {
        throw new BadRequestException(
          'Solo se pueden agendar pedidos a domicilio o para recoger.',
        );
      }
      const r = validarAgendado({
        instante: dto.scheduledFor,
        horario: leerHorario(tenant.deliveryHours),
        zona: tenant.timezone,
        anticipacionHoras: ajustes.anticipacionHoras,
        diasMaximos: ajustes.diasMaximos,
        ahora: new Date(),
      });
      if (!r.ok) throw new BadRequestException(r.error);
      agendadoPara = r.instante;
    }

    // HORARIO DE DOMICILIOS.
    //
    // El caso (Javier, 2026-09-25): una hamburguesería trabaja de 6 p. m. a
    // 1 a. m.; un cliente entra desde Instagram al mediodía, llega al menú por
    // el InfoLink, arma el carrito y lo manda. No hay nadie al otro lado y el
    // pedido se queda sin responder.
    //
    // Se comprueba AQUÍ y no solo en la pantalla: el menú público se cachea
    // unos minutos, así que alguien puede tener abierta una página de cuando
    // estaba abierto, y un POST directo se salta cualquier botón escondido.
    //
    // Solo a DOMICILIO: en mesa el cliente ya está sentado dentro. Sin horario
    // configurado no se toca nada — que es el caso de todos hoy.
    //
    // Un pedido AGENDADO no pasa por aquí: no se entrega ahora, y su hora ya
    // se comprobó contra el horario arriba. Es justo lo que permite que, con
    // el negocio cerrado, el cliente pueda dejar su pedido para mañana.
    if (dto.fulfillment === 'DELIVERY' && !agendadoPara) {
      const ahora = new Date();
      const franjas = leerHorario(tenant.deliveryHours);
      if (!estaAbierto(franjas, ahora, tenant.timezone)) {
        const vuelve = proximaApertura(franjas, ahora, tenant.timezone);
        throw new BadRequestException(
          `${tenant.brandName} no está recibiendo pedidos a domicilio en este momento` +
            (vuelve ? `. Vuelve ${vuelve}.` : '.'),
        );
      }
    }

    // Teléfono OBLIGATORIO salvo en mesa.
    //
    // Se crearon pedidos reales sin número: el negocio los ve en el panel y no
    // puede confirmarlos —no puede llamar ni escribir—, el mensaje de WhatsApp
    // le llega con el nombre y el separador colgando, y el propio cliente se
    // queda sin «Mis pedidos», que busca por teléfono.
    //
    // En MESA no se exige: el negocio tiene el número de mesa y pedirle el
    // celular a quien está sentado enfrente sobra.
    if (dto.fulfillment !== 'DINE_IN') {
      const digitos = (dto.customer?.phone ?? '').replace(/\D/g, '');
      if (digitos.length < 7) {
        throw new BadRequestException(
          'Escribe tu número de WhatsApp para que el negocio pueda confirmarte el pedido.',
        );
      }
    }

    // Método de pago declarado (opcional). Si viene, debe ser uno conocido y
    // estar dentro de los que el negocio acepta. Sin configuración guardada
    // (accepted = null) se aceptan todos — igual que siempre; nadie queda
    // bloqueado por no haber configurado nada.
    if (dto.customerPaymentMethod) {
      if (!isCustomerPaymentMethod(dto.customerPaymentMethod)) {
        throw new BadRequestException('Método de pago no válido');
      }
      const accepted = normalizeAcceptedPaymentMethods(
        (tenant.storefront?.theme as Record<string, unknown> | null)
          ?.paymentMethods,
      );
      if (accepted && !accepted.includes(dto.customerPaymentMethod)) {
        // Puede pasar con una página cacheada de hace unos minutos (el
        // storefront público cachea ~3 min): el mensaje invita a recargar.
        throw new BadRequestException(
          `El negocio no acepta pago con ${customerPaymentLabel(dto.customerPaymentMethod, dto.customerPaymentOther)}. Recarga la página y elige otro método.`,
        );
      }
    }

    // Fix audit 2026-06-07: derivar SIEMPRE el mode del fulfillment
    // (no aceptar dto.mode si contradice fulfillment). Antes un cliente
    // podía mandar `mode='MESA' + fulfillment='DELIVERY'` para bypass
    // availableForDelivery:false y luego entregar a domicilio. Ahora si
    // fulfillment es DELIVERY → mode forzado a DELIVERY; DINE_IN → MESA.
    const derivedMode =
      dto.fulfillment === 'DELIVERY'
        ? 'DELIVERY'
        : dto.fulfillment === 'DINE_IN'
          ? 'MESA'
          : null;
    // Para PICKUP/otros sin fulfillment explícito, cae a dto.mode (o null).
    const effectiveMode = derivedMode ?? dto.mode ?? null;
    // PEDIDO A UNA OFICINA (`/d/<slug>?oficina=<id de la carta>`). El destino
    // lo pone el servidor con el nombre de la carta: la oficina ES la
    // dirección, y no se usa la que mande el cliente —cualquiera podría
    // escribir otra oficina, o una calle—. Solo a domicilio: sin `oficinaId`,
    // o para recoger o en mesa, todo sigue exactamente como antes.
    const oficina =
      derivedMode === 'DELIVERY' && dto.oficinaId
        ? await this.oficinaDeLaCarta(tenant.id, dto.oficinaId)
        : null;
    if (derivedMode === 'DELIVERY' && dto.oficinaId && !oficina) {
      // Carta borrada, apagada o de otro negocio. Mejor decirlo que dejar
      // entrar un pedido sin destino: nadie sabría a dónde llevarlo.
      throw new BadRequestException(
        'Esta oficina ya no recibe pedidos por este enlace. Pídele al negocio el enlace actualizado.',
      );
    }
    const direccionPedida = oficina
      ? direccionDeOficina(oficina, dto.customer)
      : dto.deliveryAddress;
    // Si fulfillment es DELIVERY pero NO viene deliveryAddress, rechazar.
    // Fix 2026-06-08: aceptar string ("Cra. 1 con 23") O objeto
    // ({departamento, municipio, direccion, ...}). Antes solo string —
    // si el frontend mandaba objeto, .trim?.() era undefined → tiraba
    // "Falta dirección" aunque el cliente había completado el form.
    if (
      derivedMode === 'DELIVERY' &&
      !hasValidDeliveryAddress(direccionPedida)
    ) {
      throw new BadRequestException(
        'Falta dirección de entrega para fulfillment DELIVERY',
      );
    }
    // Si fulfillment es DINE_IN, normalizar — no persistir address.
    // Si fulfillment es DELIVERY, no persistir tableNumber (queda mesa
    // fantasma en el pedido). Ver mutaciones de tableNumber/address más
    // abajo donde se persisten.
    const cleanTableNumber =
      derivedMode === 'DELIVERY' ? null : dto.tableNumber ?? null;
    // La oficina la pone el SERVIDOR (`direccionDeOficina`, arriba, cuando el
    // enlace trae una) o no la pone nadie. Antes se guardaba `deliveryAddress`
    // tal cual venía del cliente: metiéndole a mano un `oficina: {nombre}` se
    // colaba un pedido «de oficina» —sin seguimiento y sin aviso a la empresa
    // de domicilios— con el texto que quisiera en el SMS del negocio.
    const sinOficinaInventada = (v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? (({ oficina: _fuera, ...resto }) => resto)(
            v as Record<string, unknown>,
          )
        : v;
    const cleanDeliveryAddress =
      derivedMode === 'MESA'
        ? null
        : (oficina ? direccionPedida : sinOficinaInventada(direccionPedida)) ??
          null;
    // PDF1145: el filtro de disponibilidad debe coincidir con el MENÚ que el
    // cliente NAVEGÓ (la RUTA = dto.mode), no con el fulfillment. En la ruta
    // delivery (/d) el cliente pudo elegir Pick Up o Mesa sobre un menú ya
    // filtrado por availableForDelivery; si filtráramos por el fulfillment
    // (DINE_IN → availableForMesa) un producto solo-delivery daría "no
    // disponible" (400). Invariante de seguridad INTACTO: DELIVERY SIEMPRE
    // exige availableForDelivery (bloquea el bypass mode=MESA+fulfillment=DELIVERY).
    const filterMode =
      dto.fulfillment === 'DELIVERY' ? 'DELIVERY' : dto.mode ?? effectiveMode;
    const modeFilter =
      filterMode === 'MESA'
        ? { availableForMesa: true }
        : filterMode === 'DELIVERY'
          ? { availableForDelivery: true }
          : {};

    // Resolver productos y precios actuales (anti-tampering). Los items de
    // PROMOCIÓN llegan con productId 'promo:<id>' → se resuelven aparte contra
    // la tabla Promotion (antes el backend los buscaba como producto y tiraba
    // "Producto promo:… no disponible" → el pedido fallaba). PDF 1254.
    const productIds = dto.items
      .map((i) => i.productId)
      .filter((id) => !id.startsWith('promo:'));
    const promoIds = dto.items
      .filter((i) => i.productId.startsWith('promo:'))
      .map((i) => i.productId.slice('promo:'.length));
    const products = await this.prisma.product.findMany({
      where: {
        tenantId: tenant.id,
        id: { in: productIds },
        isAvailable: true,
        ...modeFilter,
      },
      include: { variants: true, extras: true },
    });
    const map = new Map(products.map((p) => [p.id, p]));
    // El precio de la sede desde la que se pide.
    // Un pedido a una OFICINA no es de ninguna sede: la sede que mande el
    // checkout (con una sola sede la manda sola) no puede cambiarle el precio
    // ni desviarlo al WhatsApp de esa sede (Fable, 15-09-2026).
    const sede = await this.filasDeSede(tenant.id, oficina ? undefined : dto.locationId);
    const sedeIdx = indexarFilas(sede.filas);
    const promos = promoIds.length
      ? await this.prisma.promotion.findMany({
          where: { tenantId: tenant.id, id: { in: promoIds }, isActive: true },
        })
      : [];
    const promoMap = new Map(promos.map((p) => [p.id, p]));

    const items: OrderItem[] = [];
    let subtotal = 0;
    for (const i of dto.items) {
      // --- Item de PROMOCIÓN ---
      if (i.productId.startsWith('promo:')) {
        const promo = promoMap.get(i.productId.slice('promo:'.length));
        if (!promo)
          throw new BadRequestException('Promoción no disponible');
        const orig =
          promo.originalPrice != null ? Number(promo.originalPrice) : null;
        const val = promo.value != null ? Number(promo.value) : 0;
        // Mismo cálculo que el storefront (anti-tampering: no confiamos en el
        // unitPrice que manda el cliente).
        let finalPrice: number | null = null;
        if (promo.type === 'DISCOUNT_AMOUNT' && val > 0) finalPrice = val;
        else if (promo.type === 'DISCOUNT_PCT' && val > 0 && orig != null)
          // Redondeo a 2 decimales (no a entero): un 15% sobre $45,50 debe
          // dar $38,68, no $39. Mismo cálculo exacto que el storefront.
          finalPrice = Math.round(orig * (1 - val / 100) * 100) / 100;
        const unit = finalPrice ?? orig ?? 0;
        const qty = Math.max(1, Math.min(50, i.qty));
        const lineTotal = unit * qty;
        subtotal += lineTotal;
        items.push({
          productId: i.productId,
          variantId: null,
          extras: [],
          qty,
          name: `🎁 ${promo.name}`,
          unitPrice: unit,
          lineTotal,
          note: i.note,
          promo: {
            name: promo.name,
            originalPrice: orig,
            promoPrice: unit,
            description: promo.description?.trim() || null,
          },
        });
        continue;
      }
      const p = map.get(i.productId);
      if (!p) throw new BadRequestException(`Producto ${i.productId} no disponible`);
      // Lo que esta sede no vende no se puede pedir aquí, aunque el producto
      // exista y esté disponible en el negocio.
      const enSede = resolverEnSede(p as any, sede.locationId, sedeIdx);
      if (!seVendeEn(p as any, sede.locationId, sedeIdx) || !enSede.isAvailable) {
        throw new BadRequestException(
          `Producto ${p.name} no disponible en esta sede`,
        );
      }
      let unit = enSede.price;
      let variantName = '';
      const vr = resolverVariantes(p as any, unit, i as any);
      unit = vr.unit;
      variantName = vr.sufijo;
      assertTopeDeExtras(p, i.extraIds);
      const extras = (i.extraIds ?? []).map((eid) => {
        const e = p.extras.find((x) => x.id === eid);
        if (!e) throw new BadRequestException('Extra inválido');
        unit += Number(e.price);
        return { id: e.id, name: e.name, price: Number(e.price) };
      });
      const qty = Math.max(1, Math.min(50, i.qty));
      const lineTotal = unit * qty;
      subtotal += lineTotal;
      items.push({
        productId: p.id,
        variantId: vr.ids[0] ?? i.variantId ?? null,
        // Las variantes elegidas, ya deduplicadas y validadas. Solo se guarda
        // cuando hay mas de una: asi los pedidos de siempre no cambian de forma.
        ...(vr.ids.length > 1 ? { variantIds: vr.ids } : {}),
        extras,
        qty,
        name: p.name + variantName,
        unitPrice: unit,
        lineTotal,
        note: i.note,
      });
    }

    // Aplicar promos automáticas
    const { discount, applied } = await this.promotions.computeForCart(
      tenant.id,
      subtotal,
      items,
    );
    const total = Math.max(0, subtotal - discount);

    // Customer match-or-create por phone
    const phone = dto.customer.phone.trim();
    let customer = await this.prisma.customer.findUnique({
      where: { tenantId_phone: { tenantId: tenant.id, phone } },
    }).catch(() => null);
    if (!customer) {
      // Si el email ya está usado por otro customer del mismo tenant, lo
      // omitimos para no violar la unique key tenantId_email. Bug observado
      // en MVP: dos clientes que comparten el mismo email familiar pero
      // tienen phones distintos hacían explotar el insert con P2002.
      let safeEmail = dto.customer.email;
      if (safeEmail) {
        const dupe = await this.prisma.customer
          .findUnique({
            where: {
              tenantId_email: { tenantId: tenant.id, email: safeEmail },
            },
          })
          .catch(() => null);
        if (dupe) safeEmail = undefined;
      }
      customer = await this.prisma.customer
        .create({
          data: {
            tenantId: tenant.id,
            fullName: dto.customer.fullName,
            phone,
            email: safeEmail,
          },
        })
        .catch(async (e: any) => {
          // Race condition: otro POST creó el customer con este phone entre
          // findUnique y create. Re-leer y reutilizar.
          if (e?.code === 'P2002') {
            const found = await this.prisma.customer.findUnique({
              where: { tenantId_phone: { tenantId: tenant.id, phone } },
            });
            if (found) return found;
          }
          throw e;
        });
    } else if (customer.fullName !== dto.customer.fullName) {
      customer = await this.prisma.customer.update({
        where: { id: customer.id },
        data: { fullName: dto.customer.fullName },
      });
    }

    // Generar código único.
    // HOTFIX 2026-06-05 (bug O): `findUnique` + `create` no es atómico.
    // Dos pedidos simultáneos pueden ambos pasar el findUnique con el
    // mismo code (32^4 = ~1M combos) → el 2do create tira P2002 → 500
    // al cliente. Ahora reintentamos hasta 3 veces si el create choca.
    let code = codeGen();
    while (await this.prisma.order.findUnique({ where: { code } })) {
      code = codeGen();
    }

    let order;
    let attempts = 0;
    while (true) {
      try {
        order = await this.prisma.order.create({
          data: {
            tenantId: tenant.id,
            customerId: customer.id,
            code,
            items: items as any,
            subtotal,
            discount,
            total,
            appliedPromos: applied as any,
            fulfillment: dto.fulfillment,
            tableNumber: cleanTableNumber,
            deliveryAddress: cleanDeliveryAddress,
            customerNote: dto.customerNote,
            // La sede que se GUARDA es la validada contra ESTE negocio, no la
            // que mandó el cliente: los ids de sede son públicos, y el aviso
            // al dueño imprime este nombre por relación, así que un id ajeno
            // acabaría nombrando la sede de otro negocio en su SMS.
            locationId: oficina ? null : sede.locationId,
            // Método de pago declarado por el cliente (informativo). Si eligió
            // OTRO guardamos también el texto libre.
            customerPaymentMethod: dto.customerPaymentMethod || null,
            customerPaymentOther:
              dto.customerPaymentMethod === 'OTRO'
                ? dto.customerPaymentOther?.trim() || null
                : null,
            // El canal ya se resolvió arriba (effectiveMode) — lo persistimos
            // como discriminator. PICKUP queda como null porque puede venir
            // de cualquiera de los dos menús sin ambigüedad.
            mode: effectiveMode,
            scheduledFor: agendadoPara,
            clientRequestId: idDeIntento,
            events: {
              create: { type: 'CREATED', metadata: { source: 'public' } },
            },
          },
        });
        break;
      } catch (e: any) {
        attempts += 1;
        // LA CARRERA DEL DOBLE ENVÍO. Dos envíos del mismo intento llegan a la
        // vez, los dos miran arriba, no ven nada y los dos crean. El índice
        // único parcial (tenantId, clientRequestId) hace que el segundo choque
        // aquí con P2002: se devuelve el pedido del primero, sin repetir stock,
        // avisos ni mensajes. Si el choque fue por el código, no habrá pedido
        // con este id y se sigue como siempre (otro código).
        if (e?.code === 'P2002' && idDeIntento) {
          const ya = await this.pedidoDelIntento(tenant.id, idDeIntento);
          if (ya) return ya;
        }
        if (e?.code === 'P2002' && attempts < 3) {
          code = codeGen();
          continue;
        }
        throw e;
      }
    }

    // Decrementar stock + auto-deshabilitar productos agotados (best-effort)
    await this.decrementStock(items as any[]).catch(() => null);

    // Sede asignada (ruteo por estado): el pedido va al número de esa sede.
    // best-effort — si falla, el link cae al número del negocio.
    const location = order.locationId
      ? await this.prisma.location
          .findFirst({
            where: { id: order.locationId, tenantId: tenant.id },
          })
          .catch(() => null)
      : null;

    // Generar wa.me link al dueño / sede
    const link = this.channels.generateWaMeOwner(tenant, order, customer, location);
    await this.prisma.order.update({
      where: { id: order.id },
      data: { whatsappLink: link },
    });

    // Emit event para automations
    this.automations
      .emit('ORDER_CREATED', {
        tenantId: tenant.id,
        orderId: order.id,
        customerId: customer.id,
        total,
      })
      .catch((e) =>
        this.logger.warn(
          `automations ORDER_CREATED order=${order.id} falló: ${e?.message ?? e}`,
        ),
      );

    await this.prisma.event.create({
      data: {
        tenantId: tenant.id,
        customerId: customer.id,
        type: 'order.created',
        payload: { orderId: order.id, total, channel: 'WHATSAPP_LINK' },
      },
    });

    // SMS opcional a empresas de domicilio (solo si fulfillment=DELIVERY
    // y el tenant suscribió el evento 'created').
    this.maybeNotifyDeliveryAlert(tenant.id, order.id, 'created').catch(
      () => null,
    );
    // PDF 1256 F3: SMS al CLIENTE "recibimos tu pedido" (opt-in por negocio).
    this.customerOrderSms
      .notify(tenant.id, order.id, 'created')
      .catch(() => null);
    // PDF245 P2: si es domicilio, crea el seguimiento (para que aparezca en el
    // panel de la empresa) y avisa "Hay un nuevo pedido - #X. Revisa el panel".
    this.delivery.onDeliveryOrderCreated(order.id).catch(() => null);
    // Notificación a la APP del negocio. Es el aviso que de verdad se ve en el
    // mostrador: el SMS de arriba va al CLIENTE, no al local. Incluye a los
    // empleados "Solo pedidos", que son justo quienes atienden esto.
    // Un pedido agendado lo dice desde el título: quien lo ve en el mostrador
    // no tiene que prepararlo ya.
    const agendadoTexto = agendadoPara
      ? describirAgendado(agendadoPara, tenant.timezone).corto
      : null;
    this.appPush
      .enviarATenant(
        tenant.id,
        {
          titulo: agendadoTexto ? 'Nuevo pedido agendado' : 'Nuevo pedido',
          cuerpo:
            `Pedido #${order.code} · $${Number(order.total).toLocaleString('es-CO')}` +
            (agendadoTexto ? ` · para el ${agendadoTexto}` : ''),
          ruta: '/app/orders',
          datos: { orderId: order.id },
        },
        { soloPedidos: true },
      )
      .catch(() => null);

    // Aviso al TELEFONO del negocio, desde el servidor. Es lo unico que no
    // depende de que el navegador del cliente consiga abrir WhatsApp. Apagado
    // por defecto y por negocio — cada aviso gasta saldo de Grow Business.
    this.ownerAlert.avisar(order.id).catch(() => null);

    this.broadcast(order.id).catch((e) =>
      this.logger.warn(
        `broadcast createPublic order=${order.id} falló: ${e?.message ?? e}`,
      ),
    );

    // Email transaccional al cliente (best-effort)
    if (customer.email) {
      const trackingUrl = `${process.env.APP_URL ?? 'http://localhost:4848'}/o/${order.code}`;
      // Marca del negocio para el pie del email ("Hecho con {marca}", nunca
      // "Clubify" en marcas blancas).
      const emailBrand = tenant.whiteLabelId
        ? await this.prisma.whiteLabel.findUnique({
            where: { id: tenant.whiteLabelId },
            select: { name: true },
          })
        : null;
      const tpl = orderCreatedTemplate({
        tenant: {
          brandName: tenant.brandName,
          logoUrl: tenant.logoUrl,
          primaryColor: tenant.primaryColor,
          whatsappPhone: tenant.whatsappPhone,
          slug: tenant.slug,
        },
        brand: emailBrand?.name ? { name: emailBrand.name } : null,
        customerName: customer.fullName,
        code: order.code,
        total,
        items: items.map((i) => ({
          name: i.name,
          qty: i.qty,
          lineTotal: i.lineTotal,
        })),
        trackingUrl,
      });
      // Por Grow Business, como el de «pedido listo»: `EmailService` no manda
      // nada en producción (ver `sendStatusEmail`).
      this.brandEmail
        .sendRaw({
          whiteLabelId: tenant.whiteLabelId,
          tenantId: tenant.id,
          to: customer.email,
          subject: tpl.subject,
          html: tpl.html,
          text: tpl.text,
        })
        .catch(() => null);
    }

    return {
      ...order,
      whatsappLink: link,
    };
  }

  /**
   * El pedido que ya creó este intento de compra, con la forma que devuelve
   * `createPublic`. Acotado por negocio: el id lo genera el navegador y no
   * puede servir para leer el pedido de otro negocio.
   */
  private async pedidoDelIntento(tenantId: string, clientRequestId: string) {
    const o = await this.prisma.order.findFirst({
      where: { tenantId, clientRequestId },
    });
    return o ? { ...o, whatsappLink: o.whatsappLink ?? '' } : null;
  }

  /**
   * Crear pedido manualmente desde el panel del tenant. Pensado para POS:
   * walk-ins, pedidos por teléfono o registros de ventas pasadas. A diferencia
   * de `createPublic` el cliente DEBE existir (`customerId`) y el tenant
   * elige el status inicial (CONFIRMED es típico — ya está en cocina).
   *
   * Si status es CONFIRMED/READY/DELIVERED dispara la automation
   * `ORDER_CONFIRMED`; el sello automático (`autoStampOnDelivered`) solo si
   * nace ya DELIVERED — igual que en pedidos públicos, la fidelización se
   * gana al entregar, no antes.
   */
  async createInternal(
    user: AuthUser,
    override: string | undefined,
    dto: {
      customerId?: string;
      customerName?: string;
      items: Array<{
        productId: string;
        variantId?: string | null;
        extraIds?: string[];
        qty: number;
        note?: string;
      }>;
      fulfillment?: Fulfillment;
      tableNumber?: string;
      customerNote?: string;
      customerBusinessName?: string;
      customerTaxInfo?: string;
      locationId?: string;
      status?: OrderStatus;
      paymentStatus?: PaymentStatus;
      paymentMethod?: PaymentMethod;
      /** Monto del delivery sumado al total. null/undefined = no aplica. */
      deliveryAmount?: number | null;
    },
  ) {
    const tid = this.tid(user, override);
    await this.assertTenantActive(tid);
    if (!dto.items?.length) throw new BadRequestException('Carrito vacío');

    // VENTA DE MOSTRADOR: sin ficha de cliente.
    //
    // El cliente era obligatorio, así que para cobrarle a alguien que entra,
    // pide y se va había que registrarlo antes en la base. Un negocio que usa
    // los pedidos como CAJA —para que la cocina los procese— no quiere fichar
    // a cada persona (Humberto, Lab de Sellea, 2026-09-23).
    //
    // Si SÍ viene un cliente se comprueba igual que siempre, incluido que sea
    // de ESTE negocio: que el campo sea opcional no puede abrir la puerta a
    // colgarle un pedido al cliente de otro.
    const customer = dto.customerId
      ? await this.prisma.customer.findUnique({ where: { id: dto.customerId } })
      : null;
    if (dto.customerId && (!customer || customer.tenantId !== tid)) {
      throw new NotFoundException('Cliente no existe en este negocio');
    }

    // Resolver productos y construir items con precios actuales
    const productIds = dto.items.map((i) => i.productId);
    const products = await this.prisma.product.findMany({
      where: { tenantId: tid, id: { in: productIds } },
      include: { variants: true, extras: true },
    });
    const map = new Map(products.map((p) => [p.id, p]));
    // El de mostrador se cobra al precio de SU sede, igual que el del QR.
    const sedeInt = await this.filasDeSede(tid, dto.locationId);
    const sedeIntIdx = indexarFilas(sedeInt.filas);

    const items: OrderItem[] = [];
    let subtotal = 0;
    for (const i of dto.items) {
      const p = map.get(i.productId);
      if (!p) throw new BadRequestException(`Producto ${i.productId} no existe`);
      let unit = resolverEnSede(p as any, sedeInt.locationId, sedeIntIdx).price;
      let variantName = '';
      const vr = resolverVariantes(p as any, unit, i as any);
      unit = vr.unit;
      variantName = vr.sufijo;
      assertTopeDeExtras(p, i.extraIds);
      const extras = (i.extraIds ?? []).map((eid) => {
        const e = p.extras.find((x) => x.id === eid);
        if (!e) throw new BadRequestException('Extra inválido');
        unit += Number(e.price);
        return { id: e.id, name: e.name, price: Number(e.price) };
      });
      const qty = Math.max(1, Math.min(50, i.qty));
      const lineTotal = unit * qty;
      subtotal += lineTotal;
      items.push({
        productId: p.id,
        variantId: vr.ids[0] ?? i.variantId ?? null,
        // Las variantes elegidas, ya deduplicadas y validadas. Solo se guarda
        // cuando hay mas de una: asi los pedidos de siempre no cambian de forma.
        ...(vr.ids.length > 1 ? { variantIds: vr.ids } : {}),
        extras,
        qty,
        name: p.name + variantName,
        unitPrice: unit,
        lineTotal,
        note: i.note,
      });
    }

    const { discount, applied } = await this.promotions.computeForCart(
      tid,
      subtotal,
      items,
    );
    // Sumar monto de delivery al total si vino. Validamos: si es número
    // y > 0 lo persistimos; null/undefined o <= 0 → no aplica.
    const deliveryAmount =
      typeof dto.deliveryAmount === 'number' && dto.deliveryAmount > 0
        ? Math.round(dto.deliveryAmount * 100) / 100
        : null;
    const total = Math.max(0, subtotal - discount + (deliveryAmount ?? 0));

    let code = codeGen();
    while (await this.prisma.order.findUnique({ where: { code } })) {
      code = codeGen();
    }

    const status = dto.status ?? 'PENDING';
    const paymentStatus = dto.paymentStatus ?? 'NOT_REQUIRED';
    const now = new Date();

    const order = await this.prisma.order.create({
      data: {
        tenantId: tid,
        customerId: customer?.id ?? null,
        // El nombre suelto SOLO cuando no hay ficha: con cliente, el nombre
        // es el suyo y duplicarlo aquí crearía dos versiones que se
        // contradicen en cuanto alguien edite la ficha.
        customerName: customer ? null : dto.customerName?.trim() || null,
        code,
        items: items as any,
        subtotal,
        discount,
        deliveryAmount,
        total,
        appliedPromos: applied as any,
        fulfillment: dto.fulfillment ?? 'PICKUP',
        tableNumber: dto.tableNumber,
        customerNote: dto.customerNote,
        // Vacío se guarda como null, no como cadena vacía: así el panel puede
        // preguntar «¿lo pidió?» con un `!= null` y no con dos condiciones.
        customerBusinessName: dto.customerBusinessName?.trim() || null,
        customerTaxInfo: dto.customerTaxInfo?.trim() || null,
        locationId: dto.locationId,
        status,
        paymentStatus: paymentStatus as any,
        paymentMethod: (dto.paymentMethod as any) ?? 'CASH_ON_DELIVERY',
        paidAt: paymentStatus === 'PAID' ? now : null,
        confirmedAt: ['CONFIRMED', 'READY', 'DELIVERED'].includes(status) ? now : null,
        readyAt: ['READY', 'DELIVERED'].includes(status) ? now : null,
        deliveredAt: status === 'DELIVERED' ? now : null,
        events: {
          create: { type: 'CREATED', metadata: { source: 'manual', actorId: user.id } },
        },
      },
    });

    await this.decrementStock(items as any[]).catch(() => null);

    // Si arranca confirmed o más, dispara la automation igual que público.
    // El sello automático NO: ese va solo si el pedido nace ya ENTREGADO
    // (regla 2026-08-20 — ver autoStampOnDelivered).
    // SIN FICHA NO HAY AUTOMATIZACIONES NI SELLOS, y no es una limitación:
    // es lo que se pidió. Las automatizaciones mandan mensajes AL CLIENTE y
    // aquí no hay a quién, y el sello es fidelización — el negocio que usa
    // los pedidos como caja no quiere fidelizar a quien pasa por el
    // mostrador. Con ficha, todo sigue exactamente igual que antes.
    if (customer && ['CONFIRMED', 'READY', 'DELIVERED'].includes(status)) {
      this.automations
        .emit('ORDER_CONFIRMED', {
          tenantId: tid,
          orderId: order.id,
          customerId: customer.id,
          total,
        })
        .catch((e) =>
          this.logger.warn(
            `automations ORDER_CONFIRMED order=${order.id} falló: ${e?.message ?? e}`,
          ),
        );
    }
    if (customer && status === 'DELIVERED') {
      // Registro de venta pasada (POS): nace entregado → sí lleva su sello.
      await this.autoStampOnDelivered(tid, customer.id, order.id).catch(() => null);
      this.automations
        .emit('ORDER_DELIVERED', {
          tenantId: tid,
          orderId: order.id,
          customerId: customer.id,
        })
        .catch((e) =>
          this.logger.warn(
            `automations ORDER_DELIVERED order=${order.id} falló: ${e?.message ?? e}`,
          ),
        );
    }

    await this.prisma.event.create({
      data: {
        tenantId: tid,
        customerId: customer?.id ?? null,
        type: 'order.created',
        payload: { orderId: order.id, total, channel: 'MANUAL', actorId: user.id },
      },
    });

    this.broadcast(order.id).catch((e) =>
      this.logger.warn(
        `broadcast createInternal order=${order.id} falló: ${e?.message ?? e}`,
      ),
    );

    return order;
  }

  async getPublicByCode(code: string) {
    const o = await this.prisma.order.findUnique({
      where: { code },
      include: {
        tenant: {
          select: {
            brandName: true,
            primaryColor: true,
            logoUrl: true,
            slug: true,
            // Para que la confirmación del pedido muestre el símbolo correcto
            // (ej "Ref." en lugar de "$") según la config del negocio.
            currency: true,
            currencySymbol: true,
            // Marca blanca del negocio: el recibo muestra "Hecho con {marca}".
            whiteLabelId: true,
            // Un pedido agendado se confirma con SU fecha, en la hora del
            // negocio, que es a la que se entrega.
            timezone: true,
          },
        },
        customer: { select: { fullName: true, phone: true } },
        // Red de Domicilios (Fase 3A): seguimiento logístico para el cliente.
        delivery: {
          select: {
            status: true,
            courierName: true,
            courierPlate: true,
            etaMinutes: true,
            assignedAt: true,
            pickedUpAt: true,
            onTheWayAt: true,
            deliveredAt: true,
            deliveryCompany: { select: { name: true, whatsapp: true } },
          },
        },
      },
    });
    if (!o) throw new NotFoundException();
    // Marca blanca del negocio (atribución/web/inicial). Nunca Clubify por
    // defecto: legacy sin marca cae al row real `clubify`.
    const b = await this.brand.resolveByWhiteLabelId(o.tenant.whiteLabelId);
    // Fuera los datos personales y los de cobro.
    //
    // Esta ruta es PÚBLICA y la llave es el código del pedido: 4 caracteres de
    // un alfabeto de 30, únicos en toda la plataforma. Devolvía la fila entera
    // —`...o`—, así que con acertar un código cualquiera salían el NOMBRE, el
    // TELÉFONO y la DIRECCIÓN DE CASA del cliente, más las referencias de pago.
    // Medido el 2026-09-05: 1 acierto cada 1.808 intentos a ciegas, y la
    // probabilidad sube conforme entran pedidos.
    //
    // La página de seguimiento no usa nada de esto: solo estado, artículos,
    // total, notas y calificación. El cliente ya sabe su dirección; no hace
    // falta devolvérsela por una ruta que cualquiera puede llamar.
    const {
      customer: _cliente,
      // El nombre suelto de la venta de mostrador se queda fuera por lo
      // mismo que `customer`: esta ruta es pública por código y ya decidió
      // no devolver a quién pertenece el pedido (Fable).
      customerName: _nombreSuelto,
      deliveryAddress: _direccion,
      whatsappLink: _wa,
      customerId: _idCliente,
      tenantId: _idNegocio,
      paymentRef: _refPago,
      paymentUrl: _urlPago,
      paymentProvider: _proveedorPago,
      // El id del intento de compra es la llave de la idempotencia: no le
      // sirve a la pantalla y no tiene por qué salir por una ruta pública.
      clientRequestId: _idDeIntento,
      ...publico
    } = o as Record<string, unknown> & typeof o;
    return {
      ...publico,
      // Se entrega en una OFICINA. Solo el sí o el no: la dirección se queda
      // fuera de esta respuesta a propósito —es pública por el código del
      // pedido— y para saber que no hay repartidor no hace falta más. Con esto
      // la pantalla no pinta el seguimiento del domicilio ni su chat.
      enOficina: !!oficinaDelPedido(o.deliveryAddress),
      brand: {
        name: b.name,
        slug: b.slug,
        websiteUrl: b.websiteUrl,
        logoUrl: b.logoUrl,
        iconUrl: b.iconUrl,
        faviconUrl: b.faviconUrl,
        primaryColor: b.primaryColor,
        initial: b.initial,
        attribution: b.attribution,
      },
    };
  }

  /**
   * Endpoint público: el cliente final califica su pedido (1-5 estrellas).
   * Solo se puede calificar UNA vez y solo si el pedido ya está DELIVERED o
   * READY (algunos negocios entregan sin marcar DELIVERED). El comentario es
   * opcional. No requiere auth — basta con saber el código del pedido.
   */
  async ratePublic(code: string, rating: number, comment?: string) {
    const o = await this.prisma.order.findUnique({
      where: { code },
      select: { id: true, tenantId: true, customerId: true, status: true, ratedAt: true },
    });
    if (!o) throw new NotFoundException();
    if (o.ratedAt) {
      throw new BadRequestException('Este pedido ya fue calificado');
    }
    if (o.status !== 'DELIVERED' && o.status !== 'READY') {
      throw new BadRequestException(
        'Solo puedes calificar pedidos entregados o listos',
      );
    }
    const trimmed = (comment ?? '').trim().slice(0, 500) || null;

    const updated = await this.prisma.order.update({
      where: { id: o.id },
      data: {
        rating,
        ratingComment: trimmed,
        ratedAt: new Date(),
      },
    });

    await this.prisma.event.create({
      data: {
        tenantId: o.tenantId,
        customerId: o.customerId,
        type: 'order.rated',
        payload: { orderId: o.id, code, rating, hasComment: !!trimmed },
      },
    });

    // Sin ficha tampoco: la valoración se guarda igual (arriba), pero no hay
    // cliente al que dirigir la regla que se dispare con ella.
    if (o.customerId) {
      this.automations
        .emit('ORDER_RATED', {
          tenantId: o.tenantId,
          orderId: o.id,
          customerId: o.customerId,
          rating,
          hasComment: !!trimmed,
        })
        .catch((e) =>
          this.logger.warn(
            `automations ORDER_RATED order=${o.id} falló: ${e?.message ?? e}`,
          ),
        );
    }

    return { ok: true, rating: updated.rating, ratedAt: updated.ratedAt };
  }

  // ============= privado (panel tenant) =============

  private tid(user: AuthUser, override?: string) {
    if (user.role === 'SUPER_ADMIN') {
      if (!override) throw new ForbiddenException('tenantId required');
      return override;
    }
    if (!user.tenantId) throw new ForbiddenException();
    return user.tenantId;
  }

  /**
   * Valida que el tenant esté activo antes de mutar pedidos. ACTIVE y TRIAL
   * pasan; SUSPENDED bloquea con ForbiddenException claro para el panel.
   */
  private async assertTenantActive(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    if (!tenant) throw new NotFoundException('Tenant no encontrado');
    const blocked: TenantStatus[] = ['SUSPENDED'];
    if (blocked.includes(tenant.status)) {
      throw new ForbiddenException(
        'La cuenta no está activa. Reactiva tu suscripción para gestionar pedidos.',
      );
    }
  }

  /** Historial de pedidos con filtros opcionales de servidor: estado, búsqueda
   *  (código / nombre / teléfono del cliente) y rango de fechas (from/to). Lo
   *  usa el panel de Pedidos → pestaña Historial. */
  async list(
    user: AuthUser,
    override?: string,
    filters?: {
      status?: OrderStatus;
      search?: string;
      from?: string;
      to?: string;
      locationId?: string;
    },
  ) {
    const tid = this.tid(user, override);
    const where: any = { tenantId: tid };
    // Cada grupo de «o» va en su propio elemento de AND, igual que en
    // `board()`. Antes la sede y la búsqueda escribían los dos `where.OR` y la
    // búsqueda pisaba a la sede: un empleado de La Gloriosa veía 13 pedidos
    // sin buscar y 160 —los de las cuatro sedes— buscando «a». El CSV sale de
    // esta misma consulta, así que filtraba igual.
    const y: any[] = [];
    if (filters?.status) where.status = filters.status;
    // La sede del EMPLEADO manda sobre lo que llegue por la URL.
    //
    // Antes esto solo miraba el parametro `locationId`, asi que un empleado de
    // «solo pedidos» asignado a una sede veia los pedidos de TODAS: bastaba con
    // no mandar el filtro. Y como el filtro lo pone el frontend, cualquiera con
    // su sesion podia pedir la lista entera llamando a la API a pelo.
    const suSede = await this.sedeDeSoloPedidos(user);
    if (suSede) {
      // SU sede Y los pedidos SIN sede. Un pedido sin sede no es de otro: es de
      // antes de que el negocio tuviera sedes, o de un negocio que no las usa.
      // Filtrarlos fuera dejo a un empleado sin poder tocar los 89 pedidos
      // historicos que no la tienen — incidencia del 2026-09-06.
      y.push({ OR: [{ locationId: suSede }, { locationId: null }] });
    } else if (filters?.locationId) {
      where.locationId = filters.locationId;
    }
    if (filters?.from || filters?.to) {
      // Los días son del NEGOCIO, no de UTC. `new Date('2026-09-16')` es la
      // medianoche UTC —las 19:00 del 15 en Bogotá— y `setHours(23, 59)` usa la
      // zona del servidor: «hoy» se perdía los pedidos de 19:00 a 23:59 (el
      // 40 % del total) y se traía los de la noche anterior.
      const zona = await this.zonaDelNegocio(tid);
      const createdAt: Record<string, Date> = {};
      const desde = filters.from ? inicioDelDiaEn(filters.from, zona) : null;
      if (desde) createdAt.gte = desde;
      // «Hasta el 16» incluye el 16 entero: hasta ANTES de que empiece el 17.
      const hasta = filters.to ? inicioDelDiaEn(filters.to, zona, 1) : null;
      if (hasta) createdAt.lt = hasta;
      if (desde || hasta) where.createdAt = createdAt;
    }
    const s = filters?.search?.trim();
    if (s) {
      y.push({
        OR: [
          { code: { contains: s, mode: 'insensitive' } },
          { customer: { is: { fullName: { contains: s, mode: 'insensitive' } } } },
          { customer: { is: { phone: { contains: s } } } },
          // El nombre suelto de la venta de mostrador: sin esto, buscar
          // «mesa 5» en el historial contestaba que no existe (Fable).
          { customerName: { contains: s, mode: 'insensitive' } },
        ],
      });
    }
    if (y.length) where.AND = y;
    // `items` es Json scalar — Prisma lo devuelve siempre sin necesidad de
    // include/select. El frontend lee o.items.length (orders/page.tsx).
    return this.prisma.order.findMany({
      where,
      include: {
        customer: { select: { fullName: true, phone: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async board(user: AuthUser, override?: string, days = 1, locationId?: string) {
    const tid = this.tid(user, override);
    const window = Math.max(1, Math.min(90, days));
    const since = new Date(Date.now() - window * 24 * 60 * 60 * 1000);
    // Filtro opcional por sede (tenants multi-sede). Sin locationId = todos.
    const where: any = {
      tenantId: tid,
      OR: [
        { createdAt: { gte: since } },
        { status: { in: ['PENDING', 'CONFIRMED', 'READY'] } },
      ],
    };
    // LA MISMA REGLA QUE EN EL LISTADO Y EN EL DETALLE.
    //
    // Este es el tablero que el negocio tiene abierto todo el dia, y se me
    // quedo fuera al acotar por sede: el empleado «solo pedidos» VEIA los
    // pedidos de las otras sedes y al confirmarlos le saltaba un error, porque
    // `setStatus` si comprobaba la sede. Ver y no poder tocar es peor que no
    // ver. Reportado por La Gloriosa —4 sedes, 3 empleados, uno por sede— el
    // 2026-09-07.
    const suSede = await this.sedeDeSoloPedidos(user);
    if (suSede) {
      // Su sede Y los pedidos sin sede, igual que en el listado: un pedido sin
      // sede no es de otro.
      where.AND = [
        { OR: [{ locationId: suSede }, { locationId: null }] },
      ];
    } else if (locationId) {
      where.locationId = locationId;
    }
    // `items` es Json scalar — Prisma lo devuelve siempre sin necesidad de
    // include/select. El frontend lee o.items.length.
    const all = await this.prisma.order.findMany({
      where,
      include: {
        customer: { select: { fullName: true, phone: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: window > 1 ? 400 : 100,
    });
    const byStatus: Record<OrderStatus, typeof all> = {
      PENDING: [],
      CONFIRMED: [],
      READY: [],
      DELIVERED: [],
      CANCELLED: [],
    };
    for (const o of all) byStatus[o.status].push(o);
    return byStatus;
  }

  /**
   * La vista «Pedidos agendados» del panel: los que tienen fecha de entrega,
   * ordenados por esa fecha, con el filtro en días DEL NEGOCIO.
   *
   * Devuelve también `futuros` —los que aún no llegan y siguen vivos— para el
   * contador del botón, y la `zona` para que el panel pinte las horas en la
   * del negocio y no en la del navegador de quien mira.
   *
   * Misma regla de sede que el tablero y el listado: un empleado «solo
   * pedidos» ve los de su sede y los que no tienen sede.
   */
  async agendados(
    user: AuthUser,
    override?: string,
    filtro?: string,
    locationId?: string,
  ) {
    const tid = this.tid(user, override);
    const zona = await this.zonaDelNegocio(tid);
    const f: FiltroAgendados = (['hoy', 'manana', 'semana', 'todos'] as const).includes(
      filtro as FiltroAgendados,
    )
      ? (filtro as FiltroAgendados)
      : 'todos';
    const ahora = new Date();
    const { desde, hasta } = rangoDelFiltro(f, ahora, zona);
    const y: any[] = [{ scheduledFor: { not: null } }];
    const suSede = await this.sedeDeSoloPedidos(user);
    if (suSede) y.push({ OR: [{ locationId: suSede }, { locationId: null }] });
    else if (locationId) y.push({ locationId });
    const VIVOS = { status: { notIn: ['CANCELLED', 'DELIVERED'] as OrderStatus[] } };
    // «Todos» incluye además los que se quedaron atrás sin entregar: un pedido
    // de ayer que nadie cerró es justo el que no se puede perder de vista.
    const enRango =
      f === 'todos'
        ? { OR: [{ scheduledFor: { gte: desde } }, VIVOS] }
        : { scheduledFor: { gte: desde, ...(hasta ? { lt: hasta } : {}) } };
    const [pedidos, futuros, sf] = await Promise.all([
      this.prisma.order.findMany({
        where: { tenantId: tid, AND: [...y, enRango] },
        include: { customer: { select: { fullName: true, phone: true } } },
        orderBy: { scheduledFor: 'asc' },
        take: 300,
      }),
      this.prisma.order.count({
        where: { tenantId: tid, AND: [...y, { scheduledFor: { gt: ahora } }, VIVOS] },
      }),
      // Si la función está encendida: el panel enseña el botón aunque aún no
      // haya ninguno, y lo esconde a los negocios que no la usan.
      this.prisma.storefront.findUnique({ where: { tenantId: tid }, select: { theme: true } }),
    ]);
    const activo = leerAjustesAgendado(sf?.theme).activo;
    return { zona, filtro: f, activo, futuros, pedidos };
  }

  /** Zona del negocio para pintar horas en el panel. Ver `zonaUtilizable`. */
  zonaParaElPanel(tenantId: string): Promise<string> {
    return this.zonaDelNegocio(tenantId);
  }

  /**
   * La sede a la que esta atado un empleado «solo pedidos», si la tiene.
   *
   * Se lee de la base y no del token a proposito: `AuthUser` no lleva la sede,
   * y meterla en el JWT dejaria a los que ya estan dentro viendolo todo hasta
   * que su sesion caduque. Un arreglo de permisos que tarda dias en aplicarse
   * no es un arreglo.
   *
   * SOLO para `TENANT_ORDERS`. `TENANT_STAFF` tambien tiene sede, pero ese
   * campo nacio para los rankings de sellos por sede, no para restringir: hay
   * 52 empleados en 18 negocios con sede puesta que HOY ven todos los pedidos,
   * y apagarselo de golpe seria cambiarles el trabajo sin avisar. Ese caso se
   * revisa negocio por negocio, aparte.
   */
  /**
   * Lo que esta sede tiene distinto, para cobrar SU precio y no el de base.
   *
   * Hay TRES sitios que arman líneas de pedido —el público, el manual desde el
   * panel y la edición— y los tres hacían `unit = Number(p.basePrice)`. Con un
   * precio por sede eso significa que el cliente ve $12.000 en el menú de la
   * sede y se le cobra $10.000; o al revés, y paga de más. Por eso el ayudante
   * es uno solo: si mañana aparece un cuarto camino, que se vea qué le falta.
   *
   * Valida que la sede sea DEL NEGOCIO antes de usarla. Un `locationId` de otro
   * negocio en el cuerpo de la petición no puede decidir precios aquí.
   */
  private async filasDeSede(tenantId: string, locationId?: string | null) {
    if (!locationId) return { locationId: null as string | null, filas: [] as any[] };
    const suya = await this.prisma.location.findFirst({
      where: { id: locationId, tenantId },
      select: { id: true },
    });
    if (!suya) return { locationId: null as string | null, filas: [] as any[] };
    const filas = await this.prisma.productLocation.findMany({
      where: { locationId, product: { tenantId } },
      select: {
        productId: true,
        locationId: true,
        selected: true,
        price: true,
        isAvailable: true,
        stock: true,
      },
    });
    return { locationId: locationId as string | null, filas };
  }

  /**
   * La carta que hace de oficina, si es de ESTE negocio y está activa.
   *
   * Acotada por `tenantId`: el id viaja en un enlace público, y una carta de
   * otro negocio no puede poner su nombre en un pedido de este.
   */
  private async oficinaDeLaCarta(
    tenantId: string,
    menuId: string,
  ): Promise<OficinaDelPedido | null> {
    const carta = await this.prisma.menu.findFirst({
      // Sin sede: una carta CON sede es la de esa sede, no una oficina. Sin
      // esto, cambiar `?sede=` por `?oficina=` en un negocio con cartas por sede
      // dejaba pedir a domicilio sin dirección (Fable, 15-09-2026).
      where: { id: menuId, tenantId, isActive: true, locationId: null },
      select: { id: true, name: true },
    });
    return carta ? { id: carta.id, nombre: carta.name } : null;
  }

  /** La zona horaria del negocio, utilizable. Ver `zonaUtilizable`. */
  private async zonaDelNegocio(tenantId: string): Promise<string> {
    const t = await this.prisma.tenant
      .findUnique({ where: { id: tenantId }, select: { timezone: true } })
      .catch(() => null);
    return zonaUtilizable(t?.timezone);
  }

  private async sedeDeSoloPedidos(user: AuthUser): Promise<string | null> {
    // El rol personalizado con «pedidos» ve, como «Solo pedidos», solo los de
    // su sede (Javier, 2026-11-20). Sin sede asignada, los de todas.
    if (user.role !== 'TENANT_ORDERS' && user.role !== 'TENANT_CUSTOM') return null;
    const u = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { locationId: true },
    });
    return u?.locationId ?? null;
  }

  async get(user: AuthUser, id: string) {
    const o = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: true,
        events: { orderBy: { createdAt: 'desc' } },
        location: true,
        // Presencia del delivery + empresa → el panel gatea el "Chat del
        // domicilio": solo aparece si el pedido tiene una EMPRESA de domicilios
        // asignada (no solo fulfillment=DELIVERY, ni un delivery huérfano sin
        // empresa). Ver PDF454. deliveryCompanyId null = aún sin asignar.
        delivery: { select: { status: true, deliveryCompanyId: true } },
      },
    });
    if (!o) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && o.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    // Y tampoco por el id: ocultar un pedido de la lista no sirve de nada si
    // se puede abrir escribiendo su id en la barra del navegador.
    // Solo se bloquea si el pedido es de OTRA sede. Sin sede no es de nadie —y
    // `setStatus` entra por aqui, asi que bloquearlo dejaba pedidos que se ven
    // pero no se pueden confirmar, que es peor que no verlos.
    const suSede = await this.sedeDeSoloPedidos(user);
    if (suSede && o.locationId && o.locationId !== suSede) {
      throw new ForbiddenException();
    }
    return o;
  }

  /** El negocio registra/edita el método de pago DECLARADO por el cliente
   *  (informativo). No toca paymentStatus ni el gateway online. Si el cliente
   *  no lo completó, el negocio lo puede colocar; también editable. */
  async updateCustomerPayment(
    user: AuthUser,
    id: string,
    dto: {
      customerPaymentMethod?: string | null;
      customerPaymentOther?: string | null;
    },
  ) {
    const o = await this.get(user, id); // valida ownership (tenant/super-admin)
    const method = dto.customerPaymentMethod || null;
    return this.prisma.order.update({
      where: { id: o.id },
      data: {
        customerPaymentMethod: method,
        customerPaymentOther:
          method === 'OTRO' ? dto.customerPaymentOther?.trim() || null : null,
      },
    });
  }

  /** Editar los ITEMS de un pedido ya hecho (panel → "Editar pedido").
   *  Re-resuelve productos/precios del tenant (anti-tampering) y recalcula
   *  subtotal/descuento/total. No se puede editar un pedido ENTREGADO/CANCELADO.
   *  Preserva el monto de delivery. Registra un OrderEvent de edición. */
  async updateOrder(
    user: AuthUser,
    id: string,
    dto: {
      items: {
        productId: string;
        variantId?: string;
        extraIds?: string[];
        qty: number;
        note?: string;
      }[];
    },
  ) {
    const o = await this.get(user, id);
    if (o.status === 'CANCELLED' || o.status === 'DELIVERED') {
      throw new BadRequestException(
        'No se puede editar un pedido entregado o cancelado.',
      );
    }
    await this.assertTenantActive(o.tenantId);
    if (!dto.items?.length) {
      throw new BadRequestException('El pedido debe tener al menos un producto.');
    }

    const productIds = dto.items.map((i) => i.productId);
    const products = await this.prisma.product.findMany({
      where: { tenantId: o.tenantId, id: { in: productIds } },
      include: { variants: true, extras: true },
    });
    const map = new Map(products.map((p) => [p.id, p]));
    // La sede del PEDIDO, no la de quien lo edita: tocarle una línea a un
    // pedido de la sede norte no puede recalcularlo a precio de base.
    const sedeEd = await this.filasDeSede(o.tenantId, o.locationId);
    const sedeEdIdx = indexarFilas(sedeEd.filas);

    const items: any[] = [];
    let subtotal = 0;
    for (const i of dto.items) {
      const p = map.get(i.productId);
      if (!p) throw new BadRequestException(`Producto ${i.productId} no disponible`);
      let unit = resolverEnSede(p as any, sedeEd.locationId, sedeEdIdx).price;
      let variantName = '';
      const vr = resolverVariantes(p as any, unit, i as any);
      unit = vr.unit;
      variantName = vr.sufijo;
      assertTopeDeExtras(p, i.extraIds);
      const extras = (i.extraIds ?? []).map((eid) => {
        const e = p.extras.find((x) => x.id === eid);
        if (!e) throw new BadRequestException('Extra inválido');
        unit += Number(e.price);
        return { id: e.id, name: e.name, price: Number(e.price) };
      });
      const qty = Math.max(1, Math.min(50, i.qty));
      const lineTotal = unit * qty;
      subtotal += lineTotal;
      items.push({
        productId: p.id,
        variantId: vr.ids[0] ?? i.variantId ?? null,
        // Las variantes elegidas, ya deduplicadas y validadas. Solo se guarda
        // cuando hay mas de una: asi los pedidos de siempre no cambian de forma.
        ...(vr.ids.length > 1 ? { variantIds: vr.ids } : {}),
        extras,
        qty,
        name: p.name + variantName,
        unitPrice: unit,
        lineTotal,
        note: i.note,
      });
    }

    const { discount, applied } = await this.promotions.computeForCart(
      o.tenantId,
      subtotal,
      items,
    );
    const deliveryAmount = o.deliveryAmount != null ? Number(o.deliveryAmount) : 0;
    const total = Math.max(0, subtotal - discount + deliveryAmount);

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        items: items as any,
        subtotal,
        discount,
        total,
        appliedPromos: applied as any,
      },
    });
    await this.prisma.orderEvent
      .create({
        data: {
          orderId: id,
          type: 'STATUS_CHANGED',
          metadata: { edited: true, by: user.id, newTotal: total, items: items.length },
          actorId: user.id,
        },
      })
      .catch(() => undefined);
    return updated;
  }

  async setStatus(user: AuthUser, id: string, next: OrderStatus) {
    const o = await this.get(user, id);
    if (o.status === next) return o;

    // Bloquear si la cuenta del tenant no está activa. Aplica también a
    // super admin para mantener consistencia con createInternal.
    await this.assertTenantActive(o.tenantId);

    // Máquina de estados. Desde el 2026-12-14 (pedido de Javier) el tablero
    // deja mover un pedido a CUALQUIER columna —saltar pasos o devolverlo—,
    // porque en la caja se equivocan de columna y antes quedaban atrapados.
    // Lo único final es CANCELLED: cancelar revierte sellos y avisa al
    // domicilio, y reabrir eso no tiene vuelta limpia. Super admin puede
    // saltarse la regla para casos de soporte.
    if (user.role !== 'SUPER_ADMIN') {
      if (!transicionPermitida(o.status, next)) {
        throw new BadRequestException(
          o.status === 'CANCELLED'
            ? 'Este pedido está cancelado y ya no se puede mover.'
            : `Transición inválida: ${o.status} → ${next}`,
        );
      }
    }

    // Las horas de cada paso se guardan la PRIMERA vez que el pedido llega a
    // él y no se pisan: al devolverlo y volverlo a avanzar, los reportes de
    // tiempos siguen midiendo la primera vez, y `primeraVezEn` sabe que ese
    // paso ya pasó (y no repite sus avisos). Al saltar pasos, los saltados
    // quedan con la misma hora, como en `entregarDesdeElDomicilio`.
    const ahora = new Date();
    const stamp = horasDelCambio(o, next, ahora);
    const primeraVez = primeraVezEn(o, next);

    // ESCRITURA CONDICIONAL: solo si el pedido SIGUE en el estado que leímos.
    //
    // Antes era leer → decidir → `update` a secas. Dos peticiones casi
    // simultáneas (doble clic, dos pantallas en la caja, un reintento de red)
    // leían las dos el mismo estado y escribían las dos, y TODO lo de abajo
    // salía dos veces: automatizaciones, SMS al cliente, aviso a la empresa de
    // domicilios y, al entregar, el sello. En producción, 6 pedidos cambiaron
    // dos veces al mismo estado en menos de 1,3 s.
    const { count } = await this.prisma.order.updateMany({
      where: { id, status: o.status },
      data: { status: next, ...stamp },
    });
    if (count === 0) {
      // Otra petición se nos adelantó. NINGÚN efecto desde aquí: ya los
      // disparó quien sí escribió.
      const actual = await this.prisma.order.findUnique({ where: { id } });
      if (actual?.status === next) return actual;
      const comoQuedo: Record<OrderStatus, string> = {
        PENDING: 'pendiente',
        CONFIRMED: 'confirmado',
        READY: 'listo',
        DELIVERED: 'entregado',
        CANCELLED: 'cancelado',
      };
      throw new BadRequestException(
        actual
          ? `El pedido cambió de estado mientras tanto: ahora está ${comoQuedo[actual.status]}. Recarga para ver cómo quedó.`
          : 'El pedido cambió mientras tanto. Recarga para ver cómo quedó.',
      );
    }
    const updated = (await this.prisma.order.findUnique({ where: { id } }))!;
    await this.efectosDelCambioDeEstado(o, next, {
      actorId: user.id,
      // Devolver un pedido o llevarlo otra vez a un paso por el que ya pasó
      // NO repite nada hacia afuera: ni «tu pedido está listo» al cliente, ni
      // correo, ni automatizaciones, ni sello, ni aviso al domicilio. Ya
      // salieron la primera vez.
      soloElCambio: !primeraVez,
    });
    return updated;
  }

  /**
   * El pedido pasa a ENTREGADO porque lo entregó el DOMICILIO (la empresa
   * desde su portal o el domiciliario desde su enlace).
   *
   * Antes no pasaba: el domicilio quedaba «Entregado» y el pedido del negocio
   * se quedaba en «Listo» para siempre, porque la sincronía solo iba de pedido
   * a domicilio. Va por los MISMOS efectos que `setStatus` (automatizaciones,
   * aviso al cliente, panel en vivo), con dos diferencias deliberadas:
   *
   *  - Acepta cualquier estado no final, no solo «Listo»: si el domicilio ya
   *    llegó a la puerta del cliente, dejar el pedido en «Confirmado» porque la
   *    cocina no tocó «Listo» es dejarlo abierto para siempre.
   *  - NO suma sello automático. En domicilio el sello lo decide el negocio
   *    (la pregunta «¿Sumas el sello?» del panel): «entregado» lo marca quien
   *    reparte, y eso no siempre es que el cliente lo recibió conforme.
   *
   * Tampoco vuelve a llamar a `delivery.markDelivered`: el domicilio ya está
   * entregado, y así no hay bucle pedido ↔ domicilio.
   */
  async entregarDesdeElDomicilio(
    orderId: string,
    quien: { actorId: string | null; etiqueta: string },
  ): Promise<'entregado' | 'ya-estaba'> {
    const o = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!o) throw new NotFoundException('Pedido no encontrado');
    if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return 'ya-estaba';
    const ahora = new Date();
    // Misma escritura condicional que setStatus: si el negocio lo marcó a la
    // vez desde su panel, solo uno dispara los efectos.
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, status: o.status },
      data: {
        status: 'DELIVERED',
        deliveredAt: ahora,
        // Los pasos que la cocina se saltó quedan con hora, para que los
        // reportes de tiempos no tengan huecos.
        ...(o.confirmedAt ? {} : { confirmedAt: ahora }),
        ...(o.readyAt ? {} : { readyAt: ahora }),
      },
    });
    if (count === 0) return 'ya-estaba';
    await this.efectosDelCambioDeEstado(o, 'DELIVERED', {
      actorId: quien.actorId,
      desdeElDomicilio: quien.etiqueta,
    });
    return 'entregado';
  }

  /**
   * Lo que pasa DESPUÉS de que un pedido cambió de estado. Separado de
   * `setStatus` para que la entrega desde el domicilio dispare exactamente lo
   * mismo, sin copiar la lista (que es donde dos copias acaban divergiendo).
   */
  private async efectosDelCambioDeEstado(
    o: {
      id: string;
      tenantId: string;
      customerId: string | null;
      code: string;
      status: OrderStatus;
      total: Prisma.Decimal | number;
    },
    next: OrderStatus,
    opts: { actorId: string | null; desdeElDomicilio?: string; soloElCambio?: boolean },
  ) {
    const id = o.id;
    await this.prisma.orderEvent.create({
      data: {
        orderId: id,
        type: next === 'CANCELLED' ? 'CANCELLED' : 'STATUS_CHANGED',
        metadata: opts.desdeElDomicilio
          ? { from: o.status, to: next, via: 'domicilio', por: opts.desdeElDomicilio }
          : opts.soloElCambio
            ? { from: o.status, to: next, repetido: true }
            : { from: o.status, to: next },
        actorId: opts.actorId,
      },
    });

    if (opts.soloElCambio) {
      // Solo el panel en vivo se entera (para que las otras pantallas muevan
      // la tarjeta). Ver `setStatus`.
      this.broadcast(id).catch((e) =>
        this.logger.warn(`broadcast setStatus order=${id} falló: ${e?.message ?? e}`),
      );
      return;
    }

    // Sin ficha no se emite NADA hacia las automatizaciones: son mensajes al
    // cliente y aquí no hay. Es la misma decisión que ya tomó createInternal;
    // aquí faltaba, y una regla de WhatsApp creaba un mensaje huérfano con
    // «{{nombre}}» sin sustituir (revisión de Fable).
    if (o.customerId && next === 'CONFIRMED') {
      this.automations
        .emit('ORDER_CONFIRMED', {
          tenantId: o.tenantId,
          orderId: id,
          customerId: o.customerId,
          total: Number(o.total),
        })
        .catch((e) =>
          this.logger.warn(
            `automations ORDER_CONFIRMED order=${id} falló: ${e?.message ?? e}`,
          ),
        );
    }
    if (next === 'DELIVERED') {
      // Regla de negocio (2026-08-20): el sello automático se otorga SOLO al
      // ENTREGAR, no al confirmar. Antes se daba en CONFIRMED y si el pedido
      // luego se cancelaba, el sello quedaba regalado (pasó en producción:
      // pedidos cancelados con sello vivo). El negocio siempre puede sellar
      // manualmente cuando quiera; esto solo mueve el automático.
      // Un pedido de MOSTRADOR no tiene ficha: ni sello ni aviso. Es lo que
      // se pidió —usar los pedidos como caja sin fidelizar a quien pasa—, y
      // además no hay cliente al que avisar.
      if (o.customerId) {
        // Desde el domicilio, nunca: ver `entregarDesdeElDomicilio`.
        if (!opts.desdeElDomicilio) {
          await this.autoStampOnDelivered(o.tenantId, o.customerId, o.id).catch(() => null);
        }
        this.automations
          .emit('ORDER_DELIVERED', {
            tenantId: o.tenantId,
            orderId: id,
            customerId: o.customerId,
          })
          .catch((e) =>
            this.logger.warn(
              `automations ORDER_DELIVERED order=${id} falló: ${e?.message ?? e}`,
            ),
          );
      }
    }
    if (next === 'CANCELLED') {
      // Un pedido cancelado no puede dejar fidelización viva. Si este pedido
      // alcanzó a generar sello/puntos automáticos (p. ej. super admin revierte
      // un DELIVERED, o datos históricos del flujo viejo), se compensan con un
      // movimiento inverso — queda rastro completo en Stamp. Best-effort: un
      // fallo acá no debe impedir cancelar el pedido.
      await this.revertAutoLoyaltyOnCancel(o.tenantId, o.id).catch((e) =>
        this.logger.warn(
          `reverso de sellos por cancelación order=${id} falló: ${(e as Error)?.message ?? e}`,
        ),
      );
    }

    await this.prisma.event.create({
      data: {
        tenantId: o.tenantId,
        customerId: o.customerId,
        type: `order.${next.toLowerCase()}`,
        payload: { orderId: id },
      },
    });

    // SMS opcional a empresas de domicilio. Solo aplica si el tenant
    // suscribió este evento — el helper filtra internamente.
    if (
      next === 'CONFIRMED' ||
      next === 'READY' ||
      next === 'DELIVERED'
    ) {
      this.maybeNotifyDeliveryAlert(
        o.tenantId,
        id,
        next.toLowerCase() as 'confirmed' | 'ready' | 'delivered',
      ).catch(() => null);
    }

    // PDF 1256 F3: SMS al CLIENTE por cambio de estado (opt-in por negocio,
    // OFF por defecto). El servicio filtra internamente por config + evento.
    if (
      next === 'CONFIRMED' ||
      next === 'READY' ||
      next === 'DELIVERED'
    ) {
      this.customerOrderSms
        .notify(
          o.tenantId,
          id,
          next.toLowerCase() as 'confirmed' | 'ready' | 'delivered',
        )
        .catch(() => null);
    }

    // Red de Domicilios (Fase 1): al marcar "listo" creamos el seguimiento
    // logístico (si es pedido de domicilio) y avisamos a la empresa asignada;
    // al entregar/cancelar reflejamos el estado. Best-effort (no rompe el flujo).
    if (next === 'READY') {
      // Asegura el seguimiento (idempotente) y avisa "listo para recoger" a la
      // empresa asignada (o la default). El "nuevo pedido" ya se avisó al crear.
      this.delivery
        .ensureForOrder(id)
        .then(() => this.delivery.notifyCompanyReadyForPickup(id))
        .catch(() => null);
    } else if (next === 'DELIVERED' && !opts.desdeElDomicilio) {
      // Si la entrega VIENE del domicilio, el domicilio ya está entregado:
      // volver a marcarlo sería el bucle pedido ↔ domicilio.
      this.delivery.markDelivered(id).catch(() => null);
    } else if (next === 'CANCELLED') {
      this.delivery.markCancelled(id).catch(() => null);
    }

    this.broadcast(id).catch((e) =>
      this.logger.warn(
        `broadcast setStatus order=${id} falló: ${e?.message ?? e}`,
      ),
    );

    // Emails transaccionales para cambios clave
    if (o.customerId && (next === 'CONFIRMED' || next === 'READY')) {
      this.sendStatusEmail(o.tenantId, o.customerId, o.code, next).catch(
        () => null,
      );
    }
  }

  /**
   * Marca el pago de un pedido DELIVERY como PAID y devuelve un wa.me al
   * courier (whatsappDeliveryPhone) con los datos del pedido + dirección
   * para despachar. El frontend abre ese link en una pestaña nueva.
   *
   * No envía nada por sí solo: solo deja el link listo. El dueño hace
   * click en "Enviar al courier" en su WhatsApp y confirma manualmente.
   * Esto evita falsos positivos por números mal configurados.
   */
  async acceptDeliveryPayment(user: AuthUser, id: string) {
    const o = await this.get(user, id);
    if (o.fulfillment !== 'DELIVERY') {
      throw new BadRequestException(
        'Esta acción solo aplica a pedidos de domicilio.',
      );
    }
    if (o.status === 'CANCELLED') {
      throw new BadRequestException(
        'No se puede aceptar pago de un pedido cancelado.',
      );
    }
    // DEL NEGOCIO, SOLO LO QUE USA EL MENSAJE AL DOMICILIARIO.
    //
    // Antes se cargaba con `tenant: true` y la fila entera viajaba en la
    // respuesta —con `growBusinessApiKey` en claro— a cualquier empleado que
    // pulsara «Aceptar pago», incluidos los de «solo pedidos». La pantalla
    // solo usa `courierLink` y `courierConfigured`.
    if (o.paymentStatus === 'PAID') {
      // Idempotencia: si ya está pagado, devolvemos el courier link sin
      // re-marcar ni crear evento duplicado.
      const negocio = await this.prisma.tenant.findUnique({
        where: { id: o.tenantId },
        select: NEGOCIO_PARA_EL_DOMICILIARIO,
      });
      // Sin ficha no hay enlace: ese mensaje es «Cliente: nombre · teléfono»
      // y con el cliente nulo reventaba con 500 (lo encontró la revisión de
      // Fable: esta rama se quedó sin la guarda que sí tiene la de abajo).
      const courierLink =
        negocio && (o as any).customer
          ? this.channels.generateWaMeCourier(negocio, o as any, (o as any).customer)
          : '';
      return {
        order: o,
        courierLink,
        // Del negocio recién leído: `get()` no carga `tenant`, y mirar
        // `o.tenant` decía «sin domiciliario» aunque el enlace saliera bien.
        courierConfigured: !!negocio?.whatsappDeliveryPhone,
      };
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        paymentStatus: 'PAID',
        paidAt: o.paidAt ?? new Date(),
      },
      include: { customer: true, tenant: { select: NEGOCIO_PARA_EL_DOMICILIARIO } },
    });

    await this.prisma.orderEvent.create({
      data: {
        orderId: id,
        type: 'PAYMENT',
        metadata: {
          method: 'manual',
          source: 'accept-delivery-payment',
          status: 'PAID',
        },
        actorId: user.id,
      },
    });

    // Sin ficha, el enlace al domiciliario se queda vacío: ese mensaje es
      // «Cliente: nombre · teléfono» y sin cliente no dice nada. Una venta de
    // mostrador se entrega en el mostrador.
    const courierLink = updated.customer
      ? this.channels.generateWaMeCourier(
          updated.tenant,
          updated as any,
          updated.customer,
        )
      : '';

    this.broadcast(id).catch((e) =>
      this.logger.warn(
        `broadcast acceptDeliveryPayment order=${id} falló: ${e?.message ?? e}`,
      ),
    );

    return {
      order: updated,
      courierLink,
      courierConfigured: !!updated.tenant.whatsappDeliveryPhone,
    };
  }

  private async sendStatusEmail(
    tenantId: string,
    customerId: string,
    code: string,
    next: 'CONFIRMED' | 'READY',
  ) {
    const [tenant, customer] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId } }),
      this.prisma.customer.findUnique({ where: { id: customerId } }),
    ]);
    if (!tenant || !customer?.email) return;
    const trackingUrl = `${process.env.APP_URL ?? 'http://localhost:4848'}/o/${code}`;
    const emailBrand = tenant.whiteLabelId
      ? await this.prisma.whiteLabel.findUnique({
          where: { id: tenant.whiteLabelId },
          select: { name: true },
        })
      : null;
    const tplArgs = {
      tenant: {
        brandName: tenant.brandName,
        logoUrl: tenant.logoUrl,
        primaryColor: tenant.primaryColor,
        whatsappPhone: tenant.whatsappPhone,
        slug: tenant.slug,
      },
      brand: emailBrand?.name ? { name: emailBrand.name } : null,
      customerName: customer.fullName,
      code,
      trackingUrl,
    };
    const tpl =
      next === 'CONFIRMED'
        ? orderConfirmedTemplate(tplArgs)
        : orderReadyTemplate(tplArgs);
    // Sale por la subcuenta de Grow Business, que es el único transporte vivo.
    //
    // Antes iba por `EmailService.send`, que sin `RESEND_API_KEY` —y en Railway
    // no existe— cae a un adaptador de consola: imprimía una línea y devolvía
    // «ok». Este correo lleva así desde siempre, y son 174 pedidos solo en
    // septiembre: el cliente final nunca supo que su pedido estaba listo.
    //
    // El marco lo pone la marca (logo, color, «Enviado por»); el remitente, la
    // subcuenta que transporta. Se pasa el negocio además de la marca para que
    // pueda usar su propia subcuenta de cobros si la marca no tiene una.
    await this.brandEmail.sendRaw({
      whiteLabelId: tenant.whiteLabelId,
      tenantId,
      to: customer.email,
      subject: tpl.subject,
      html: tpl.html,
      text: tpl.text,
    });
  }

  /**
   * Suma sello/puntos al entregar, pero SOLO si el negocio lo pidió.
   *
   * Regla 2026-08-26: el sello lo da el negocio, no el sistema. La casilla
   * `autoStampOnOrder` pasó a `false` por defecto y se apagó en las 168
   * tarjetas que la tenían — que eran todas, porque venía así de fábrica y
   * nadie la había elegido. Un pedido del menú de domicilios sellaba solo y el
   * negocio se enteraba después (caso La Gloriosa: solo dan sello a quien come
   * en el local).
   *
   * Ahora, al pasar un pedido a ENTREGADO, el panel PREGUNTA y el negocio
   * decide en el momento (`preguntarSello` → `POST /orders/:id/stamp`). Este
   * camino automático se queda para quien quiera activarlo, como opt-in.
   *
   * Regla anterior que sigue viva (2026-08-20): aunque esté encendido, el sello
   * se gana en DELIVERED y no al CONFIRMAR — un pedido que se confirmaba y
   * luego se cancelaba dejaba el sello regalado, y pasó en producción.
   *
   * OJO: la columna conserva su nombre viejo — renombrar una columna en
   * producción es una migración aparte.
   */
  private async autoStampOnDelivered(tenantId: string, customerId: string, orderId: string) {
    const cards = await this.prisma.card.findMany({
      where: {
        tenantId,
        isActive: true,
        autoStampOnOrder: true,
        type: { in: ['STAMPS', 'POINTS'] },
        // Las tarjetas de CLUB y de ALIANZA también son type STAMPS: un pedido
        // no debe sumarle "sellos" al saldo de una membresía de club ni a la
        // tarjeta de los empleados de una empresa aliada.
        clubPlanId: null,
        convenioId: null,
      },
    });
    if (cards.length === 0) return;

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { total: true, fulfillment: true },
    });
    // BUG PDF245: un pedido a DOMICILIO NO debe emitir pase ni sumar sello
    // automáticamente. El cliente ya se creó (en createPublic, SIN pase); si
    // tiene tarjeta, el negocio decide cuándo sellar; si no, no se le inventa
    // un pase. Solo mesa/mostrador/pickup mantienen el auto-sello.
    // (Se mantiene aunque ahora se selle en DELIVERED: para domicilio la regla
    // sigue siendo sello manual del negocio, nunca automático.)
    if (order?.fulfillment === 'DELIVERY') return;
    const orderTotal = Number(order?.total ?? 0);

    for (const card of cards) {
      try {
        await this.applyLoyaltyForCard(card, tenantId, customerId, orderId, orderTotal);
      } catch (e) {
        // Una tarjeta que falle no debe bloquear las demás
        this.logger?.warn?.(`autoStamp falló para card ${card.id}: ${(e as Error).message}`);
      }
    }
  }

  /**
   * Sella un pedido a pedido del NEGOCIO (botón «¿Sumas sello?» al marcar
   * entregado un domicilio).
   *
   * Existe porque en domicilio no hay sello automático: «entregado» lo marca
   * quien reparte, y eso no siempre significa que el cliente lo recibió
   * conforme. Pero dejarlo solo a que alguien se acuerde de sellar después
   * hacía que se perdiera. Así que el sistema pregunta y el negocio decide.
   *
   * Usa exactamente la misma ruta que el sello automático (`applyLoyaltyForCard`)
   * para que el resultado sea idéntico: mismo `purchaseAmount`, mismo pase,
   * mismo reverso si luego se cancela.
   */
  async stampOrderManually(
    tenantId: string,
    orderId: string,
  ): Promise<{ stamped: boolean; reason?: string; cards: number }> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId },
      select: { id: true, customerId: true, total: true, status: true },
    });
    if (!order) throw new NotFoundException('Pedido no encontrado');
    if (!order.customerId) {
      return { stamped: false, reason: 'El pedido no tiene cliente asociado.', cards: 0 };
    }
    if (order.status === 'CANCELLED') {
      return { stamped: false, reason: 'El pedido está cancelado.', cards: 0 };
    }

    // Idempotente: si este pedido ya generó un sello vivo, no se dobla. Evita
    // que un doble clic o un reintento regale fidelidad. Este conteo cubre el
    // sello que dejó el AUTOMÁTICO (quien lo tenga encendido); la carrera entre
    // dos clics la cierra el candado de abajo.
    const yaTiene = await this.prisma.stamp.count({
      where: { orderId, action: { in: ['STAMP', 'POINTS_ADD'] } },
    });
    const revertidos = await this.prisma.stamp.count({
      where: { orderId, action: { in: ['STAMP_REMOVE', 'POINTS_DEDUCT'] } },
    });
    if (yaTiene > revertidos) {
      return { stamped: false, reason: 'Este pedido ya tenía su sello.', cards: 0 };
    }

    // SIN filtrar por `autoStampOnOrder`. Esa casilla es del sello AUTOMÁTICO
    // y se apagó en todas las tarjetas el 26-08 (3b7f1293) justamente para que
    // el sello lo diera el negocio con ESTE botón. Filtrar aquí por ella dejó
    // «¿Sumas sello?» respondiendo «no tiene tarjeta de sellos» en todos los
    // negocios desde el 27-08.
    const cards = await this.prisma.card.findMany({
      where: {
        tenantId,
        isActive: true,
        type: { in: ['STAMPS', 'POINTS'] },
        // Mismo filtro que en autoStampOnDelivered: el sello manual del
        // negocio tampoco debe caer en una tarjeta de club ni de alianza.
        clubPlanId: null,
        convenioId: null,
      },
    });
    if (!cards.length) {
      return { stamped: false, reason: 'El negocio no tiene tarjeta de sellos activa.', cards: 0 };
    }

    // CANDADO ATÓMICO contra el doble clic.
    //
    // El conteo de arriba es leer-decidir-escribir: dos clics seguidos leían
    // «0 sellos» a la vez y sellaban los dos. El candado es un Event con id
    // DETERMINISTA: la clave primaria garantiza que solo un insert gana, y el
    // otro recibe P2002 sin haber escrito nada. No hace falta columna nueva.
    //
    // El id lleva cuántos reversos tiene el pedido: si soporte reabre un pedido
    // cancelado (su sello se revirtió) se puede volver a sellar UNA vez más,
    // igual que permitía el conteo.
    const candado = `sello-manual:${orderId}:${revertidos}`;
    try {
      await this.prisma.event.create({
        data: {
          id: candado,
          tenantId,
          customerId: order.customerId,
          type: 'order.stamp_manual',
          payload: { orderId },
        },
      });
    } catch (e) {
      if ((e as { code?: string })?.code === 'P2002') {
        return { stamped: false, reason: 'Este pedido ya tenía su sello.', cards: 0 };
      }
      throw e;
    }

    const total = Number(order.total ?? 0);
    let ok = 0;
    for (const card of cards) {
      try {
        await this.applyLoyaltyForCard(card, tenantId, order.customerId, orderId, total);
        ok++;
      } catch (e) {
        this.logger?.warn?.(
          `sello manual falló para card ${card.id}: ${(e as Error).message}`,
        );
      }
    }
    if (!ok) {
      // No se selló nada: se suelta el candado para que «Inténtalo de nuevo»
      // sea verdad. Sin esto el pedido quedaría «ya sellado» sin sello.
      await this.prisma.event
        .deleteMany({ where: { id: candado } })
        .catch(() => undefined);
    }
    return ok
      ? { stamped: true, cards: ok }
      : { stamped: false, reason: 'No se pudo sellar. Inténtalo de nuevo.', cards: 0 };
  }

  private async applyLoyaltyForCard(
    card: {
      id: string;
      type: 'STAMPS' | 'POINTS' | string;
      stampsRequired: number | null;
      autoStampAmount: number;
      pointsPerCurrency: Prisma.Decimal | null;
      status?: string;
    },
    tenantId: string,
    customerId: string,
    orderId: string,
    orderTotal: number,
  ) {
    let pass = await this.prisma.pass.findUnique({
      where: { cardId_customerId: { cardId: card.id, customerId } },
    });
    if (!pass) {
      // Auto-emitir un pass para que el cliente vea la acumulación al instante.
      // FIX 2026-06-18 (scan VALMONT): el qrToken DEBE ser el token corto
      // `QR-<nanoid>` (igual que passes.service.genQrToken), NO un JWT firmado.
      // El JWT de ~200 chars dejaba el PDF417 del pase tan denso que la cámara
      // no lo podía leer (pantalla negra / scan 400). El token corto es
      // inadivinable y el scanner lo busca por qrToken @unique.
      const { nanoid } = await import('nanoid');
      const serial = `CLB-${nanoid(10).toUpperCase()}`;
      const authToken = nanoid(32);
      pass = await this.prisma.pass.create({
        data: {
          tenantId,
          cardId: card.id,
          customerId,
          serialNumber: serial,
          qrToken: `QR-${nanoid(20)}`,
          authToken,
        },
      });
    }

    if (card.type === 'STAMPS') {
      const amount = card.autoStampAmount ?? 1;
      const required = card.stampsRequired ?? 10;
      const newCount = pass.stampsCount + amount;
      const completed = newCount >= required;

      await this.prisma.$transaction([
        this.prisma.stamp.create({
          data: {
            tenantId,
            passId: pass.id,
            customerId,
            orderId,
            action: 'STAMP',
            amount: new Prisma.Decimal(amount),
            // #18 (2026-06-16): el sello auto-otorgado por un pedido debe
            // registrar el monto de la compra (total del pedido) para que
            // alimente revenue/ticket promedio en métricas — antes quedaba null
            // y el pedido no sumaba a la facturación de fidelización.
            purchaseAmount:
              orderTotal > 0 ? new Prisma.Decimal(orderTotal) : undefined,
            note: 'Auto por pedido entregado',
          },
        }),
        this.prisma.pass.update({
          where: { id: pass.id },
          data: {
            stampsCount: newCount,
            lastActivityAt: new Date(),
            status: completed ? 'COMPLETED' : pass.status,
          },
        }),
      ]);

      this.wallet.pushPassUpdate(pass.id).catch(() => null);

      if (completed) {
        this.automations.emit('PASS_COMPLETED', {
          tenantId,
          passId: pass.id,
          customerId,
          cardId: card.id,
        }).catch(() => null);
      }
      return;
    }

    if (card.type === 'POINTS') {
      // Default: 1 punto por cada $1.000 (= 0.001) si no se configuró nada.
      const ratio = Number(card.pointsPerCurrency ?? 0.001);
      if (ratio <= 0 || orderTotal <= 0) return;
      const earned = Math.floor(orderTotal * ratio);
      if (earned <= 0) return;
      const newBalance = Number(pass.pointsBalance) + earned;

      await this.prisma.$transaction([
        this.prisma.stamp.create({
          data: {
            tenantId,
            passId: pass.id,
            customerId,
            orderId,
            action: 'POINTS_ADD',
            amount: new Prisma.Decimal(earned),
            // #18 (2026-06-16): registrar el monto del pedido también en cards
            // de puntos (orderTotal ya es > 0 por el guard de arriba) para que
            // el pedido sume a la facturación/ticket promedio.
            purchaseAmount:
              orderTotal > 0 ? new Prisma.Decimal(orderTotal) : undefined,
            note: `Auto +${earned} pts por pedido (×${ratio} pts/$)`,
          },
        }),
        this.prisma.pass.update({
          where: { id: pass.id },
          data: {
            pointsBalance: new Prisma.Decimal(newBalance),
            lastActivityAt: new Date(),
          },
        }),
      ]);

      this.wallet.pushPassUpdate(pass.id).catch(() => null);
    }
  }

  /**
   * Compensa la fidelización automática de un pedido que se cancela: por cada
   * STAMP/POINTS_ADD que este pedido generó, crea el movimiento inverso
   * (STAMP_REMOVE/POINTS_DEDUCT, mismo orderId) y ajusta el pase. No se borra
   * nada — el historial en Stamp cuenta la película completa.
   *
   * Solo este servicio crea Stamps con orderId, así que filtrar por orderId
   * garantiza que jamás tocamos sellos dados a mano por el negocio.
   *
   * Con el sello movido a DELIVERED esto es sobre todo una red de seguridad:
   * cubre al super admin revirtiendo un entregado a cancelado y a pedidos del
   * flujo viejo (sello en CONFIRMED) que se cancelen después del despliegue.
   */
  private async revertAutoLoyaltyOnCancel(tenantId: string, orderId: string) {
    const given = await this.prisma.stamp.findMany({
      where: { tenantId, orderId, action: { in: ['STAMP', 'POINTS_ADD'] } },
    });
    if (given.length === 0) return;

    // Idempotencia: si el pedido ya tiene reversos no se resta dos veces
    // (p. ej. super admin que re-cancela tras reabrir para soporte).
    const alreadyReverted = await this.prisma.stamp.count({
      where: {
        tenantId,
        orderId,
        action: { in: ['STAMP_REMOVE', 'POINTS_DEDUCT'] },
      },
    });
    if (alreadyReverted > 0) return;

    for (const s of given) {
      const pass = await this.prisma.pass.findUnique({
        where: { id: s.passId },
      });
      if (!pass) continue;
      const amount = Number(s.amount);

      if (s.action === 'STAMP') {
        const card = await this.prisma.card.findUnique({
          where: { id: pass.cardId },
          select: { stampsRequired: true },
        });
        const required = card?.stampsRequired ?? 10;
        // Piso 0: si el negocio ya restó a mano no dejamos el contador negativo.
        const newCount = Math.max(0, pass.stampsCount - amount);
        await this.prisma.$transaction([
          this.prisma.stamp.create({
            data: {
              tenantId,
              passId: pass.id,
              customerId: s.customerId,
              orderId,
              action: 'STAMP_REMOVE',
              amount: s.amount,
              note: 'Reverso automático: pedido cancelado',
            },
          }),
          // El monto de la compra deja de existir: se anula en el sello
          // original para que ninguna métrica de facturación lo siga sumando.
          // El valor queda documentado en el propio pedido (Order.total).
          this.prisma.stamp.update({
            where: { id: s.id },
            data: { purchaseAmount: null },
          }),
          this.prisma.pass.update({
            where: { id: pass.id },
            data: {
              stampsCount: newCount,
              lastActivityAt: new Date(),
              // Si ESTE sello fue el que completó el cartón, reabrimos el pase.
              // Si el premio ya se canjeó, el canje queda en el historial y el
              // negocio decide caso a caso — no intentamos deshacer un REDEEM.
              status:
                pass.status === 'COMPLETED' && newCount < required
                  ? 'ACTIVE'
                  : pass.status,
            },
          }),
        ]);
      } else {
        // Piso 0: si el cliente ya gastó los puntos no dejamos saldo negativo;
        // preferimos absorber la diferencia a cobrarle deuda por una promo.
        const newBalance = Math.max(0, Number(pass.pointsBalance) - amount);
        await this.prisma.$transaction([
          this.prisma.stamp.create({
            data: {
              tenantId,
              passId: pass.id,
              customerId: s.customerId,
              orderId,
              action: 'POINTS_DEDUCT',
              amount: s.amount,
              note: 'Reverso automático: pedido cancelado',
            },
          }),
          this.prisma.stamp.update({
            where: { id: s.id },
            data: { purchaseAmount: null },
          }),
          this.prisma.pass.update({
            where: { id: pass.id },
            data: {
              pointsBalance: new Prisma.Decimal(newBalance),
              lastActivityAt: new Date(),
            },
          }),
        ]);
      }

      this.wallet.pushPassUpdate(pass.id).catch(() => null);
    }
  }

  /**
   * Decrementa stock de cada producto pedido. Solo afecta a productos con
   * `stock` no-null (con tracking de inventario activo). Si llega a 0,
   * marca el producto como `isAvailable: false`.
   */
  private async decrementStock(items: Array<{ productId: string; qty: number }>) {
    if (!items || items.length === 0) return;
    // Agrupar cantidades por productId
    const totals = new Map<string, number>();
    for (const it of items) {
      totals.set(it.productId, (totals.get(it.productId) ?? 0) + (it.qty ?? 0));
    }
    for (const [productId, qty] of totals) {
      try {
        // UNA SOLA SENTENCIA QUE RESTA EN LA BASE.
        //
        // Antes: leer el stock, restar en memoria y escribir el resultado. Dos
        // pedidos simultáneos del mismo producto con 5 unidades leían los dos
        // «5» y escribían los dos «4»: se vendían dos y el inventario bajaba
        // una, y con la última unidad entraban los dos pedidos.
        //
        // En Postgres las expresiones del SET ven la fila de ANTES del UPDATE,
        // así que `stock - qty` es el mismo valor en las dos columnas; y el
        // bloqueo de fila hace que el segundo UPDATE reste sobre lo que dejó el
        // primero. `stock IS NOT NULL` = solo productos con inventario activo,
        // como antes. Los ids `promo:<id>` no casan con ninguna fila.
        await this.prisma.$executeRaw`
          UPDATE "Product"
          SET stock = GREATEST(stock - ${qty}, 0),
              "isAvailable" = CASE WHEN stock - ${qty} > 0 THEN "isAvailable" ELSE false END
          WHERE id = ${productId} AND stock IS NOT NULL
        `;
      } catch {
        /* noop */
      }
    }
  }
}
