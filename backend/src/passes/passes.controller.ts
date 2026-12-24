import { Body, Controller, Get, HttpCode, Logger, Param, Post, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { IsBoolean, IsEmail, IsObject, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { PassesService } from './passes.service';
import { WalletService } from '../wallet/wallet.service';
import { QueueService } from '../jobs/queue.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { WhitelabelBrandService } from '../whitelabel/whitelabel-brand.service';
import { CurrentUser, AuthUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../common/decorators/public.decorator';
import {
  TranslatableItem,
  TranslationService,
  normalizeLocale,
} from '../catalog/translation.service';
import { normalizarFormulario } from './formulario-de-registro';

/**
 * Lo que el socio completa desde la página de su tarjeta. Los tres son
 * opcionales: el servicio solo rellena los huecos que de verdad falten y
 * nunca pisa lo que el negocio ya había puesto.
 */
class CompletarRegistroDto {
  @IsOptional() @IsString() @MaxLength(80) fullName?: string;
  @IsOptional() @IsEmail() @MaxLength(160) email?: string;
  @IsOptional() @IsString() @MaxLength(10) birthday?: string;
}

class IssueBody {
  @IsUUID() cardId!: string;
  @IsUUID() customerId!: string;
}

/**
 * Por qué revocar acepta un cuerpo: el motivo queda en el registro de
 * auditoría. Seis meses después, «¿por qué le quitaron la tarjeta a este
 * cliente?» no se responde con una fecha sola.
 *
 * Opcional a propósito: exigirlo haría que alguien escribiera «.» para salir
 * del paso, y entonces el campo mentiría en vez de estar vacío.
 */
class RevocarPaseDto {
  @IsOptional() @IsString() @MaxLength(200) motivo?: string;
}

class EnrollBody {
  @IsString() @MinLength(2) @MaxLength(80) fullName!: string;
  @IsString() @MinLength(8) @MaxLength(20) phone!: string;
  @IsOptional() @IsEmail() email?: string;
  // Cumpleaños opcional. Solo se usa el día/mes (el año es ficticio).
  // Formato YYYY-MM-DD para que Prisma lo acepte como @db.Date.
  @IsOptional() @IsString() birthday?: string;
  // Si vino el cliente vía un link UTM (/c/u/{slug}), aplicamos el bonus
  // de bienvenida configurado por el dueño.
  @IsOptional() @IsString() utmSlug?: string;
  // Código del QR personal de un colaborador (?col=). Ver Colaborador.
  @IsOptional() @IsString() @MaxLength(40) colaborador?: string;
  // PDF Software(8): el cliente marcó "Acepto las políticas de tratamiento de
  // datos". Opcional (la casilla no bloquea el registro). Si true, guardamos
  // evidencia (fecha + URL del documento) en el Pass.
  @IsOptional() @IsBoolean() dataPolicyAccepted?: boolean;
  // Respuestas a las casillas propias del formulario del negocio, por id.
  // Se validan contra el formulario en `enrollPublic` (formulario-de-registro.ts).
  @IsOptional() @IsObject() extras?: Record<string, unknown>;
}

@Controller('passes')
export class PassesController {
  private logger = new Logger(PassesController.name);

  constructor(
    private svc: PassesService,
    private wallet: WalletService,
    private jobs: QueueService,
    private prisma: PrismaService,
    private translator: TranslationService,
    private brand: WhitelabelBrandService,
  ) {}

  /**
   * Auto-enrollment público: muestra info de la tarjeta antes de que el
   * cliente llene el form. No expone tenantId ni datos sensibles.
   */
  /** El socio completa sus datos desde la página de su tarjeta. */
  @Public()
  @Post(':id/completar-registro')
  completarRegistro(
    @Param('id') id: string,
    @Body() body: CompletarRegistroDto,
  ) {
    return this.svc.completarRegistro(id, body);
  }

  @Public()
  @Get('enroll/:cardId')
  async getEnrollCard(
    @Param('cardId') cardId: string,
    @Query('locale') localeRaw?: string,
    @Res({ passthrough: true }) res?: any,
  ) {
    // Cache HTTP agresivo: el contenido depende solo de cardId + locale
    // (ambos en la URL), no del usuario. Vercel/Cloudflare edge sirve sin
    // pegarle al backend; el browser sirve en memoria. stale-while-revalidate
    // mantiene el form instantáneo aunque el cache haya vencido.
    if (res?.setHeader) {
      res.setHeader(
        'Cache-Control',
        'public, max-age=60, s-maxage=300, stale-while-revalidate=3600',
      );
    }
    const locale = normalizeLocale(localeRaw);
    const card = await this.prisma.card.findUnique({
      where: { id: cardId },
      select: {
        id: true,
        tenantId: true,
        name: true,
        type: true,
        description: true,
        rewardText: true,
        terms: true,
        // PDF Software(8): la tarjeta muestra la casilla de políticas de datos.
        dataPolicyEnabled: true,
        primaryColor: true,
        secondaryColor: true,
        stampsRequired: true,
        isActive: true,
        // Para poder negarse abajo: la plantilla de una ALIANZA no se reparte
        // por esta puerta.
        convenioId: true,
        tenant: {
          select: {
            brandName: true,
            logoUrl: true,
            primaryColor: true,
            slug: true,
            status: true,
            // PDF Software(8): documento propio del negocio (o null → default
            // /legal/privacy en el frontend). El enlace de la casilla lo usa.
            dataPolicyUrl: true,
            // País del negocio → el formulario de registro prefija el
            // código telefónico del país correcto (no siempre +57).
            country: true,
            // Marca blanca del negocio: la tarjeta muestra "Hecho con {marca}".
            whiteLabelId: true,
            // Qué casillas pide el formulario (ver formulario-de-registro.ts).
            formularioRegistro: true,
          },
        },
      },
    });
    if (!card || !card.isActive || card.tenant.status === 'SUSPENDED') {
      return { available: false };
    }
    // La tarjeta de una ALIANZA no se da por aquí. Esta pantalla es el «Únete
    // al programa» de una tarjeta de sellos: pide nombre, teléfono y cumpleaños
    // y entrega el pase — SIN el código de la empresa, sin el documento y sin
    // mirar la lista blanca. Cualquiera con el enlace se llevaba el beneficio
    // que el negocio pactó solo para los empleados del aliado.
    //
    // `enrollPublic` ya lo rechaza al enviar, pero eso deja al empleado
    // rellenando un formulario que va a fallar. Aquí se corta antes: la página
    // dice que no está disponible y no se pinta el formulario.
    //
    // Su puerta es `/alianza/<negocio>/<empresa>`, que sí verifica.
    if (card.convenioId) {
      return { available: false };
    }
    // Marca blanca del negocio (atribución/web/inicial). Nunca Clubify por
    // defecto: legacy sin marca cae al row real `clubify`.
    const b = await this.brand.resolveByWhiteLabelId(card.tenant.whiteLabelId);
    const formulario = normalizarFormulario(card.tenant.formularioRegistro, b.slug);
    const brand = {
      name: b.name,
      slug: b.slug,
      websiteUrl: b.websiteUrl,
      logoUrl: b.logoUrl,
      iconUrl: b.iconUrl,
      faviconUrl: b.faviconUrl,
      primaryColor: b.primaryColor,
      initial: b.initial,
      attribution: b.attribution,
    };
    if (locale === 'es') {
      return { available: true, card, brand, formulario };
    }
    // Fase 5: traducción de campos visibles en la página de enrollment.
    // terms y otros campos legales se mantienen en ES porque el dueño
    // probablemente los redactó con intención específica (legal/marca).
    const items: TranslatableItem[] = [];
    if (card.name) {
      items.push({ entityType: 'card', entityId: card.id, field: 'name', text: card.name });
    }
    if (card.description) {
      items.push({ entityType: 'card', entityId: card.id, field: 'description', text: card.description });
    }
    if (card.rewardText) {
      items.push({ entityType: 'card', entityId: card.id, field: 'rewardText', text: card.rewardText });
    }
    if (items.length === 0) return { available: true, card, brand, formulario };
    const tr = await this.translator.translateMenuBatch(
      card.tenantId,
      items,
      locale,
    );
    return {
      available: true,
      card: {
        ...card,
        name: tr.get(`card:${card.id}:name`) ?? card.name,
        description:
          tr.get(`card:${card.id}:description`) ?? card.description,
        rewardText:
          tr.get(`card:${card.id}:rewardText`) ?? card.rewardText,
      },
      brand,
      formulario,
    };
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('enroll/:cardId')
  enroll(
    @Param('cardId') cardId: string,
    @Body() body: EnrollBody,
    @Query('locale') locale?: string,
  ) {
    // El idioma elegido por el cliente en /c/[cardId] llega como ?locale=;
    // se persiste en Customer.locale para localizar su pase de wallet.
    return this.svc.enrollPublic(cardId, { ...body, locale });
  }

  /**
   * Demo wallet flow: el prospect entra a /demo-wallet, llena un mini-form
   * y recibe un pase real en su iPhone/Android para experimentar Clubify
   * sin que el negocio tenga que hacer nada. La tarjeta usada se configura
   * por Setting key `demo.cardId` desde el panel super admin. Sin esa
   * setting devolvemos 503 con mensaje claro.
   *
   * El opcional `ref` (código de afiliado/embajador) queda guardado como
   * tag en el customer creado para atribución posterior si el prospect
   * después compra Clubify.
   */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('demo-wallet/enroll')
  enrollDemo(@Body() body: EnrollBody & { ref?: string }) {
    return this.svc.enrollDemoWallet(body);
  }

  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query('tenantId') tenantId?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.svc.list(user, tenantId, locationId);
  }

  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  @Post()
  issue(@CurrentUser() user: AuthUser, @Body() body: IssueBody) {
    return this.svc.issue(user, body.cardId, body.customerId);
  }

  // IMPORTANTE: las rutas con paths fijos (lookup/by-phone) deben ir
  // ANTES de las que usan path params (:id), sino NestJS captura el
  // segmento "lookup" como id y la específica nunca se alcanza.
  @Public()
  @Get('lookup/by-phone')
  lookupByPhone(
    @Query('slug') slug: string,
    @Query('phone') phone: string,
  ) {
    return this.svc.findByPhonePublic(slug, phone);
  }

  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.get(user, id);
  }

  @Public()
  @Get(':id/public')
  getPublic(@Param('id') id: string) {
    return this.svc.getPublic(id);
  }

  @Public()
  @Get(':id/apple.pkpass')
  async apple(@Param('id') id: string, @Res() res: Response) {
    this.logger.log(`Apple .pkpass download requested: passId=${id}`);
    const buf = await this.wallet.generateApplePass(id);
    this.logger.log(`Apple .pkpass served: passId=${id} size=${buf.length}b`);
    // Trackeamos plataforma instalada. La primera vez que llega APPLE, marca
    // installedAt. Si después vuelve por GOOGLE el dueño verá que "cambió"
    // pero respetamos la última elección (último click = la que tiene en el
    // wallet activo).
    this.trackWalletInstall(id, 'APPLE').catch(() => null);
    res.set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Content-Disposition': `attachment; filename="${id}.pkpass"`,
    });
    res.send(buf);
  }

  /**
   * El enlace para guardar en Google Wallet. GENERARLO NO ES INSTALARLO.
   *
   * Antes esta ruta marcaba el pase como instalado, y la pagina del pase la
   * llama en el SERVIDOR cada vez que alguien la abre: bastaba con mirar la
   * tarjeta para quedar contado como instalada en Google. Por eso 6.007 de
   * 6.204 pases tenian `googleObjectId` — incluidos 1.538 marcados como Apple.
   * Comprobado contra la propia API de Google: de una muestra de 80 pases
   * «GOOGLE», solo 31 existian de verdad alli.
   *
   * La instalacion se marca cuando el cliente PULSA el boton (ver
   * `guardadoEnGoogle`).
   */
  @Public()
  @Get(':id/google')
  async google(@Param('id') id: string) {
    const url = await this.wallet.generateGoogleSaveUrl(id);
    return { saveUrl: url };
  }

  /**
   * El cliente pulso «Guardar en Google Wallet».
   *
   * No prueba que Google lo haya guardado —eso solo lo sabe Google, y
   * preguntarselo por cada pase no es viable— pero prueba una INTENCION del
   * cliente, que es infinitamente mas que haber abierto la pagina.
   */
  @Public()
  @Post(':id/google/guardado')
  @HttpCode(204)
  async guardadoEnGoogle(@Param('id') id: string) {
    await this.trackWalletInstall(id, 'GOOGLE').catch(() => null);
  }

  /** Marca el pass con la plataforma de wallet elegida por el cliente.
   *  Fire-and-forget: el error se loguea pero no rompe la descarga del
   *  .pkpass / save URL.
   *
   *  walletInstalledAt es SET-ONCE — guarda el timestamp de la PRIMERA
   *  instalación, no se mueve si el cliente refresca el .pkpass varias
   *  veces (Apple cachea y vuelve a pedir el .pkpass al actualizarlo).
   *  walletPlatform en cambio se actualiza siempre porque el cliente
   *  puede cambiar de plataforma (descargar primero Apple, luego Google).
   */
  private async trackWalletInstall(passId: string, platform: 'APPLE' | 'GOOGLE') {
    try {
      // updateMany con filtro walletInstalledAt:null actualiza solo si
      // todavía no se había seteado. Luego un update normal sincroniza
      // la plataforma actual (independiente del timestamp original).
      await this.prisma.pass.updateMany({
        where: { id: passId, walletInstalledAt: null },
        data: { walletInstalledAt: new Date() },
      });
      await this.prisma.pass.update({
        where: { id: passId },
        data: { walletPlatform: platform },
      });
    } catch (e: any) {
      this.logger.warn(
        `walletPlatform track failed: passId=${passId} platform=${platform} ${e?.message ?? e}`,
      );
    }
  }

  /**
   * Imagen del strip de sellos del pase como PNG público. La consume
   * Google Wallet via imageModulesData / heroImage para mostrar la grilla
   * de sellos. El query param ?v= sirve para cache-busting (Google cachea
   * el URL — al cambiar v fuerza re-fetch tras un nuevo sello).
   */
  @Public()
  @Get(':id/strip.png')
  async strip(@Param('id') id: string, @Res() res: Response) {
    const buf = await this.wallet.generatePassStripImage(id);
    if (!buf) {
      res.status(404).send();
      return;
    }
    res.set({
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=60',
    });
    res.send(buf);
  }

  /**
   * Hero image del pase (1032×336 PNG) — título "Acumula sellos..." +
   * 3 columnas de stats (faltantes, recompensas, premio siguiente).
   * Lo consume Google Wallet como heroImage / imageModulesData.
   */
  @Public()
  @Get(':id/hero.png')
  async hero(@Param('id') id: string, @Res() res: Response) {
    const buf = await this.wallet.generatePassHeroImage(id);
    if (!buf) {
      res.status(404).send();
      return;
    }
    res.set({
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=60',
    });
    res.send(buf);
  }

  /**
   * Devuelve el LoyaltyObject actual en Google Wallet (vía REST GET).
   * Solo admin — sirve para diagnosticar qué campos están guardados en
   * Google después de un patch.
   */
  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  @Get(':id/google-object')
  async googleObject(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );
    const pass = await this.prisma.pass.findFirst({
      where: isUuid ? { id } : { serialNumber: id },
      select: { id: true, tenantId: true, googleObjectId: true },
    });
    if (!pass) return { error: 'pass_not_found' };
    if (user.role !== 'SUPER_ADMIN' && pass.tenantId !== user.tenantId) {
      return { error: 'forbidden' };
    }
    if (!pass.googleObjectId) return { error: 'no_google_object_id' };
    return this.wallet.getGoogleObjectRaw(pass.googleObjectId);
  }

  /**
   * Revoca un pase: la credencial deja de valer sin borrar al cliente.
   *
   * Solo el DUEÑO. Los `@Roles` de este controlador incluyen `TENANT_STAFF`
   * —el cajero— para lo de la caja, y esto no es de la caja: es retirarle a
   * alguien su credencial. Por eso va por método y no se hereda de la clase.
   *
   * Tras escribir el estado se empuja a las dos billeteras, que ya saben qué
   * hacer con un pase revocado: Google recibe `state: INACTIVE` y el iPhone
   * re-baja el `.pkpass`, que ya no dice ACTIVA. Si el push falla no se
   * deshace la revocación: en la base ya no vale, y el escáner —que es donde
   * se decide de verdad— mira la base, no el móvil.
   */
  @Roles('TENANT_OWNER', 'SUPER_ADMIN')
  @Post(':id/revocar')
  async revocar(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: RevocarPaseDto,
  ) {
    const r = await this.svc.revocar(user, id, body?.motivo);
    await this.wallet.pushPassUpdate(id, { silent: true }).catch((e) => {
      this.logger.warn(`revocar: push falló para ${id}: ${e?.message ?? e}`);
    });
    return r;
  }

  /** Deshace una revocación. Existe para que revocar no sea un viaje de ida. */
  @Roles('TENANT_OWNER', 'SUPER_ADMIN')
  @Post(':id/restaurar')
  async restaurar(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const r = await this.svc.restaurar(user, id);
    await this.wallet.pushPassUpdate(id, { silent: true }).catch((e) => {
      this.logger.warn(`restaurar: push falló para ${id}: ${e?.message ?? e}`);
    });
    return r;
  }

  /**
   * Dispara silent APNs push para forzar a Apple Wallet a re-fetchear el
   * .pkpass actualizado (refresca strip, logo, fields). Útil después de
   * deploys que cambian visualmente el pase. Requiere que el dispositivo
   * esté registrado (i.e. el cliente tiene el pase instalado).
   *
   * Acepta passId (UUID) o serialNumber en el param `:id`.
   * Devuelve { sent, skipped } o { error } si no existe / no es del tenant.
   */
  @Roles('TENANT_OWNER', 'TENANT_STAFF', 'SUPER_ADMIN')
  @Post(':id/push-update')
  async pushUpdate(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    // Lookup por UUID primero, luego por serialNumber. Permite que el dueño
    // pase el serial visible en el panel sin buscar el passId interno.
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      );
    const pass = await this.prisma.pass.findFirst({
      where: isUuid ? { id } : { serialNumber: id },
      select: { id: true, tenantId: true, serialNumber: true },
    });
    if (!pass) return { sent: 0, skipped: 0, error: 'pass_not_found' };
    if (user.role !== 'SUPER_ADMIN' && pass.tenantId !== user.tenantId) {
      return { sent: 0, skipped: 0, error: 'forbidden' };
    }
    // Bump lastActivityAt para que Apple Wallet detecte el pase como
    // modificado (sino el webservice responde 304 con If-Modified-Since y
    // iOS mantiene el .pkpass cacheado, ignorando los cambios visuales).
    await this.prisma.pass.update({
      where: { id: pass.id },
      data: { lastActivityAt: new Date() },
    });
    this.logger.log(
      `Admin push-update requested by ${user.id} for pass ${pass.serialNumber}`,
    );
    // #16 (2026-06-16): "Refrescar wallet" es una acción de ACTUALIZACIÓN
    // visual (logo/branding/strip), NO un evento nuevo para el cliente. En
    // modo silent Apple re-fetchea sin alerta y Google patchea clase/objeto
    // sin disparar el TEXT_AND_NOTIFY → se actualiza el pase sin notificar.
    return this.wallet.pushPassUpdate(pass.id, { silent: true });
  }

  /**
   * Refresh global: encola un push update para TODOS los passes activos
   * del tenant. Útil tras cambiar branding (logo, colores, strip) para
   * que todos los wallets se actualicen sin tener que tocar uno por
   * uno. SUPER_ADMIN y MARKETING (Samuel, 2026-11-24): el equipo comercial lo
   * necesita a mano cuando un negocio cambia el diseño y sus clientes no ven el
   * cambio. Es silencioso y no toca sellos ni beneficios, así que no hay nada
   * que proteger más allá de que no lo pulse cualquiera.
   *
   * Estrategia:
   *  - Filtra passes no-REVOKED del tenant.
   *  - Bump lastActivityAt en batch (Apple usa If-Modified-Since para
   *    decidir si re-fetchear).
   *  - Encola un job wallet.push por cada pass. El worker BullMQ
   *    procesa en background con su throttle/retry default.
   */
  @Roles('SUPER_ADMIN', 'MARKETING')
  @Post('refresh-all/:tenantId')
  async refreshAllForTenant(
    @CurrentUser() user: AuthUser,
    @Param('tenantId') tenantId: string,
  ) {
    const passes = await this.prisma.pass.findMany({
      where: { tenantId, status: { not: 'REVOKED' } },
      select: { id: true },
    });
    if (passes.length === 0) {
      return { tenantId, total: 0, enqueued: 0 };
    }
    // Bump lastActivityAt para que Apple use If-Modified-Since al re-fetchear.
    const now = new Date();
    await this.prisma.pass.updateMany({
      where: { id: { in: passes.map((p) => p.id) } },
      data: { lastActivityAt: now },
    });

    // FIX 2026-06-15: antes esto NO pusheaba nada (solo bumpeaba) → el refresh
    // global "quedaba en cola" y nada se actualizaba, sobre todo en Android
    // (Google necesita el PATCH, el bump no le sirve). Ahora encolamos un
    // wallet.push SILENCIOSO por pass: actualiza logo/strip/branding en Apple
    // y Google SIN disparar notificación al cliente (silent). La cola corre
    // inline si no hay Redis.
    let enqueued = 0;
    for (const p of passes) {
      await this.jobs.enqueue('wallet.push', {
        passId: p.id,
        reason: 'global_refresh',
        silent: true,
      } as any);
      enqueued += 1;
    }
    this.logger.log(
      `Admin refresh-all by ${user.id} for tenant ${tenantId}: ${enqueued}/${passes.length} pases pusheados (silent)`,
    );
    return { tenantId, total: passes.length, enqueued, silent: true };
  }
}
