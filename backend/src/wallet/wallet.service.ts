import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { sign } from 'jsonwebtoken';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../common/prisma/prisma.service';
import { GoogleWalletService } from './google-wallet.service';
import {
  imagenDeEstiloComoDataUri,
  resolveStampIconRenderer,
  resolveCustomImageRenderer,
} from './stamp-icons';
import { ordenarSedesParaPase } from './orden-de-sedes';
import { removeBorderConnectedWhite } from './logo-chroma';
import { imagenesSinFranjaAjena } from './franja-por-defecto';
import {
  ALTO_FRANJA,
  ANCHO_FRANJA,
  cajaDelLogo,
  contenidoQueContrasta,
  planchaParaElLogo,
} from './logo-de-la-credencial';
import { aRgb } from '../cards/color-de-la-credencial';
import { nextRewardLabel } from './free-rewards.util';
import { resolveWalletAdvanced, WalletAdvancedFlags } from '../common/white-label/wallet-advanced.util';
import { WhitelabelBrandService } from '../whitelabel/whitelabel-brand.service';
import {
  passLabels,
  localeDelPase,
  type PassLocale,
  normalizePassLocale,
} from './pass-labels';
import { alianzaDelPase } from '../convenios/alianzas-pase.util';
import { clubDelPase, pluralUnidad } from '../club/club-pase.util';
import { esCuponUsado } from './cupon-usado';
import { configDesdeTarjeta, dibujarFranja, type ConfigFranja, type Nivel } from './estilos-de-franja';
import { estiloQueSeDibuja } from './estilo-de-tarjeta';
import { nivelMostrado } from './nivel-mostrado';
import { cargarPaseEnEspera, PROTOCOLO_CITA, proximaCitaDeLaTarjeta } from './pase-en-espera';
import { brandAppUrl } from '../email/brand-email-creds.util';
import { negritaUnicode, recortarTexto } from './negrita-unicode';

/** Desde cuándo el título del aviso del iPhone va en negrita (2026-12-23, 9:45 a. m. Bogotá). */
const NEGRITA_DESDE = new Date('2026-12-23T14:45:00Z');

/**
 * Genera pases para Apple Wallet (.pkpass) y Google Wallet (save link).
 * En desarrollo, si los certificados no existen, devuelve un buffer mock JSON
 * para no bloquear el flujo. En producción debe estar todo configurado.
 */
@Injectable()
export class WalletService implements OnModuleDestroy {
  private logger = new Logger(WalletService.name);
  /** Caché de imágenes default cargadas desde disco una sola vez */
  private defaultImages: Record<string, Buffer> | null = null;
  constructor(
    private prisma: PrismaService,
    private googleWallet: GoogleWalletService,
    private brand: WhitelabelBrandService,
  ) {}

  /**
   * Carga el JSON del Service Account de Google Wallet desde:
   *   1) GOOGLE_WALLET_SA_BASE64 (preferido, portable a Railway)
   *   2) GOOGLE_WALLET_SA_JSON (path al .json en disco — modo dev)
   * Devuelve null si ninguna de las dos está configurada o el contenido es inválido.
   */
  private loadGoogleServiceAccount(): { client_email: string; private_key: string } | null {
    const b64 = process.env.GOOGLE_WALLET_SA_BASE64;
    if (b64) {
      try {
        const json = Buffer.from(b64, 'base64').toString('utf8');
        const parsed = JSON.parse(json);
        if (parsed.client_email && parsed.private_key) return parsed;
        this.logger.warn('GOOGLE_WALLET_SA_BASE64 sin client_email/private_key');
      } catch (e) {
        this.logger.warn(`GOOGLE_WALLET_SA_BASE64 inválido: ${(e as Error).message}`);
      }
    }
    const p = process.env.GOOGLE_WALLET_SA_JSON;
    if (p && fs.existsSync(p)) {
      try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch (e) {
        this.logger.warn(`GOOGLE_WALLET_SA_JSON inválido: ${(e as Error).message}`);
      }
    }
    return null;
  }

  private loadDefaultImages(): Record<string, Buffer> {
    if (this.defaultImages) return this.defaultImages;
    const baseDir = path.join(process.cwd(), 'certs', 'wallet-defaults');
    const files = [
      'icon.png',
      'icon@2x.png',
      'icon@3x.png',
      'logo.png',
      'logo@2x.png',
      'logo@3x.png',
      'strip.png',
      'strip@2x.png',
      'strip@3x.png',
    ];
    const out: Record<string, Buffer> = {};
    for (const f of files) {
      const p = path.join(baseDir, f);
      if (fs.existsSync(p)) {
        out[f] = fs.readFileSync(p);
      }
    }
    this.defaultImages = out;
    return out;
  }

  /** Wallet V3 — fondo del área de sellos EFECTIVO según los permisos de la
   * marca. Si la marca apagó "fondos personalizados", una tarjeta con IMAGE cae
   * a color uniforme (SOLID) y se ignora la imagen — AUNQUE ya estuviera guardada
   * (revocación retroactiva) o venga de un clonado que saltó el gate de guardado. */
  private effectiveStampBg(
    card: { stampBgType?: string | null; stampBgImageUrl?: string | null },
    wa: WalletAdvancedFlags,
  ): { stampBgType: 'GRADIENT' | 'SOLID' | 'IMAGE'; stampBgImageUrl: string | null } {
    let type = (card.stampBgType as any) || 'GRADIENT';
    let img = card.stampBgImageUrl ?? null;
    if (!wa.customBackgrounds) {
      if (type === 'IMAGE') type = 'SOLID';
      img = null;
    }
    return { stampBgType: type, stampBgImageUrl: img };
  }

  /** Wallet V3 — permisos "Wallet Avanzado" de la marca del negocio. Aislado:
   * se resuelve por el whiteLabel del tenant. null/ausente = todo activo. */
  private async getWalletAdvancedForTenant(tenantId: string): Promise<WalletAdvancedFlags> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { whiteLabel: { select: { walletAdvanced: true } } },
    });
    return resolveWalletAdvanced(t?.whiteLabel?.walletAdvanced);
  }

  async generateApplePass(passId: string): Promise<Buffer> {
    const pass = await this.prisma.pass.findUnique({
      where: { id: passId },
      include: {
        card: true,
        customer: true,
        tenant: { include: { locations: { where: { isActive: true }, orderBy: { createdAt: 'asc' } } } },
      },
    });
    if (!pass) throw new NotFoundException('Pass');

    // Apple Wallet rechaza pass.json si description, organizationName,
    // serialNumber están vacíos. Defensivo siempre con fallbacks.
    // #24 (2026-06-16): si la tarjeta tiene walletBrandName propio, ese gana
    // sobre el brandName del negocio (para el nombre mostrado en el pase).
    // Fallback = nombre real del negocio, NUNCA 'Clubify' (delataría la
    // plataforma en el pase de una marca blanca). brandName es el nombre a
    // mostrar del negocio; si falta, su `name` de registro.
    const brandName =
      (pass.card.walletBrandName?.trim() || pass.tenant.brandName || pass.tenant.name).trim() ||
      pass.tenant.name;
    // Marca blanca dueña del pass — el link "Creado por X" del reverso apunta
    // al dominio público de la marca (no hardcode Clubify). resolveTenant cae
    // al row real `clubify` cuando el negocio no tiene whiteLabelId (legacy).
    const passBrand = await this.brand.resolveTenant(pass.tenantId);
    // Tarjeta de ALIANZA: no cuenta sellos, dice si el beneficio está en pie.
    // Solo se consulta cuando `convenioId` está puesto, así que los millones de
    // pases normales no pagan ni una consulta extra por generarse.
    const alianza = pass.card.convenioId
      ? await alianzaDelPase(this.prisma, pass.card.convenioId, pass.id)
      : null;
    // Tarjeta de CLUB: cuenta al revés que un cartón —empieza llena y se
    // vacía—, así que necesita sus propios textos. Como con la alianza, solo
    // se consulta cuando `clubPlanId` está puesto: los pases normales no pagan
    // ni una consulta extra.
    const club = pass.card.clubPlanId
      ? await clubDelPase(this.prisma, pass.card.clubPlanId, pass.id)
      : null;
    // Tarjeta INFORMATIVA: no acumula nada, así que no hay nada que consultar.
    // A diferencia de la alianza y el club, se conoce por el TIPO y no por un
    // campo colgado — ver el comentario del enum en schema.prisma.
    const info = pass.card.type === 'INFO';
    const passBrandHref = passBrand.websiteUrl;
    const passBrandDomain = passBrand.websiteUrl.replace(/^https?:\/\//, '');
    // Idioma del pase: el del cliente (persistido al enrolarse) y, si no
    // eligió ninguno, el del NEGOCIO. Localiza todos los labels del pase
    // (Apple). (PDF 854; el respaldo al negocio, 2026-09-11.)
    const L = passLabels(localeDelPase(pass));
    const nombrePorDefecto = info ? L.info_card : L.loyalty_card;
    const cardName = (pass.card.name || nombrePorDefecto).trim() || nombrePorDefecto;
    const description = cardName;

    // Para que Apple Wallet muestre banner "Tu pase de X cambió", el .pkpass
    // tiene que cambiar de bytes Y tener un field con changeMessage que cambió.
    // Embebimos el último mensaje de notificación — si cambió desde la última
    // fetch del iPhone, Apple muestra el banner.
    // CRÍTICO (2026-06-23): SOLO mensajes de ESTE cliente (customerId == dueño
    // del pase) o broadcasts (customerId null). Antes tomaba la última del
    // TENANT → el saludo de cumpleaños personalizado de un cliente ("Feliz
    // cumple Caroline") aparecía en el lockscreen de TODOS los demás clientes.
    const latestNotif = await this.prisma.notification.findFirst({
      where: {
        tenantId: pass.tenantId,
        OR: [{ cardId: pass.cardId }, { cardId: null }],
        sentAt: { not: null },
        AND: [
          { OR: [{ customerId: null }, { customerId: pass.customerId }] },
        ],
      },
      orderBy: { sentAt: 'desc' },
    });
    // Título en negrita (ver negrita-unicode.ts) SOLO en avisos enviados desde
    // que existe: con los anteriores, el próximo sello de cada cliente cambiaría
    // el texto del campo y el iPhone le repetiría el aviso viejo.
    const tituloEnNegrita =
      latestNotif?.sentAt != null && latestNotif.sentAt >= NEGRITA_DESDE && latestNotif.title.trim() !== '';
    const lastMsgValue = latestNotif
      ? recortarTexto(
          `${tituloEnNegrita ? negritaUnicode(latestNotif.title.trim()) : latestNotif.title}\n${latestNotif.body}`.trim(),
          200,
        )
      : L.no_messages;
    // La cita pendiente sale en la tarjeta (ver `proximaCitaDeLaTarjeta`). Un
    // fallo aquí no puede dejar al cliente sin su tarjeta: sin cita, y ya.
    const proximaCita = await proximaCitaDeLaTarjeta(this.prisma, pass).catch(() => null);

    // Wallet V3 — "Próximo Premio" dinámico (si la marca lo permite). Reemplaza
    // la recompensa estática por el siguiente hito según los sellos actuales.
    const wa = await this.getWalletAdvancedForTenant(pass.tenantId);
    let rewardFieldLabel = L.reward;
    let rewardFieldValue = pass.card.rewardText || '—';
    // Solo activamos "Próximo Premio" si la tarjeta REALMENTE tiene Premios Free
    // activos → las tarjetas sin premios intermedios conservan "RECOMPENSA" tal
    // cual (no cambia el aspecto de las tarjetas existentes).
    const hasActiveFree =
      wa.freeRewards &&
      Array.isArray((pass.card as any).freeRewards) &&
      (pass.card as any).freeRewards.some((fr: any) => fr && fr.active !== false);
    if (
      wa.showNextReward &&
      hasActiveFree &&
      (pass.card.type === 'STAMPS' || pass.card.type === 'HYBRID' || pass.card.type === 'VISITS')
    ) {
      const cur = pass.card.type === 'VISITS' ? pass.visitsCount : pass.stampsCount;
      const next = nextRewardLabel({
        freeRewards: (pass.card as any).freeRewards,
        rewardText: pass.card.rewardText,
        stampsRequired:
          pass.card.type === 'VISITS' ? pass.card.visitsRequired : pass.card.stampsRequired,
        current: cur,
      });
      if (next) {
        rewardFieldLabel = L.next_reward;
        rewardFieldValue = next.label;
      }
    }
    // En una tarjeta de alianza el campo de recompensa lo ocupan los beneficios
    // vivos («10% de descuento · Bebida gratis»), que es lo que la persona
    // enseña en la caja. «Próximo premio» ahí no significa nada: no se acumula
    // nada hacia ningún sitio.
    if (alianza) {
      rewardFieldLabel = L.alliance;
      rewardFieldValue = alianza.vivos.length
        ? alianza.vivos.join(' · ').slice(0, 120)
        : L.alliance_ask(alianza.empresa);
    }
    // En el club, «RECOMPENSA» no aplica: no hay nada que acumular hacia un
    // premio. Lo que le importa al socio es cuánto le queda de lo que ya pagó.
    if (club) {
      rewardFieldLabel = L.club_left;
      rewardFieldValue = L.club_left_count(
        pass.stampsCount,
        pluralUnidad(club.unidad, pass.stampsCount),
      );
    }
    // En la informativa tampoco hay premio hacia el que acumular: lo único que
    // el cliente necesita leer es si su credencial sigue en pie.
    //
    // El texto lo pone el NEGOCIO en `rewardText` («Cliente distinguido»,
    // «Socio fundador»); `info_active` es solo el respaldo de quien no escribió
    // nada. Es lo que hace que esto sirva para cualquier negocio y no para uno.
    //
    // Revocada gana siempre: un texto bonito puesto por el negocio no puede
    // tapar que la credencial ya no vale.
    if (info) {
      rewardFieldLabel = L.info_status;
      rewardFieldValue =
        pass.status === 'REVOKED'
          ? L.info_revoked
          : pass.card.rewardText?.trim() || L.info_active;
    }

    // Resolución del logo del pase:
    // #22 (2026-06-16): el logo de LA TARJETA (card.logoUrl) tiene PRIORIDAD.
    //   Antes el pase solo miraba el logo del tenant → cambiar el logo de la
    //   tarjeta no se reflejaba (bug Valmont). card.logoUrl ya está en
    //   VISUAL_FIELDS (dispara wallet.push al cambiar), así que la intención
    //   siempre fue que se viera en el pase.
    // 1. card.logoUrl (logo propio de la tarjeta).
    // 2. walletLogoUrl (logo dedicado para wallet del tenant).
    // 3. logoUrl (logo general de la marca) como fallback.
    // String vacío se trata como ausente (?? no cae con '').
    // Si un candidato produce un logo "vacío" (todo blanco tras chroma-key),
    // automáticamente probamos el siguiente.
    //
    // ESTO SE CALCULA AQUÍ ARRIBA, y no junto a las imágenes como estaba, por
    // una razón concreta: la credencial se queda sin el nombre escrito en la
    // cabecera SOLO si de verdad va a llevar su logo centrado. Un negocio sin
    // ningún logo se quedaría con la cabecera completamente vacía —ni logo, ni
    // nombre— y eso es peor que como estaba.
    const normalize = (u: any): string | null =>
      typeof u === 'string' && u.trim() ? u.trim() : null;
    const candidates = [
      // Nivel 1: logo propio del negocio (tarjeta > wallet > general).
      //
      // EN UNA ALIANZA, EL DE ARRIBA ES EL DEL NEGOCIO (2026-09-14, Altieri).
      // `card.logoUrl` de una tarjeta de alianza guarda el logo del ALIADO, y
      // ese ya ocupa el centro de la franja. Usándolo también arriba, la
      // tarjeta enseñaba dos veces al aliado y ni una vez a quien la emite —
      // que es el negocio donde la persona va a usar el beneficio. Arriba va
      // siempre la casa; el aliado, en el centro.
      alianza ? null : normalize((pass.card as any).logoUrl),
      normalize((pass.tenant as any).walletLogoUrl),
      normalize(pass.tenant.logoUrl),
      // Nivel 2: logo de la MARCA BLANCA propietaria (Sellea→Sellea). passBrand
      // viene de WhitelabelBrandService.resolveTenant → NUNCA cae a Clubify para
      // otra marca. Así un negocio sin logo hereda el logo de su marca, no Clubify.
      normalize(passBrand.logoUrl),
      normalize(passBrand.iconUrl),
    ].filter((u): u is string => u !== null);

    const passJson = {
      formatVersion: 1,
      passTypeIdentifier: process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty',
      teamIdentifier: process.env.APPLE_TEAM_ID ?? 'XXXXXXXXXX',
      organizationName: brandName,
      serialNumber: pass.serialNumber,
      // Un cupón de un solo uso ya canjeado se ANULA: iOS lo apaga y lo manda a
      // «pases vencidos». Sin esto seguía en la pila del cliente con su premio a
      // la vista, y en caja lo volvía a enseñar (&N COFFEE, 2026-11-20).
      ...(esCuponUsado(pass) ? { voided: true } : {}),
      description,
      // LA CREDENCIAL NO LLEVA EL NOMBRE ESCRITO EN LA CABECERA.
      //
      // En el resto de tarjetas ese texto es lo único que identifica al
      // negocio arriba. Aquí no: el logo va grande y centrado en la franja,
      // así que el nombre al lado del logo pequeño era la misma marca dos
      // veces y encima descuadrada — «DEGODOY» en la esquina y «Degodoy»
      // al lado. Pedido de Javier el 2026-09-28 mirando una de Degodoy.
      //
      // `organizationName` NO se toca: no se pinta en el pase, lo usa iOS
      // para agrupar y en el diálogo de añadir a Wallet.
      //
      // Y SOLO SI HAY LOGO. Un negocio que no ha subido ninguno —ni en la
      // tarjeta, ni en el negocio, ni en su marca— se quedaría con la cabecera
      // del todo vacía y sin nada que diga de quién es la credencial. Ahí el
      // nombre escrito es lo único que hay, y se queda.
      ...(info && candidates.length > 0 ? {} : { logoText: brandName }),
      // Texto configurable por tarjeta (2026-12-23). Sin elegir = el blanco y
      // el crema de siempre, para no cambiar ninguna tarjeta ya instalada.
      foregroundColor: (pass.card as { textColor?: string | null }).textColor
        ? this.hexToRgb((pass.card as { textColor?: string | null }).textColor!)
        : 'rgb(255,255,255)',
      backgroundColor: this.hexToRgb(pass.card.primaryColor),
      labelColor: (pass.card as { labelColor?: string | null }).labelColor
        ? this.hexToRgb((pass.card as { labelColor?: string | null }).labelColor!)
        : 'rgb(245,241,232)',
      webServiceURL: `${process.env.API_URL ?? 'https://api.soyclubify.com'}/api/wallet/apple`,
      authenticationToken: pass.authToken,
      barcodes: [
        {
          format: 'PKBarcodeFormatPDF417',
          // FIX 2026-06-16 (review #1): codificar el qrToken FIRMADO (JWT
          // HMAC verificable por el scanner), no el serial plano. Antes el
          // barcode llevaba el serialNumber y el scanner lo aceptaba pelado
          // (findBySerial) → cualquiera con un serial podía sumar sellos /
          // redimir. Con el JWT, findByJwt verifica la firma. Los pases
          // viejos siguen con serial hasta refrescarse (fallback legacy).
          message: pass.qrToken,
          // Marca per-marca (no hardcodear Clubify): hereda el nombre de la
          // marca blanca del tenant (Sellea, etc.).
          altText: `Creado por ${passBrand.name}`,
          messageEncoding: 'iso-8859-1',
        },
      ],
      // Apple Wallet muestra el pase en lock screen cuando el iPhone está
      // a menos de `maxDistance` metros (300 por default) de cualquiera de
      // estas locations. El `relevantText` es el texto que aparece — el
      // dueño lo edita en /app/locations. maxDistance va a nivel pass, no
      // por location, así que tomamos el mayor radius configurado.
      ...this.geocercoDeApple(pass.tenant.locations, () =>
        L.near_place(brandName),
      ),
      storeCard: {
        // Header field principal — varía por tipo de tarjeta. Apple Wallet
        // muestra banner "Tu pase de X cambió: Y…" cuando este field cambia.
        // Para COUPON: array vacío. El estado DISPONIBLE/REDIMIDO va
        // pintado dentro del strip image como badge — así no hay overlap
        // visual con el logoText (brand name) que ocupa el mismo row.
        // La ALIANZA tampoco lleva cabecera, por el mismo motivo que el cupón:
        // Apple pinta el `logoText` a la izquierda y la cabecera a la derecha
        // en la MISMA fila, y con un nombre de negocio normal se solapan — se
        // leía «DEMO CLU‌ACTIVO». El estado va en la franja, que es donde mira
        // la persona cuando la enseña en la caja.
        // LA FILA DE ARRIBA ES SOLO PARA EL NOMBRE DEL NEGOCIO.
        //
        // Ya se había vaciado para el cupón y para la alianza por este mismo
        // motivo; faltaban los sellos y el club, que son la mayoría de las
        // tarjetas. Apple reparte esa fila entre el `logoText` y la cabecera, y
        // el nombre siempre pierde: «D'Ponke Cake & Eatery» salía «D'Ponke
        // Ca…1 / 10». Quitar los espacios de la barra ayudó, pero con un
        // nombre normal no alcanza — el sitio no lo daba el formato, lo daba
        // el campo de al lado.
        //
        // El contador no se pierde: baja a la fila de los campos auxiliares,
        // donde tiene ancho de sobra y comparte sitio con el nombre del
        // cliente, que también es corto. Y se lleva su `changeMessage`, así que
        // el aviso del móvil («Tu pase cambió: 3/10») sigue saliendo igual.
        headerFields: [],
        // primaryFields vacío → el strip image actúa de hero principal sin
        // texto encima.
        primaryFields: [],
        secondaryFields: [
          { key: 'reward', label: rewardFieldLabel, value: rewardFieldValue },
          // Sin `changeMessage`: el aviso de la cita ya lo da la notificación
          // de confirmación (campo `lastMessage`); con los dos, el iPhone
          // enseñaba dos banners por la misma cita.
          ...(proximaCita
            ? [{ key: 'cita', label: 'PRÓXIMA CITA', value: proximaCita.cuando }]
            : []),
        ],
        auxiliaryFields: [
          // `info` va junto a la alianza y al cupón: los tres son pases sin
          // contador. Sin esta condición, `buildHeaderField` cae a su rama por
          // defecto y pinta «0/10» —un cartón de diez huecos que nadie va a
          // llenar nunca— porque `stampsRequired` es null y el respaldo es 10.
          // Es el mismo fallo que ya tuvieron el club («7/10» contando lo
          // contrario) y la alianza («SELLOS 0/1»).
          ...(info || alianza || pass.card.type === 'COUPON'
            ? []
            : club
              ? [this.headerClub(pass, club, L)]
              : [this.buildHeaderField(pass, L)]),
          { key: 'member', label: L.customer, value: pass.customer.fullName },
        ],
        backFields: [
          ...(proximaCita
            ? [
                {
                  key: 'citaDetalle',
                  label: 'Tu próxima cita',
                  value: `${proximaCita.cuando}\n${proximaCita.detalle}`,
                },
              ]
            : []),
          {
            // Mensaje del último push de marketing — al cambiar muestra
            // banner en lockscreen automático.
            key: 'lastMessage',
            label: L.last_message,
            value: lastMsgValue,
            changeMessage: '%@',
          },
          { key: 'serial', label: L.card_number, value: pass.serialNumber },
          // En una alianza la letra pequeña es la de los BENEFICIOS, no la de
          // la plantilla —que está vacía—, así que aquí salía «Condiciones: —»
          // en una tarjeta que sí tiene condiciones. Si no hay ninguna, el
          // campo no se pinta: un guion no informa de nada.
          ...(alianza
            ? alianza.condiciones.length
              ? [
                  {
                    key: 'terms',
                    label: L.terms,
                    value: alianza.condiciones.join('\n'),
                  },
                ]
              : []
            : [{ key: 'terms', label: L.terms, value: pass.card.terms || '—' }]),
          { key: 'contact', label: L.contact, value: brandName },
          {
            // Apple Wallet detecta URLs en value y las hace clickeables.
            // El usuario tap el ⓘ del pase, ve "Creado por <marca>" con el
            // link y al tap abre Safari en el dominio de la marca dueña.
            key: 'powered',
            label: `Creado por ${passBrand.name}`,
            value: passBrandHref,
            attributedValue: `<a href="${passBrandHref}">${passBrandDomain}</a>`,
          },
        ],
      },
    };

    const certPem = this.loadAppleCert();
    const wwdrPem = this.loadAppleWwdr();

    if (!certPem || !wwdrPem) {
      this.logger.warn('Apple Wallet certs not configured; returning mock pass.json');
      return Buffer.from(JSON.stringify(passJson, null, 2));
    }

    // Producción: usar passkit-generator. Importación dinámica para que dev sin certs no falle.
    const { PKPass } = await import('passkit-generator');

    // Strip dinámico por pass — gradient de colores de la card + grid de
    // sellos con el icono elegido por el tenant. Reemplaza la strip default
    // que solo era gradient verde sólido.
    let dynamicStrips: Record<string, Buffer> = {};
    /** Franja de un estilo elegido en el editor (taza, cono, anillo…). `null` = cartón clásico. */
    let conEstilo: Record<string, Buffer> | null = null;
    // Una tarjeta de CLUB es `STAMPS` por dentro, así que caía aquí y se
    // dibujaba su cartón. Para un cupo pequeño se lee bien —cuatro círculos
    // llenos son «te quedan cuatro lavadas»—, pero tiene dos problemas:
    //
    //  · El grid se corta en 20 círculos por diseño. Un plan de 30 clases
    //    pintaba 20 mientras la cabecera decía «7 / 30»: la foto y el número
    //    contando cosas distintas.
    //  · El denominador salía de `card.stampsRequired`, que es el cupo del
    //    PLAN, y la cabecera usa el del PERÍODO. Si el negocio sube el plan a
    //    mitad de mes, el socio veía «7 / 10» encima de 15 círculos.
    //
    // Por eso el club manda su propio cupo, y por encima de 20 se queda sin
    // cartón: el número de la cabecera es entonces la única versión.
    const cupoDibujable = club ? club.cupo : (pass.card.stampsRequired ?? 10);
    // La ALIANZA tiene su propia franja: el logo de la empresa en el centro y
    // el beneficio debajo. Antes caía en el cartón de sellos y, con
    // `stampsRequired: 1`, dibujaba UN disco vacío enorme en mitad del pase —
    // que se lee como «te falta algo por llenar» justo encima de un descuento
    // que la persona ya tiene.
    if (alianza) {
      dynamicStrips = await this.generateAllianceStrip({
        primary: pass.card.primaryColor,
        secondary: pass.card.secondaryColor,
        logoUrl: pass.card.logoUrl,
        empresa: alianza.empresa,
      });
    } else if (!club && (conEstilo = await this.franjaDeTarjetaConEstilo(pass.card, pass, wa.freeRewards))) {
      dynamicStrips = conEstilo;
    } else if (pass.card.type === 'STAMPS' && (!club || cupoDibujable <= 20)) {
      const c: any = pass.card;
      dynamicStrips = await this.generateStampsStrip({
        primary: pass.card.primaryColor,
        secondary: pass.card.secondaryColor,
        required: cupoDibujable,
        stamped: pass.stampsCount,
        icon: c.stampIcon || '☕',
      stampIconImageUrl: c.stampIconImageUrl ?? null,
        // Colores avanzados (opcionales). Si null, generateStampsStrip
        // usa defaults computados desde primary/secondary.
        stampActiveColor: c.stampActiveColor ?? null,
        stampInactiveColor: c.stampInactiveColor ?? null,
        stampContourColor: c.stampContourColor ?? null,
        centerBgColor: c.centerBgColor ?? null,
        // Wallet V3 — fondo del área de sellos EFECTIVO (gate de render de
        // customBackgrounds: si la marca lo apagó, IMAGE cae a uniforme aunque
        // ya estuviera guardado o venga de un clonado).
        ...this.effectiveStampBg(c, wa),
        // Premios Free solo si la marca lo permite (gate de render, además del
        // gate de guardado en cards.service).
        freeRewards: wa.freeRewards ? ((c.freeRewards as any) ?? []) : [],
      });
    } else if (pass.card.type === 'COUPON') {
      dynamicStrips = await this.generateCouponStrip({
        primary: pass.card.primaryColor,
        secondary: pass.card.secondaryColor,
        rewardText: pass.card.rewardText || '',
        heroImageUrl: pass.card.heroImageUrl || null,
        redeemed: pass.status === 'COMPLETED',
      });
    }

    // Imágenes del tenant:
    // - icon.png (cuadrado): banner de push notification del iPhone + ícono
    //   en notification center.
    // - logo.png (rectangular, max 160×50): header arriba-izquierda del
    //   pase. Si el tenant NO tiene logoUrl, devolvemos un PNG transparente
    //   para que el logo de Clubify default no aparezca (pedido del cliente).
    // Logo del wallet: walletLogoUrl tiene prioridad (logo dedicado con
    // alpha que el dueño sube específicamente para wallet en /app/cards),
    // sino fallback al logoUrl general del negocio. Tratar string vacío
    // como ausente — el frontend puede mandar '' al borrar y ?? solo cae
    // con null/undefined, lo que dejaba el logo transparente aunque
    // logoUrl existiera.
    // `candidates` se calcula más arriba, antes de `passJson`: la credencial
    // necesita saber YA si va a tener logo para decidir si se queda sin nombre
    // escrito en la cabecera.

    let tenantLogos: Record<string, Buffer> = {};
    let usedLogoUrl: string | null = null;
    const logoChip = (pass.card as any).logoBgColor as string | null | undefined;
    // La forma que el negocio eligio en el editor. Hasta ahora solo existia en
    // la vista previa del panel: el pase instalado enseñaba el logo apaisado y
    // el fondo en cuadrado aunque se hubiera elegido «circular».
    const logoForma = (pass.card as any).logoShape as string | null | undefined;
    for (const url of candidates) {
      const attempt = await this.generateTenantLogos(url, logoChip, logoForma);
      const main = attempt['logo.png'];
      // Un PNG 160×50 totalmente transparente pesa ~130 bytes. Si lo que
      // generamos es <500 bytes, asumimos que el chroma-key vació la
      // imagen (probablemente JPG todo-blanco del cropper viejo) y damos
      // chance al siguiente candidato.
      if (main && main.length >= 500) {
        tenantLogos = attempt;
        usedLogoUrl = url;
        break;
      }
      this.logger.log(
        `[LOGO] candidato ${url} produjo logo.png de ${main?.length ?? 0}b — intentando siguiente`,
      );
    }
    if (usedLogoUrl) {
      this.logger.log(`[LOGO] usando ${usedLogoUrl} para pass=${pass.id}`);
    } else {
      this.logger.log(`[LOGO] sin logo válido para pass=${pass.id} — pase sin logo`);
    }

    // LA FRANJA DE LA CREDENCIAL, aquí abajo y no arriba con las demás: es la
    // única que necesita el logo YA RESUELTO. `usedLogoUrl` es el candidato
    // que de verdad produjo una imagen visible —la lista prueba el de la
    // tarjeta, el del negocio y el de la marca, en ese orden— y usar el
    // primero de la lista habría dibujado en el centro un logo que la
    // cabecera ya había descartado por venir vacío.
    //
    // Sin logo no hay franja: una banda de color plano sin nada dentro no
    // dice nada y se ve como un error de carga. El pase queda liso, que es
    // como estaba.
    if (info && usedLogoUrl) {
      dynamicStrips = await this.generateCredentialStrip({
        primary: pass.card.primaryColor,
        logoUrl: usedLogoUrl,
        logoBgColor: logoChip ?? null,
        logoShape: logoForma ?? null,
      });
      // Y ENTONCES SE QUITA EL DE LA ESQUINA. Si se deja, el mismo logo sale
      // dos veces: diminuto arriba a la izquierda y grande en el centro. El
      // bucle de candidatos de arriba tiene que correr igual —es quien nos
      // dice CUÁL logo sirve—, así que lo que se sustituye es el resultado.
      //
      // Van los PNG transparentes, no `{}`: sin `logo*.png` propios, el
      // merge de más abajo deja pasar los de `wallet-defaults`, que son de
      // Clubify. Es la misma trampa que la franja verde.
      if (Object.keys(dynamicStrips).length > 0) {
        tenantLogos = await this.generateTenantLogos(null);
      }
    }

    // icon.png usa pushLogoUrl con prioridad sobre walletLogoUrl/logoUrl.
    // Apple Wallet usa icon.png exclusivamente para:
    //  - banner de notificación push en lockscreen
    //  - ícono del pase en la lista de la app Wallet
    // El logo.png (header del pase abierto) sigue usando el candidate
    // resuelto arriba — así el diseño visual del pase NO cambia.
    const pushLogoUrl =
      normalize((pass.tenant as any).pushLogoUrl) ??
      usedLogoUrl ??
      candidates[0] ??
      null;
    const tenantIcons = await this.generateTenantIcons(pushLogoUrl);

    // FUGA DE MARCA. `certs/wallet-defaults/strip*.png` es un degradado VERDE
    // CLUBIFY (#3dc66f → #22984e), y se metía SIEMPRE: solo lo tapaba
    // `dynamicStrips` cuando generábamos una. Las tarjetas que no generan
    // franja —la informativa, y también POINTS, CASHBACK, MEMBERSHIP, GIFT—
    // salían con esa banda verde cruzando el pase. Una credencial de fondo
    // negro de un restaurante de Sellea con la banda verde de Clubify en
    // medio: exactamente lo que no puede pasar.
    //
    // Es el MISMO problema que el logo, que ya se arregló mandando un PNG
    // transparente cuando el negocio no tiene el suyo (ver el comentario de
    // arriba). A la franja se le olvidó.
    //
    // Sin `strip*.png`, Apple pinta el pase con su `backgroundColor`, que es
    // el color de la tarjeta: una sola superficie. Que es justo lo que una
    // credencial quiere.
    //
    // También cubre el caso en que la generación FALLE en una tarjeta de
    // sellos: preferimos un pase liso del color del negocio antes que uno con
    // la banda de otra marca.
    const imagenesBase = imagenesSinFranjaAjena(
      this.loadDefaultImages(),
      Object.keys(dynamicStrips).length > 0,
    );

    const buffers: Record<string, Buffer> = {
      'pass.json': Buffer.from(JSON.stringify(passJson)),
      ...imagenesBase,
      ...tenantIcons, // override icon*.png con el logo del tenant si existe
      ...tenantLogos, // override logo*.png (transparente o tenant)
      ...dynamicStrips, // override strip*.png si los generamos
    };

    // El pass.pem tiene cert + key concatenados. passkit-generator parsea el
    // PRIMER BEGIN block del buffer que recibe en cada campo, así que
    // necesitamos extraerlos por separado en lugar de pasar el blob completo
    // a signerCert y signerKey (sino lee "CERTIFICATE" para ambos y falla).
    const blob = certPem.toString('utf8');
    const certOnly = this.extractPemBlock(blob, 'CERTIFICATE');
    const keyOnly =
      this.extractPemBlock(blob, 'RSA PRIVATE KEY') ||
      this.extractPemBlock(blob, 'PRIVATE KEY') ||
      this.extractPemBlock(blob, 'ENCRYPTED PRIVATE KEY');

    if (!certOnly || !keyOnly) {
      this.logger.warn(
        `Apple cert/key no separables (cert=${!!certOnly}, key=${!!keyOnly}); returning mock`,
      );
      return Buffer.from(JSON.stringify(passJson, null, 2));
    }

    const passphrase = process.env.APPLE_PASS_CERT_PASSWORD || undefined;
    const certOpts: any = {
      wwdr: wwdrPem,
      signerCert: Buffer.from(certOnly),
      signerKey: Buffer.from(keyOnly),
    };
    if (passphrase) certOpts.signerKeyPassphrase = passphrase;

    const pkpass = new PKPass(buffers, certOpts);
    return pkpass.getAsBuffer();
  }

  /**
   * El header de una tarjeta de CLUB.
   *
   * La etiqueta es la unidad del negocio en plural —CAFÉS, LAVADAS, CLASES—
   * porque es su palabra y es la que el cliente reconoce. El aviso de cambio
   * dice «Te quedan: 7 / 10» y no «Sellos: 7»: con el texto de sellos, el
   * cliente leía que llevaba 7 acumulados cuando le quedaban 7 por gastar.
   *
   * Pausada enseña EN PAUSA en vez del número, para que el socio no se plante
   * en el mostrador con un saldo que la caja le va a rechazar.
   */
  private headerClub(
    pass: { stampsCount: number },
    club: {
      unidad: string;
      cupo: number;
      detenida: boolean;
      dadaDeBaja: boolean;
    },
    L: ReturnType<typeof passLabels>,
  ) {
    const etiqueta = club.unidad.trim()
      ? pluralUnidad(club.unidad, 2).toUpperCase()
      : L.club_unit;
    // El aviso cambia con el valor. Con «Te quedan: %@» siempre, al pausar el
    // banner del móvil decía literalmente «Te quedan: EN PAUSA».
    const detenido = club.dadaDeBaja ? L.club_ended : L.club_paused;
    return {
      key: 'club',
      label: etiqueta,
      // Sin espacios alrededor de la barra. Apple reparte la fila de arriba
      // entre el nombre del negocio y este campo, y cada carácter de más aquí
      // se lo come al nombre: con «10 / 10» salía «DEMO CLU…10 / 10», pegados y
      // con la marca cortada. Dos caracteres menos y el nombre respira.
      value: club.detenida ? detenido : `${pass.stampsCount}/${club.cupo}`,
      changeMessage: club.detenida ? L.club_stopped_change : L.club_change,
    };
  }

  private headerAlianza(
    a: { estado: string; empresa: string },
    L: ReturnType<typeof passLabels>,
  ) {
    const valor =
      a.estado === 'ACTIVO'
        ? L.alliance_active
        : a.estado === 'FINALIZADO'
          ? L.alliance_ended
          : a.estado === 'BLOQUEADA'
            ? L.alliance_blocked
            : L.alliance_paused;
    return {
      key: 'alliance',
      label: L.alliance,
      value: valor,
      changeMessage: L.alliance_change,
    };
  }

  /**
   * Calcula el header field principal del pkpass según el tipo de tarjeta.
   * Cada tipo muestra el dato relevante (sellos / saldo / visitas / tier).
   */
  private buildHeaderField(
    pass: any,
    L: ReturnType<typeof passLabels>,
  ): {
    key: string;
    label: string;
    value: string;
    changeMessage: string;
  } {
    const t = pass.card.type;
    if (t === 'CASHBACK') {
      const bal = Math.round(Number(pass.cashbackBalance ?? 0));
      return {
        key: 'cashback',
        label: L.balance,
        value: `$${bal.toLocaleString('es-CO')}`,
        changeMessage: L.balance_change,
      };
    }
    if (t === 'VISITS') {
      return {
        key: 'visits',
        label: L.visits,
        value: `${pass.visitsCount ?? 0} / ${pass.card.visitsRequired ?? 10}`,
        changeMessage: L.visits_change,
      };
    }
    if (t === 'POINTS') {
      const pts = Math.round(Number(pass.pointsBalance ?? 0));
      return {
        key: 'points',
        label: L.points,
        value: `${pts}`,
        changeMessage: L.points_change,
      };
    }
    if (t === 'MEMBERSHIP') {
      return {
        key: 'tier',
        label: L.tier,
        value: nivelMostrado(pass.currentTier, pass.card?.tiers) || L.member_default,
        changeMessage: L.tier_change,
      };
    }
    // COUPON: single-use. El header muestra el estado del cupón, no
    // sellos. DISPONIBLE = todavía no se redimió; REDIMIDO = ya se usó
    // (status COMPLETED). El operador escanea el QR → REDEEM → auto-
    // promote a stamps card.
    if (t === 'COUPON') {
      const redeemed = pass.status === 'COMPLETED';
      return {
        key: 'coupon',
        label: L.coupon,
        value: redeemed ? L.coupon_redeemed : L.coupon_available,
        changeMessage: L.coupon_change,
      };
    }
    // STAMPS / HYBRID / DISCOUNT / GIFT / MULTI: comportamiento clásico de sellos.
    return {
      key: 'stamps',
      label: L.stamps,
      // Sin espacios, por lo mismo que en el club: la fila de arriba la comparte
      // con el nombre del negocio, y este valor se lo estaba comiendo.
      value: `${pass.stampsCount}/${pass.card.stampsRequired ?? 10}`,
      changeMessage: L.stamps_change,
    };
  }

  /**
   * Genera strip*.png dinámica con el grid de sellos del pase.
   * Apple Wallet exige strip 320×123 / 640×246 / 960×369. Renderizamos un SVG
   * con el gradient de la card + grid de círculos con el icono elegido,
   * y lo convertimos a PNG por cada resolución vía sharp.
   *
   * Layout: si required ≤ 6 → 1 fila; si > 6 → 2 filas balanceadas (10 = 5+5).
   * Sellos llenos = círculo blanco con el emoji; vacíos = círculo translúcido.
   */
  /** Proxy del GET del LoyaltyObject de Google Wallet — para diagnóstico. */
  async getGoogleObjectRaw(objectId: string) {
    return this.googleWallet.getObjectRaw(objectId);
  }

  /**
   * Genera el hero image del pase para Google Wallet (1032×336 PNG).
   * Contiene título grande + 3 columnas de stats (sellos faltantes,
   * recompensas disponibles, premio siguiente). Renderiza por pase para
   * que las stats reflejen el estado real del cliente.
   */
  async generatePassHeroImage(passId: string): Promise<Buffer | null> {
    const sharp = (await import('sharp')).default;
    const pass = await this.prisma.pass.findUnique({
      where: { id: passId },
      include: {
        card: true,
        customer: { select: { locale: true } },
        // El negocio es el respaldo del idioma cuando el cliente no eligió.
        tenant: { select: { locale: true } },
      },
    });
    if (!pass) return null;
    const L = passLabels(localeDelPase(pass));
    const t = pass.card.type;
    if (t !== 'STAMPS' && t !== 'HYBRID' && t !== 'VISITS') return null;
    // Una ALIANZA no lleva hero. Es lo más grande del pase en Android y aquí
    // mentía entero: «Acumula sellos y obtén beneficios», «Sellos faltantes: 1»
    // y «Recompensas: 0 premios» encima de un descuento permanente que no
    // acumula nada. Devolver null hace que Google se salte el módulo.
    if (pass.card.convenioId) return null;
    // Una tarjeta de CLUB es `STAMPS` por dentro y caía aquí con los textos de
    // un cartón: «Acumula sellos y obtén beneficios», y de «Sellos faltantes»
    // el número de los que YA SE GASTÓ. Justo al revés de lo que significa.
    const club = pass.card.clubPlanId
      ? await clubDelPase(this.prisma, pass.card.clubPlanId, pass.id)
      : null;
    const required = club
      ? club.cupo
      : t === 'VISITS'
        ? pass.card.visitsRequired ?? 10
        : pass.card.stampsRequired ?? 10;
    const current = t === 'VISITS' ? pass.visitsCount : pass.stampsCount;
    const remaining = Math.max(0, required - current);
    const rewardText = pass.card.rewardText || 'Premio';
    const primary = pass.card.primaryColor || '#6366F1';
    const secondary = pass.card.secondaryColor || '#A855F7';

    const W = 1032;
    const H = 336;
    const title = club ? L.club_hero : L.accumulate;

    // Columnas equidistantes ocupando el 78% del ancho, centradas. El número
    // sale de cuántas haya: el club usa DOS y con la rejilla fija de tres se
    // quedaban pegadas a la izquierda con un hueco a la derecha.
    const colsAreaY = 200;
    const colsW = W * 0.78;
    const colsStart = (W - colsW) / 2;
    const centroDeColumna = (i: number, total: number) =>
      colsStart + (colsW / total) * (i + 0.5);

    const iconoCarton =
      '<path d="M-18 -20 h36 v40 h-36 z M-18 -12 h36 M-12 -16 h6 M-2 -16 h6 M10 -16 h6 M-12 -8 h6 M-2 -8 h6 M10 -8 h6 M-12 0 h6 M-2 0 h6 M10 0 h6 M-12 8 h6 M-2 8 h6 M10 8 h6" stroke="white" stroke-width="2.5" fill="none" stroke-linecap="round"/>';
    const iconoRegalo =
      '<path d="M-18 -4 h36 v20 h-36 z M-18 -4 h36 v-6 h-36 z M0 -10 v26 M-12 -10 a6 6 0 1 1 12 0 a6 6 0 1 1 12 0" stroke="white" stroke-width="2.5" fill="none" stroke-linejoin="round"/>';

    const stats = club
      ? [
          // Lo que le queda, con la palabra del negocio. Es el único número
          // que le importa al socio delante del mostrador.
          {
            icon: iconoCarton,
            label: L.club_left,
            value: L.club_left_count(current, pluralUnidad(club.unidad, current)),
          },
          {
            icon: iconoRegalo,
            label: L.club_hero,
            value: L.club_left_count(club.cupo, pluralUnidad(club.unidad, club.cupo)),
          },
        ]
      : [
      {
        icon: iconoCarton,
        label: L.missing_stamps,
        value: L.stamps_left(remaining),
      },
      {
        icon: iconoRegalo,
        label: L.rewards,
        value: L.rewards_count(0),
      },
      {
        icon: '<path d="M-14 -16 h28 v8 a14 14 0 0 1 -14 14 a14 14 0 0 1 -14 -14 z M-14 -10 h-6 v4 a6 6 0 0 0 6 6 M14 -10 h6 v4 a6 6 0 0 1 -6 6 M-6 12 h12 v6 h-12 z" stroke="white" stroke-width="2.5" fill="none" stroke-linejoin="round" stroke-linecap="round"/>',
        label: L.next_reward,
        value: rewardText.length > 22 ? rewardText.slice(0, 20) + '…' : rewardText,
      },
        ];

    const colSvg = stats
      .map((s, i) => {
        const cx = centroDeColumna(i, stats.length);
        return `
        <g transform="translate(${cx} ${colsAreaY})">
          ${s.icon}
        </g>
        <text x="${cx}" y="${colsAreaY + 50}" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="20" fill="rgba(255,255,255,0.78)" font-weight="500">${this.escapeXml(s.label)}</text>
        <text x="${cx}" y="${colsAreaY + 80}" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="26" fill="white" font-weight="700">${this.escapeXml(s.value)}</text>
      `;
      })
      .join('');

    // Modo glass (heroImageUrl): foto base + overlay oscuro gradient para
    // legibilidad del texto blanco. Mismo patrón visual que el strip.
    // Modo gradient (sin hero): fallback original con colors de la card.
    const heroImageUrl = (pass.card as any).heroImageUrl as string | null;
    const usingHero = !!heroImageUrl;
    const bgRect = usingHero
      ? `<rect width="100%" height="100%" fill="url(#heroOverlay)"/>`
      : `<rect width="100%" height="100%" fill="url(#bg)"/>
         <rect width="100%" height="100%" fill="url(#depth)"/>`;
    const svg = `
<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${primary}"/>
      <stop offset="100%" stop-color="${secondary}"/>
    </linearGradient>
    <linearGradient id="depth" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="rgba(255,255,255,0.10)"/>
      <stop offset="50%" stop-color="rgba(255,255,255,0)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.18)"/>
    </linearGradient>
    <linearGradient id="heroOverlay" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="rgba(0,0,0,0.40)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.78)"/>
    </linearGradient>
  </defs>
  ${bgRect}
  <text x="${W / 2}" y="100" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="48" fill="white" font-weight="800" style="filter: drop-shadow(0 2px 6px rgba(0,0,0,0.40));">${this.escapeXml(title)}</text>
  ${colSvg}
</svg>`.trim();

    // Si usamos hero: bajar la imagen, cover 1032×336, y componer SVG encima.
    // Si falla la red: fallback al SVG-only para no romper el render.
    let baseImage: Buffer | null = null;
    if (usingHero && heroImageUrl) {
      try {
        const res = await fetch(heroImageUrl);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          baseImage = await sharp(buf)
            .resize(W, H, { fit: 'cover', position: 'center' })
            .png()
            .toBuffer();
        }
      } catch (e: any) {
        this.logger.warn(
          `[PASS HERO] heroImageUrl fetch falló: ${e?.message ?? e} — fallback gradient`,
        );
      }
    }
    const compositeBase = baseImage
      ? sharp(baseImage).composite([{ input: Buffer.from(svg, 'utf8') }])
      : sharp(Buffer.from(svg, 'utf8'));
    return compositeBase.png().toBuffer();
  }

  /**
   * Genera la imagen del strip de sellos del pase como PNG público.
   * Usado por Google Wallet (imageModulesData) para mostrar la grilla de
   * sellos similar al strip de Apple Wallet. Devuelve null si el tipo de
   * tarjeta no usa strip (CASHBACK/POINTS/etc).
   */
  async generatePassStripImage(passId: string): Promise<Buffer | null> {
    const pass = await this.prisma.pass.findUnique({
      where: { id: passId },
      include: { card: true },
    });
    if (!pass) return null;
    const t = pass.card.type;
    // Cashback y VIP no tienen cartón: solo llevan franja si el negocio eligió
    // su estilo (Saldo, VIP). OJO: un `null` aquí es un 404, y un 404 en un
    // módulo de imagen ABORTA el guardado en Google (ver el caso de alianzas
    // en google-wallet.service). Por eso allí el módulo solo se pide cuando
    // `tieneFranjaConEstilo` dice que sí.
    if (t === 'CASHBACK' || t === 'MEMBERSHIP') {
      const conEstilo = await this.franjaDeTarjetaConEstilo(pass.card, pass, false);
      return conEstilo?.['strip@2x.png'] ?? null;
    }
    if (t !== 'STAMPS' && t !== 'HYBRID' && t !== 'VISITS') return null;
    // La ALIANZA sirve su propia franja —el logo de la empresa en el centro—
    // en vez del cartón de sellos, que con `stampsRequired: 1` dibujaba un
    // disco vacío enorme en mitad del pase.
    if (pass.card.convenioId) {
      const a = await alianzaDelPase(this.prisma, pass.card.convenioId, pass.id);
      if (!a) return null;
      const tiras = await this.generateAllianceStrip({
        primary: pass.card.primaryColor,
        secondary: pass.card.secondaryColor,
        logoUrl: pass.card.logoUrl,
        empresa: a.empresa,
      });
      return tiras['strip@2x.png'] ?? tiras['strip.png'] ?? null;
    }
    const c: any = pass.card;
    const required =
      t === 'VISITS'
        ? pass.card.visitsRequired ?? 10
        : pass.card.stampsRequired ?? 10;
    const stamped = t === 'VISITS' ? pass.visitsCount : pass.stampsCount;
    const waStrip = await this.getWalletAdvancedForTenant(pass.tenantId);
    // Misma franja que el iPhone si la tarjeta tiene estilo. El club se queda
    // con su cartón: su cupo es el del plan, no `stampsRequired`.
    if (!pass.card.clubPlanId) {
      const conEstilo = await this.franjaDeTarjetaConEstilo(pass.card, pass, waStrip.freeRewards);
      if (conEstilo) return conEstilo['strip@2x.png'] ?? null;
    }
    const result = await this.generateStampsStrip({
      primary: pass.card.primaryColor,
      secondary: pass.card.secondaryColor,
      required,
      stamped,
      icon: c.stampIcon || '☕',
      stampIconImageUrl: c.stampIconImageUrl ?? null,
      stampActiveColor: c.stampActiveColor ?? null,
      stampInactiveColor: c.stampInactiveColor ?? null,
      stampContourColor: c.stampContourColor ?? null,
      centerBgColor: c.centerBgColor ?? null,
      // Opción 2 (glassmorphism con foto hero) — si la card tiene
      // heroImageUrl, la usamos como base del strip con overlay oscuro
      // y los sellos en glass encima. Sino, fallback al gradient actual.
      heroImageUrl: c.heroImageUrl ?? null,
      // Wallet V3 — fondo del área de sellos EFECTIVO (gate de render de
      // customBackgrounds, ver effectiveStampBg).
      ...this.effectiveStampBg(c, waStrip),
      freeRewards: waStrip.freeRewards ? ((c.freeRewards as any) ?? []) : [],
    });
    // Usamos la versión @2x (640×246) que se ve bien en Android y desktop.
    return result['strip@2x.png'] ?? result['strip.png'] ?? null;
  }

  /**
   * PREVIEW del strip de sellos para el panel (config aún NO guardada). Usa el
   * MISMO generador que produce el strip real del pase (`generateStampsStrip`)
   * — no reimplementa el dibujo — y devuelve las 3 imágenes PNG reales (data
   * URLs base64) en los estados VACÍO (0), MITAD (floor(n/2)) y COMPLETO (n).
   * No toca DB: recibe la config del cuerpo del request. Así el negocio ve la
   * imagen EXACTA que recibirá el cliente en su Wallet, sin persistir nada.
   */
  async previewStampStrips(cfg: {
    primaryColor?: string | null;
    secondaryColor?: string | null;
    stampsRequired?: number | null;
    stampIcon?: string | null;
    stampIconImageUrl?: string | null;
    stampActiveColor?: string | null;
    stampInactiveColor?: string | null;
    stampContourColor?: string | null;
    centerBgColor?: string | null;
    heroImageUrl?: string | null;
    stampBgType?: 'GRADIENT' | 'SOLID' | 'IMAGE' | null;
    stampBgImageUrl?: string | null;
    freeRewards?: Array<{
      pos: number;
      text?: string | null;
      emoji?: string | null;
      circleColor?: string | null;
      textColor?: string | null;
      active?: boolean;
    }>;
  }): Promise<{ empty: string; half: string; full: string }> {
    // Clamp defensivo: el grid soporta hasta 2 filas; > ~20 se ve mal.
    const required = Math.min(
      Math.max(Math.floor(cfg.stampsRequired ?? 10), 1),
      20,
    );
    const base = {
      primary: cfg.primaryColor || '#6366F1',
      secondary: cfg.secondaryColor || '#A855F7',
      required,
      icon: cfg.stampIcon || '☕',
      stampIconImageUrl: cfg.stampIconImageUrl ?? null,
      stampActiveColor: cfg.stampActiveColor ?? null,
      stampInactiveColor: cfg.stampInactiveColor ?? null,
      stampContourColor: cfg.stampContourColor ?? null,
      centerBgColor: cfg.centerBgColor ?? null,
      heroImageUrl: cfg.heroImageUrl ?? null,
      stampBgType: cfg.stampBgType ?? undefined,
      stampBgImageUrl: cfg.stampBgImageUrl ?? null,
      freeRewards: cfg.freeRewards ?? [],
    };
    const counts = [0, Math.floor(required / 2), required];
    const [emptyR, halfR, fullR] = await Promise.all(
      counts.map((stamped) =>
        this.generateStampsStrip({ ...base, stamped }),
      ),
    );
    const toDataUri = (r: Record<string, Buffer>): string => {
      const buf = r['strip@2x.png'] ?? r['strip.png'];
      return `data:image/png;base64,${buf.toString('base64')}`;
    };
    return {
      empty: toDataUri(emptyR),
      half: toDataUri(halfR),
      full: toDataUri(fullR),
    };
  }

  /**
   * La franja del pase de una ALIANZA: el logo de la empresa en grande y
   * centrado, con el beneficio debajo.
   *
   * Se dibuja aparte del cartón de sellos porque no cuenta nada. Aquí el
   * protagonista es de QUIÉN es el convenio —la persona lo enseña en la caja y
   * lo primero que tiene que leerse es «Ecopetrol»— y qué le dan.
   *
   * El logo va sobre un disco BLANCO: los logos corporativos suelen venir con
   * fondo transparente y en negro, y sobre el color del negocio desaparecen.
   * Si no hay logo, se pintan las iniciales de la empresa, que es mejor que un
   * hueco.
   */
  private async generateAllianceStrip(opts: {
    primary: string;
    secondary: string;
    logoUrl?: string | null;
    empresa: string;
  }): Promise<Record<string, Buffer>> {
    const sharp = (await import('sharp')).default;
    const W = 640;
    const H = 246;

    const escapar = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Iniciales de la empresa para cuando no hay logo: «Ecopetrol» → «E»,
    // «Grupo Aval» → «GA». Máximo dos, que es lo que cabe legible.
    const iniciales = opts.empresa
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('');

    // El logo se descarga y se mete en el disco. Si falla —URL caída, formato
    // raro— se cae a las iniciales en vez de dejar el pase a medio pintar.
    const R = 62;
    const CX = W / 2;
    const CY = 96;
    let logoPng: Buffer | null = null;
    if (opts.logoUrl) {
      try {
        const r = await fetch(opts.logoUrl);
        if (r.ok) {
          const bruto = Buffer.from(await r.arrayBuffer());
          logoPng = await sharp(bruto)
            .resize(R * 2 - 24, R * 2 - 24, { fit: 'inside', withoutEnlargement: false })
            .png()
            .toBuffer();
        }
      } catch {
        logoPng = null;
      }
    }

    // El beneficio NO se pinta aquí. Lo lleva el campo «BENEFICIO» que Apple
    // dibuja justo debajo de esta imagen, así que ponerlo en las dos partes lo
    // enseñaba dos veces seguidas. Además el campo los lleva TODOS y completos
    // («10% de descuento · Bebida gratis»), mientras que aquí solo cabía el
    // primero recortado a 42 caracteres.
    //
    // Así cada parte hace una cosa: la imagen dice DE QUIÉN es la tarjeta —el
    // logo de la empresa y su nombre— y el texto de debajo dice QUÉ le dan.
    const empresa = escapar(opts.empresa.slice(0, 30));

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${opts.primary}"/>
          <stop offset="100%" stop-color="${opts.secondary || opts.primary}"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#g)"/>
      <circle cx="${CX}" cy="${CY}" r="${R}" fill="#FFFFFF"/>
      ${
        logoPng
          ? ''
          : `<text x="${CX}" y="${CY + 20}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="54" font-weight="700" fill="${opts.primary}">${escapar(iniciales)}</text>`
      }
      <text x="${CX}" y="${CY + R + 42}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="30" font-weight="700" fill="#FFFFFF">${empresa}</text>
    </svg>`;

    let base = sharp(Buffer.from(svg));
    if (logoPng) {
      const meta = await sharp(logoPng).metadata();
      base = sharp(
        await base
          .composite([
            {
              input: logoPng,
              left: Math.round(CX - (meta.width ?? 0) / 2),
              top: Math.round(CY - (meta.height ?? 0) / 2),
            },
          ])
          .png()
          .toBuffer(),
      );
    }
    const png1 = await base.png().toBuffer();

    // Apple pide las tres resoluciones. Se escala desde la de 1x en vez de
    // redibujar: el SVG es plano y no gana nada rehaciéndolo.
    const [png2, png3] = await Promise.all([
      sharp(png1).resize(W * 2, H * 2).png().toBuffer(),
      sharp(png1).resize(W * 3, H * 3).png().toBuffer(),
    ]);
    return { 'strip.png': png1, 'strip@2x.png': png2, 'strip@3x.png': png3 };
  }

  /**
   * La franja de una CREDENCIAL: el logo del negocio, grande y centrado.
   *
   * Es la única forma de centrar un logo en Apple Wallet. `logo.png` va anclado
   * arriba a la izquierda y limitado a 160×50 puntos; lo único que ocupa el
   * ancho completo del pase es la franja. Por eso esto es una imagen y no un
   * campo.
   *
   * DOS DECISIONES DE DIBUJO, con motivo:
   *
   * 1. EL FONDO ES PLANO Y DEL COLOR DE LA TARJETA, no un degradado como el de
   *    la alianza. Apple pinta el resto del pase con `backgroundColor`, que es
   *    un color sólido; un degradado aquí dejaría una costura visible justo
   *    donde acaba la imagen. Con el mismo color plano no se ve dónde empieza
   *    la franja y el logo parece flotar en la tarjeta, que es lo que se pidió:
   *    «ajustado al estilo de la tarjeta».
   *
   * 2. EL LOGO VA LIMPIO, SIN DISCO DETRÁS —al revés que la alianza—. Allí el
   *    logo es de OTRA empresa y casi siempre viene negro sobre transparente,
   *    así que el disco blanco es obligatorio. Aquí el logo es del propio
   *    negocio, sobre el color que ese mismo negocio eligió, y meterle una
   *    plancha por defecto le rompe el diseño.
   *
   *    Pero un logo oscuro sobre un fondo oscuro desaparece, y el fondo de una
   *    credencial es oscuro POR DISEÑO: `motivoParaRechazarElColor` no deja
   *    guardar un color que no contraste con el texto blanco del pase. Así que
   *    se mide —`planchaParaElLogo`— y la plancha solo se pinta cuando de
   *    verdad hace falta. Medir y no adivinar: este fallo tampoco se vería en
   *    la vista previa del panel, porque allí se pinta sobre el mismo color.
   */
  private async generateCredentialStrip(opts: {
    primary: string;
    logoUrl: string;
    logoBgColor?: string | null;
    logoShape?: string | null;
  }): Promise<Record<string, Buffer>> {
    const sharp = (await import('sharp')).default;
    const W = ANCHO_FRANJA;
    const H = ALTO_FRANJA;
    // EL MISMO COLOR QUE `backgroundColor`, leído de la misma forma. Si el hex
    // no se entiende no se dibuja franja: Apple caería a su respaldo y una
    // franja de otro color se vería como una banda cruzando el pase, que es
    // peor que no tener ninguna.
    const fondo = aRgb(opts.primary);
    if (!fondo) return {};

    try {
      const r = await fetch(opts.logoUrl);
      if (!r.ok) return {};
      // Mismo tratamiento que el logo de la cabecera: si el PNG trae fondo
      // blanco sólido, se le quita el blanco PEGADO AL BORDE. Sin esto, un logo
      // con fondo blanco pinta un ladrillo blanco en medio del pase.
      const limpio = await this.prepareLogoForWallet(
        Buffer.from(await r.arrayBuffer()),
      );

      // FUERA EL MARGEN MUERTO QUE TRAE EL ARCHIVO.
      //
      // Casi todos los logos vienen con aire alrededor: un PNG con su marca en
      // medio de un lienzo transparente, o —como el de Degodoy— un JPG cuadrado
      // con el fondo liso y el logotipo pequeño en el centro. Al escalar la
      // imagen entera se escala ese aire, y el logo acababa ocupando un cuarto
      // del sitio que tiene. Renderizado y mirado: «DEGODOY COCINA» salía
      // diminuto en mitad de la franja.
      //
      // `trim` recorta el borde uniforme, sea transparente o de color sólido.
      // Si el logo no tiene margen no hace nada, y si el recorte saliera
      // degenerado —una imagen de un solo color, o casi— se usa la original: es
      // preferible un logo pequeño a uno roto.
      // El umbral va por encima del 10 que trae sharp porque los logos llegan
      // en JPG y su «negro» no es #000000: la compresión lo deja alrededor de
      // #0A0A0A y con el valor de fábrica se recortaba menos margen. `trim`
      // solo avanza desde los bordes hacia dentro, nunca por el centro, así que
      // subirlo no puede comerse el logotipo.
      //
      // LO QUE ESTO NO ARREGLA, y conviene saberlo antes de subirlo más: si el
      // JPG trae un fondo con ruido de compresión —no uniforme— el recorte se
      // detiene, y queda un recuadro tenue del color del archivo sobre el color
      // limpio de la tarjeta. Se ve en el logo real de Degodoy. La solución no
      // es un umbral mayor sino el formato: el campo «logo de wallet» del panel
      // existe justamente para subir un PNG con transparencia.
      const recortado = await sharp(limpio)
        .trim({ threshold: 24 })
        .png()
        .toBuffer()
        .catch(() => limpio);
      const m = await sharp(recortado).metadata();
      const fuente =
        (m.width ?? 0) >= 8 && (m.height ?? 0) >= 8 ? recortado : limpio;

      const caja = cajaDelLogo(W, H);
      const logo = await sharp(fuente)
        .resize(caja.ancho, caja.alto, {
          fit: 'inside',
          withoutEnlargement: false,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .png()
        .toBuffer();
      const meta = await sharp(logo).metadata();
      const lw = meta.width ?? caja.ancho;
      const lh = meta.height ?? caja.alto;

      // Qué parte del logo se distingue del fondo. Con los píxeles en crudo,
      // para poder saltarse los transparentes: contarlos falsea la cuenta.
      const crudo = await sharp(logo).ensureAlpha().raw().toBuffer();
      const queDestaca = contenidoQueContrasta(crudo, fondo);

      // SIN NADA VISIBLE NO SE DIBUJA NADA. `prepareLogoForWallet` borra el
      // blanco pegado al borde, y un logo que sea blanco SÓLIDO —sin
      // transparencia propia— se va entero por ese camino. La cabecera del pase
      // ya se protege de esto probando el siguiente candidato de la lista; aquí
      // no hay lista, y una franja del color del fondo con nada dentro se ve
      // como una imagen que no cargó. Mejor el pase liso, que es como estaba.
      if (queDestaca == null) return {};

      const plancha = planchaParaElLogo({
        fondo,
        logoBgColor: opts.logoBgColor,
        queDestaca,
      });

      const cx = Math.round(W / 2);
      const cy = Math.round(H / 2);
      const capas: Array<{ input: Buffer; left: number; top: number }> = [];

      if (plancha) {
        // La plancha respeta la forma que el negocio eligió para su logo en el
        // editor, la misma que ya usa la cabecera del pase: si eligió
        // «circular», aquí no le sale un rectángulo.
        const forma = (opts.logoShape ?? '').toUpperCase();
        const aire = Math.round(Math.max(lw, lh) * 0.12);
        const lado = Math.max(lw, lh) + aire * 2;
        const pw = forma === 'CIRCLE' ? lado : lw + aire * 2;
        const ph = forma === 'CIRCLE' ? lado : lh + aire * 2;
        const radio =
          forma === 'CIRCLE'
            ? Math.round(Math.min(pw, ph) / 2)
            : forma === 'SQUARE'
              ? 0
              : Math.round(Math.min(pw, ph) * 0.22);
        capas.push({
          input: Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}">` +
              `<rect width="${pw}" height="${ph}" rx="${radio}" ry="${radio}" fill="${plancha}"/>` +
              `</svg>`,
          ),
          left: Math.round(cx - pw / 2),
          top: Math.round(cy - ph / 2),
        });
      }

      capas.push({
        input: logo,
        left: Math.round(cx - lw / 2),
        top: Math.round(cy - lh / 2),
      });

      const png1 = await sharp({
        create: {
          width: W,
          height: H,
          channels: 4,
          background: { ...fondo, alpha: 1 },
        },
      })
        .composite(capas)
        .png()
        .toBuffer();

      const [png2, png3] = await Promise.all([
        sharp(png1).resize(W * 2, H * 2).png().toBuffer(),
        sharp(png1).resize(W * 3, H * 3).png().toBuffer(),
      ]);
      return { 'strip.png': png1, 'strip@2x.png': png2, 'strip@3x.png': png3 };
    } catch (e) {
      // Sin franja el pase queda liso del color del negocio, que es como estaba
      // antes de esto. Lo que NO puede pasar es que un logo caído deje pasar la
      // franja verde de Clubify — de eso se encarga `imagenesSinFranjaAjena`,
      // que mira si generamos alguna.
      this.logger.warn(`generateCredentialStrip error: ${(e as Error).message}`);
      return {};
    }
  }

  private async generateStampsStrip(opts: {
    primary: string;
    secondary: string;
    required: number;
    stamped: number;
    icon: string;
    /** Ícono de sello personalizado (imagen PNG/SVG). Si está, se usa en lugar
     *  del emoji: lleno = a color, vacío = atenuado. */
    stampIconImageUrl?: string | null;
    stampActiveColor?: string | null;
    stampInactiveColor?: string | null;
    stampContourColor?: string | null;
    centerBgColor?: string | null;
    heroImageUrl?: string | null;
    // Wallet V3 — modo de fondo del área de sellos:
    //   GRADIENT (legacy) | SOLID (uniforme = color de la tarjeta) | IMAGE.
    stampBgType?: 'GRADIENT' | 'SOLID' | 'IMAGE';
    stampBgImageUrl?: string | null;
    // Wallet V3 — Premios Free: se dibujan DENTRO del círculo en su posición
    // (badge 🎁 en la esquina + texto). pos es 1-based.
    freeRewards?: Array<{
      pos: number;
      text?: string | null;
      emoji?: string | null;
      circleColor?: string | null;
      textColor?: string | null;
      active?: boolean;
    }>;
  }): Promise<Record<string, Buffer>> {
    const sharp = (await import('sharp')).default;
    const {
      primary,
      secondary,
      required,
      stamped,
      icon,
      stampActiveColor,
      stampInactiveColor,
      stampContourColor,
      centerBgColor,
      heroImageUrl,
      stampBgImageUrl,
    } = opts;
    // Wallet V3 — Premios Free por posición (1-based). Solo los activos.
    const prizeByPos = new Map<number, NonNullable<typeof opts.freeRewards>[number]>();
    for (const fr of opts.freeRewards ?? []) {
      if (fr && fr.active !== false && Number.isFinite(fr.pos)) prizeByPos.set(Math.floor(fr.pos), fr);
    }
    const hasPrizes = prizeByPos.size > 0;
    // Sin stampBgType (llamadas viejas / tarjetas legacy) → GRADIENT, el
    // comportamiento actual, para no cambiar el aspecto de tarjetas existentes.
    const bgType = opts.stampBgType ?? 'GRADIENT';
    // Imagen base detrás de los sellos:
    //  - IMAGE: la imagen dedicada del área de sellos (Wallet V3).
    //  - GRADIENT + heroImageUrl (modo "glass" legacy): se mantiene para no
    //    romper tarjetas viejas que usaban la foto hero como fondo del strip.
    //  - SOLID: sin imagen (fondo uniforme).
    const bgImageUrl =
      bgType === 'IMAGE'
        ? stampBgImageUrl || null
        : bgType === 'GRADIENT'
          ? heroImageUrl || null
          : null;
    // Defaults estilo Starbucks / Apple Wallet: filled = blanco sólido,
    // empty = relleno sutil glassmorphism sin borde marcado. El contorno
    // sólo se dibuja si el tenant lo configuró explícitamente.
    // Cuando hay heroImageUrl (modo glass): los vacíos se ven más sutiles
    // para no competir con la foto, y los llenos quedan blancos puros.
    const usingImage = !!bgImageUrl;
    const fillFull = stampActiveColor ?? '#FFFFFF';
    const fillEmpty =
      stampInactiveColor ?? (usingImage ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.13)');
    const customStroke = stampContourColor ?? null;

    // Resolvemos el renderer del ícono UNA vez (todos los sellos usan el
    // mismo). Emojis con dibujo curado → SVG gourmet; cualquier otro →
    // Twemoji color (antes caía a un check). Bug fix 2026-06-15.
    const iconRenderer = await resolveStampIconRenderer(icon);

    // Ícono de sello PERSONALIZADO (imagen propia). Si carga bien, reemplaza al
    // emoji: sello lleno = imagen a color; sello vacío = misma imagen atenuada
    // (decisión "tu imagen atenuada"). Si la imagen falla → cae al emoji.
    const customUrl = (opts.stampIconImageUrl || '').trim();
    const customFull = customUrl
      ? await resolveCustomImageRenderer(customUrl, { opacity: 1 })
      : null;
    const customFaded = customUrl
      ? await resolveCustomImageRenderer(customUrl, { opacity: 0.34 })
      : null;

    // Wallet V3 — renderers de Premios Free: badge 🎁 (esquina) + emoji propio
    // de cada premio. Emoji color va por Twemoji (no por <text>).
    const giftBadgeRenderer = hasPrizes ? await resolveStampIconRenderer('🎁') : null;
    const prizeEmojiRenderers = new Map<string, typeof iconRenderer>();
    if (hasPrizes) {
      for (const fr of prizeByPos.values()) {
        const e = (fr.emoji || '').trim();
        if (e && !prizeEmojiRenderers.has(e)) {
          prizeEmojiRenderers.set(e, await resolveStampIconRenderer(e));
        }
      }
    }

    const rows = required > 6 ? 2 : 1;
    const perRow = Math.ceil(required / rows);

    // SVG en escala 2x (640×246). Padding/gap generosos para look minimal.
    const W = 640;
    const H = 246;
    const padX = 32;
    const padY = rows === 2 ? 26 : 36;
    const gap = rows === 2 ? 16 : 22;
    const availW = W - padX * 2;
    const availH = H - padY * 2;
    const cellW = (availW - gap * (perRow - 1)) / perRow;
    const cellH = (availH - gap * (rows - 1)) / rows;
    const radius = Math.min(cellW, cellH) / 2;

    // Wallet V3 — dibuja un círculo de Premio Free: fondo (colorCírculo o el
    // relleno normal), emoji + texto (≤2 líneas) dentro, y badge 🎁 en la
    // esquina superior derecha para que se lea "hay un premio aquí".
    const renderPrize = (
      cx: number,
      cy: number,
      prize: NonNullable<typeof opts.freeRewards>[number],
      filled: boolean,
    ): string[] => {
      const out: string[] = [];
      const bg = prize.circleColor || (filled ? fillFull : fillEmpty);
      const shadow = filled ? ' filter="url(#stampShadow)"' : '';
      out.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${bg}"${shadow}/>`);
      const emoji = (prize.emoji || '').trim();
      const text = (prize.text || '').trim();
      const txtColor = prize.textColor || (filled ? '#111827' : '#FFFFFF');
      const emojiR = emoji ? prizeEmojiRenderers.get(emoji) : null;
      const uid = `p${Math.round(cx)}_${Math.round(cy)}`;
      const textLines = (t: string, fs: number, baseY: number) => {
        const lines = this.splitLines(t.toUpperCase(), 9, 2);
        lines.forEach((ln, li) => {
          out.push(
            `<text x="${cx}" y="${baseY + li * fs * 1.05}" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="${fs}" font-weight="800" fill="${txtColor}">${this.escapeXml(ln)}</text>`,
          );
        });
      };
      if (emojiR && text) {
        out.push(emojiR(cx, cy - radius * 0.3, radius * 0.72, uid));
        textLines(text, Math.max(9, radius * 0.34), cy + radius * 0.36);
      } else if (emojiR) {
        out.push(emojiR(cx, cy, radius * 1.05, uid));
      } else if (text) {
        const fs = Math.max(10, radius * 0.4);
        const start = cy - (this.splitLines(text.toUpperCase(), 9, 2).length - 1) * fs * 0.52 + fs * 0.34;
        textLines(text, fs, start);
      }
      if (giftBadgeRenderer) {
        const bx = cx + radius * 0.6;
        const by = cy - radius * 0.6;
        const br = radius * 0.44;
        out.push(`<circle cx="${bx}" cy="${by}" r="${br * 0.95}" fill="#FFFFFF" filter="url(#stampShadow)"/>`);
        out.push(giftBadgeRenderer(bx, by, br * 1.45, `${uid}b`));
      }
      return out;
    };

    const circles: string[] = [];
    for (let i = 0; i < required; i++) {
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      const cx = padX + col * (cellW + gap) + cellW / 2;
      const cy = padY + row * (cellH + gap) + cellH / 2;
      const filled = i < stamped;

      const prize = prizeByPos.get(i + 1);
      if (prize) {
        circles.push(...renderPrize(cx, cy, prize, filled));
        continue;
      }

      if (filled) {
        // Sombra sutil + círculo blanco sólido. Stroke sólo si el tenant
        // lo pidió explícitamente.
        const strokeAttr = customStroke
          ? ` stroke="${customStroke}" stroke-width="1.5"`
          : '';
        circles.push(
          `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${fillFull}" filter="url(#stampShadow)"${strokeAttr}/>`,
        );
        // Ícono inline SVG (librsvg no renderiza color emoji aunque la
        // fuente esté instalada — sale como silueta monocromática negra).
        // El renderer mapea emoji → SVG estilo "gourmet" con gradient.
        // Emoji: tamaño ≈55% del diámetro (radius * 1.1 = 55% de 2r).
        // Imagen propia: llena el círculo COMPLETO (diámetro = radius * 2) y va
        // recortada en círculo; si no, queda un anillo blanco alrededor.
        circles.push(
          customFull
            ? customFull(cx, cy, radius * 2, `${i}`)
            : iconRenderer(cx, cy, radius * 1.1, `${i}`),
        );
      } else {
        // Vacío: glassmorphism sutil sin borde. Borde sólo si el tenant
        // configuró stampContourColor.
        const strokeAttr = customStroke
          ? ` stroke="${customStroke}" stroke-width="1" stroke-opacity="0.32"`
          : '';
        circles.push(
          `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${fillEmpty}"${strokeAttr}/>`,
        );
        // Con ícono personalizado, el vacío también muestra la imagen atenuada.
        if (customFaded) {
          circles.push(customFaded(cx, cy, radius * 2, `${i}`));
        }
      }
    }

    // Background del strip según el modo (Wallet V3):
    //  - IMAGE / glass legacy (usingImage): foto base + overlay oscuro para
    //    legibilidad de los sellos. El SVG se compone ENCIMA de la foto.
    //  - SOLID (uniforme): color plano = centerBgColor o el primaryColor de la
    //    tarjeta, SIN degradado ni gloss → "área de sellos = color tarjeta".
    //  - GRADIENT (legacy): gradiente diagonal de la card + gloss sutil.
    const solidBg = centerBgColor ? centerBgColor : primary;
    const legacyBgFill = centerBgColor ? centerBgColor : 'url(#bg)';
    // IMAGE sin imagen cargada → uniforme (no caer al degradado legacy).
    const solidMode = bgType === 'SOLID' || bgType === 'IMAGE';
    const bgRect = usingImage
      ? `<rect width="100%" height="100%" fill="url(#heroOverlay)"/>`
      : solidMode
        ? `<rect width="100%" height="100%" fill="${solidBg}"/>`
        : `<rect width="100%" height="100%" fill="${legacyBgFill}"/>
         <rect width="100%" height="100%" fill="url(#gloss)"/>`;
    const svg = `
<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${primary}"/>
      <stop offset="100%" stop-color="${secondary}"/>
    </linearGradient>
    <linearGradient id="gloss" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="rgba(255,255,255,0.10)"/>
      <stop offset="55%" stop-color="rgba(255,255,255,0)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.10)"/>
    </linearGradient>
    <linearGradient id="heroOverlay" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="rgba(0,0,0,0.30)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.75)"/>
    </linearGradient>
    <filter id="stampShadow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur in="SourceAlpha" stdDeviation="2.5"/>
      <feOffset dx="0" dy="3" result="offsetblur"/>
      <feComponentTransfer>
        <feFuncA type="linear" slope="0.32"/>
      </feComponentTransfer>
      <feMerge>
        <feMergeNode/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>
  ${bgRect}
  ${circles.join('\n  ')}
</svg>`.trim();

    // Si usamos hero: bajamos la imagen, cover 640×246, y componemos el SVG
    // del overlay + sellos encima. Si falla la red, fallback al SVG-only
    // (gradient + sellos) para no romper el strip.
    let baseImage: Buffer | null = null;
    if (usingImage && bgImageUrl) {
      try {
        const res = await fetch(bgImageUrl);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          baseImage = await sharp(buf)
            .resize(W, H, { fit: 'cover', position: 'center' })
            .png()
            .toBuffer();
        }
      } catch (e: any) {
        this.logger.warn(
          `[STAMPS STRIP] fondo de sellos fetch falló: ${e?.message ?? e} — fallback color`,
        );
      }
    }

    const compositeBase = baseImage
      ? sharp(baseImage).composite([{ input: Buffer.from(svg, 'utf8') }])
      : sharp(Buffer.from(svg, 'utf8'));
    const baseBuf = await compositeBase.png().toBuffer();

    const [s1, s2, s3] = await Promise.all([
      sharp(baseBuf).resize(320, 123).png().toBuffer(),
      sharp(baseBuf).resize(640, 246).png().toBuffer(),
      sharp(baseBuf).resize(960, 369).png().toBuffer(),
    ]);
    return {
      'strip.png': s1,
      'strip@2x.png': s2,
      'strip@3x.png': s3,
    };
  }

  /**
   * Genera strip*.png para tarjetas COUPON. Layout:
   * - Background: heroImageUrl si existe (recortada a 640×246), sino
   *   gradient primary→secondary.
   * - Si heroImageUrl: overlay oscuro 30% para legibilidad del texto.
   * - Centro: texto grande "REWARD" (rewardText de la card).
   * - Badge esquina superior derecha: "DISPONIBLE" verde o "REDIMIDO"
   *   gris, según el estado del pass.
   * - Si REDIMIDO: overlay extra 50% gris + stamp diagonal "USADO"
   *   para feedback visual claro.
   *
   * Apple Wallet strip dimensions: 320×123 / 640×246 / 960×369. Devolvemos
   * los 3 tamaños via sharp resize (renderizamos en 640×246 source).
   */
  private async generateCouponStrip(opts: {
    primary: string;
    secondary: string;
    rewardText: string;
    heroImageUrl: string | null;
    redeemed: boolean;
  }): Promise<Record<string, Buffer>> {
    const sharp = (await import('sharp')).default;
    const { primary, secondary, rewardText, heroImageUrl, redeemed } = opts;

    const W = 640;
    const H = 246;

    // Texto del centro: rewardText. Si vacío, "BENEFICIO". Trunca a ~32
    // chars para que no se monte. Wrap en 2 líneas si > 18 chars.
    const fullText = (rewardText || 'BENEFICIO').toUpperCase();
    const lines = this.splitLines(fullText, 18, 2);
    const textY = lines.length === 1 ? H / 2 + 14 : H / 2 - 4;

    const badgeText = redeemed ? 'REDIMIDO' : 'DISPONIBLE';
    const badgeFill = redeemed ? '#4B5563' : '#16A34A';
    const badgeStroke = redeemed
      ? 'rgba(255,255,255,0.5)'
      : 'rgba(255,255,255,0.7)';
    const badgeW = redeemed ? 130 : 150;

    // Si redimido: overlay oscuro full + stamp diagonal "USADO" central
    // para deshabilitar visualmente. Sino: solo overlay sutil para dar
    // profundidad al texto.
    const redeemedOverlay = redeemed
      ? `<rect width="${W}" height="${H}" fill="rgba(0,0,0,0.45)"/>
         <g transform="translate(${W / 2} ${H / 2}) rotate(-12)" opacity="0.9">
           <rect x="-130" y="-22" width="260" height="44" fill="none" stroke="rgba(255,255,255,0.9)" stroke-width="3" rx="6"/>
           <text x="0" y="9" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="28" font-weight="800" fill="rgba(255,255,255,0.95)" letter-spacing="0.1em">USADO</text>
         </g>`
      : '';

    const bgRect = heroImageUrl
      ? ''
      : `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;

    const svg = `
<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${this.escapeXml(primary)}"/>
      <stop offset="100%" stop-color="${this.escapeXml(secondary)}"/>
    </linearGradient>
    <linearGradient id="overlay" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="rgba(0,0,0,0.25)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.45)"/>
    </linearGradient>
  </defs>
  ${bgRect}
  ${heroImageUrl ? `<rect width="${W}" height="${H}" fill="url(#overlay)"/>` : ''}
  ${lines
    .map(
      (line, i) => `
  <text x="${W / 2}" y="${textY + i * 42}" text-anchor="middle"
        font-family="Inter, system-ui, sans-serif" font-size="${lines.length === 1 ? 44 : 36}" font-weight="800"
        fill="white" letter-spacing="-0.01em" style="filter: drop-shadow(0 2px 6px rgba(0,0,0,0.35));">${this.escapeXml(line)}</text>`,
    )
    .join('')}
  <g transform="translate(${W - badgeW - 18} 18)">
    <rect width="${badgeW}" height="32" rx="16" fill="${badgeFill}" stroke="${badgeStroke}" stroke-width="1.5"/>
    <text x="${badgeW / 2}" y="22" text-anchor="middle"
          font-family="Inter, system-ui, sans-serif" font-size="14" font-weight="700"
          fill="white" letter-spacing="0.08em">${badgeText}</text>
  </g>
  ${redeemedOverlay}
</svg>`.trim();

    // Si hay heroImageUrl: bajar la imagen, recortar a 640×246 cover y
    // componer SVG encima. Si falla la red, fallback al SVG-only.
    let baseImage: Buffer | null = null;
    if (heroImageUrl) {
      try {
        const res = await fetch(heroImageUrl);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          baseImage = await sharp(buf)
            .resize(W, H, { fit: 'cover', position: 'center' })
            .png()
            .toBuffer();
        }
      } catch (e: any) {
        this.logger.warn(
          `[COUPON STRIP] heroImageUrl fetch falló: ${e?.message ?? e} — fallback a gradient`,
        );
      }
    }

    const compositeBase = baseImage
      ? sharp(baseImage).composite([{ input: Buffer.from(svg, 'utf8') }])
      : sharp(Buffer.from(svg, 'utf8'));

    const baseBuf = await compositeBase.png().toBuffer();
    const [s1, s2, s3] = await Promise.all([
      sharp(baseBuf).resize(320, 123).png().toBuffer(),
      sharp(baseBuf).resize(640, 246).png().toBuffer(),
      sharp(baseBuf).resize(960, 369).png().toBuffer(),
    ]);
    return {
      'strip.png': s1,
      'strip@2x.png': s2,
      'strip@3x.png': s3,
    };
  }

  /** Wrap helper — divide texto largo en N líneas (cada una ≤ maxCharsPerLine).
   *  Si no se puede dividir en maxLines, trunca con "…" en la última. */
  private splitLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
    if (text.length <= maxCharsPerLine) return [text];
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let current = '';
    for (const w of words) {
      const cand = current ? `${current} ${w}` : w;
      if (cand.length <= maxCharsPerLine) {
        current = cand;
      } else {
        if (current) lines.push(current);
        current = w;
        if (lines.length >= maxLines - 1) break;
      }
    }
    if (current) lines.push(current);
    if (lines.length > maxLines) {
      const truncated = lines.slice(0, maxLines);
      const last = truncated[maxLines - 1];
      truncated[maxLines - 1] = last.slice(0, maxCharsPerLine - 1) + '…';
      return truncated;
    }
    return lines;
  }

  /**
   * Genera icon.png / icon@2x.png / icon@3x.png a partir del logoUrl del
   * tenant. Apple Wallet usa icon.png como icono del banner de push
   * notification (lockscreen del iPhone) y en el header del pase abierto.
   *
   * Apple exige cuadrado: 29×29 / 58×58 / 87×87 píxeles.
   * Si la URL no responde o sharp no puede procesar, devuelve {} y los
   * defaults de Clubify se usan como fallback.
   */
  private async generateTenantIcons(
    logoUrl: string | null,
  ): Promise<Record<string, Buffer>> {
    if (!logoUrl) return {};
    try {
      const sharp = (await import('sharp')).default;
      const res = await fetch(logoUrl);
      if (!res.ok) {
        this.logger.warn(`logoUrl fetch falló (${res.status}): ${logoUrl}`);
        return {};
      }
      const src = Buffer.from(await res.arrayBuffer());
      // Centramos sobre fondo blanco para que no quede borde transparente
      // raro en el banner del lockscreen iPhone.
      const make = (px: number) =>
        sharp(src)
          .resize(px, px, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
          .png()
          .toBuffer();
      const [i1, i2, i3] = await Promise.all([make(29), make(58), make(87)]);
      return {
        'icon.png': i1,
        'icon@2x.png': i2,
        'icon@3x.png': i3,
      };
    } catch (e) {
      this.logger.warn(`generateTenantIcons error: ${(e as Error).message}`);
      return {};
    }
  }

  /**
   * Genera logo.png / @2x / @3x para el header arriba-izquierda del pase.
   * Apple Wallet acepta hasta 160×50 (320×100 @2x, 480×150 @3x).
   * Si el tenant tiene logoUrl la usamos. Si no, devolvemos PNG totalmente
   * transparente — así el logo de Clubify default queda invisible y solo
   * el `logoText` (brandName del tenant) aparece en el header.
   */
  private async generateTenantLogos(
    logoUrl: string | null,
    logoBgColor?: string | null,
    logoShape?: string | null,
  ): Promise<Record<string, Buffer>> {
    const sharp = (await import('sharp')).default;
    const transparent = (w: number, h: number) =>
      sharp({
        create: {
          width: w,
          height: h,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toBuffer();

    if (!logoUrl) {
      const [l1, l2, l3] = await Promise.all([
        transparent(160, 50),
        transparent(320, 100),
        transparent(480, 150),
      ]);
      return { 'logo.png': l1, 'logo@2x.png': l2, 'logo@3x.png': l3 };
    }

    try {
      const res = await fetch(logoUrl);
      if (!res.ok) {
        this.logger.warn(`logoUrl fetch falló (${res.status}): ${logoUrl}`);
        const [l1, l2, l3] = await Promise.all([
          transparent(160, 50),
          transparent(320, 100),
          transparent(480, 150),
        ]);
        return { 'logo.png': l1, 'logo@2x.png': l2, 'logo@3x.png': l3 };
      }
      const src = Buffer.from(await res.arrayBuffer());

      // Si el PNG/JPG fuente NO tiene canal alpha (fondo blanco sólido),
      // hacemos chroma-key automático para que el logo se integre con el
      // fondo del pase en vez de mostrar un cuadro blanco detrás.
      // OJO: solo el blanco CONECTADO al borde (flood-fill) — el fondo real.
      // Las letras/detalles blancos dentro del logo se conservan; el
      // chroma-key global anterior los borraba también y el logo quedaba
      // ilegible (PDF de peticiones de clientes 2026-08).
      const prepared = await this.prepareLogoForWallet(src);

      // Chip/fondo detrás del logo (opcional, por tarjeta). Si el negocio lo
      // activó, aplanamos el logo (que puede haber quedado transparente tras
      // el chroma-key, o traer contenido blanco) SOBRE ese color → el logo
      // vuelve a ser visible. Sin chip, se mantiene el fondo transparente
      // histórico (logo sobre el gradiente del pase).
      const chip = this.parseChipColor(logoBgColor);
      const forma = (logoShape ?? '').toUpperCase();
      const recortado =
        forma === 'CIRCLE' || forma === 'ROUNDED' || forma === 'SQUARE';

      /**
       * Sin forma elegida, todo sigue como estaba: el logo ocupa el ancho que
       * Apple da (160x50) y el chip, si lo hay, pinta ese rectangulo entero.
       * Es lo que tienen 179 de las 186 tarjetas, y no se les cambia nada.
       *
       * Con forma elegida, el logo y su fondo se meten en una CAJA CUADRADA
       * del alto del hueco, pegada a la izquierda, y se recorta con la forma.
       * Ese recorte es lo que faltaba: el chip se aplicaba con `flatten`, que
       * pinta el rectangulo completo, asi que quien elegia «circular» seguia
       * viendo un cuadrado de color detras de su logo.
       */
      const make = async (w: number, h: number) => {
        if (!recortado) {
          const img = sharp(prepared).resize(w, h, {
            fit: 'contain',
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          });
          return (chip ? img.flatten({ background: chip }) : img)
            .png()
            .toBuffer();
        }

        const caja = h;
        // Un respiro entre el borde de la forma y el logo. Sin el, un logo
        // cuadrado toca el filo del circulo y se ve recortado a proposito.
        const aire = Math.max(2, Math.round(caja * 0.1));
        const dentro = caja - aire * 2;

        const logo = await sharp(prepared)
          .resize(dentro, dentro, {
            fit: 'contain',
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          })
          .png()
          .toBuffer();

        const fondo = sharp({
          create: {
            width: caja,
            height: caja,
            channels: 4,
            background: chip ?? { r: 0, g: 0, b: 0, alpha: 0 },
          },
        });

        const conLogo = await fondo
          .composite([{ input: logo, top: aire, left: aire }])
          .png()
          .toBuffer();

        // `dest-in` conserva solo lo que la mascara pinta opaco.
        const radio =
          forma === 'CIRCLE'
            ? caja / 2
            : forma === 'ROUNDED'
              ? Math.round(caja * 0.22)
              : 0;
        const mascara = Buffer.from(
          `<svg width="${caja}" height="${caja}">` +
            `<rect width="${caja}" height="${caja}" rx="${radio}" ry="${radio}" fill="#fff"/>` +
            `</svg>`,
        );
        const enmascarado = await sharp(conLogo)
          .composite([{ input: mascara, blend: 'dest-in' }])
          .png()
          .toBuffer();

        // El hueco de Apple es apaisado (160x50): la forma va pegada a la
        // izquierda y el resto queda transparente para que el nombre del
        // negocio se pinte al lado.
        return sharp({
          create: {
            width: w,
            height: h,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          },
        })
          .composite([{ input: enmascarado, top: 0, left: 0 }])
          .png()
          .toBuffer();
      };
      const [l1, l2, l3] = await Promise.all([
        make(160, 50),
        make(320, 100),
        make(480, 150),
      ]);
      return { 'logo.png': l1, 'logo@2x.png': l2, 'logo@3x.png': l3 };
    } catch (e) {
      this.logger.warn(`generateTenantLogos error: ${(e as Error).message}`);
      return {};
    }
  }

  /**
   * Si el logo subido tiene fondo blanco SÓLIDO (todos los píxeles opacos),
   * vuelve transparente SOLO el blanco conectado al borde de la imagen (el
   * fondo real) para que se integre con el fondo del pase. Los blancos
   * interiores — letras o detalles blancos dentro del logo — se conservan:
   * quitarlos dejaba el logo ilegible (PDF de peticiones de clientes
   * 2026-08). Si la fuente ya tiene transparencia REAL (al menos un píxel
   * con alpha != 255), se respeta el diseño original completo — ahí el
   * diseñador ya decidió qué es fondo vs. qué es contenido.
   */
  /** Parsea el color del chip/fondo del logo (#rgb o #rrggbb) a {r,g,b}
   *  para sharp. Devuelve null si viene vacío, 'transparent' o inválido
   *  (= sin chip). */
  private parseChipColor(
    hex?: string | null,
  ): { r: number; g: number; b: number } | null {
    if (!hex) return null;
    let h = hex.trim().replace(/^#/, '');
    if (h.toLowerCase() === 'transparent') return null;
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    const n = parseInt(h, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  private async prepareLogoForWallet(src: Buffer): Promise<Buffer> {
    const sharp = (await import('sharp')).default;
    const { data, info } = await sharp(src)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // Detectar transparencia real (variable alpha). Si ya existe → respetar.
    let hasRealTransparency = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 255) {
        hasRealTransparency = true;
        break;
      }
    }
    if (hasRealTransparency) {
      // El diseñador ya recortó el fondo — no tocar el logo (incluye casos
      // de logos con elementos blancos legítimos sobre fondo transparente).
      return src;
    }

    // Fuente plana sin transparencia → recortar el fondo blanco por
    // flood-fill desde los bordes. Un logo SIN blanco en el borde (p. ej.
    // letras blancas sobre fondo de color) sale intacto.
    const out = removeBorderConnectedWhite(data, info.width, info.height);
    return sharp(Buffer.from(out.buffer, out.byteOffset, out.byteLength), {
      raw: { width: info.width, height: info.height, channels: 4 },
    })
      .png()
      .toBuffer();
  }

  private escapeXml(s: string): string {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** Extrae el primer bloque PEM con el header dado del buffer combinado. */
  private extractPemBlock(blob: string, kind: string): string | null {
    const begin = `-----BEGIN ${kind}-----`;
    const end = `-----END ${kind}-----`;
    const startIdx = blob.indexOf(begin);
    if (startIdx === -1) return null;
    const endIdx = blob.indexOf(end, startIdx);
    if (endIdx === -1) return null;
    return blob.substring(startIdx, endIdx + end.length) + '\n';
  }

  /**
   * Carga el cert combinado (cert + private key) Apple Wallet desde:
   *   1) APPLE_PASS_CERT_BASE64 (preferido para Railway)
   *   2) APPLE_PASS_CERT_PATH (path al .pem en disco — modo dev)
   */
  private loadAppleCert(): Buffer | null {
    const b64 = process.env.APPLE_PASS_CERT_BASE64;
    if (b64) {
      try {
        return Buffer.from(b64, 'base64');
      } catch (e) {
        this.logger.warn(`APPLE_PASS_CERT_BASE64 inválido: ${(e as Error).message}`);
      }
    }
    const p = process.env.APPLE_PASS_CERT_PATH;
    if (p && fs.existsSync(p)) return fs.readFileSync(p);
    return null;
  }

  /** WWDR Intermediate cert: APPLE_WWDR_BASE64 o APPLE_WWDR_PATH. */
  private loadAppleWwdr(): Buffer | null {
    const b64 = process.env.APPLE_WWDR_BASE64;
    if (b64) {
      try {
        return Buffer.from(b64, 'base64');
      } catch (e) {
        this.logger.warn(`APPLE_WWDR_BASE64 inválido: ${(e as Error).message}`);
      }
    }
    const p = process.env.APPLE_WWDR_PATH;
    if (p && fs.existsSync(p)) return fs.readFileSync(p);
    return null;
  }

  /** APNs Auth Key (.p8): APNS_KEY_BASE64 o APNS_KEY_PATH. */
  private loadApnsKey(): Buffer | null {
    const b64 = process.env.APNS_KEY_BASE64;
    if (b64) {
      try {
        return Buffer.from(b64, 'base64');
      } catch (e) {
        this.logger.warn(`APNS_KEY_BASE64 inválido: ${(e as Error).message}`);
      }
    }
    const p = process.env.APNS_KEY_PATH;
    if (p && fs.existsSync(p)) return fs.readFileSync(p);
    return null;
  }

  /**
   * Conexiones APNs vivas, una por environment.
   *
   * EL COSTE QUE NADIE VEÍA: `pushPassUpdate` construía un `apn.Provider`
   * nuevo por CADA pase y lo apagaba al terminar. Un Provider es una conexión
   * HTTP/2 con Apple: abrirla cuesta un handshake TLS entero. Enviar una
   * notificación a un negocio de 500 clientes abría y cerraba 500 conexiones,
   * de una en una. Ese era el grueso de los minutos que tardaba un envío.
   *
   * `node-apn` está pensado justo al revés: un Provider que vive y multiplexa
   * todos los envíos. Se guarda por environment porque el retry de
   * `BadEnvironmentKeyInToken` necesita el otro, y se cierran en el apagado
   * del proceso.
   */
  private apnsProviders = new Map<'production' | 'sandbox', any>();

  private async apnsProvider(production: boolean) {
    const clave = production ? 'production' : 'sandbox';
    const ya = this.apnsProviders.get(clave);
    if (ya) return ya;
    const keyBuf = this.loadApnsKey();
    const keyId = process.env.APNS_KEY_ID;
    const teamId = process.env.APNS_TEAM_ID;
    if (!keyBuf || !keyId || !teamId) return null;
    const apn = await import('apn');
    const nuevo = new apn.Provider({
      token: { key: keyBuf.toString('utf8'), keyId, teamId },
      production,
    });
    this.apnsProviders.set(clave, nuevo);
    return nuevo;
  }

  onModuleDestroy() {
    for (const p of this.apnsProviders.values()) {
      try {
        p.shutdown();
      } catch {
        // Apagando el proceso: si la conexión ya está cerrada da igual.
      }
    }
    this.apnsProviders.clear();
  }

  /** Apple consulta esto cuando push le avisa que el pase cambió. */
  async getPassMeta(serial: string, authToken: string) {
    const pass = await this.prisma.pass.findUnique({
      where: { serialNumber: serial },
    });
    if (!pass || pass.authToken !== authToken) return null;
    return {
      id: pass.id,
      lastUpdated: pass.lastActivityAt ?? pass.issuedAt,
    };
  }

  /**
   * Delegado a GoogleWalletService para mantener wallet.service manageable.
   * Genera el JWT save URL con LoyaltyClass + LoyaltyObject inline para que
   * el cliente lo abra desde Android Chrome y lo agregue a Google Wallet.
   */
  async generateGoogleSaveUrl(passId: string): Promise<string> {
    return this.googleWallet.generateSaveUrl(passId);
  }

  /**
   * Notifica a todos los iPhones que tienen este pase instalado para que
   * re-fetchen la versión actualizada del .pkpass. Apple usa silent push
   * via APNs (token-based, sin alert/badge — solo trigger).
   *
   * Requiere env vars:
   *   APNS_KEY_PATH, APNS_KEY_ID, APNS_TEAM_ID, APPLE_PASS_TYPE_ID
   * Si faltan, loggea y skipea (modo dev).
   */
  async pushPassUpdate(
    passId: string,
    opts: { silent?: boolean; message?: { header: string; body: string } } = {},
  ) {
    // Google Wallet PATCH — propaga sellos/saldo/visitas/tier a Android.
    // En paralelo con APNs para que ambos lleguen lo antes posible. En modo
    // silent (refresh global), Google actualiza sin notificar; Apple ya es
    // silencioso por diseño (re-fetch del .pkpass sin alerta).
    const googlePromise = this.googleWallet.pushUpdate(passId, opts).catch((e) => {
      this.logger.warn(`Google Wallet push failed: ${e?.message ?? e}`);
      return { ok: false, status: 'error', error: e?.message ?? String(e) };
    });

    const devices = await this.prisma.walletDevice.findMany({
      where: { passId, platform: 'APPLE' },
    });
    if (devices.length === 0) {
      this.logger.debug(`pushPassUpdate(${passId}): no Apple devices registered`);
      const google = await googlePromise;
      return { sent: 0, skipped: 0, google };
    }

    const keyId = process.env.APNS_KEY_ID;
    const teamId = process.env.APNS_TEAM_ID;
    const topic = process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty';

    // Apple Wallet usa SIEMPRE production APNs. La .p8 Auth Key trabaja para
    // ambos environments simultáneamente, así que no tiene sentido caer a
    // sandbox cuando production falla — el error es de Auth Key, no de env.
    // APNS_ENV='sandbox' permite override manual solo para tests.
    const envOverride = process.env.APNS_ENV?.toLowerCase();
    const startProd = envOverride !== 'sandbox';

    // Conexión reutilizada, no una nueva por pase. Ver `apnsProvider`.
    let provider = await this.apnsProvider(startProd);
    if (!provider) {
      this.logger.warn(
        `pushPassUpdate(${passId}): APNs no configurado (${devices.length} dispositivos esperando) — skipeando`,
      );
      const google = await googlePromise;
      return { sent: 0, skipped: devices.length, google };
    }

    const apn = await import('apn');

    // Apple Wallet espera notificación SILENCIOSA: payload vacío, topic =
    // passTypeId. No alert, no sound, no badge — solo trigger de fetch.
    const note = new apn.Notification();
    note.topic = topic;
    note.payload = {};
    let sent = 0;
    let skipped = 0;
    let purged = 0;
    /** Fallos que NO se borran: quedan para mirarlos, no para purgarlos. */
    let sospechosos = 0;
    let envMismatchDetected = false;
    /**
     * QUÉ MOTIVOS SIGNIFICAN «este dispositivo ya no existe».
     *
     * SOLO `Unregistered`. Es el 410 de Apple y es el único definitivo: el
     * pase se borró del teléfono. Borrar el registro ahí es lo correcto.
     *
     * EL FALLO (2026-09-12, caso Isabel Reyes en Cocoa Beauty): su tarjeta
     * sigue INSTALADA en el móvil —hay foto— y en nuestra base tenía CERO
     * dispositivos. Alguien borró ese registro, y el único que lo borra es
     * este código. Sin registro, APNs no tiene a quién avisar y el pase se
     * queda congelado como el día que se instaló: el suyo marca 0/10 desde el
     * 17 de julio mientras el panel dice 6/10.
     *
     * `BadDeviceToken` y `DeviceTokenNotForTopic` son 400, y la propia
     * documentación de Apple dice que el primero aparece también cuando el
     * token NO CASA CON EL ENTORNO. Un token bueno mandado al entorno
     * equivocado daba `BadDeviceToken` → lo borrábamos → el cliente perdía
     * las actualizaciones para siempre y la única salida era reinstalar.
     *
     * El intercambio es asimétrico y por eso se decide así: quedarse con un
     * token muerto cuesta un envío fallido y una línea de log. Borrar uno
     * bueno le cuesta la tarjeta a un cliente real, y no se puede deshacer
     * desde aquí — el token no se puede recuperar.
     */
    const MUERTO_DE_VERDAD = new Set(['Unregistered']);
    /** 400 que PUEDEN ser de entorno: se reintenta, no se borra. */
    const QUIZA_ES_EL_ENTORNO = new Set([
      'BadDeviceToken',
      'DeviceTokenNotForTopic',
      'BadEnvironmentKeyInToken',
    ]);

    this.logger.log(
      `APNs config: keyId=${keyId} teamId=${teamId} topic=${topic} startEnv=${startProd ? 'production' : 'sandbox'} devices=${devices.length} tokenLen=${devices[0]?.pushToken.length ?? 0}`,
    );

    for (const d of devices) {
      try {
        let r = await provider.send(note, d.pushToken);
        const dumpFailed = (label: string) => {
          if (r.failed.length === 0) return;
          const f = r.failed[0];
          // La respuesta de APNs lleva `device`: el token COMPLETO del
          // dispositivo, que se volcaba entero en los logs. Se quita antes de
          // escribirla; para reconocer el dispositivo bastan los 12 primeros.
          const sinToken = JSON.stringify(f, (k, v) => (k === 'device' ? undefined : v));
          this.logger.warn(
            `[${label}] APNs FAIL device=${d.pushToken.slice(0, 12)}… status=${(f as any)?.status ?? 'n/a'} reason=${(f as any)?.response?.reason ?? 'n/a'} full=${(sinToken ?? '').slice(0, 400)}`,
          );
        };
        dumpFailed(startProd ? 'prod' : 'sandbox');

        // Si Apple rechaza por env mismatch, regenerar provider en el OTRO
        // environment y retry una vez. Solo lo hacemos una vez por loop.
        const failedReason = r.failed[0]?.response?.reason as string | undefined;
        // Antes esto solo miraba `BadEnvironmentKeyInToken`, así que un
        // `BadDeviceToken` —que también es síntoma de entorno equivocado— ni
        // se reintentaba: se borraba directamente.
        if (
          r.failed.length > 0 &&
          !!failedReason &&
          QUIZA_ES_EL_ENTORNO.has(failedReason) &&
          !envMismatchDetected
        ) {
          envMismatchDetected = true;
          this.logger.warn(
            `APNs env mismatch (envío fue ${startProd ? 'production' : 'sandbox'}) → retry con el otro env`,
          );
          // NO se apaga: la conexión es compartida y otros envíos la están
          // usando. Se pide la del otro environment, también cacheada.
          const otro = await this.apnsProvider(!startProd);
          if (otro) provider = otro;
          r = await provider.send(note, d.pushToken);
          dumpFailed(!startProd ? 'prod' : 'sandbox');
        }
        sent += r.sent.length;
        skipped += r.failed.length;
        if (r.failed.length > 0) {
          const finalReason = r.failed[0]?.response?.reason as string | undefined;
          // Solo se borra con el 410. Lo demás se deja y se avisa: un envío
          // fallido es barato, un cliente sin tarjeta no.
          if (finalReason && MUERTO_DE_VERDAD.has(finalReason)) {
            await this.prisma.walletDevice
              .delete({ where: { id: d.id } })
              .catch(() => null);
            purged += 1;
          } else if (finalReason) {
            sospechosos += 1;
            this.logger.warn(
              `pushPassUpdate(${passId}): device=${d.pushToken.slice(0, 12)}… ` +
                `falló con «${finalReason}» y NO se borra (puede ser el entorno). ` +
                `Si se repite, el cliente tiene que abrir la tarjeta y deslizar hacia abajo.`,
            );
          }
        }
      } catch (e) {
        skipped += 1;
        this.logger.warn(`APNs error: ${(e as Error).message}`);
      }
    }
    if (purged > 0) {
      this.logger.log(
        `pushPassUpdate(${passId}): ${purged} devices dados de baja por Apple (410) — el pase se borró del teléfono`,
      );
    }
    if (sospechosos > 0) {
      this.logger.warn(
        `pushPassUpdate(${passId}): ${sospechosos} envíos fallidos SIN borrar el registro`,
      );
    }
    this.logger.log(
      `pushPassUpdate(${passId}): ${sent} enviados / ${skipped} fallidos (${devices.length} devices)`,
    );
    const google = await googlePromise;
    this.logger.log(
      `pushPassUpdate(${passId}): google=${google?.status ?? 'unknown'}`,
    );
    return { sent, skipped, google };
  }

  /**
   * Push silencioso a los iPhones de un pase de PRUEBA del laboratorio. Es el
   * mismo aviso que `pushPassUpdate`, pero los dispositivos vienen del bucket
   * y no de `walletDevice`. Devuelve los tokens que Apple dio por muertos
   * (410 `Unregistered`, el único definitivo) para que se borren.
   */
  async avisarDispositivosDeLaboratorio(
    pushTokens: string[],
  ): Promise<{ enviados: number; fallidos: number; muertos: string[] }> {
    if (pushTokens.length === 0) return { enviados: 0, fallidos: 0, muertos: [] };
    const startProd = process.env.APNS_ENV?.toLowerCase() !== 'sandbox';
    let provider = await this.apnsProvider(startProd);
    if (!provider) return { enviados: 0, fallidos: pushTokens.length, muertos: [] };
    const apn = await import('apn');
    const note = new apn.Notification();
    note.topic = process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty';
    note.payload = {};
    let enviados = 0;
    let fallidos = 0;
    const muertos: string[] = [];
    let probeElOtro = false;
    for (const t of pushTokens) {
      try {
        let r = await provider.send(note, t);
        const motivo = r.failed[0]?.response?.reason as string | undefined;
        // Mismo reintento que `pushPassUpdate`: un token bueno en el entorno
        // equivocado da 400, no 410.
        if (motivo && motivo !== 'Unregistered' && !probeElOtro) {
          probeElOtro = true;
          const otro = await this.apnsProvider(!startProd);
          if (otro) {
            provider = otro;
            r = await provider.send(note, t);
          }
        }
        enviados += r.sent.length;
        fallidos += r.failed.length;
        if (r.failed[0]?.response?.reason === 'Unregistered') muertos.push(t);
      } catch (e) {
        fallidos += 1;
        this.logger.warn(`Laboratorio APNs: ${(e as Error).message}`);
      }
    }
    return { enviados, fallidos, muertos };
  }

  /**
   * Las sedes tal como las quiere Apple, y a qué distancia se dispara.
   *
   * Tres cosas que estaban mal y afectaban a TODAS las tarjetas:
   *
   *  · **Las coordenadas no se validaban.** Una sede sin coordenadas o en
   *    `0,0` le metía a Apple un geocerco en medio del Golfo de Guinea, y un
   *    `NaN` puede hacer que rechace el pase entero. Google ya filtraba; Apple
   *    no. Ahora los dos igual.
   *  · **Apple admite 10 ubicaciones por pase.** No había tope, así que un
   *    negocio con más se las mandaba todas y decidía Apple cuáles.
   *  · **El radio solo podía SUBIR de 300.** El acumulador del `reduce`
   *    arrancaba en 300, así que una sede configurada a 100 m se disparaba
   *    igualmente a 300. El campo del panel no hacía nada por debajo de ese
   *    número.
   *
   * Se queda el máximo de los radios, no el mínimo: Apple solo admite UN
   * número por pase, y quedarse corto es peor que pasarse. Si una sede pide
   * 300 y otra 100, con el mínimo la de 300 dejaría de avisar a la distancia
   * que su dueño configuró — un cliente que pasa por delante y no ve nada. Con
   * el máximo, la de 100 avisa algo antes de tiempo, que no le cuesta nada a
   * nadie.
   */
  private geocercoDeApple(
    sedes: Array<{
      latitude: unknown;
      longitude: unknown;
      radiusMeters?: number | null;
      walletRelevantText?: string | null;
      externalId?: string | null;
    }>,
    textoPorDefecto: (l: { walletRelevantText?: string | null }) => string,
  ) {
    // Corte estable a 10: los puntos propios primero, ver orden-de-sedes.ts.
    const validas = ordenarSedesParaPase(sedes).filter((l) => {
      const lat = Number(l.latitude);
      const lng = Number(l.longitude);
      return (
        Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)
      );
    });

    const radios = validas.map((l) => l.radiusMeters || 300);
    return {
      locations: validas.slice(0, 10).map((l) => ({
        latitude: Number(l.latitude),
        longitude: Number(l.longitude),
        relevantText: l.walletRelevantText?.trim() || textoPorDefecto(l),
      })),
      maxDistance: radios.length ? Math.max(...radios) : 300,
    };
  }

  private hexToRgb(hex: string): string {
    // Pasa por `aRgb`, que normaliza el atajo de tres dígitos. Antes se cortaba
    // el hex en parejas a pelo: `#fff` daba UNA pareja, y de ahí salía
    // `rgb(255,NaN,NaN)` como color de fondo del pase. Importa más desde que la
    // credencial pinta su franja del mismo color: dos formas distintas de leer
    // el color dejarían una costura visible donde acaba la imagen.
    const c = aRgb(hex);
    if (!c) return 'rgb(15,61,46)';
    return `rgb(${c.r},${c.g},${c.b})`;
  }

  // ============================================================
  //              .pkpass DE RESERVA (eventTicket)
  // ============================================================

  /**
   * Genera un .pkpass eventTicket para una reserva de restaurante.
   *
   * A diferencia del pkpass de fidelización (`generateApplePass`), este
   * es one-off:
   *  - No persiste en BD ni linkea con `webServiceURL` para updates push.
   *  - Si la reserva cambia (CANCELLED/SEATED), el cliente vuelve al pase
   *    web `/r/pase/<token>` y re-descarga.
   *  - Reusa el cert + WWDR del programa de fidelización (mismo Team ID).
   *
   * Si los certs no están configurados, devuelve un mock JSON del passJson
   * para no bloquear el flujo dev.
   */
  async generateReservationPkpass(reservationId: string): Promise<Buffer> {
    const r = await this.prisma.reservation.findUnique({
      where: { id: reservationId },
      include: {
        tenant: {
          select: {
            id: true,
            name: true,
            brandName: true,
            primaryColor: true,
            logoUrl: true,
            walletLogoUrl: true,
            pushLogoUrl: true,
            timezone: true,
            locations: {
              where: { isActive: true },
              orderBy: { createdAt: 'asc' },
              select: {
                latitude: true,
                longitude: true,
                walletRelevantText: true,
                radiusMeters: true,
              },
            },
          },
        },
        zone: { select: { name: true } },
        table: { select: { number: true } },
      },
    });
    if (!r) throw new NotFoundException('Reservation');

    // Fallback = nombre del negocio, nunca 'Clubify' (fuga en pase marca blanca).
    const brandName = (r.tenant.brandName || r.tenant.name).trim() || r.tenant.name;
    const resBrand = await this.brand.resolveTenant(r.tenant.id);
    const resBrandHref = resBrand.websiteUrl;
    const resBrandDomain = resBrand.websiteUrl.replace(/^https?:\/\//, '');
    const dateStr = r.date.toISOString().slice(0, 10);
    const primary = r.tenant.primaryColor || '#22C55E';

    const passJson = {
      formatVersion: 1,
      passTypeIdentifier:
        process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty',
      teamIdentifier: process.env.APPLE_TEAM_ID ?? 'XXXXXXXXXX',
      organizationName: brandName,
      // Apple requiere serialNumber único — usamos el ID de la reserva con
      // prefijo para no chocar con serials de Pass (loyalty).
      serialNumber: `res_${r.id}`,
      description: `Reserva en ${brandName}`,
      logoText: brandName,
      foregroundColor: 'rgb(255,255,255)',
      backgroundColor: this.hexToRgb(primary),
      labelColor: 'rgb(245,241,232)',
      barcodes: [
        {
          // PDF 2026-06-30: mismo estilo de código de barras que las tarjetas
          // de fidelización (PDF417, 1D) en vez de QR.
          format: 'PKBarcodeFormatPDF417',
          message: `clubify-reservation:${r.id}`,
          altText: r.id.slice(0, 8).toUpperCase(),
          messageEncoding: 'iso-8859-1',
        },
      ],
      // Apple Wallet lockscreen relevance: cuando el iPhone está cerca de
      // alguna location del tenant, muestra el pase en lockscreen.
      ...this.geocercoDeApple(
        r.tenant.locations,
        () => `Tu reserva en ${brandName}`,
      ),
      // `relevantDate` activa el pase en lockscreen unas horas antes del
      // momento real. Usamos el instante UTC computed con timezone tenant.
      relevantDate: this.reservationUtcInstant(
        r.date,
        r.time,
        r.tenant.timezone || 'America/Bogota',
      ).toISOString(),
      eventTicket: {
        headerFields: [
          { key: 'time', label: 'HORA', value: r.time },
        ],
        primaryFields: [
          { key: 'event', label: 'RESERVA', value: brandName },
        ],
        // PDF 2026-06-30: mostrar SIEMPRE la zona y la mesa elegida (antes
        // mostraba solo una de las dos).
        secondaryFields: [
          { key: 'date', label: 'FECHA', value: dateStr },
          { key: 'zone', label: 'ZONA', value: r.zone?.name ?? 'Por asignar' },
        ],
        auxiliaryFields: [
          { key: 'name', label: 'TITULAR', value: r.customerName },
          {
            key: 'table',
            label: 'MESA',
            value: r.table?.number ? `Mesa ${r.table.number}` : '—',
          },
          { key: 'party', label: 'PERSONAS', value: String(r.party) },
        ],
        backFields: [
          { key: 'reservation', label: 'Reserva', value: r.id.slice(0, 8).toUpperCase() },
          { key: 'phone', label: 'Teléfono', value: r.customerPhone },
          {
            key: 'powered',
            label: `Creado por ${resBrand.name}`,
            value: resBrandHref,
            attributedValue: `<a href="${resBrandHref}">${resBrandDomain}</a>`,
          },
        ],
      },
    };

    const certPem = this.loadAppleCert();
    const wwdrPem = this.loadAppleWwdr();

    if (!certPem || !wwdrPem) {
      this.logger.warn(
        'Apple Wallet certs not configured; returning mock reservation pass.json',
      );
      return Buffer.from(JSON.stringify(passJson, null, 2));
    }

    const { PKPass } = await import('passkit-generator');

    // Imágenes del tenant — icon (push notification) + logo (header del pase).
    const normalize = (u: any): string | null =>
      typeof u === 'string' && u.trim() ? u.trim() : null;
    const logoCandidates = [
      normalize(r.tenant.walletLogoUrl),
      normalize(r.tenant.logoUrl),
      // Nivel 2: logo de la marca blanca propietaria (Sellea→Sellea, no Clubify).
      normalize(resBrand.logoUrl),
      normalize(resBrand.iconUrl),
    ].filter((u): u is string => u !== null);
    let tenantLogos: Record<string, Buffer> = {};
    let usedLogoUrl: string | null = null;
    for (const url of logoCandidates) {
      const attempt = await this.generateTenantLogos(url);
      const main = attempt['logo.png'];
      if (main && main.length >= 500) {
        tenantLogos = attempt;
        usedLogoUrl = url;
        break;
      }
    }
    const pushLogoUrl =
      normalize(r.tenant.pushLogoUrl) ?? usedLogoUrl ?? logoCandidates[0] ?? null;
    const tenantIcons = await this.generateTenantIcons(pushLogoUrl);

    // Sin `strip*.png`, por lo mismo que en el pase de fidelización: la franja
    // por defecto es el degradado VERDE CLUBIFY, y una reserva no genera
    // ninguna propia. Un `eventTicket` de un restaurante de otra marca salía
    // con la banda verde de la plataforma cruzándolo.
    const imagenesBase = imagenesSinFranjaAjena(this.loadDefaultImages(), false);

    const buffers: Record<string, Buffer> = {
      'pass.json': Buffer.from(JSON.stringify(passJson)),
      ...imagenesBase,
      ...tenantIcons,
      ...tenantLogos,
    };

    const blob = certPem.toString('utf8');
    const certOnly = this.extractPemBlock(blob, 'CERTIFICATE');
    const keyOnly =
      this.extractPemBlock(blob, 'RSA PRIVATE KEY') ||
      this.extractPemBlock(blob, 'PRIVATE KEY') ||
      this.extractPemBlock(blob, 'ENCRYPTED PRIVATE KEY');

    if (!certOnly || !keyOnly) {
      this.logger.warn(
        `Apple cert/key no separables para reserva (cert=${!!certOnly}, key=${!!keyOnly}); mock`,
      );
      return Buffer.from(JSON.stringify(passJson, null, 2));
    }

    const passphrase = process.env.APPLE_PASS_CERT_PASSWORD || undefined;
    const certOpts: any = {
      wwdr: wwdrPem,
      signerCert: Buffer.from(certOnly),
      signerKey: Buffer.from(keyOnly),
    };
    if (passphrase) certOpts.signerKeyPassphrase = passphrase;

    const pkpass = new PKPass(buffers, certOpts);
    return pkpass.getAsBuffer();
  }

  // ============================================================
  //        PASE EN ESPERA (Fase 2 de citas)
  // ============================================================

  /**
   * Apple pide un pase por serie y llave. Si no es una `Pass`, puede ser un
   * pase en espera todavía sin activar. Uno ya activado NO se sirve desde aquí:
   * a partir de ese momento su serie vive en `Pass` (ver `getPassMeta`).
   */
  async metaPaseEnEspera(serial: string, authToken: string) {
    const pase = await this.prisma.paseEnEspera.findUnique({
      where: { serialNumber: serial },
    });
    if (!pase || pase.activadoEn || pase.authToken !== authToken) return null;
    return { id: pase.id, lastUpdated: pase.updatedAt };
  }

  /**
   * .pkpass del pase en espera. Es un `storeCard` —el MISMO estilo que la
   * tarjeta de sellos—, con el mismo `passTypeIdentifier`, su serie, su llave y
   * el `webServiceURL`: así el iPhone lo registra, y cuando el negocio lo
   * escanea y se crea la `Pass` con esa misma serie, la siguiente actualización
   * le trae la tarjeta de sellos en el mismo pase. Un `eventTicket` (como el de
   * las reservas de mesa) no podría convertirse: Apple no cambia el estilo de un
   * pase instalado.
   *
   * Color de la TARJETA, no del negocio: tiene que verse igual antes y después
   * de convertirse.
   */
  async generarPaseEnEspera(paseId: string): Promise<Buffer> {
    const d = await cargarPaseEnEspera(this.prisma, paseId);
    if (!d) throw new NotFoundException('Pase');
    const { pase, card, tenant, customer, cita, textos } = d;

    // Fallback = nombre del negocio, nunca «Clubify» (fuga en marca blanca).
    const brandName =
      (card.walletBrandName?.trim() || tenant.brandName || tenant.name).trim() || tenant.name;
    const brand = await this.brand.resolveTenant(tenant.id);
    const brandHref = brand.websiteUrl;
    const brandDomain = brand.websiteUrl.replace(/^https?:\/\//, '');
    const color = card.primaryColor || tenant.primaryColor || '#22C55E';
    const appUrl = brandAppUrl(
      tenant.whiteLabel ?? null,
      process.env.APP_URL ?? 'https://app.soyclubify.com',
    );
    const gestion =
      d.estado === 'proxima' && cita?.manageToken
        ? `${appUrl}/cita/gestion/${cita.manageToken}`
        : null;

    const passJson: any = {
      formatVersion: 1,
      passTypeIdentifier: process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty',
      teamIdentifier: process.env.APPLE_TEAM_ID ?? 'XXXXXXXXXX',
      organizationName: brandName,
      serialNumber: pase.serialNumber,
      description: `Cita en ${brandName}`,
      logoText: brandName,
      foregroundColor: 'rgb(255,255,255)',
      backgroundColor: this.hexToRgb(color),
      labelColor: 'rgb(245,241,232)',
      webServiceURL: `${process.env.API_URL ?? 'https://api.soyclubify.com'}/api/wallet/apple`,
      authenticationToken: pase.authToken,
      barcodes: [
        {
          format: 'PKBarcodeFormatPDF417',
          message: `${PROTOCOLO_CITA}${pase.codigo}`,
          // Igual que las tarjetas: «Creado por <marca>», nunca la plataforma
          // ajena a un negocio de marca blanca.
          altText: `Creado por ${brand.name}`,
          messageEncoding: 'iso-8859-1',
        },
      ],
      ...this.geocercoDeApple(tenant.locations ?? [], () => `Tu cita en ${brandName}`),
      ...(d.estado === 'proxima' && cita ? { relevantDate: cita.startAt.toISOString() } : {}),
      storeCard: {
        // La fila de arriba es SOLO para el nombre del negocio (ver la tarjeta).
        headerFields: [],
        primaryFields: [{ key: 'cita', label: textos.etiqueta, value: textos.titulo }],
        secondaryFields: [
          ...(textos.fecha ? [{ key: 'fecha', label: 'FECHA', value: textos.fecha }] : []),
          ...(textos.hora ? [{ key: 'hora', label: 'HORA', value: textos.hora }] : []),
        ],
        auxiliaryFields: [
          ...(textos.profesional
            ? [{ key: 'profesional', label: 'PROFESIONAL', value: textos.profesional }]
            : []),
          { key: 'titular', label: 'TITULAR', value: customer.fullName },
        ],
        backFields: [
          { key: 'aviso', label: 'Al llegar', value: textos.aviso },
          ...(gestion
            ? [
                {
                  key: 'gestion',
                  label: 'Reagendar o cancelar',
                  value: gestion,
                  attributedValue: `<a href="${gestion}">Gestionar mi cita</a>`,
                },
              ]
            : []),
          {
            key: 'powered',
            label: `Creado por ${brand.name}`,
            value: brandHref,
            attributedValue: `<a href="${brandHref}">${brandDomain}</a>`,
          },
        ],
      },
    };

    const certPem = this.loadAppleCert();
    const wwdrPem = this.loadAppleWwdr();
    if (!certPem || !wwdrPem) {
      this.logger.warn('Apple Wallet certs not configured; returning mock pase en espera');
      return Buffer.from(JSON.stringify(passJson, null, 2));
    }
    const { PKPass } = await import('passkit-generator');

    // Logo con la misma jerarquía que la tarjeta: el de la tarjeta, el de
    // wallet del negocio, el del negocio, y el de SU marca blanca. Nunca el de
    // Clubify a un negocio de otra marca.
    const normalize = (u: any): string | null =>
      typeof u === 'string' && u.trim() ? u.trim() : null;
    const logoCandidates = [
      card.convenioId ? null : normalize(card.logoUrl),
      normalize(tenant.walletLogoUrl),
      normalize(tenant.logoUrl),
      normalize(brand.logoUrl),
      normalize(brand.iconUrl),
    ].filter((u): u is string => u !== null);
    let tenantLogos: Record<string, Buffer> = {};
    let usedLogoUrl: string | null = null;
    for (const url of logoCandidates) {
      const attempt = await this.generateTenantLogos(url);
      const main = attempt['logo.png'];
      if (main && main.length >= 500) {
        tenantLogos = attempt;
        usedLogoUrl = url;
        break;
      }
    }
    const pushLogoUrl =
      normalize(tenant.pushLogoUrl) ?? usedLogoUrl ?? logoCandidates[0] ?? null;
    const tenantIcons = await this.generateTenantIcons(pushLogoUrl);
    // Sin la franja por defecto: es el degradado VERDE de Clubify.
    const imagenesBase = imagenesSinFranjaAjena(this.loadDefaultImages(), false);

    const buffers: Record<string, Buffer> = {
      'pass.json': Buffer.from(JSON.stringify(passJson)),
      ...imagenesBase,
      ...tenantIcons,
      ...tenantLogos,
    };
    const blob = certPem.toString('utf8');
    const certOnly = this.extractPemBlock(blob, 'CERTIFICATE');
    const keyOnly =
      this.extractPemBlock(blob, 'RSA PRIVATE KEY') ||
      this.extractPemBlock(blob, 'PRIVATE KEY') ||
      this.extractPemBlock(blob, 'ENCRYPTED PRIVATE KEY');
    if (!certOnly || !keyOnly) {
      this.logger.warn('Apple cert/key no separables (pase en espera); mock');
      return Buffer.from(JSON.stringify(passJson, null, 2));
    }
    const passphrase = process.env.APPLE_PASS_CERT_PASSWORD || undefined;
    const certOpts: any = {
      wwdr: wwdrPem,
      signerCert: Buffer.from(certOnly),
      signerKey: Buffer.from(keyOnly),
    };
    if (passphrase) certOpts.signerKeyPassphrase = passphrase;
    return new PKPass(buffers, certOpts).getAsBuffer();
  }

  /**
   * Avisa que el pase en espera cambió (reagendó, canceló, agendó otra cita):
   * push silencioso a sus iPhones —el mismo de `pushPassUpdate`— y PATCH del
   * objeto de Google. Quien llama debe haber tocado la fila (`updatedAt`): sin
   * eso el iPhone recibe un 304 y se queda con la cita vieja.
   *
   * Solo se borra un dispositivo con el 410 de Apple (`Unregistered`), por el
   * mismo motivo que en `pushPassUpdate`: borrar uno bueno no tiene vuelta.
   */
  async avisarPaseEnEspera(paseId: string): Promise<void> {
    const google = this.googleWallet.actualizarPaseEnEspera(paseId).catch((e) => {
      this.logger.warn(`Pase en espera ${paseId}: Google no se actualizó: ${e?.message ?? e}`);
    });
    const dispositivos = await this.prisma.paseEnEsperaDispositivo.findMany({
      where: { paseId },
    });
    if (dispositivos.length) {
      const provider = await this.apnsProvider(process.env.APNS_ENV?.toLowerCase() !== 'sandbox');
      if (!provider) {
        this.logger.warn(`Pase en espera ${paseId}: APNs no configurado, ${dispositivos.length} sin aviso`);
      } else {
        const apn = await import('apn');
        const note = new apn.Notification();
        note.topic = process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty';
        note.payload = {};
        for (const d of dispositivos) {
          try {
            const r = await provider.send(note, d.pushToken);
            const motivo = r.failed[0]?.response?.reason as string | undefined;
            if (motivo === 'Unregistered') {
              await this.prisma.paseEnEsperaDispositivo
                .delete({ where: { id: d.id } })
                .catch(() => null);
            } else if (motivo) {
              this.logger.warn(`Pase en espera ${paseId}: APNs «${motivo}» (no se borra)`);
            }
          } catch (e) {
            this.logger.warn(`Pase en espera ${paseId}: APNs error ${(e as Error).message}`);
          }
        }
      }
    }
    await google;
  }

  /**
   * Franja de una tarjeta REAL con estilo (`Card.stripStyle`). `null` si la
   * tarjeta no tiene estilo o no le corresponde: entonces va el cartón clásico.
   *
   * Sellos (taza, cono, anillo…), Cashback (Saldo) y VIP por niveles (VIP).
   * Ni alianzas (su franja es el logo del aliado) ni clubes (su cupo es el del
   * plan).
   */
  private async franjaDeTarjetaConEstilo(
    card: any,
    pass: { stampsCount: number; cashbackBalance?: unknown; tierProgress?: unknown },
    premiosPermitidos: boolean,
  ): Promise<Record<string, Buffer> | null> {
    const estilo = estiloQueSeDibuja(card);
    if (!estilo) return null;
    const sellados = pass.stampsCount;
    try {
      // Las imágenes se bajan aquí y entran al SVG como data URI: librsvg no
      // tiene que ir a la red. Si alguna no baja, se dibuja sin ella.
      const [portada, iconoImagen, posiciones] = await Promise.all([
        estilo.portada ? imagenDeEstiloComoDataUri(estilo.portada, 900) : null,
        card.stampIconImageUrl ? imagenDeEstiloComoDataUri(card.stampIconImageUrl, 256) : null,
        estilo.posiciones
          ? Promise.all(
              estilo.posiciones.map(async (p) => ({
                ...p,
                imagen: p.imagen ? await imagenDeEstiloComoDataUri(p.imagen, 400) : null,
              })),
            )
          : undefined,
      ]);
      const requeridos = card.stampsRequired ?? 10;
      const premios = premiosPermitidos
        ? ((Array.isArray(card.freeRewards) ? card.freeRewards : []) as any[])
            .filter((p) => p && p.active !== false && Number(p.pos) >= 1 && Number(p.pos) <= requeridos)
            .map((p) => ({
              pos: Math.floor(Number(p.pos)),
              // Solo el nombre: el emoji va como texto y librsvg no lo pinta
              // (sale de contorno, o un cuadro en Linux). El emoji, si no hay nombre.
              texto: String((typeof p.text === 'string' && p.text.trim()) || p.emoji || '').slice(0, 30),
            }))
        : [];
      const config = configDesdeTarjeta(
        { ...estilo, portada, posiciones },
        {
          primaryColor: card.primaryColor,
          secondaryColor: card.secondaryColor,
          stampActiveColor: card.stampActiveColor,
          centerBgColor: card.centerBgColor,
          stampIcon: card.stampIcon,
          stampIconImageUrl: iconoImagen,
          requeridos,
          sellados,
          premio: card.rewardText || '',
          premiosIntermedios: premios,
          saldo: Number(pass.cashbackBalance ?? 0),
          porcentaje: Number(card.cashbackPercent ?? 0),
          gastado: Number(pass.tierProgress ?? 0),
          niveles: nivelesDeLaTarjeta(card.tiers),
        },
      );
      return await this.dibujarFranjaDeLaboratorio(config);
    } catch (e) {
      // Un estilo que no se deja dibujar no puede dejar al cliente sin pase.
      this.logger.warn(`Franja con estilo de la tarjeta ${card.id}: ${(e as Error).message}; va la clásica`);
      return null;
    }
  }

  /**
   * Franja del LABORATORIO de tarjetas, con el mismo código que la vista previa
   * del panel (`estilos-de-franja.ts`). El ícono emoji va por los renderers de
   * `stamp-icons` porque librsvg no pinta emoji a color.
   *
   * `config` tiene que venir de `validarPaseDeLaboratorio`: aquí se mete tal
   * cual en un SVG.
   */
  async dibujarFranjaDeLaboratorio(config: ConfigFranja): Promise<Record<string, Buffer>> {
    const sharp = (await import('sharp')).default;
    const [icono, regalo] = await Promise.all([
      resolveStampIconRenderer(config.emoji || '⭐'),
      resolveStampIconRenderer('🎁'),
    ]);
    const svg = dibujarFranja(config, icono, regalo);
    // Se rasteriza directo a 3x (960 de ancho) y se achica: así la 3x no sale
    // de agrandar la 1x y el texto queda nítido.
    const grande = await sharp(Buffer.from(svg, 'utf8'), { density: 108 })
      .resize(960, 369, { fit: 'fill' })
      .png()
      .toBuffer();
    const [s1, s2] = await Promise.all([
      sharp(grande).resize(320, 123).png().toBuffer(),
      sharp(grande).resize(640, 246).png().toBuffer(),
    ]);
    return { 'strip.png': s1, 'strip@2x.png': s2, 'strip@3x.png': grande };
  }

  /**
   * Pase de Apple de PRUEBA del laboratorio. No vive en la base: su estado lo
   * guarda `LaboratorioDePaseService` en el bucket, y el serial lleva el
   * prefijo `lab_` para que `WalletController` lo desvíe allí. Con `token`
   * lleva `webServiceURL` y recibe los sellos que se le sumen desde el panel,
   * por el mismo camino que un pase real.
   *
   * Devuelve null si no hay certificados (desarrollo).
   */
  async generarPaseDeLaboratorio(o: {
    id: string;
    negocio: string;
    titular: string;
    config: ConfigFranja;
    cabecera: { etiqueta: string; valor: string };
    franja: Record<string, Buffer>;
    /** Llave con la que el iPhone pide la versión nueva. Sin ella, el pase no se actualiza. */
    token?: string | null;
    /** Último aviso: con `changeMessage` hace que el iPhone muestre la notificación. */
    aviso?: string | null;
  }): Promise<Buffer | null> {
    const c = o.config;
    const premioOSaldo =
      c.estilo === 'SALDO'
        ? { key: 'cashback', label: 'DEVOLUCIÓN', value: `${c.porcentaje ?? 0}%` }
        : { key: 'reward', label: 'PRÓXIMO PREMIO', value: c.premio };
    const passJson = {
      formatVersion: 1,
      passTypeIdentifier: process.env.APPLE_PASS_TYPE_ID ?? 'pass.com.clubify.loyalty',
      teamIdentifier: process.env.APPLE_TEAM_ID ?? 'XXXXXXXXXX',
      organizationName: o.negocio,
      serialNumber: `lab_${o.id}`,
      description: `Tarjeta de prueba · ${o.negocio}`,
      ...(o.token
        ? {
            webServiceURL: `${process.env.API_URL ?? 'https://api.soyclubify.com'}/api/wallet/apple`,
            authenticationToken: o.token,
          }
        : {}),
      logoText: o.negocio,
      foregroundColor: this.hexToRgb(c.texto),
      labelColor: this.hexToRgb(c.texto),
      backgroundColor: this.hexToRgb(c.fondo),
      barcodes: [
        {
          format: 'PKBarcodeFormatQR',
          message: `clubify-laboratorio:${o.id}`,
          messageEncoding: 'iso-8859-1',
        },
      ],
      storeCard: {
        headerFields: [{ key: 'progress', label: o.cabecera.etiqueta, value: o.cabecera.valor }],
        secondaryFields: [
          { key: 'holder', label: 'TITULAR', value: o.titular },
          { ...premioOSaldo, textAlignment: 'PKTextAlignmentRight' },
        ],
        backFields: [
          // Igual que en los pases reales: Apple solo notifica cuando cambia el
          // valor de un campo con `changeMessage`, y muestra ese valor.
          ...(o.aviso ? [{ key: 'aviso', label: 'Último aviso', value: o.aviso, changeMessage: '%@' }] : []),
          {
            key: 'lab',
            label: 'Tarjeta de prueba',
            value: o.token
              ? 'Creada desde el laboratorio de tarjetas. Los sellos se suman desde el laboratorio, no en caja.'
              : 'Creada desde el laboratorio de tarjetas. No recibe actualizaciones.',
          },
        ],
      },
    };

    const certPem = this.loadAppleCert();
    const wwdrPem = this.loadAppleWwdr();
    if (!certPem || !wwdrPem) {
      this.logger.warn('Laboratorio: sin certificados de Apple, no se arma el .pkpass');
      return null;
    }
    const blob = certPem.toString('utf8');
    const certOnly = this.extractPemBlock(blob, 'CERTIFICATE');
    const keyOnly =
      this.extractPemBlock(blob, 'RSA PRIVATE KEY') ||
      this.extractPemBlock(blob, 'PRIVATE KEY') ||
      this.extractPemBlock(blob, 'ENCRYPTED PRIVATE KEY');
    if (!certOnly || !keyOnly) {
      this.logger.warn('Laboratorio: cert/key de Apple no separables, no se arma el .pkpass');
      return null;
    }

    const { PKPass } = await import('passkit-generator');
    // Íconos por defecto (los pide Apple para la notificación) y la franja
    // propia encima: sin la del laboratorio saldría la verde de la plataforma.
    const buffers: Record<string, Buffer> = {
      'pass.json': Buffer.from(JSON.stringify(passJson)),
      ...imagenesSinFranjaAjena(this.loadDefaultImages(), false),
      ...o.franja,
    };
    const certOpts: any = {
      wwdr: wwdrPem,
      signerCert: Buffer.from(certOnly),
      signerKey: Buffer.from(keyOnly),
    };
    const passphrase = process.env.APPLE_PASS_CERT_PASSWORD || undefined;
    if (passphrase) certOpts.signerKeyPassphrase = passphrase;
    return new PKPass(buffers, certOpts).getAsBuffer();
  }

  /** Mismo round-trip Intl que ReservationsService.reservationMomentUtc.
   *  Duplicado mínimo aquí para no romper el contrato privado del service
   *  de reservas. Devuelve el instante UTC del momento local de la reserva. */
  private reservationUtcInstant(
    date: Date,
    time: string,
    timezone: string,
  ): Date {
    const [h, m] = time.split(':').map(Number);
    const y = date.getUTCFullYear();
    const mo = date.getUTCMonth();
    const d = date.getUTCDate();
    const asUtc = Date.UTC(y, mo, d, h, m, 0);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = fmt.formatToParts(new Date(asUtc));
    const get = (t: string) =>
      Number(parts.find((p) => p.type === t)?.value ?? 0);
    let tzH = get('hour');
    if (tzH === 24) tzH = 0;
    const projected = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      tzH,
      get('minute'),
      get('second'),
    );
    const offset = projected - asUtc;
    return new Date(asUtc - offset);
  }
}

/**
 * Los niveles de `Card.tiers` ({ name, threshold, perks }) como los dibuja el
 * estilo VIP. El primer beneficio es el que va debajo del nombre del nivel.
 */
function nivelesDeLaTarjeta(tiers: unknown): Nivel[] {
  if (!Array.isArray(tiers)) return [];
  return tiers
    .filter((t) => t && typeof t.name === 'string' && Number.isFinite(Number(t.threshold)))
    .slice(0, 6)
    .map((t) => ({
      nombre: String(t.name).slice(0, 20),
      desde: Math.max(0, Number(t.threshold)),
      beneficio: Array.isArray(t.perks) && typeof t.perks[0] === 'string' ? t.perks[0].slice(0, 40) : '',
    }));
}
