import { negocioSuspendido, type PrismaParaSuspension } from '../common/negocio/negocio-suspendido';
import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AutomationRunStatus, ChannelType } from '@prisma/client';
import { PrismaService } from '../common/prisma/prisma.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { ChannelsService } from '../channels/channels.service';
import { WalletService } from '../wallet/wallet.service';
import { GrowBusinessService } from '../integrations/grow-business.service';
import { plantillaEnIdioma } from './plantillas-en-ingles';
import { fechaLocal, horaLocal, restarDias } from './hora-local';
import {
  BIENVENIDA_CADUCA_MS,
  BIENVENIDA_PENDIENTE,
  GOOGLE_MARGEN_MS,
  paseListoParaBienvenida,
} from './bienvenida-en-espera';
import { FlujosService } from './flujo/flujos.service';

export type AutomationEvent =
  | 'STAMP_ADDED'
  | 'POINTS_REACHED'
  | 'INACTIVITY'
  | 'GEO_ENTER'
  | 'REWARD_REDEEMED'
  | 'PASS_CREATED'
  | 'PASS_COMPLETED'
  | 'ORDER_CREATED'
  | 'ORDER_CONFIRMED'
  | 'ORDER_DELIVERED'
  | 'ORDER_RATED'
  | 'BIRTHDAY'
  | 'NEAR_REWARD'
  | 'COUPON_REDEEMED';

export type Trigger = { type: AutomationEvent; days?: number };
export type Condition = { field: string; op: 'eq' | 'gt' | 'lt' | 'in' | 'contains'; value: any };
export type Action =
  | { type: 'SEND_WHATSAPP_LINK'; templateId?: string; body: string }
  | { type: 'SEND_SMS'; body: string }
  | { type: 'SEND_WHATSAPP'; body: string }
  | { type: 'SEND_PUSH'; title: string; body: string }
  | { type: 'ADD_STAMPS'; cardId?: string; amount: number }
  | { type: 'APPLY_PROMO'; promoId: string };

/**
 * Qué pasó con un envío. Las reglas de un paso lo ignoran; los flujos lo
 * guardan en su historial para que el negocio vea por qué un mensaje no salió.
 */
export type ResultadoEnvio = {
  estado: 'sent' | 'skipped' | 'failed' | 'scheduled';
  motivo?: string;
  destinatario?: string;
  entregados?: number;
};

export type RuleDto = {
  name: string;
  description?: string;
  trigger: Trigger;
  conditions?: Condition[];
  actions: Action[];
  isActive?: boolean;
};

// ===== Fase B: workflows multipaso (secuencia con esperas) =====
export type WorkflowStep =
  | { type: 'SEND_SMS'; body: string }
  | { type: 'SEND_WHATSAPP'; body: string }
  | { type: 'SEND_PUSH'; title: string; body: string }
  | { type: 'WAIT'; unit: 'minutes' | 'hours' | 'days'; amount: number };

export type WorkflowDto = {
  name: string;
  description?: string;
  triggerType: AutomationEvent;
  triggerDays?: number;
  steps: WorkflowStep[];
  isActive?: boolean;
};

@Injectable()
export class AutomationsService {
  private logger = new Logger(AutomationsService.name);
  constructor(
    private prisma: PrismaService,
    private channels: ChannelsService,
    private wallet: WalletService,
    private growBusiness: GrowBusinessService,
    @Inject(forwardRef(() => FlujosService))
    private flujos: FlujosService,
  ) {}

  // ========== CRUD ==========

  private tid(user: AuthUser, override?: string) {
    if (user.role === 'SUPER_ADMIN') {
      if (!override) throw new ForbiddenException('tenantId required');
      return override;
    }
    if (!user.tenantId) throw new ForbiddenException();
    return user.tenantId;
  }

  async list(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.automationRule.findMany({
      where: { tenantId: tid },
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(user: AuthUser, dto: RuleDto, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.automationRule.create({
      data: {
        tenantId: tid,
        name: dto.name,
        description: dto.description ?? '',
        trigger: dto.trigger as any,
        conditions: (dto.conditions ?? []) as any,
        actions: dto.actions as any,
        isActive: dto.isActive ?? true,
      },
    });
  }

  async update(user: AuthUser, id: string, dto: Partial<RuleDto>) {
    const r = await this.prisma.automationRule.findUnique({ where: { id } });
    if (!r) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && r.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    return this.prisma.automationRule.update({
      where: { id },
      data: {
        ...dto,
        trigger: dto.trigger ? (dto.trigger as any) : undefined,
        conditions: dto.conditions ? (dto.conditions as any) : undefined,
        actions: dto.actions ? (dto.actions as any) : undefined,
      },
    });
  }

  async remove(user: AuthUser, id: string) {
    const r = await this.prisma.automationRule.findUnique({ where: { id } });
    if (!r) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && r.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    await this.prisma.automationRule.delete({ where: { id } });
    return { ok: true };
  }

  // ========== Workflows multipaso (Fase B) — CRUD ==========

  async listWorkflows(user: AuthUser, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.automationWorkflow.findMany({
      where: { tenantId: tid },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createWorkflow(user: AuthUser, dto: WorkflowDto, override?: string) {
    const tid = this.tid(user, override);
    return this.prisma.automationWorkflow.create({
      data: {
        tenantId: tid,
        name: dto.name,
        description: dto.description ?? '',
        triggerType: dto.triggerType,
        triggerDays: dto.triggerDays ?? null,
        steps: (dto.steps ?? []) as any,
        isActive: dto.isActive ?? false,
      },
    });
  }

  async updateWorkflow(user: AuthUser, id: string, dto: Partial<WorkflowDto>) {
    const wf = await this.prisma.automationWorkflow.findUnique({ where: { id } });
    if (!wf) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && wf.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    return this.prisma.automationWorkflow.update({
      where: { id },
      data: {
        name: dto.name ?? undefined,
        description: dto.description ?? undefined,
        triggerType: dto.triggerType ?? undefined,
        triggerDays: dto.triggerDays === undefined ? undefined : dto.triggerDays,
        steps: dto.steps ? (dto.steps as any) : undefined,
        isActive: dto.isActive === undefined ? undefined : dto.isActive,
      },
    });
  }

  async removeWorkflow(user: AuthUser, id: string) {
    const wf = await this.prisma.automationWorkflow.findUnique({ where: { id } });
    if (!wf) throw new NotFoundException();
    if (user.role !== 'SUPER_ADMIN' && wf.tenantId !== user.tenantId) {
      throw new ForbiddenException();
    }
    await this.prisma.automationWorkflow.delete({ where: { id } });
    return { ok: true };
  }

  // ========== Motor de eventos ==========

  /**
   * Llamado por otros módulos cuando ocurre un evento.
   * Busca reglas activas que matcheen y ejecuta sus acciones.
   * En MVP corre síncrono; en producción se mueve a BullMQ worker.
   */
  async emit(eventType: AutomationEvent, payload: any) {
    const rules = await this.prisma.automationRule.findMany({
      where: {
        tenantId: payload.tenantId,
        isActive: true,
      },
    });

    for (const rule of rules) {
      const trigger = rule.trigger as Trigger;
      if (trigger.type !== eventType) continue;

      const conditions = (rule.conditions as Condition[]) ?? [];
      const ok = conditions.every((c) => this.matchCondition(c, payload));
      if (!ok) {
        await this.logRun(rule.id, payload, 'SKIPPED');
        continue;
      }

      try {
        for (const action of rule.actions as Action[]) {
          await this.executeAction(action, payload, rule.id, {
            soloPush: eventType === 'PASS_CREATED',
          });
        }
        await this.logRun(rule.id, payload, 'SUCCESS');
        await this.prisma.automationRule.update({
          where: { id: rule.id },
          data: {
            stats: {
              ...((rule.stats as any) ?? {}),
              runs: (((rule.stats as any)?.runs as number) ?? 0) + 1,
              lastRunAt: new Date().toISOString(),
            },
          },
        });
      } catch (e: any) {
        this.logger.error(`Rule ${rule.id} failed: ${e.message}`);
        await this.logRun(rule.id, payload, 'FAILED', e.message);
      }
    }

    // Además de las reglas de un paso, el evento puede INSCRIBIR al cliente en
    // los flujos del negocio (constructor visual). Best-effort: un fallo aquí
    // no puede tumbar el sellado ni el alta que emitió el evento.
    await this.flujos.inscribirPorEvento(eventType, payload).catch((e) =>
      this.logger.warn(`inscribirPorEvento(${eventType}) falló: ${e?.message}`),
    );
  }

  /** ¿Hay por dónde mandarle SMS/WhatsApp a un cliente de este negocio? */
  async tieneLineaSms(tenantId: string): Promise<boolean> {
    return !!(await this.resolveCustomerSmsCreds(tenantId));
  }

  // El motor de flujos (inscripción, tick y pasos) vive en
  // `flujo/flujos.service.ts` desde 2026-11-24. El de antes —cron de 5 min que
  // recorría la lista `steps`— se quitó en vez de convivir: dos crons
  // avanzando las mismas inscripciones mandarían cada paso dos veces.

  private matchCondition(c: Condition, payload: any): boolean {
    const v = (payload as any)[c.field];
    switch (c.op) {
      case 'eq':
        return v === c.value;
      case 'gt':
        return Number(v) > Number(c.value);
      case 'lt':
        return Number(v) < Number(c.value);
      case 'in':
        return Array.isArray(c.value) && c.value.includes(v);
      case 'contains':
        return typeof v === 'string' && v.includes(c.value);
      default:
        return false;
    }
  }

  private async executeAction(
    action: Action,
    payload: any,
    ruleId: string,
    opts: { soloPush?: boolean } = {},
  ): Promise<ResultadoEnvio> {
    const tenantId = payload.tenantId;
    const customerId = payload.customerId;

    // La BIENVENIDA a la tarjeta es solo push (Javier, 2026-11-09, tras un SMS de
    // bienvenida a un cliente de Exentrix). Un «Enviar SMS» añadido a la regla
    // sale por la línea de la MARCA si el negocio no tiene la suya: un número
    // que no es del negocio, a costa de la marca, a alguien que solo se inscribió. Lo que se configure en el panel
    // no puede saltarse esto: se descarta aquí, en el único sitio que envía.
    if (
      opts.soloPush &&
      (action.type === 'SEND_SMS' ||
        action.type === 'SEND_WHATSAPP' ||
        action.type === 'SEND_WHATSAPP_LINK')
    ) {
      this.logger.warn(
        `${action.type} (rule ${ruleId}) descartado: la bienvenida a la tarjeta solo sale por push`,
      );
      return { estado: 'skipped', motivo: 'alta_solo_push' };
    }

    // Negocio suspendido: ninguna automatización ni paso de flujo le escribe a
    // sus clientes (cumpleaños, «te extrañamos», sellos…). Es el único sitio
    // que envía, así que cubre reglas, crons y flujos. Ver `negocio-suspendido.ts`.
    // Solo los ENVÍOS: un sello de bienvenida no es un mensaje.
    if (
      String(action.type).startsWith('SEND_') &&
      (await negocioSuspendido(this.prisma as unknown as PrismaParaSuspension, tenantId))
    ) {
      return { estado: 'skipped', motivo: 'negocio_suspendido' };
    }

    switch (action.type) {
      case 'SEND_WHATSAPP_LINK': {
        const body = await this.renderTemplate(action.body, payload);
        await this.channels.enqueueMessage({
          tenantId,
          customerId,
          channel: ChannelType.WHATSAPP_LINK,
          body,
          ruleId,
          templateId: action.templateId,
          metadata: { trigger: payload },
        });
        return { estado: 'sent' };
      }
      // SMS / WhatsApp server-side vía Grow Business. AISLAMIENTO POR MARCA:
      // se envía desde las creds propias del negocio, o si no tiene, desde la
      // subcuenta GHL de SU marca blanca. NUNCA cae a Clubify ni a otra marca;
      // sin creds → no se envía (se registra y sigue).
      case 'SEND_SMS':
      case 'SEND_WHATSAPP': {
        if (!customerId) {
          this.logger.warn(
            `${action.type} (rule ${ruleId}) sin customerId — se omite`,
          );
          return { estado: 'skipped', motivo: 'sin_cliente' };
        }
        const customer = await this.prisma.customer.findUnique({
          where: { id: customerId },
          select: { phone: true },
        });
        const phone = customer?.phone?.trim();
        if (!phone) {
          this.logger.warn(
            `${action.type} (rule ${ruleId}) cliente sin teléfono — se omite`,
          );
          return { estado: 'skipped', motivo: 'sin_telefono' };
        }
        const creds = await this.resolveCustomerSmsCreds(tenantId);
        if (!creds) {
          this.logger.warn(
            `${action.type} (rule ${ruleId}) el negocio no tiene línea propia de Grow Business — se omite`,
          );
          return { estado: 'skipped', motivo: 'canal_no_disponible' };
        }
        const body = await this.renderTemplate(action.body, payload);
        // `destinatarioSinVerificar`: este teléfono es el del CLIENTE, y el
        // cliente pudo crearse desde una ruta pública —un alta por QR, un
        // pedido— con el número que quisiera quien la llamó. Sin la marca, el
        // tope no se aplicaba y las automatizaciones eran la puerta de al lado
        // para el mismo abuso que se cerró en las reservas: mandar mensajes a
        // un tercero desde el remitente del negocio y a su costa.
        const ctxEnvio = {
          tenantId,
          feature: 'automations',
          destinatarioSinVerificar: true,
        };
        const r: any =
          action.type === 'SEND_SMS'
            ? await this.growBusiness.sendSmsWithCreds(creds, phone, body, ctxEnvio)
            : await this.growBusiness.sendWhatsAppWithCreds(
                { locationId: creds.locationId, apiKey: creds.apiKey },
                phone,
                body,
                ctxEnvio,
              );
        return r?.ok === false
          ? { estado: 'failed', motivo: String(r?.message ?? 'error'), destinatario: phone }
          : { estado: 'sent', destinatario: phone };
      }
      case 'SEND_PUSH': {
        // FIX: antes de Fase C+5, las plantillas con {{customerName}},
        // {{businessName}}, {{cardName}}, {{rewardText}}, etc. se guardaban
        // verbatim — el cliente recibía el push con `{{customerName}}` literal.
        let title = (await this.renderTemplate(action.title, payload))?.trim() ?? '';
        const body = await this.renderTemplate(action.body, payload);
        // Título vacío (el panel deja guardar la acción así): el push salía sin
        // cabecera y en el historial del negocio era una fila en blanco que no
        // se sabía qué era (Sugar Kiss, 2026-12-07). Se firma con el negocio.
        if (!title) {
          const t = await this.prisma.tenant.findUnique({
            where: { id: tenantId },
            select: { brandName: true, name: true },
          });
          title = t?.brandName?.trim() || t?.name || '';
        }

        // CRÍTICO (cumpleaños / inactividad / cerca-recompensa, etc.):
        // el push de una automatización es INDIVIDUAL — debe llegar SOLO
        // al pase del cliente que disparó el evento, NUNCA a todas las
        // wallets del tenant. Si por algún motivo no hay customerId, NO
        // hacemos broadcast: registramos y salimos para no felicitar a
        // todos los clientes.
        if (!customerId) {
          this.logger.warn(
            `SEND_PUSH (rule ${ruleId}) sin customerId — se omite para evitar broadcast`,
          );
          await this.prisma.notification.create({
            data: {
              tenantId,
              title,
              body,
              triggerType: 'AUTOMATION',
              sentAt: new Date(),
              stats: { targeted: 0, skipped: 'no-customer' },
            },
          });
          return { estado: 'skipped', motivo: 'sin_cliente' };
        }

        // BIENVENIDA: no se empuja ahora. El pase se acaba de crear y todavía
        // no está en ningún Wallet: el push no llegaba a nadie (Burrata,
        // 2026-11-16 — ver `bienvenida-en-espera.ts`). Nace en espera, SIN
        // `sentAt` para que el .pkpass que descarga el cliente no la traiga
        // ya puesta, y `entregarBienvenidasEnEspera` la envía en cuanto la
        // tarjeta está instalada.
        if (opts.soloPush) {
          await this.prisma.notification.create({
            data: {
              tenantId,
              customerId,
              title,
              body,
              triggerType: 'AUTOMATION',
              sentAt: null,
              stats: { customerId, pendiente: BIENVENIDA_PENDIENTE, ruleId },
            },
          });
          return { estado: 'scheduled', motivo: 'espera_instalacion' };
        }

        // ORDEN IMPORTANTE: creamos la Notification ANTES de pushear. El pase
        // Apple, al re-armarse en pushPassUpdate, lee la ÚLTIMA Notification del
        // cliente para el campo `lastMessage` (lockscreen). Si la creáramos
        // después, el iPhone mostraría el mensaje ANTERIOR, no este saludo.
        // DESTINATARIO individual (customerId) → el pase de OTROS clientes nunca
        // muestra este saludo personalizado.
        const notif = await this.prisma.notification.create({
          data: {
            tenantId,
            customerId,
            title,
            body,
            triggerType: 'AUTOMATION',
            sentAt: new Date(),
            stats: { customerId },
          },
        });

        // Pases ACTIVOS de ESTE cliente. El push se hace pase por pase:
        // nunca toca los pases de otros clientes.
        const passes = await this.prisma.pass.findMany({
          where: {
            tenantId,
            customerId,
            status: 'ACTIVE',
          },
          select: { id: true },
        });
        const delivered = await this.empujarAPases(
          passes.map((x) => x.id),
          title,
          body,
          ruleId,
        );
        await this.prisma.notification.update({
          where: { id: notif.id },
          data: { stats: { targeted: passes.length, delivered, customerId } },
        });
        if (delivered > 0) return { estado: 'sent', entregados: delivered };
        return {
          estado: 'skipped',
          motivo: passes.length ? 'sin_wallet' : 'sin_tarjeta',
          entregados: 0,
        };
      }
      case 'ADD_STAMPS': {
        // Añade sellos al pase del customer (de la tarjeta indicada o la primera del tenant)
        if (!customerId) break;
        /**
         * CUÁNTOS SELLOS. Sin esto, `increment: undefined`.
         *
         * EL FALLO (Chillin Sports & Wings, 2026-09-18): «no se le está dando
         * el sello automático al cliente». El panel guardaba la acción sin
         * `amount` al cambiarle el tipo, y en producción quedó
         * `{"body":"","type":"ADD_STAMPS","title":""}`. El panel ya no puede
         * guardar eso, pero las reglas que YA están guardadas así siguen ahí:
         * sin este respaldo, seguirían sin dar un sello hasta que alguien
         * vuelva a abrir y guardar cada una.
         */
        const cuantos = Math.max(1, Math.round(Number(action.amount) || 1));
        // clubPlanId/convenioId: null en el fallback — las tarjetas de CLUB y de
        // ALIANZA también son type STAMPS; sin el filtro, una automatización sin
        // cardId explícito le sumaría "sellos" al saldo de la membresía de club
        // o a la tarjeta de la empresa aliada, donde el contador no significa
        // nada y el cliente vería subir un número que no le sirve.
        // El filtro estaba SOLO en el fallback de abajo. Con `cardId` explícito
        // se cargaba la tarjeta a pelo —sin mirar el tenant siquiera— y si esa
        // tarjeta era la plantilla de un plan de club, la automatización le
        // SUMABA cupo al socio: sin `ClubConsumo`, sin tope y sin rastro. Media
        // puerta cerrada es una puerta abierta.
        const card =
          (action.cardId &&
            (await this.prisma.card.findFirst({
              where: {
                id: action.cardId,
                tenantId,
                clubPlanId: null,
                convenioId: null,
              },
            }))) ||
          (await this.prisma.card.findFirst({
            where: {
              tenantId,
              type: 'STAMPS',
              isActive: true,
              clubPlanId: null,
              convenioId: null,
            },
          }));
        // Los `break` de aquí abajo eran mudos: la regla se marcaba SUCCESS
        // igual, así que el panel le decía al negocio que su automatización
        // funcionaba mientras no daba un solo sello. Ahora dicen por qué.
        if (!card) {
          this.logger.warn(
            `ADD_STAMPS sin tarjeta de sellos (tenant ${tenantId}): el negocio no tiene ninguna activa, o la elegida es de club/alianza.`,
          );
          break;
        }
        const pass = await this.prisma.pass.findUnique({
          where: { cardId_customerId: { cardId: card.id, customerId } },
        });
        if (!pass) {
          this.logger.warn(
            `ADD_STAMPS sin pase (tenant ${tenantId}, tarjeta ${card.id}): el cliente se inscribió en otra tarjeta. Elige la tarjeta en la automatización.`,
          );
          break;
        }
        await this.prisma.$transaction([
          this.prisma.stamp.create({
            data: {
              tenantId,
              passId: pass.id,
              customerId,
              action: 'STAMP',
              amount: cuantos,
              note: 'Por automation',
            },
          }),
          this.prisma.pass.update({
            where: { id: pass.id },
            data: { stampsCount: { increment: cuantos } },
          }),
        ]);
        // EL PASE HAY QUE REFRESCARLO. El sellado normal lo hace
        // (`stamps.service.ts`); esto no, así que el sello entraba en la base y
        // el cliente seguía viendo su tarjeta en cero — que para él es
        // exactamente lo mismo que si no se le hubiera dado.
        this.wallet.pushPassUpdate(pass.id).catch(() => null);
        return { estado: 'sent' };
      }
      case 'APPLY_PROMO':
        // Stub — en MVP las promos se aplican automáticamente al cart, no por rule
        break;
    }
    return { estado: 'skipped', motivo: 'sin_efecto' };
  }

  /**
   * Puerta de los flujos visuales al único sitio que envía. Que pasen por aquí
   * y no por un envío propio es lo que mantiene para ellos las mismas reglas:
   * aislamiento por marca en SMS, push solo al pase de ESE cliente, bienvenida
   * en espera hasta que la tarjeta está instalada, tope a números públicos.
   */
  enviarDesdeFlujo(
    action: Action,
    payload: any,
    ruleId: string,
    opts: { soloPush?: boolean } = {},
  ): Promise<ResultadoEnvio> {
    return this.executeAction(action, payload, ruleId, opts);
  }

  /**
   * Credenciales Grow Business para enviar SMS/WhatsApp de una automatización:
   * SOLO las propias del negocio. Sin ellas → null y no sale nada.
   *
   * Antes caía a la subcuenta de la MARCA, que para Clubify es su propia línea
   * («Clubify Oficial», `ANHzFDaLU8zKeA3nFCBk`): las automatizaciones de
   * Extreme House («sigue sumando sellos», ×3 por sello) y PRIMOR
   * (cumpleaños, «te extrañamos») salían por el WhatsApp y el SMS de Clubify
   * hacia los clientes finales de esos negocios — ~300 mensajes en 30 días.
   * Javier, 2026-12-24: «eso es un grave error». Misma regla que la emisión
   * y las citas: un negocio no le escribe a sus clientes por una línea ajena.
   */
  private async resolveCustomerSmsCreds(tenantId: string): Promise<{
    locationId: string;
    apiKey: string;
    switchNumber: number | null;
  } | null> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        growBusinessLocationId: true,
        growBusinessApiKey: true,
        growBusinessSwitchNumber: true,
      },
    });
    if (tenant?.growBusinessLocationId && tenant.growBusinessApiKey) {
      return {
        locationId: tenant.growBusinessLocationId,
        apiKey: tenant.growBusinessApiKey,
        switchNumber: tenant.growBusinessSwitchNumber ?? null,
      };
    }
    return null;
  }

  private async renderTemplate(body: string, payload: any) {
    if (!body) return body;
    let out = body;

    // Lookups async desde DB (legacy {{nombre}} y {{order_*}})
    if (payload.customerId && /\{\{(nombre|customer\.fullName)\}\}/.test(out)) {
      const c = await this.prisma.customer.findUnique({
        where: { id: payload.customerId },
      });
      out = out.replace(
        /\{\{nombre\}\}|\{\{customer\.fullName\}\}/g,
        c?.fullName ?? '',
      );
    }
    if (payload.orderId && /\{\{order_(code|total)\}\}/.test(out)) {
      const o = await this.prisma.order.findUnique({
        where: { id: payload.orderId },
      });
      out = out
        .replace(/\{\{order_code\}\}/g, o?.code ?? '')
        .replace(/\{\{order_total\}\}/g, String(Number(o?.total ?? 0)));
    }

    // Sustitución genérica de cualquier {{key}} o {{a.b}} contra el payload.
    // Cubre {{customerName}}, {{businessName}}, {{cardName}}, {{remaining}},
    // {{rewardText}} y cualquier campo nuevo que se agregue al payload sin
    // tener que mantener una whitelist.
    out = out.replace(/\{\{([\w.]+)\}\}/g, (raw, key: string) => {
      const value = key
        .split('.')
        .reduce<any>((obj, k) => (obj == null ? undefined : obj[k]), payload);
      return value === undefined || value === null ? raw : String(value);
    });

    return out;
  }

  /**
   * Empuja un mensaje a estos pases (uno por uno, nunca a pases de otros
   * clientes). Devuelve cuántos dispositivos lo recibieron: Apple cuenta sus
   * envíos y Google solo si de verdad salió.
   */
  private async empujarAPases(
    passIds: string[],
    title: string,
    body: string,
    ruleId: string,
  ): Promise<number> {
    let delivered = 0;
    for (const id of passIds) {
      try {
        await this.prisma.pass.update({
          where: { id },
          data: { lastActivityAt: new Date() },
        });
        // Texto ya renderizado: Apple lo muestra vía `lastMessage` (scopeado
        // al cliente) y Google lo usa en el addMessage.
        const r = await this.wallet.pushPassUpdate(id, {
          message: { header: title, body },
        });
        delivered += (r?.sent ?? 0) + (r?.google?.ok ? 1 : 0);
      } catch (e) {
        this.logger.warn(
          `SEND_PUSH pass ${id} (rule ${ruleId}) falló: ${(e as Error).message}`,
        );
      }
    }
    return delivered;
  }

  /**
   * Cron (cada minuto): entrega las bienvenidas en espera cuya tarjeta ya está
   * en el Wallet (`paseListoParaBienvenida`). Reclamo atómico por `sentAt`
   * null: dos instancias o dos ticks no la envían dos veces. Pasadas 48 h sin
   * instalar, no se envía.
   */
  @Cron('* * * * *')
  async entregarBienvenidasEnEspera() {
    const ahora = new Date();
    // Solo las que YA tienen a quién llegar, filtrado en la base. Antes se
    // traían las 100 más viejas en espera y se miraba una por una: las de
    // clientes que nunca instalan (la mayoría de las pendientes) ocupaban esas
    // 100 plazas, y una bienvenida lista podía quedarse fuera de la tanda hasta
    // que las viejas caducaran (máximo medido: 30 h de retraso). Además era una
    // consulta por pendiente cada minuto. La regla de «lista» es la misma que
    // `paseListoParaBienvenida`, que se sigue aplicando abajo.
    const listas = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT n.id FROM "Notification" n
      WHERE n."triggerType" = 'AUTOMATION' AND n."sentAt" IS NULL
        AND n."createdAt" >= ${new Date(ahora.getTime() - BIENVENIDA_CADUCA_MS)}
        AND n.stats->>'pendiente' = ${BIENVENIDA_PENDIENTE}
        AND n."customerId" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM "Pass" p
          WHERE p."tenantId" = n."tenantId" AND p."customerId" = n."customerId"
            AND p.status = 'ACTIVE'
            AND (
              EXISTS (SELECT 1 FROM "WalletDevice" d WHERE d."passId" = p.id)
              OR (p."walletPlatform" = 'GOOGLE'
                  AND p."walletInstalledAt" <= ${new Date(ahora.getTime() - GOOGLE_MARGEN_MS)})
            )
        )
      ORDER BY n."createdAt" ASC
      LIMIT 100`;
    if (!listas.length) return;
    const pendientes = await this.prisma.notification.findMany({
      where: { id: { in: listas.map((x) => x.id) } },
      select: { id: true, tenantId: true, customerId: true, title: true, body: true, stats: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const n of pendientes) {
      if (!n.customerId) continue;
      try {
        const pases = await this.prisma.pass.findMany({
          where: { tenantId: n.tenantId, customerId: n.customerId, status: 'ACTIVE' },
          select: {
            id: true,
            walletPlatform: true,
            walletInstalledAt: true,
            _count: { select: { walletDevices: true } },
          },
        });
        const listos = pases.filter((x) =>
          paseListoParaBienvenida(
            {
              walletPlatform: x.walletPlatform,
              walletInstalledAt: x.walletInstalledAt,
              dispositivosApple: x._count.walletDevices,
            },
            ahora,
          ),
        );
        if (!listos.length) continue;
        // `sentAt` ANTES de empujar: el .pkpass que Apple pide tras el push
        // lee la última notificación enviada para su `lastMessage`.
        const reclamo = await this.prisma.notification.updateMany({
          where: { id: n.id, sentAt: null },
          data: { sentAt: new Date() },
        });
        if (reclamo.count !== 1) continue;
        const ruleId = String((n.stats as any)?.ruleId ?? 'bienvenida');
        const delivered = await this.empujarAPases(
          listos.map((x) => x.id),
          n.title,
          n.body,
          ruleId,
        );
        await this.prisma.notification.update({
          where: { id: n.id },
          data: {
            stats: {
              customerId: n.customerId,
              targeted: listos.length,
              delivered,
              entregadaTrasInstalar: true,
            },
          },
        });
      } catch (e) {
        this.logger.warn(`bienvenida en espera ${n.id} falló: ${(e as Error).message}`);
      }
    }
  }

  private logRun(
    ruleId: string,
    payload: any,
    status: AutomationRunStatus,
    error?: string,
  ) {
    return this.prisma.automationRun.create({
      data: {
        ruleId,
        eventPayload: payload,
        status,
        error,
      },
    });
  }

  // ========== Crons diarios ==========

  /**
   * A qué hora LOCAL del negocio sale cada cron diario, y cuántas horas se
   * sigue intentando después.
   *
   * La VENTANA no es un lujo: comparar `=== hora` es un punto exacto y sin
   * recuperación. Si el proceso no está vivo en el minuto 0 de esa hora —un
   * despliegue (el healthcheck admite hasta 600 s), un crash, un OOM— esos
   * negocios pierden el día entero. Ese agujero ya existía antes, pero caía a
   * las 3am, cuando nadie despliega; ahora cae a las 8 de la mañana, que es
   * justo cuando se despliega. Con la ventana, el tick de las 9 recoge lo que
   * no salió a las 8.
   *
   * La ventana NO puede cruzar la medianoche con esta comparación (8+4=12 y
   * 9+4=13 se quedan dentro del día). Si alguien mueve estas horas cerca de
   * las 20:00, hay que pasar a aritmética modular.
   */
  private static readonly HORA_CUMPLEANOS = 8;
  private static readonly HORA_INACTIVIDAD = 9;
  private static readonly VENTANA_HORAS = 4;

  /**
   * Negocios que AHORA MISMO están dentro de la ventana en SU zona horaria.
   *
   * Antes esto no existía: los crons estaban clavados a una hora UTC y el
   * servidor va en UTC, así que a Bogotá le salían a las 3am y a las 4am. Ver
   * `hora-local.ts` para el detalle y los números de producción.
   */
  private async negociosEnSuVentana(horaObjetivo: number, ahora: Date) {
    const negocios = await this.prisma.tenant.findMany({
      select: { id: true, brandName: true, timezone: true },
    });
    const fin = horaObjetivo + AutomationsService.VENTANA_HORAS;
    return negocios.filter((t) => {
      const h = horaLocal(ahora, t.timezone);
      return h >= horaObjetivo && h < fin;
    });
  }

  /**
   * Reclama el día local de un negocio para un cron diario. Devuelve true solo
   * si ES ESTA corrida la que se lo lleva.
   *
   * UPDATE condicional mirando el `count`, igual que con las notificaciones
   * programadas. El candado vive en la BASE y no en memoria porque en memoria
   * no sobrevive a lo que de verdad pasa en producción:
   *
   *  - En cada DESPLIEGUE hay dos procesos a la vez. Railway mantiene el
   *    contenedor viejo hasta que el nuevo pasa el healthcheck, y durante ese
   *    solape los dos tienen el cron armado, cada uno con su propia memoria.
   *    Si el solape cruza el minuto 0 de la hora local de un negocio, con un
   *    candado en memoria el saludo sale DOBLE.
   *  - El día que `numReplicas` pase de 1 (hoy no está fijado, o sea 1 por
   *    defecto), saldría doble todos los días.
   *
   * El `OR` con null es explícito a propósito: `{ not: valor }` sobre una
   * columna nullable no siempre casa las filas a NULL, y son justo las de
   * todos los negocios el primer día tras aplicar la migración.
   */
  private async reclamarDiaLocal(
    campo: 'ultimoCronCumpleanos' | 'ultimoCronInactividad',
    tenantId: string,
    diaLocal: string,
  ): Promise<boolean> {
    // `any` acotado: Prisma no tipa un nombre de columna dinámico.
    const where: any = {
      id: tenantId,
      OR: [{ [campo]: null }, { [campo]: { not: diaLocal } }],
    };
    const claim = await this.prisma.tenant.updateMany({
      where,
      data: { [campo]: diaLocal } as any,
    });
    return claim.count === 1;
  }

  /**
   * AL DESPLEGAR O HACER ROLLBACK DE ESTOS DOS CRONS — LEER ANTES.
   *
   * El candado de arriba solo coordina procesos que corren ESTE código. No
   * puede ver al cron viejo, que disparaba a hora UTC fija (`0 8 * * *` y
   * `0 9 * * *`). Si en un mismo día natural corren el viejo Y el nuevo, todo
   * sale DOS veces: el viejo a las 08/09 UTC y el nuevo a las 8/9 locales.
   * `emit()` no tiene dedup por cliente y día, así que se duplicarían TODOS
   * los cumpleaños y todos los «te extrañamos» de todos los negocios.
   *
   * La franja segura NO es «después de las 15:00 UTC» — esa cuenta salía de
   * mirar solo el principio de la ventana. Con la ventana de 4 horas, Colombia
   * (UTC-5) tiene ticks hasta las 16-17 UTC, y México, Guatemala y Tegucigalpa
   * (UTC-6) hasta las 18. Desplegar a las 15:10 hace que el tick de las 16:00
   * reclame las filas que siguen a NULL y vuelva a mandar lo que el viejo ya
   * mandó a las 08/09 UTC.
   *
   * SEGURO: entre las 18:01 y las 07:50 UTC. (El margen del final es porque el
   * contenedor viejo sigue vivo hasta 600 s después del healthcheck.)
   *
   * Un ROLLBACK no duplica: PIERDE el día. Volver al código viejo entre las
   * 08:00 UTC y el primer tick nuevo deja a esos negocios sin cumpleaños y sin
   * «te extrañamos», porque el viejo ya pasó de largo esa mañana.
   */

  /**
   * Cron BIRTHDAY — a las 8 de la mañana DE CADA NEGOCIO.
   * Encuentra customers cuyo cumpleaños es HOY (mes/día en la zona del
   * negocio) y emite el evento. Si el tenant tiene una regla activa con
   * trigger=BIRTHDAY, dispara el saludo (push/SMS/WA según action).
   *
   * Corre cada hora dentro de una ventana y filtra por hora local: antes era
   * `0 8 * * *` (UTC), que en Bogotá son las 3 de la madrugada.
   */
  // `ahora` es parámetro para poder probar la ventana y el candado con un
  // instante fijo. @Cron lo llama sin argumentos, así que en producción es la
  // hora real. Un test que dependa del reloj de quien lo corre da verde o rojo
  // según la hora del día, y eso no es un candado.
  @Cron('0 * * * *')
  async cronBirthday(ahora: Date = new Date()) {
    const negocios = await this.negociosEnSuVentana(
      AutomationsService.HORA_CUMPLEANOS,
      ahora,
    );
    for (const negocio of negocios) {
      const diaLocal = fechaLocal(ahora, negocio.timezone);
      const mio = await this.reclamarDiaLocal(
        'ultimoCronCumpleanos',
        negocio.id,
        diaLocal,
      );
      if (!mio) continue;

      const [, mes, dia] = diaLocal.split('-').map(Number);
      // Postgres date_part para extraer mes/día sin importar el año
      const customers = await this.prisma.$queryRaw<
        Array<{ id: string; fullName: string }>
      >`
        SELECT id, "fullName" FROM "Customer"
        WHERE "tenantId" = ${negocio.id}
          AND "birthday" IS NOT NULL
          AND EXTRACT(MONTH FROM "birthday") = ${mes}
          AND EXTRACT(DAY FROM "birthday") = ${dia}
      `;
      if (customers.length === 0) continue;
      this.logger.log(
        `cronBirthday: ${customers.length} cumpleañeros hoy en ${negocio.brandName ?? negocio.id} (${diaLocal} ${negocio.timezone})`,
      );
      for (const c of customers) {
        await this.emit('BIRTHDAY', {
          tenantId: negocio.id,
          customerId: c.id,
          customerName: c.fullName,
          businessName: negocio.brandName ?? 'nuestro local',
        }).catch(() => null);
      }
    }
  }

  /**
   * Cron INACTIVITY — a las 9 de la mañana DE CADA NEGOCIO.
   * Encuentra customers que no tuvieron actividad en > 30 días. Idempotente:
   * solo dispara si lastVisitDay es EXACTAMENTE el día 31 (o sea, ayer cayeron
   * al umbral) — así un cliente recibe el mensaje 1 vez, no todos los días.
   *
   * Corre cada hora dentro de una ventana y filtra por hora local: antes era
   * `0 9 * * *` (UTC), que en Bogotá son las 4 de la madrugada. Es el «Te
   * extrañamos …💌» que llegó a las 4:03am a los clientes de Konys.
   */
  // `ahora` es parámetro por lo mismo que en `cronBirthday`: poder fijar el
  // instante en los tests. @Cron lo llama sin argumentos.
  @Cron('0 * * * *')
  async cronInactivity(ahora: Date = new Date()) {
    const negocios = await this.negociosEnSuVentana(
      AutomationsService.HORA_INACTIVIDAD,
      ahora,
    );
    // Los que ESTA corrida se llevó: solo a ellos se les buscan los umbrales
    // de los flujos (mismo candado del día, mismo «una vez al día»).
    const reclamados: typeof negocios = [];
    for (const negocio of negocios) {
      const diaLocal = fechaLocal(ahora, negocio.timezone);
      const mio = await this.reclamarDiaLocal(
        'ultimoCronInactividad',
        negocio.id,
        diaLocal,
      );
      if (!mio) continue;
      reclamados.push(negocio);

      // Hace 30 días, contados sobre el calendario DEL NEGOCIO.
      const targetDay = restarDias(diaLocal, 30);
      const customers = await this.prisma.customer.findMany({
        where: { tenantId: negocio.id, lastVisitDay: targetDay },
        select: { id: true, fullName: true },
      });
      if (customers.length === 0) continue;
      this.logger.log(
        `cronInactivity: ${customers.length} customers cruzaron el umbral 30d en ${negocio.brandName ?? negocio.id} (${diaLocal} ${negocio.timezone})`,
      );
      for (const c of customers) {
        await this.emit('INACTIVITY', {
          tenantId: negocio.id,
          customerId: c.id,
          customerName: c.fullName,
          daysSinceLastVisit: 30,
        }).catch(() => null);
      }
    }
    // Los flujos pueden pedir otro umbral («7 días sin venir»). Esos NO pasan
    // por `emit`: las predeterminadas de inactividad son de 30 días y saldrían
    // también a los 7. Van directo a inscribir, con el día que les toca.
    for (const negocio of reclamados) {
      const diaLocal = fechaLocal(ahora, negocio.timezone);
      const extra = await this.flujos.diasDeInactividadExtra(negocio.id).catch(() => [] as number[]);
      for (const dias of extra) {
        const clientes = await this.prisma.customer.findMany({
          where: { tenantId: negocio.id, lastVisitDay: restarDias(diaLocal, dias) },
          select: { id: true, fullName: true },
        });
        for (const c of clientes) {
          await this.flujos
            .inscribirPorEvento(
              'INACTIVITY',
              { tenantId: negocio.id, customerId: c.id, customerName: c.fullName, daysSinceLastVisit: dias },
              { dias },
            )
            .catch(() => null);
        }
      }
    }
  }

  // ========== Plantillas pre-armadas ==========

  /**
   * Las recetas tal como las tiene que ver ESTE negocio.
   *
   * El listado salía siempre en español, así que el dueño de un negocio en
   * inglés elegía entre seis tarjetas que no entendía y que además iban a
   * mandarle a sus clientes un texto en otro idioma.
   */
  async plantillas(user: AuthUser, tenantIdOverride?: string) {
    const tid = this.tid(user, tenantIdOverride);
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tid },
      select: { locale: true },
    });
    return AUTOMATION_TEMPLATES.map((t) => plantillaEnIdioma(t, negocio?.locale));
  }

  /**
   * Crea una regla a partir de una plantilla. La plantilla solo
   * provee defaults — el dueño puede después editar el body en
   * /app/automations.
   */
  async createFromTemplate(
    user: AuthUser,
    templateId: string,
    overrides: { cardId?: string } = {},
    tenantIdOverride?: string,
  ) {
    const tid = this.tid(user, tenantIdOverride);
    const base = AUTOMATION_TEMPLATES.find((t) => t.id === templateId);
    if (!base) throw new NotFoundException('Template');
    // En el idioma del NEGOCIO. Un negocio de Estados Unidos activaba la
    // bienvenida y sus clientes recibían el saludo en español; el texto es
    // editable, pero nadie edita lo que da por hecho que ya está bien.
    const negocio = await this.prisma.tenant.findUnique({
      where: { id: tid },
      select: { locale: true },
    });
    const tpl = plantillaEnIdioma(base, negocio?.locale);
    return this.prisma.automationRule.create({
      data: {
        tenantId: tid,
        name: tpl.name,
        description: tpl.description,
        trigger: tpl.trigger as any,
        conditions: (tpl.conditions ?? []) as any,
        actions: tpl.actions as any,
        isActive: true,
      },
    });
  }
}

// ─── Plantillas pre-armadas ───
// 5 plantillas listas para usar. Cada una crea un AutomationRule con un
// click. El dueño puede editar el texto después en /app/automations.
export const AUTOMATION_TEMPLATES: Array<{
  id: string;
  name: string;
  description: string;
  emoji: string;
  category: 'fidelizacion' | 'reactivacion' | 'ocasion';
  trigger: Trigger;
  conditions?: Condition[];
  actions: Action[];
}> = [
  {
    id: 'welcome',
    name: 'Bienvenida al inscribirse',
    description: 'Saluda al cliente apenas obtiene su primera tarjeta de fidelización.',
    emoji: '👋',
    category: 'fidelizacion',
    trigger: { type: 'PASS_CREATED' },
    actions: [
      {
        type: 'SEND_PUSH',
        title: '¡Bienvenido/a {{customerName}}! 🎉',
        body: 'Tu tarjeta {{cardName}} está activa. Empieza a sumar para tu primera recompensa.',
      },
    ],
  },
  {
    id: 'near-reward',
    name: 'Cerca de la recompensa',
    description: 'Avisa cuando al cliente le faltan 1-2 sellos para canjear su premio.',
    emoji: '🎯',
    category: 'fidelizacion',
    trigger: { type: 'NEAR_REWARD' },
    actions: [
      {
        type: 'SEND_PUSH',
        title: '¡Solo te faltan {{remaining}}! 🔥',
        body: 'Estás a {{remaining}} de obtener {{rewardText}}. ¡Pasá hoy!',
      },
    ],
  },
  {
    id: 'reward-ready',
    name: 'Premio listo para canjear',
    description: 'Notifica al cliente cuando completó el cartón y puede canjear.',
    emoji: '🎁',
    category: 'fidelizacion',
    trigger: { type: 'PASS_COMPLETED' },
    actions: [
      {
        type: 'SEND_PUSH',
        title: '🎁 ¡Premio desbloqueado!',
        body: '{{rewardText}} es tuyo. Canjealo en tu próxima visita.',
      },
    ],
  },
  {
    id: 'birthday',
    name: 'Saludo de cumpleaños',
    description: 'Push automático al cliente el día de su cumpleaños con un mensaje personalizado.',
    emoji: '🎂',
    category: 'ocasion',
    trigger: { type: 'BIRTHDAY' },
    actions: [
      {
        type: 'SEND_PUSH',
        title: '🎉 Feliz cumpleaños {{customerName}}',
        body: 'Ven a {{businessName}}, tenemos un obsequio para ti 🎁',
      },
    ],
  },
  {
    id: 'reactivation-30d',
    name: 'Reactivación 30 días',
    description: 'Mensaje a clientes que llevan 30 días sin visitarte para que vuelvan.',
    emoji: '💌',
    category: 'reactivacion',
    trigger: { type: 'INACTIVITY', days: 30 },
    actions: [
      {
        type: 'SEND_PUSH',
        title: 'Te extrañamos {{customerName}} 💌',
        body: 'Hace un mes que no nos vemos. Pasá esta semana y disfrutá de tu fidelidad.',
      },
    ],
  },
  {
    id: 'redeemed-thanks',
    name: 'Gracias post-canje',
    description: 'Agradece al cliente después de canjear su premio para mantener engagement.',
    emoji: '🙌',
    category: 'fidelizacion',
    trigger: { type: 'REWARD_REDEEMED' },
    actions: [
      {
        type: 'SEND_PUSH',
        title: '🙌 Gracias por canjear',
        body: '¡Esperamos que lo disfrutes! Empieza a sumar de nuevo, hay más recompensas esperandote.',
      },
    ],
  },
];
