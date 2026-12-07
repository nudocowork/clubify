import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { sign } from 'jsonwebtoken';
import * as fs from 'fs';
import { createHash } from 'crypto';
import { PrismaService } from '../common/prisma/prisma.service';
import { WhitelabelBrandService } from '../whitelabel/whitelabel-brand.service';
import { passLabels, localeDelPase } from './pass-labels';
import { nextRewardLabel } from './free-rewards.util';
import { resolveWalletAdvanced } from '../common/white-label/wallet-advanced.util';
import { alianzaDelPase } from '../convenios/alianzas-pase.util';
import { clubDelPase, pluralUnidad } from '../club/club-pase.util';
import { ordenarSedesParaPase } from './orden-de-sedes';
import { estadoDelObjetoDeGoogle } from './cupon-usado';
import { estiloQueSeDibuja } from './estilo-de-tarjeta';
import { nivelMostrado } from './nivel-mostrado';
import {
  cargarPaseEnEspera,
  PROTOCOLO_CITA,
  proximaCitaDeLaTarjeta,
  type PaseEnEsperaCargado,
} from './pase-en-espera';
import { brandAppUrl } from '../email/brand-email-creds.util';

/**
 * Google Wallet integration end-to-end.
 *
 * - generateSaveUrl(passId): JWT inline (LoyaltyClass + LoyaltyObject) que el
 *   cliente abre en Android Chrome → "Add to Google Wallet" install one-shot.
 * - pushUpdate(passId): PATCH del LoyaltyObject vía REST API. Necesario para
 *   que el contador de sellos/saldo/visitas se actualice en el wallet del
 *   cliente en Android cuando hay un scan nuevo.
 *
 * Soporta todos los CardType (STAMPS/HYBRID/VISITS/CASHBACK/POINTS/MEMBERSHIP/
 * DISCOUNT/GIFT/COUPON) — el balance/label varía según el tipo.
 */
@Injectable()
export class GoogleWalletService {
  private logger = new Logger(GoogleWalletService.name);
  private cachedSa: { client_email: string; private_key: string } | null = null;
  /** Cliente de la API reutilizado. Ver `clienteDelPush`. */
  private clientePush: { email: string; wallet: any } | null = null;
  /**
   * Clases ya escritas hace poco, por id → firma del cuerpo y caducidad. Y las
   * que se están escribiendo AHORA, para que 8 pases en paralelo no las
   * escriban 8 veces. Ver `asegurarClase`.
   */
  private clasesEscritas = new Map<string, { firma: string; hasta: number }>();
  private clasesEnVuelo = new Map<string, Promise<boolean>>();
  private static readonly CLASE_VIGENTE_MS = 10 * 60 * 1000;

  constructor(
    private prisma: PrismaService,
    private brand: WhitelabelBrandService,
  ) {}

  private loadServiceAccount(): { client_email: string; private_key: string } | null {
    if (this.cachedSa) return this.cachedSa;
    const b64 = process.env.GOOGLE_WALLET_SA_BASE64;
    if (b64) {
      try {
        const json = Buffer.from(b64, 'base64').toString('utf8');
        const parsed = JSON.parse(json);
        if (parsed.client_email && parsed.private_key) {
          this.cachedSa = parsed;
          return parsed;
        }
      } catch (e) {
        this.logger.warn(`GOOGLE_WALLET_SA_BASE64 inválido: ${(e as Error).message}`);
      }
    }
    const p = process.env.GOOGLE_WALLET_SA_JSON;
    if (p && fs.existsSync(p)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        this.cachedSa = parsed;
        return parsed;
      } catch (e) {
        this.logger.warn(`GOOGLE_WALLET_SA_JSON inválido: ${(e as Error).message}`);
      }
    }
    return null;
  }

  /**
   * Resuelve el estado de la alianza y lo cuelga del pase.
   *
   * Se hace aquí, en los dos sitios que arman el LoyaltyObject, porque
   * `buildBalance` y `buildObject` son síncronos y esto necesita base de datos.
   * Solo consulta cuando la tarjeta es de un convenio: los pases normales no
   * pagan nada.
   */
  /** La cita pendiente, por lo mismo que la alianza: `buildObject` es síncrono. */
  private async adjuntarProximaCita(pass: any) {
    pass.proximaCita = await proximaCitaDeLaTarjeta(this.prisma, pass).catch(() => null);
  }

  private async adjuntarAlianza(pass: any) {
    if (!pass.card?.convenioId) return;
    pass.alianza = await alianzaDelPase(
      this.prisma,
      pass.card.convenioId,
      pass.id,
    );
  }

  /**
   * Lo mismo para la tarjeta de CLUB, y por el mismo motivo.
   *
   * Sin esto el pase de Google decía «Sellos: 7/10» al consumir un café: el
   * número contando lo contrario de lo que el cliente lee.
   */
  private async adjuntarClub(pass: any) {
    if (!pass.card?.clubPlanId) return;
    pass.club = await clubDelPase(this.prisma, pass.card.clubPlanId, pass.id);
  }

  /** Header field equivalente al de Apple — varía por tipo de tarjeta. */
  private buildBalance(pass: any): { balance: { string?: string; int?: number }; label: string } {
    const t = pass.card.type;
    const L = passLabels(localeDelPase(pass));
    if (t === 'CASHBACK') {
      const v = Math.round(Number(pass.cashbackBalance ?? 0));
      return {
        balance: { string: `$${v.toLocaleString('es-CO')}` },
        label: L.cashback,
      };
    }
    if (t === 'VISITS') {
      return {
        balance: { string: `${pass.visitsCount ?? 0}/${pass.card.visitsRequired ?? 10}` },
        label: L.visits,
      };
    }
    if (t === 'POINTS') {
      return {
        balance: { int: Math.round(Number(pass.pointsBalance ?? 0)) },
        label: L.points,
      };
    }
    if (t === 'MEMBERSHIP') {
      return {
        balance: { string: nivelMostrado(pass.currentTier, pass.card?.tiers) || L.member_default },
        label: L.tier,
      };
    }
    if (t === 'DISCOUNT') {
      return {
        balance: { string: `${pass.card.discountPercent ?? 10}%` },
        label: L.discount,
      };
    }
    // COUPON single-use: balance es el estado del cupón.
    // DISPONIBLE antes del REDEEM, REDIMIDO después.
    if (t === 'COUPON') {
      const redeemed = pass.status === 'COMPLETED';
      return {
        balance: { string: redeemed ? L.coupon_redeemed : L.coupon_available },
        label: L.coupon,
      };
    }
    // Tarjeta INFORMATIVA: tampoco cuenta nada. Va ANTES de la caída final
    // porque esa caída es el cartón de sellos: sin esta rama, una credencial
    // salía en Android con «SELLOS 0/10», que es una promesa inventada
    // (`stampsRequired` es null y el respaldo vale 10).
    //
    // El texto lo escribe el NEGOCIO en `rewardText`; `info_active` es solo el
    // respaldo. Revocada gana siempre: lo que el negocio haya escrito no puede
    // tapar que la credencial ya no vale.
    if (t === 'INFO') {
      const texto = String(pass.card.rewardText ?? '').trim();
      return {
        balance: {
          string:
            pass.status === 'REVOKED' ? L.info_revoked : texto || L.info_active,
        },
        label: L.info_status,
      };
    }
    // Tarjeta de ALIANZA: no cuenta nada, dice si el beneficio está en pie.
    // Llega precalculada en `pass.alianza` porque esto es síncrono y resolverla
    // necesita base de datos; se rellena en los dos sitios que arman el objeto.
    if (pass.alianza) {
      const a = pass.alianza as { estado: string };
      return {
        balance: {
          string:
            a.estado === 'ACTIVO'
              ? L.alliance_active
              : a.estado === 'FINALIZADO'
                ? L.alliance_ended
                : a.estado === 'BLOQUEADA'
                  ? L.alliance_blocked
                  : L.alliance_paused,
        },
        label: L.alliance,
      };
    }
    // Tarjeta de CLUB. Como la alianza, llega precalculada en `pass.club`.
    if (pass.club) {
      const c = pass.club as { unidad: string; cupo: number; detenida: boolean };
      return {
        balance: {
          string: c.detenida
            ? L.club_paused
            : `${pass.stampsCount ?? 0}/${c.cupo}`,
        },
        label: c.unidad.trim()
          ? pluralUnidad(c.unidad, 2).toUpperCase()
          : L.club_unit,
      };
    }
    return {
      balance: { string: `${pass.stampsCount}/${pass.card.stampsRequired ?? 10}` },
      label: L.stamps,
    };
  }

  /** Construye el LoyaltyClass para inline JWT o REST API. */
  private buildClass(pass: any, classId: string, logoUri: string) {
    const card = pass.card;
    // #24 (2026-06-16): nombre por tarjeta (walletBrandName) gana sobre el
    // brandName del negocio para lo mostrado en el pase.
    const brandName = card.walletBrandName?.trim() || pass.tenant.brandName;
    return {
      id: classId,
      issuerName: brandName,
      programName: card.name,
      programLogo: {
        sourceUri: { uri: logoUri },
        contentDescription: {
          defaultValue: { language: 'es', value: brandName },
        },
      },
      hexBackgroundColor: card.primaryColor || '#5B5EEE',
      heroImage: card.heroImageUrl
        ? {
            sourceUri: { uri: card.heroImageUrl },
            contentDescription: {
              defaultValue: { language: 'es', value: card.name },
            },
          }
        : undefined,
      reviewStatus: 'UNDER_REVIEW',
      // Tambien en la CLASE, y no solo en el objeto: el `loyaltyclass.patch`
      // ya corre en cada sello y en cada push, asi que las sedes llegan solas
      // a los miles de pases que YA existen. Ponerlo unicamente en el objeto
      // obligaria a recorrerlos uno a uno.
      merchantLocations: this.sedesParaGoogle(pass),
    } as any;
  }

  /**
   * Las sedes del negocio en el formato que pide Google: solo lat/lng.
   *
   * Se descartan las coordenadas invalidas y el (0,0), que es el punto en
   * medio del Atlantico donde caen las sedes a las que nadie les puso
   * direccion. Tope de 10, el mismo que Apple, para que las dos billeteras
   * avisen en los mismos sitios y no en unos u otros segun el telefono.
   */
  private sedesParaGoogle(pass: any) {
    // Mismo corte estable a 10 que Apple: propios primero (orden-de-sedes.ts),
    // para que las dos billeteras avisen en los mismos sitios.
    return ordenarSedesParaPase<any>(pass.tenant?.locations ?? [])
      .map((l: any) => ({
        latitude: Number(l.latitude),
        longitude: Number(l.longitude),
      }))
      .filter(
        (p: { latitude: number; longitude: number }) =>
          Number.isFinite(p.latitude) &&
          Number.isFinite(p.longitude) &&
          (p.latitude !== 0 || p.longitude !== 0),
      )
      .slice(0, 10);
  }

  /** Construye el LoyaltyObject para inline JWT o REST API. */
  private buildObject(pass: any, classId: string, objectId: string) {
    const card = pass.card;
    const L = passLabels(localeDelPase(pass));
    const balance = this.buildBalance(pass);

    // textModulesData: equivalente a backFields del .pkpass.
    // RECOMPENSA y CLIENTE arriba para que aparezcan prominentes (Google
    // Wallet renderiza los textModulesData en orden bajo el header).
    const textModules: Array<{ id: string; header: string; body: string }> = [];
    // La cita pendiente va PRIMERO: es lo que el cliente busca al abrir la
    // tarjeta después de agendar. Sin cita, el módulo no sale (y en un PATCH
    // la lista entera se reemplaza, así que al pasar la cita desaparece).
    const cita = pass.proximaCita as { cuando: string; detalle: string } | null | undefined;
    if (cita) {
      textModules.push({
        id: 'cita',
        header: 'PRÓXIMA CITA',
        body: `${cita.cuando}\n${cita.detalle}`,
      });
    }
    // Wallet V3 — "Próximo Premio" dinámico (si la marca lo permite).
    const wa = resolveWalletAdvanced(pass.tenant?.whiteLabel?.walletAdvanced);
    const isProgress =
      card.type === 'STAMPS' || card.type === 'HYBRID' || card.type === 'VISITS';
    // Solo "Próximo Premio" si la tarjeta tiene Premios Free activos (las
    // tarjetas sin premios intermedios conservan "RECOMPENSA").
    const hasActiveFree =
      wa.freeRewards &&
      Array.isArray(card.freeRewards) &&
      card.freeRewards.some((fr: any) => fr && fr.active !== false);
    const nextReward =
      wa.showNextReward && isProgress && hasActiveFree
        ? nextRewardLabel({
            freeRewards: card.freeRewards,
            rewardText: card.rewardText,
            stampsRequired: card.type === 'VISITS' ? card.visitsRequired : card.stampsRequired,
            current: card.type === 'VISITS' ? pass.visitsCount : pass.stampsCount,
          })
        : null;
    // En una ALIANZA, este campo es lo ÚNICO que le dice al empleado QUÉ le
    // dan. Sin esta rama caía en `card.rewardText`, que es el relleno
    // «Beneficios de <empresa>» que pone la plantilla: en Android se leía «ACTIVO»
    // y «Beneficios de Confenalco», sin manera de saber si era un 10%, una
    // bebida o un 2x1.
    // Se saca del `if` porque la letra pequeña de más abajo también la necesita.
    const alianzaTexto = pass.alianza as
      | { estado: string; empresa: string; vivos: string[]; condiciones?: string[] }
      | null
      | undefined;
    if (alianzaTexto) {
      const a = alianzaTexto;
      textModules.push({
        id: 'reward',
        header: L.alliance,
        body: a.vivos.length > 0 ? a.vivos.join(' · ') : L.alliance_ask(a.empresa),
      });
      textModules.push({ id: 'aliado', header: L.business, body: a.empresa });
    } else if (nextReward) {
      textModules.push({ id: 'reward', header: L.next_reward, body: nextReward.label });
    } else if (card.rewardText) {
      textModules.push({ id: 'reward', header: L.reward, body: card.rewardText });
    }
    if (pass.customer?.fullName) {
      textModules.push({
        id: 'customer',
        header: L.customer,
        body: pass.customer.fullName,
      });
    }
    if (card.howToEarnText) {
      textModules.push({
        id: 'how-to-earn',
        header: L.how_to_earn,
        body: card.howToEarnText,
      });
    }
    if (card.rewardDescText) {
      textModules.push({
        id: 'reward-desc',
        header: L.details,
        body: card.rewardDescText,
      });
    }
    if (card.businessName) {
      textModules.push({
        id: 'business',
        header: L.business,
        body: card.businessName,
      });
    }
    // La letra pequeña. En una ALIANZA es la de los BENEFICIOS y no la de la
    // plantilla —que está vacía—, así que sin esta rama el reverso salía sin
    // condiciones en una tarjeta que sí las tiene. Simétrico con Apple.
    const condicionesAlianza = alianzaTexto?.condiciones ?? [];
    if (condicionesAlianza.length) {
      textModules.push({
        id: 'terms',
        header: L.terms,
        body: condicionesAlianza.join('\n'),
      });
    } else if (!pass.alianza && card.terms && card.termsEnabled !== false) {
      textModules.push({
        id: 'terms',
        header: L.terms,
        body: card.terms,
      });
    }

    // imageModulesData: Google Wallet renderiza una imagen prominente bajo
    // el header. Para tarjetas tipo STAMPS/HYBRID/VISITS, servimos la
    // misma grilla de sellos que en el strip de Apple Wallet. Cache-bust
    // con lastActivityAt → Google re-fetchea cuando el cliente suma sellos.
    const imageModules: Array<{
      id: string;
      mainImage: {
        sourceUri: { uri: string };
        contentDescription: { defaultValue: { language: string; value: string } };
      };
    }> = [];
    const t = card.type;
    if (t === 'STAMPS' || t === 'HYBRID' || t === 'VISITS') {
      const apiUrl = process.env.API_URL || 'https://api.soyclubify.com';
      // El bust lleva DOS partes:
      //  - actividad del pase (nuevo sello → Google re-fetchea el strip), y
      //  - huella del DISEÑO de la tarjeta. Sin la segunda, cambiar el ícono
      //    del sello o los colores no llegaba nunca a los pases ya instalados:
      //    el push patchea el objeto con la MISMA URL y Google sirve su copia
      //    cacheada. Card no tiene updatedAt, por eso se hashea el diseño.
      const activityV = pass.lastActivityAt
        ? new Date(pass.lastActivityAt).getTime()
        : Date.now();
      const designV = createHash('sha1')
        .update(
          JSON.stringify([
            card.stampIcon,
            (card as any).stampIconImageUrl ?? null,
            card.stampActiveColor,
            card.stampInactiveColor,
            card.stampContourColor,
            card.centerBgColor,
            (card as any).stampBgType ?? null,
            (card as any).stampBgImageUrl ?? null,
            card.heroImageUrl,
            card.primaryColor,
            card.secondaryColor,
            card.stampsRequired,
            (card as any).stripStyle ?? null,
          ]),
        )
        .digest('hex')
        .slice(0, 8);
      const cacheBust = `${activityV}-${designV}`;
      // 1° hero — banner con título + stats (sellos faltantes, recompensas,
      // premio siguiente). Aparece como primer image module.
      //
      // NO va en las tarjetas de ALIANZA. `generatePassHeroImage` devuelve
      // null para ellas a propósito (wallet.service.ts) y el controlador
      // convierte ese null en un 404. El comentario de allí decía que
      // devolver null «hace que Google se salte el módulo», y es falso: la
      // URL seguía dentro del JWT, Google la iba a buscar al guardar, se
      // encontraba el 404 y abortaba el guardado entero.
      //
      // De ahí el síntoma que se reportó el 2026-09-08: la tarjeta de alianzas
      // no se podía añadir en ANDROID y en iPhone sí. Apple no descarga nada
      // —dibuja su propia franja del aliado—, así que nunca se enteró.
      //
      // El `strip` sí se queda: para alianzas devuelve 200 y es el que pinta
      // el logo del aliado.
      if (!pass.card?.convenioId) {
        imageModules.push({
          id: 'hero',
          mainImage: {
            sourceUri: {
              uri: `${apiUrl}/api/passes/${pass.id}/hero.png?v=${cacheBust}`,
            },
            contentDescription: {
              defaultValue: { language: 'es', value: L.accumulate },
            },
          },
        });
      }
      // 2° strip — grilla de sellos con cookies/iconos.
      imageModules.push({
        id: 'strip',
        mainImage: {
          sourceUri: {
            uri: `${apiUrl}/api/passes/${pass.id}/strip.png?v=${cacheBust}`,
          },
          contentDescription: {
            defaultValue: { language: 'es', value: L.stamps },
          },
        },
      });
    } else if ((t === 'CASHBACK' || t === 'MEMBERSHIP') && estiloQueSeDibuja(card as any)) {
      // Cashback y VIP solo llevan franja con su estilo (Saldo, VIP), y SOLO
      // entonces se pide: `strip.png` sin estilo es un 404, y un 404 en un
      // módulo de imagen aborta el guardado en Google (el caso de alianzas).
      // El bust lleva saldo/nivel (vía lastActivityAt) y el diseño.
      const apiUrl = process.env.API_URL || 'https://api.soyclubify.com';
      const activityV = pass.lastActivityAt ? new Date(pass.lastActivityAt).getTime() : Date.now();
      const designV = createHash('sha1')
        .update(
          JSON.stringify([
            (card as any).stripStyle ?? null,
            card.primaryColor,
            card.secondaryColor,
            card.stampActiveColor,
            card.centerBgColor,
            (card as any).cashbackPercent ?? null,
            (card as any).tiers ?? null,
          ]),
        )
        .digest('hex')
        .slice(0, 8);
      imageModules.push({
        id: 'strip',
        mainImage: {
          sourceUri: { uri: `${apiUrl}/api/passes/${pass.id}/strip.png?v=${activityV}-${designV}` },
          contentDescription: {
            defaultValue: { language: 'es', value: t === 'CASHBACK' ? L.balance : L.tier },
          },
        },
      });
    }

    // linksModulesData: enlaces tappeables en el reverso del pase.
    const linksList: Array<{ id: string; uri: string; description: string }> = [];
    const activeLinks = (card.activeLinks as any[]) ?? [];
    for (let i = 0; i < activeLinks.length; i++) {
      const l = activeLinks[i];
      if (!l?.url) continue;
      let uri = l.url;
      if (l.type === 'PHONE') uri = `tel:${l.url.replace(/[^\d+]/g, '')}`;
      else if (l.type === 'EMAIL') uri = `mailto:${l.url}`;
      else if (l.type === 'ADDRESS')
        uri = `https://maps.google.com/?q=${encodeURIComponent(l.url)}`;
      linksList.push({
        id: `link-${i}`,
        uri,
        description: l.label || l.url,
      });
    }

    // Las sedes del negocio, para que el pase avise al pasar cerca.
    //
    // OJO CON EL CAMPO. Google tiene DOS y solo uno funciona:
    //
    //   · `locations`         → DEPRECADO. Su propia documentación dice, con
    //                           todas las letras: «this field is currently not
    //                           supported to trigger geo notifications».
    //   · `merchantLocations` → el que sí avisa. Disponible para todos los
    //                           tipos de pase desde octubre de 2025.
    //
    // Mandábamos solo el primero, y de ahí el reporte de Primor Barber
    // (2026-09-07): «el geo-push llega a los iPhone y a los Android no». No era
    // cosa suya: comprobado contra los objetos vivos en Google, 89 de sus 89
    // pases traían `locations` y NINGUNO `merchantLocations`. Afecta a los 95
    // negocios con sede, y en esta plataforma tres de cada cuatro clientes
    // están en Android.
    //
    // Se mandan los DOS: `locations` no estorba y hay pases viejos que ya lo
    // traen. Google solo acepta lat/lng — no hay texto propio (ver abajo).
    // ni maxDistance por objeto (eso es Apple). Filtramos coords inválidas
    // (0/0 o NaN) para no enviar geofences basura. Si el tenant no se cargó con
    // locations (queries que no las incluyen), `?? []` evita romper.
    const locations = this.sedesParaGoogle(pass);

    return {
      id: objectId,
      classId,
      // El MISMO estado al crear que al actualizar. Antes se creaba siempre
      // ACTIVE: abrir la página de un cupón ya usado que nunca se guardó creaba
      // un objeto ACTIVE y «Guardar en Google Wallet» instalaba el café gratis.
      state: estadoDelObjetoDeGoogle(pass),
      accountName: pass.customer.fullName,
      accountId: pass.customer.id.replace(/[^a-zA-Z0-9._]/g, '_'),
      loyaltyPoints: balance,
      barcode: {
        type: 'PDF_417',
        // FIX 2026-06-16 (review #1): el QR codifica el qrToken FIRMADO (JWT
        // verificable), no el serial plano (forjable). El alternateText
        // queda con el serial solo como referencia humana para soporte.
        value: pass.qrToken,
        alternateText: pass.serialNumber,
      },
      hexBackgroundColor: card.primaryColor || '#5B5EEE',
      textModulesData: textModules.length > 0 ? textModules : undefined,
      imageModulesData: imageModules.length > 0 ? imageModules : undefined,
      linksModuleData:
        linksList.length > 0 ? { uris: linksList } : undefined,
      // `[]` y no `undefined`: esto se usa también como cuerpo de un PATCH, y
      // ahí `undefined` no borra el campo — se queda el geocerco viejo en el
      // objeto de Google. Un negocio que cierra su única sede seguiría
      // avisando a sus clientes al pasar por una dirección donde ya no está.
      locations,
      // El campo que de verdad dispara el aviso. Va con `as any` porque los
      // typings de `googleapis` 133 todavía no lo conocen; la API REST sí.
      merchantLocations: locations,
    } as any;
  }

  /**
   * Deja el objeto CREADO en Google antes de entregar el enlace de guardado.
   *
   * Devuelve `true` si el objeto existe al terminar. `false` significa «no se
   * pudo», y quien llama tiene que seguir con el enlace de siempre: un fallo
   * aquí no puede dejar a un cliente sin poder guardar su tarjeta.
   *
   * Crear un objeto que la persona quizá nunca guarde no molesta a nadie: se
   * queda ahí y no se le enseña a nadie hasta que lo guarde. Lo que sí molesta
   * —y mucho— es lo contrario: sellos que se pierden porque el objeto no
   * existía cuando se dieron.
   */
  private async asegurarObjeto(
    sa: { client_email: string; private_key: string },
    classId: string,
    objectId: string,
    classBody: unknown,
    objectBody: unknown,
  ): Promise<boolean> {
    try {
      const { google } = await import('googleapis');
      const auth = new google.auth.JWT({
        email: sa.client_email,
        key: sa.private_key,
        scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'],
      });
      const wallet = google.walletobjects({ version: 'v1', auth });

      // La clase primero: insertar un objeto contra una clase que no existe
      // devuelve un 404 que se lee como «el objeto no existe».
      if (!(await this.asegurarClase(wallet, classId, classBody))) return false;

      try {
        await wallet.loyaltyobject.get({ resourceId: objectId });
        return true; // ya estaba
      } catch (e: any) {
        const code = e?.code ?? e?.response?.status;
        if (code !== 404) {
          this.logger.warn(
            `Google Wallet: no se pudo comprobar el objeto ${objectId}: ${e?.message ?? e}`,
          );
          return false;
        }
      }

      await wallet.loyaltyobject.insert({ requestBody: objectBody as any });
      this.logger.log(`Google Wallet objeto CREADO: ${objectId}`);
      return true;
    } catch (e: any) {
      // 409 = otra petición lo creó entre el get y el insert. Es el resultado
      // que queríamos, no un error.
      const code = e?.code ?? e?.response?.status;
      if (code === 409) return true;
      this.logger.warn(
        `Google Wallet: no se pudo crear el objeto ${objectId} (${code ?? '?'}): ` +
          `${e?.message ?? e}. Se entrega el enlace con el objeto dentro.`,
      );
      return false;
    }
  }

  /**
   * Deja la clase lista para usar: la crea si no existe, la actualiza si sí.
   *
   * Google no tiene `upsert`, así que se intenta el patch y solo ante un 404
   * se inserta. Ese orden y no el contrario porque el caso normal —la clase ya
   * existe— es el 99% de las llamadas y así se ahorra una petición.
   *
   * Devuelve `false` cuando no se pudo dejar lista. Quien llama NO debe seguir:
   * patchear un objeto contra una clase que no existe devuelve otro 404 que se
   * lee como «el objeto no existe», y ahí se pierde el rastro del problema.
   */
  /**
   * El cliente de la API, uno por proceso y no uno por pase.
   *
   * Crear un `JWT` nuevo en cada `pushUpdate` era pedirle a Google un token
   * de acceso NUEVO por cada pase: una ida y vuelta más, en serie, antes de
   * tocar nada. Un envío a 98 pases tardaba 4 minutos (2026-10-01). El JWT
   * renueva su token solo cuando caduca, así que reutilizarlo es gratis.
   */
  private async clienteDelPush(sa: { client_email: string; private_key: string }) {
    if (this.clientePush?.email === sa.client_email) return this.clientePush.wallet;
    const { google } = await import('googleapis');
    const auth = new google.auth.JWT({
      email: sa.client_email,
      key: sa.private_key,
      scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'],
    });
    const wallet = google.walletobjects({ version: 'v1', auth });
    this.clientePush = { email: sa.client_email, wallet };
    return wallet;
  }

  /**
   * Escribe (o crea) la clase, salvo que ya se haya escrito IGUAL hace poco.
   *
   * La clase es de la TARJETA, no del pase: en un envío a 98 clientes de la
   * misma tarjeta el cuerpo es idéntico las 98 veces, y se patcheaba 98 veces
   * en serie. Se compara el cuerpo entero (la «firma»): si cambió el logo o
   * el color, cambia la firma y se vuelve a escribir en el acto.
   */
  private async asegurarClase(
    wallet: any,
    classId: string,
    classBody: unknown,
  ): Promise<boolean> {
    const firma = JSON.stringify(classBody);
    const ahora = Date.now();
    const escrita = this.clasesEscritas.get(classId);
    if (escrita && escrita.firma === firma && escrita.hasta > ahora) return true;

    // Y si ya se escribió IGUAL alguna vez —aunque haya sido hace días o antes
    // de un reinicio—, tampoco. Reescribir una clase sin cambios NO es gratis:
    // Google avisa a quienes tienen la tarjeta. Aldehir (Hacienda Don Antonio,
    // 2026-10-14) recibió en su casa, a las 10:20 p. m., un «Mensaje nuevo»
    // que nadie mandó: fue el sello en caja de OTRO cliente, que reescribió la
    // clase porque los 10 minutos de la memoria habían pasado. Con la firma
    // guardada en la base, la clase solo se toca cuando cambia de verdad
    // (logo, color, sedes, textos).
    const huella = createHash('sha256').update(firma).digest('hex');
    const guardada = await this.leerFirma(classId);
    if (guardada?.value === huella) {
      this.clasesEscritas.set(classId, {
        firma,
        hasta: ahora + GoogleWalletService.CLASE_VIGENTE_MS,
      });
      return true;
    }

    const clave = `${classId}\u0000${firma}`;
    const enVuelo = this.clasesEnVuelo.get(clave);
    if (enVuelo) return enVuelo;

    const promesa = this.escribirClase(wallet, classId, classBody).then((r) => {
      if (r === 'escrita') {
        this.clasesEscritas.set(classId, {
          firma,
          hasta: Date.now() + GoogleWalletService.CLASE_VIGENTE_MS,
        });
        this.guardarFirma(classId, huella);
      }
      return r !== 'sin-clase';
    });
    this.clasesEnVuelo.set(clave, promesa);
    try {
      return await promesa;
    } finally {
      this.clasesEnVuelo.delete(clave);
    }
  }

  private static claveDeFirma(classId: string) {
    return `google.clase.firma.${classId}`;
  }

  // Best-effort las tres: si la base no responde, la clase se escribe como
  // antes (el peor caso es el de siempre, nunca dejar de escribirla).
  private async leerFirma(classId: string): Promise<{ value: string } | null> {
    try {
      return await this.prisma.setting.findUnique({
        where: { key: GoogleWalletService.claveDeFirma(classId) },
      });
    } catch {
      return null;
    }
  }

  private guardarFirma(classId: string, huella: string) {
    const key = GoogleWalletService.claveDeFirma(classId);
    Promise.resolve()
      .then(() =>
        this.prisma.setting.upsert({
          where: { key },
          update: { value: huella },
          create: { key, value: huella },
        }),
      )
      .catch(() => null);
  }

  /** La clase no existe en Google: se olvida su firma para que el próximo
   *  envío la vuelva a crear en vez de saltársela por «ya escrita». */
  private olvidarClase(classId: string) {
    this.clasesEscritas.delete(classId);
    Promise.resolve()
      .then(() =>
        this.prisma.setting.deleteMany({
          where: { key: GoogleWalletService.claveDeFirma(classId) },
        }),
      )
      .catch(() => null);
  }

  private async escribirClase(
    wallet: any,
    classId: string,
    classBody: unknown,
  ): Promise<'escrita' | 'fallo-blando' | 'sin-clase'> {
    try {
      await wallet.loyaltyclass.patch({
        resourceId: classId,
        requestBody: classBody as any,
      });
      this.logger.log(`Google Wallet class patched: ${classId}`);
      return 'escrita';
    } catch (e: any) {
      const code = e?.code ?? e?.response?.status;
      if (code !== 404) {
        this.logger.warn(`Google Wallet class patch failed: ${e?.message ?? e}`);
        // Un fallo que NO es «no existe» (permisos, red) no impide que el
        // objeto se patchee contra su clase de siempre. Pero no se recuerda
        // como escrita: el pase siguiente lo vuelve a intentar.
        return 'fallo-blando';
      }
      try {
        await wallet.loyaltyclass.insert({ requestBody: classBody as any });
        this.logger.log(`Google Wallet class CREADA: ${classId}`);
        return 'escrita';
      } catch (e2: any) {
        this.logger.error(
          `Google Wallet: no se pudo crear la clase ${classId}: ${e2?.message ?? e2}`,
        );
        return 'sin-clase';
      }
    }
  }

  private buildIds(pass: any) {
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    if (!issuerId) return null;
    const safe = (s: string) => s.replace(/[^a-zA-Z0-9._]/g, '_');
    return {
      issuerId,
      classId: `${issuerId}.card_${safe(pass.cardId)}`,
      objectId: `${issuerId}.pass_${safe(pass.id)}`,
    };
  }

  private resolveLogoUri(
    pass: any,
    brand?: {
      logoUrl?: string | null;
      iconUrl?: string | null;
      websiteUrl?: string;
    },
  ): string {
    // Fallback base del logo de la marca dueña del pass (no hardcode Clubify).
    // El caller resuelve la marca por tenant y la pasa; si falta, cae al env.
    const publicBase =
      process.env.PUBLIC_LOGO_BASE_URL ||
      (process.env.APP_URL && !process.env.APP_URL.includes('localhost')
        ? process.env.APP_URL
        : brand?.websiteUrl || 'https://soyclubify.com');
    // Jerarquía de logo (#22 2026-06-16): card.logoUrl tiene prioridad sobre el
    // del tenant. NUEVO 2026-06-23: si el negocio no tiene logo, hereda el logo
    // de la MARCA BLANCA (Sellea→Sellea) antes que el genérico — NUNCA Clubify
    // para otra marca (brand.logoUrl viene de resolveTenant, marca propietaria).
    // EN UNA ALIANZA, ARRIBA VA EL LOGO DEL NEGOCIO (2026-09-14, Altieri).
    // `card.logoUrl` de una tarjeta de alianza es el logo del ALIADO, y ese ya
    // es el que pinta la franja del centro (`strip.png`). Poniéndolo también
    // de `programLogo`, la tarjeta enseñaba dos veces al aliado y ninguna al
    // negocio que la emite. El del aliado no se pierde: sigue en el centro.
    const esAlianza = !!pass.card?.convenioId;
    const base =
      (esAlianza ? null : pass.card?.logoUrl) ||
      pass.tenant.walletLogoUrl ||
      pass.tenant.logoUrl ||
      brand?.logoUrl ||
      brand?.iconUrl ||
      `${publicBase}/icons/icon-512.png`;
    // CACHE-BUST 2026-06-15: Google Wallet cachea las imágenes por URL. Sin
    // esto, cambiar el logo NO se reflejaba aunque patcheáramos la clase con
    // la misma URL. Usamos pass.lastActivityAt (igual que hero/strip): el
    // "Refresh global de wallets" lo bumpea, forzando a Google a re-descargar
    // el logo. (FIX: antes usaba tenant.updatedAt, campo que NO existe en el
    // modelo → era undefined → cache-bust nunca aplicaba.) R2 ignora el ?v.
    const v = pass?.lastActivityAt
      ? new Date(pass.lastActivityAt).getTime()
      : null;
    if (!v) return base;
    return base.includes('?') ? `${base}&v=${v}` : `${base}?v=${v}`;
  }

  async generateSaveUrl(passId: string): Promise<string> {
    const pass = await this.prisma.pass.findUnique({
      where: { id: passId },
      include: {
        card: true,
        tenant: {
          include: {
            locations: { where: { isActive: true }, orderBy: { createdAt: 'asc' } },
            whiteLabel: { select: { walletAdvanced: true } },
          },
        },
        customer: true,
      },
    });
    if (!pass) throw new NotFoundException('Pass');
    await this.adjuntarAlianza(pass);
    await this.adjuntarClub(pass);
    await this.adjuntarProximaCita(pass);

    const sa = this.loadServiceAccount();
    const ids = this.buildIds(pass);
    if (!sa || !ids) {
      this.logger.warn('Google Wallet not configured; returning mock URL');
      return `https://pay.google.com/gp/v/save/MOCK_${passId}`;
    }

    const brand = await this.brand.resolveTenant(pass.tenantId);
    const logoUri = this.resolveLogoUri(pass, brand);
    const loyaltyClass = this.buildClass(pass, ids.classId, logoUri);
    const loyaltyObject = this.buildObject(pass, ids.classId, ids.objectId);

    // EL OBJETO SE CREA AQUÍ, NO AL GUARDAR.
    //
    // EL FALLO (2026-09-12, Isabel Reyes en Cocoa Beauty): panel 6/10, teléfono
    // 0/10. El enlace llevaba el objeto DENTRO («JWT gordo») y Google solo lo
    // crea cuando la persona completa el guardado. Si no lo completa —o el
    // guardado falla— no existe objeto, y **todo lo que mandemos después se
    // tira en silencio**: sus 6 sellos son posteriores al guardado fallido.
    //
    // Medido en Cocoa: 136 pases marcados como GOOGLE y solo 79 objetos reales.
    // Unos 57 clientes con la tarjeta muerta sin que nadie se enterara.
    //
    // Creándolo nosotros, el objeto existe desde el minuto cero: los sellos se
    // aplican pase lo que pase con el guardado, y el día que la persona guarde
    // ve su cuenta real. Si la creación falla (Google caído, permisos), NO se
    // bloquea al cliente: se cae al JWT gordo de siempre.
    const creado = await this.asegurarObjeto(
      sa,
      ids.classId,
      ids.objectId,
      loyaltyClass,
      loyaltyObject,
    );

    const claims = {
      iss: sa.client_email,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(Date.now() / 1000),
      payload: creado
        ? // «JWT flaco»: el objeto ya existe, el enlace solo lo referencia.
          { loyaltyObjects: [{ id: ids.objectId, classId: ids.classId }] }
        : { loyaltyClasses: [loyaltyClass], loyaltyObjects: [loyaltyObject] },
    };
    const token = sign(claims, sa.private_key, { algorithm: 'RS256' });
    const url = `https://pay.google.com/gp/v/save/${token}`;

    await this.prisma.pass.update({
      where: { id: passId },
      data: { googleObjectId: ids.objectId },
    });
    return url;
  }

  /**
   * PATCH al LoyaltyObject vía REST API — propaga sellos/saldo/visitas/tier
   * al wallet del cliente en Android cuando hay un scan nuevo.
   *
   * Solo corre si el pass tiene googleObjectId seteado. **OJO: eso NO
   * significa que el cliente tenga la tarjeta instalada.** `googleObjectId`
   * se escribe al GENERAR el save URL (ver `generateSaveUrl`), no cuando el
   * cliente pulsa «Añadir a Google Wallet». Quien abrió la página y no
   * completó el guardado queda con `googleObjectId` en la base y sin objeto
   * en Google.
   *
   * Por eso un `object_not_found` de la API casi siempre quiere decir «nunca
   * la instaló», no «se rompió algo». Es lo que explica INCOFFE: 63
   * conversiones de cupón y cero objetos vivos en Google. La reparación
   * masiva del 2026-09-10 dio 448 arreglados y 88 así.
   */
  /**
   * GET del LoyaltyObject en Google Wallet — para diagnóstico admin.
   * Devuelve el objeto crudo o un error.
   */
  async getObjectRaw(objectId: string): Promise<any> {
    const sa = this.loadServiceAccount();
    if (!sa) return { error: 'not_configured' };
    try {
      const { google } = await import('googleapis');
      const auth = new google.auth.JWT({
        email: sa.client_email,
        key: sa.private_key,
        scopes: ['https://www.googleapis.com/auth/wallet_object.issuer'],
      });
      const wallet = google.walletobjects({ version: 'v1', auth });
      const r = await wallet.loyaltyobject.get({ resourceId: objectId });
      return r.data;
    } catch (e: any) {
      const code = e?.code || e?.response?.status;
      return { error: `google_api_${code}`, message: e?.message ?? String(e) };
    }
  }

  /**
   * Genera header+body de la notificación push de Android según el estado
   * actual del pase. Equivalente a `buildBalance` pero formateado para que
   * el usuario lo vea en la barra de notificaciones de Android.
   */
  private buildNotificationText(pass: any): { header: string; body: string } {
    const t = pass.card.type;
    const L = passLabels(localeDelPase(pass));
    const fill = (tmpl: string, v: string) => tmpl.replace('%@', v);
    const brand =
      pass.card.walletBrandName?.trim() ||
      pass.tenant?.brandName ||
      pass.card.name ||
      L.loyalty_card;
    if (t === 'CASHBACK') {
      const v = Math.round(Number(pass.cashbackBalance ?? 0));
      return { header: brand, body: fill(L.balance_change, `$${v.toLocaleString('es-CO')}`) };
    }
    if (t === 'VISITS') {
      return {
        header: brand,
        body: fill(L.visits_change, `${pass.visitsCount ?? 0}/${pass.card.visitsRequired ?? 10}`),
      };
    }
    if (t === 'POINTS') {
      return {
        header: brand,
        body: fill(L.points_change, `${Math.round(Number(pass.pointsBalance ?? 0))}`),
      };
    }
    if (t === 'MEMBERSHIP') {
      return {
        header: brand,
        body: fill(L.tier_change, nivelMostrado(pass.currentTier, pass.card?.tiers) || L.member_default),
      };
    }
    if (t === 'DISCOUNT') {
      return { header: brand, body: `${L.discount}: ${pass.card.discountPercent ?? 10}%` };
    }
    if (t === 'COUPON') {
      const redeemed = pass.status === 'COMPLETED';
      return {
        header: brand,
        body: `${L.coupon}: ${redeemed ? L.coupon_redeemed : L.coupon_available}`,
      };
    }
    if (pass.club) {
      const c = pass.club as { cupo: number; detenida: boolean };
      return {
        header: brand,
        body: c.detenida
          ? L.club_paused
          : fill(L.club_change, `${pass.stampsCount ?? 0}/${c.cupo}`),
      };
    }
    // ALIANZA: sin esta rama caía al genérico de abajo y le decía al empleado
    // «Sellos: 0/1» encima de un descuento del 15%. Se le dice lo que cambió:
    // qué beneficios tiene ahora, o por qué se quedó sin ellos.
    if (pass.alianza) {
      const a = pass.alianza as { estado: string; empresa: string; vivos: string[] };
      if (a.estado === 'ACTIVO' && a.vivos.length > 0) {
        return { header: brand, body: a.vivos.join(' · ') };
      }
      return {
        header: brand,
        body:
          a.estado === 'FINALIZADO'
            ? L.alliance_ended
            : a.estado === 'BLOQUEADA'
              ? L.alliance_blocked
              : `${L.alliance_paused} · ${L.alliance_ask(a.empresa)}`,
      };
    }
    return {
      header: brand,
      body: fill(L.stamps_change, `${pass.stampsCount ?? 0}/${pass.card.stampsRequired ?? 10}`),
    };
  }

  // ============================================================
  //        PASE EN ESPERA (Fase 2 de citas)
  // ============================================================

  /**
   * El pase en espera con la forma que esperan `buildIds`, `buildClass`,
   * `resolveLogoUri` y `sedesParaGoogle`. Su `id` es el de la Pass futura, así
   * que el objeto se llama `pass_<id>` desde el principio: al activarse, el
   * `pushUpdate` normal escribe sobre ESTE mismo objeto y el pase del teléfono
   * se convierte en la tarjeta sin reinstalar nada.
   */
  private comoPase(d: PaseEnEsperaCargado) {
    return {
      id: d.pase.id,
      cardId: d.card.id,
      tenantId: d.tenant.id,
      card: d.card,
      tenant: d.tenant,
      customer: d.customer,
      lastActivityAt: null,
    };
  }

  private objetoDelPaseEnEspera(
    d: PaseEnEsperaCargado,
    classId: string,
    objectId: string,
  ) {
    const t = d.textos;
    const cuando = [t.fecha, t.hora].filter(Boolean).join(' · ');
    const detalle = [cuando, t.profesional ? `Con ${t.profesional}` : null]
      .filter(Boolean)
      .join('\n');
    const appUrl = brandAppUrl(
      d.tenant.whiteLabel ?? null,
      process.env.APP_URL ?? 'https://app.soyclubify.com',
    );
    const gestion =
      d.estado === 'proxima' && d.cita?.manageToken
        ? `${appUrl}/cita/gestion/${d.cita.manageToken}`
        : null;
    const sedes = this.sedesParaGoogle(this.comoPase(d));
    return {
      id: objectId,
      classId,
      state: 'ACTIVE',
      accountName: d.customer.fullName,
      accountId: d.customer.id.replace(/[^a-zA-Z0-9._]/g, '_'),
      // Mismo PDF417 y mismo texto de abajo (la serie) que las tarjetas.
      barcode: {
        type: 'PDF_417',
        value: `${PROTOCOLO_CITA}${d.pase.codigo}`,
        alternateText: d.pase.serialNumber,
      },
      hexBackgroundColor: d.card.primaryColor || '#5B5EEE',
      textModulesData: [
        { id: 'cita', header: t.titulo, body: detalle || t.etiqueta },
        { id: 'al_llegar', header: 'Al llegar', body: t.aviso },
      ],
      // `{ uris: [] }` y no `undefined`: el objeto se PATCHea al reagendar, y
      // `undefined` dejaría puesto el enlace de una cita ya cancelada.
      linksModuleData: {
        uris: gestion
          ? [{ uri: gestion, description: 'Reagendar o cancelar', id: 'gestion' }]
          : [],
      },
      locations: sedes,
      merchantLocations: sedes,
    };
  }

  /**
   * Que la clase de la tarjeta EXISTA, sin reescribirla JAMÁS.
   *
   * No se usa `asegurarClase`: el pase en espera no tiene `lastActivityAt`,
   * así que su logo sale sin el `?v=` del cache-bust, la firma no coincide y
   * la clase se reescribiría. Y reescribir la clase AVISA A TODOS los que
   * tienen esa tarjeta (Aldehir, Hacienda Don Antonio, 2026-10-14): cada
   * cliente que guardara su cita le mandaría un «Mensaje nuevo» a toda la
   * clientela del negocio. Solo se crea cuando no existe, y entonces todavía
   * no hay nadie a quien avisar.
   */
  private async claseSinReescribir(
    wallet: any,
    classId: string,
    classBody: unknown,
  ): Promise<boolean> {
    try {
      await wallet.loyaltyclass.get({ resourceId: classId });
      return true;
    } catch (e: any) {
      const code = e?.code ?? e?.response?.status;
      if (code !== 404) {
        this.logger.warn(`Pase en espera: no se pudo comprobar la clase ${classId}: ${e?.message ?? e}`);
        return false;
      }
    }
    try {
      await wallet.loyaltyclass.insert({ requestBody: classBody as any });
      return true;
    } catch (e: any) {
      const code = e?.code ?? e?.response?.status;
      if (code === 409) return true;
      this.logger.warn(`Pase en espera: no se pudo crear la clase ${classId}: ${e?.message ?? e}`);
      return false;
    }
  }

  /** Enlace «Guardar en Google Wallet» del pase en espera. */
  async urlPaseEnEspera(paseId: string): Promise<string> {
    const d = await cargarPaseEnEspera(this.prisma, paseId);
    if (!d) throw new NotFoundException('Pase');
    const pseudo = this.comoPase(d);
    const sa = this.loadServiceAccount();
    const ids = this.buildIds(pseudo);
    if (!sa || !ids) {
      this.logger.warn('Google Wallet not configured; returning mock URL (pase en espera)');
      return `https://pay.google.com/gp/v/save/MOCK_ESP_${paseId}`;
    }
    const brand = await this.brand.resolveTenant(d.tenant.id);
    const clase = this.buildClass(pseudo, ids.classId, this.resolveLogoUri(pseudo, brand));
    const objeto = this.objetoDelPaseEnEspera(d, ids.classId, ids.objectId);

    let creado = false;
    try {
      const wallet = await this.clienteDelPush(sa);
      if (await this.claseSinReescribir(wallet, ids.classId, clase)) {
        try {
          await wallet.loyaltyobject.get({ resourceId: ids.objectId });
          await wallet.loyaltyobject.patch({
            resourceId: ids.objectId,
            requestBody: objeto as any,
          });
          creado = true;
        } catch (e: any) {
          const code = e?.code ?? e?.response?.status;
          if (code !== 404) throw e;
          await wallet.loyaltyobject.insert({ requestBody: objeto as any });
          creado = true;
        }
      }
    } catch (e: any) {
      this.logger.warn(
        `Pase en espera ${paseId}: no se pudo dejar el objeto en Google (${e?.message ?? e}); va dentro del enlace`,
      );
    }

    const claims = {
      iss: sa.client_email,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(Date.now() / 1000),
      // Sin `loyaltyClasses` en ningún caso: meter la clase en el enlace es
      // otra forma de reescribirla (ver `claseSinReescribir`).
      payload: {
        loyaltyObjects: [creado ? { id: ids.objectId, classId: ids.classId } : objeto],
      },
    };
    const token = sign(claims, sa.private_key, { algorithm: 'RS256' });

    await this.prisma.paseEnEspera.update({
      where: { id: paseId },
      data: {
        googleObjectId: ids.objectId,
        walletPlatform: d.pase.walletPlatform ?? 'GOOGLE',
      },
    });
    return `https://pay.google.com/gp/v/save/${token}`;
  }

  /** Reagendó, canceló o agendó otra: el objeto enseña la cita nueva. */
  async actualizarPaseEnEspera(paseId: string): Promise<void> {
    const d = await cargarPaseEnEspera(this.prisma, paseId);
    if (!d?.pase.googleObjectId || d.pase.activadoEn) return;
    const sa = this.loadServiceAccount();
    const ids = this.buildIds(this.comoPase(d));
    if (!sa || !ids) return;
    const wallet = await this.clienteDelPush(sa);
    await wallet.loyaltyobject.patch({
      resourceId: d.pase.googleObjectId,
      requestBody: this.objetoDelPaseEnEspera(d, ids.classId, ids.objectId) as any,
    });
  }

  /**
   * Justo antes de convertir el objeto en la tarjeta: borra los textos y el
   * enlace de la cita. El `buildObject` de la tarjeta no siempre trae
   * `textModulesData`/`linksModuleData`, y en un PATCH lo que no viene NO se
   * borra: sin esto, la tarjeta seguiría diciendo «Tu cita… Al llegar…».
   */
  async quitarRastrosDeCita(objectId: string): Promise<void> {
    const sa = this.loadServiceAccount();
    if (!sa) return;
    const wallet = await this.clienteDelPush(sa);
    await wallet.loyaltyobject.patch({
      resourceId: objectId,
      requestBody: { textModulesData: [], linksModuleData: { uris: [] } } as any,
    });
  }

  async pushUpdate(
    passId: string,
    opts: { silent?: boolean; message?: { header: string; body: string } } = {},
  ): Promise<{ ok: boolean; status: string; notified?: boolean; error?: string }> {
    const pass = await this.prisma.pass.findUnique({
      where: { id: passId },
      include: {
        card: true,
        tenant: {
          include: {
            locations: { where: { isActive: true }, orderBy: { createdAt: 'asc' } },
            whiteLabel: { select: { walletAdvanced: true } },
          },
        },
        customer: true,
      },
    });
    if (!pass) return { ok: false, status: 'pass_not_found' };
    if (!pass.googleObjectId)
      return { ok: false, status: 'not_saved_to_google_wallet' };
    await this.adjuntarAlianza(pass);
    await this.adjuntarClub(pass);
    await this.adjuntarProximaCita(pass);

    const sa = this.loadServiceAccount();
    const ids = this.buildIds(pass);
    if (!sa || !ids) {
      this.logger.warn('Google Wallet PATCH skipped — SA/issuer no configurado');
      return { ok: false, status: 'not_configured' };
    }

    try {
      const wallet = await this.clienteDelPush(sa);

      // PATCH de la CLASE: el logo (programLogo), el color de fondo y el
      // nombre del programa viven en el LoyaltyClass, no en el Object. Si no
      // patcheamos la clase, cambiar el logo/branding NO se reflejaba en el
      // pase instalado (fix 2026-06-15). El logoUri lleva cache-bust por
      // tenant.updatedAt para que Google re-descargue la imagen.
      // La clase se CREA si no existe, no solo se patchea.
      //
      // ESTE ERA EL FALLO DEL CUPÓN QUE NO SE CONVERTÍA. Las clases solo
      // nacían dentro del JWT de `generateSaveUrl`; no hay ningún
      // `loyaltyclass.insert` en el resto del código. Al canjear un cupón, el
      // pase pasa a la tarjeta de sellos y `buildIds` calcula
      // `card_<nuevo cardId>` — una clase que NADIE creó nunca.
      //
      // A partir de ahí caía todo: el patch de la clase daba 404 y se tragaba
      // con un warn, el patch del OBJETO daba el mismo 404 y ya no escribía
      // nada —ni la clase, ni los sellos, ni los textos— y el `catch` de más
      // abajo confundía ese 404 con «el objeto no existe» y anotaba en el log
      // «cliente no saveó», que es falso y desvió el diagnóstico dos veces.
      //
      // Medido el 2026-09-10: 85 pases convertidos seguían enseñando el cupón
      // en la billetera. 78 de Limorada.
      //
      // El `classId` de un objeto SÍ se puede cambiar — comprobado contra la
      // API real: crear la clase que falta y patchear devuelve 200 y el objeto
      // cambia de clase, sin que el cliente reinstale nada.
      const brand = await this.brand.resolveTenant(pass.tenantId);
      const logoUri = this.resolveLogoUri(pass, brand);
      const classBody = this.buildClass(pass, ids.classId, logoUri);
      const claseLista = await this.asegurarClase(
        wallet,
        ids.classId,
        classBody,
      );
      if (!claseLista) {
        // Sin clase, el patch del objeto va a fallar igual. Se corta aquí para
        // que el motivo quede escrito, en vez de salir por un 404 disfrazado.
        return { ok: false, status: 'class_unavailable' };
      }

      // PATCH del objeto completo para que cambios visuales (textModules,
      // imageModules con strip de sellos actual) se propaguen al pase
      // instalado, no sólo los puntos.
      const objectBody = this.buildObject(pass, ids.classId, ids.objectId);
      await wallet.loyaltyobject.patch({
        resourceId: pass.googleObjectId,
        requestBody: {
          ...objectBody,
          // Revocado, o cupón de un solo uso ya canjeado: INACTIVE lo saca de la
          // vista principal de Google Wallet a «pases vencidos». Un cupón usado
          // que seguía ACTIVE era el «café gratis» que el cliente volvía a
          // enseñar en caja (&N COFFEE, 2026-11-20).
          state: estadoDelObjetoDeGoogle(pass),
        } as any,
      });
      this.logger.log(`Google Wallet patched: ${pass.googleObjectId}`);

      // PATCH no dispara notificación push en Android. Para que el usuario
      // vea un toast en la barra de notificaciones (equivalente al APNs
      // silent push que re-renderiza Apple Wallet con un haptic) hay que
      // POST `loyaltyobject/{id}/addMessage` con `messageType: TEXT_AND_NOTIFY`.
      // En modo silent (refresh global masivo) lo OMITIMOS: la clase/objeto ya
      // quedaron actualizados (logo/strip/branding), pero no spameamos al
      // cliente con una notificación.
      // Anti-spam (PDF 854): el texto genérico "Sellos: 0/12" se disparaba en
      // enrollment/refresh (sin progreso) y saturaba al cliente. Ahora el
      // genérico SOLO notifica si hay progreso REAL que anunciar (>0). Con
      // mensaje custom (bienvenida/cumpleaños/promo) siempre notifica.
      const hasCustomMsg = !!opts.message?.body;
      const ct = pass.card.type;
      const genericWorthNotifying =
        // El CLUB avisa siempre, aunque el saldo sea 0. Es una suscripción
        // pagada: quedarse sin cupo, que le reinicien y que le pausen son las
        // tres cosas que el socio necesita saber, y con el corte genérico de
        // «solo si hay saldo» justo esas tres se le ocultaban.
        // `as any`: aquí el pase viene tipado por Prisma y `club` se le cuelga a
        // mano en `adjuntarClub`, como ya se hace con `alianza`.
        (pass as any).club
          ? true
          : // La ALIANZA, por lo mismo. Su `stampsCount` es CERO PARA SIEMPRE
            // —el escáner la desvía antes de sellar—, así que el corte de «solo
            // si hay progreso» la silenciaba siempre: en Android no llegaba
            // ninguna notificación al pausar el beneficio, al bloquear la
            // tarjeta ni al terminar el convenio. Es la misma excepción que ya
            // se le puso al club, que no se extendió aquí.
            (pass as any).alianza
            ? true
          : ct === 'STAMPS' || ct === 'HYBRID' || ct === 'DISCOUNT' || ct === 'GIFT' || ct === 'MULTI'
          ? (pass.stampsCount ?? 0) > 0
          : ct === 'VISITS'
          ? (pass.visitsCount ?? 0) > 0
          : ct === 'POINTS'
          ? Number(pass.pointsBalance ?? 0) > 0
          : ct === 'CASHBACK'
          ? Number(pass.cashbackBalance ?? 0) > 0
          : // La VIP por niveles NO tiene aviso genérico: el genérico dice
            // «Nuevo nivel: X» y caía en el `true` de abajo, así que el Android
            // lo recibía en CADA compra aunque el nivel no hubiera cambiado.
            // Cuando de verdad sube, `stamps.service` manda su propio texto
            // («¡Subiste de nivel!»), que entra por `hasCustomMsg`.
            ct === 'MEMBERSHIP'
          ? false
          : true;
      let notified = false;
      if (!opts.silent && (hasCustomMsg || genericWorthNotifying))
      try {
        // Si el caller pasó un mensaje custom (ej. saludo de cumpleaños con el
        // nombre del cliente), lo usamos; sino el texto genérico por tipo de
        // tarjeta (saldo/sellos/puntos).
        const { header, body } = opts.message?.body
          ? { header: opts.message.header || this.buildNotificationText(pass).header, body: opts.message.body }
          : this.buildNotificationText(pass);
        const msgId = `update-${Date.now()}`;
        await wallet.loyaltyobject.addmessage({
          resourceId: pass.googleObjectId,
          requestBody: {
            message: {
              id: msgId,
              header,
              body,
              messageType: 'TEXT_AND_NOTIFY',
            },
          } as any,
        });
        notified = true;
        this.logger.log(
          `Google Wallet notify sent: ${pass.googleObjectId} → "${body}"`,
        );
      } catch (e: any) {
        const code = e?.code || e?.response?.status;
        this.logger.warn(
          `Google Wallet addMessage failed (${code}): ${e?.message ?? e}`,
        );
      }

      return { ok: true, status: 'patched', notified };
    } catch (e: any) {
      const code = e?.code || e?.response?.status;
      if (code === 404) {
        // Un 404 aquí tiene DOS causas y decirlas al revés cuesta días: puede
        // faltar el objeto (el cliente nunca guardó el pase) o puede faltar la
        // CLASE a la que apunta. El mensaje decía siempre lo primero, así que
        // los 85 pases con la clase del cupón salían en el log como «cliente
        // no saveó» — y sus objetos existían y estaban vivos.
        const esDeClase = /class/i.test(String(e?.message ?? ''));
        if (esDeClase) {
          this.olvidarClase(ids.classId);
          this.logger.error(
            `Google Wallet: la CLASE ${ids.classId} no existe (el objeto ${pass.googleObjectId} sí). ` +
              `Nada se actualizó en la billetera del cliente.`,
          );
          return { ok: false, status: 'class_not_found' };
        }
        this.logger.warn(
          `Google Wallet object ${pass.googleObjectId} not found — cliente no saveó`,
        );
        return { ok: false, status: 'object_not_found' };
      }
      if (code === 403) {
        this.logger.error(
          `Google Wallet API deshabilitada en el proyecto. Habilitar en console.developers.google.com`,
        );
        return {
          ok: false,
          status: 'api_disabled',
          error: 'Habilita la Google Wallet API en Google Cloud',
        };
      }
      this.logger.error(
        `Google Wallet PATCH failed (${code}): ${e?.message ?? e}`,
      );
      return { ok: false, status: 'error', error: `${code}: ${e?.message ?? e}` };
    }
  }

  // ============================================================
  //               EVENT TICKET — PASE DE RESERVA
  // ============================================================

  /**
   * Genera el save URL de Google Wallet para una reserva. Usa
   * EventTicketClass/Object (en vez de LoyaltyClass que es para
   * fidelización) porque modela mejor un ticket con fecha+venue+seat.
   *
   * El cliente abre el URL desde Android Chrome → "Add to Google Wallet"
   * one-shot install. No requiere pre-crear la class (inline JWT crea
   * todo on-the-fly al primer save).
   *
   * NO persiste un objectId en BD — a diferencia del Pass de fidelización,
   * la reserva es one-off y no necesitamos hacer PATCH posterior. Si el
   * estado cambia (CANCELLED, SEATED), el cliente puede volver al pase
   * web y re-instalar.
   */
  async generateReservationSaveUrl(reservationId: string): Promise<string> {
    const r = await this.prisma.reservation.findUnique({
      where: { id: reservationId },
      include: {
        tenant: {
          select: {
            id: true,
            brandName: true,
            primaryColor: true,
            logoUrl: true,
            timezone: true,
          },
        },
        zone: { select: { name: true } },
        table: { select: { number: true } },
      },
    });
    if (!r) throw new NotFoundException('Reservation');

    const sa = this.loadServiceAccount();
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    if (!sa || !issuerId) {
      this.logger.warn(
        'Google Wallet not configured; returning mock URL for reservation',
      );
      return `https://pay.google.com/gp/v/save/MOCK_RES_${reservationId}`;
    }

    const safe = (s: string) => s.replace(/[^a-zA-Z0-9._]/g, '_');
    const classId = `${issuerId}.reservation_class_${safe(r.tenantId)}`;
    const objectId = `${issuerId}.reservation_${safe(r.id)}`;

    const tz = r.tenant.timezone || 'America/Bogota';
    const startIso = this.formatReservationDateTimeIso(r.date, r.time, tz, 0);
    const endIso = this.formatReservationDateTimeIso(r.date, r.time, tz, 120);
    // PDF 2026-06-30: zona y mesa por separado (antes una sola).
    const zoneLabel = r.zone?.name ?? 'Por asignar';
    const tableLabel = r.table?.number ? `Mesa ${r.table.number}` : '—';
    // Hereda el logo de la marca blanca si el negocio no tiene logo propio
    // (Sellea→Sellea, nunca Clubify). Sin marca con logo → sin logo (no Clubify).
    const resBrand = await this.brand.resolveTenant(r.tenantId);
    const logoUri =
      r.tenant.logoUrl || resBrand.logoUrl || resBrand.iconUrl || undefined;
    const bgColor = r.tenant.primaryColor || '#22C55E';

    const eventClass: Record<string, unknown> = {
      id: classId,
      issuerName: r.tenant.brandName,
      eventName: {
        defaultValue: { language: 'es', value: `Reserva · ${r.tenant.brandName}` },
      },
      venue: {
        name: { defaultValue: { language: 'es', value: r.tenant.brandName } },
        address: { defaultValue: { language: 'es', value: r.tenant.brandName } },
      },
      dateTime: { start: startIso, end: endIso },
      hexBackgroundColor: bgColor,
      reviewStatus: 'UNDER_REVIEW',
      ...(logoUri
        ? {
            logo: {
              sourceUri: { uri: logoUri },
              contentDescription: {
                defaultValue: { language: 'es', value: r.tenant.brandName },
              },
            },
          }
        : {}),
    };

    const eventObject: Record<string, unknown> = {
      id: objectId,
      classId,
      state: 'ACTIVE',
      ticketHolderName: r.customerName,
      seatInfo: {
        section: { defaultValue: { language: 'es', value: zoneLabel } },
        seat: { defaultValue: { language: 'es', value: tableLabel } },
      },
      barcode: {
        // PDF 2026-06-30: PDF417 como las tarjetas de fidelización (no QR).
        type: 'PDF_417',
        value: `clubify-reservation:${r.id}`,
        alternateText: r.id.slice(0, 8).toUpperCase(),
      },
      textModulesData: [
        { id: 'zone', header: 'Zona', body: zoneLabel },
        { id: 'table', header: 'Mesa', body: tableLabel },
        { id: 'party', header: 'Personas', body: String(r.party) },
        { id: 'time', header: 'Hora', body: r.time },
      ],
      hexBackgroundColor: bgColor,
    };

    const claims = {
      iss: sa.client_email,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(Date.now() / 1000),
      payload: {
        eventTicketClasses: [eventClass],
        eventTicketObjects: [eventObject],
      },
    };
    const token = sign(claims, sa.private_key, { algorithm: 'RS256' });
    return `https://pay.google.com/gp/v/save/${token}`;
  }

  /**
   * Enlace «Agregar a Google Wallet» de un pase de PRUEBA del laboratorio.
   *
   * Clase y objeto van DENTRO del JWT y Google los crea al guardar: aquí no
   * importa el fallo de Cocoa (objeto que no existe si el guardado no termina),
   * porque este pase nunca recibe actualizaciones. Clase propia por prueba
   * para que cada diseño salga con SUS colores: Google no repinta una clase
   * que ya existe a partir de un JWT.
   *
   * `heroUrl` tiene que ser pública: Google descarga la imagen de su lado.
   */
  urlDeLaboratorio(o: {
    id: string;
    negocio: string;
    titular: string;
    premio: string;
    fondo: string;
    cabecera: { etiqueta: string; valor: string };
    heroUrl: string;
  }): string | null {
    const sa = this.loadServiceAccount();
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    if (!sa || !issuerId) return null;
    const safe = (s: string) => s.replace(/[^a-zA-Z0-9._]/g, '_');
    const classId = `${issuerId}.laboratorio_${safe(o.id)}`;
    const objectId = `${issuerId}.laboratorio_obj_${safe(o.id)}`;
    const publicBase =
      process.env.PUBLIC_LOGO_BASE_URL ||
      (process.env.APP_URL && !process.env.APP_URL.includes('localhost')
        ? process.env.APP_URL
        : 'https://soyclubify.com');
    const texto = (value: string) => ({ defaultValue: { language: 'es', value } });

    const loyaltyClass = {
      id: classId,
      issuerName: o.negocio,
      programName: 'Tarjeta de prueba',
      programLogo: { sourceUri: { uri: `${publicBase}/icons/icon-512.png` }, contentDescription: texto(o.negocio) },
      hexBackgroundColor: o.fondo,
      reviewStatus: 'UNDER_REVIEW',
    };
    const loyaltyObject = {
      id: objectId,
      classId,
      state: 'ACTIVE',
      accountName: o.titular,
      accountId: o.id.slice(0, 8).toUpperCase(),
      loyaltyPoints: { label: o.cabecera.etiqueta, balance: { string: o.cabecera.valor } },
      heroImage: { sourceUri: { uri: o.heroUrl }, contentDescription: texto('Progreso de la tarjeta') },
      hexBackgroundColor: o.fondo,
      textModulesData: [
        { id: 'reward', header: 'Próximo premio', body: o.premio },
        { id: 'lab', header: 'Tarjeta de prueba', body: 'Creada desde el laboratorio de tarjetas.' },
      ],
      barcode: { type: 'QR_CODE', value: `clubify-laboratorio:${o.id}` },
    };
    const claims = {
      iss: sa.client_email,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(Date.now() / 1000),
      payload: { loyaltyClasses: [loyaltyClass], loyaltyObjects: [loyaltyObject] },
    };
    return `https://pay.google.com/gp/v/save/${sign(claims, sa.private_key, { algorithm: 'RS256' })}`;
  }

  /**
   * Lleva un cambio de progreso al pase de PRUEBA del laboratorio ya guardado
   * en Google Wallet: patch del objeto (cabecera y franja) y, si hay aviso, un
   * mensaje TEXT_AND_NOTIFY, que es lo que hace sonar el Android del cliente.
   *
   * El objeto nace al guardar el pase (JWT con el objeto dentro), así que un
   * 404 significa que en ese Android todavía no lo han guardado.
   */
  async actualizarLaboratorio(o: {
    id: string;
    cabecera: { etiqueta: string; valor: string };
    heroUrl: string;
    aviso: string | null;
  }): Promise<'actualizado' | 'no_guardado' | 'no_configurado' | 'error'> {
    const sa = this.loadServiceAccount();
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID;
    if (!sa || !issuerId) return 'no_configurado';
    const objectId = `${issuerId}.laboratorio_obj_${o.id.replace(/[^a-zA-Z0-9._]/g, '_')}`;
    const texto = (value: string) => ({ defaultValue: { language: 'es', value } });
    try {
      const wallet = await this.clienteDelPush(sa);
      await wallet.loyaltyobject.patch({
        resourceId: objectId,
        requestBody: {
          loyaltyPoints: { label: o.cabecera.etiqueta, balance: { string: o.cabecera.valor } },
          heroImage: { sourceUri: { uri: o.heroUrl }, contentDescription: texto('Progreso de la tarjeta') },
        } as any,
      });
      if (o.aviso) {
        await wallet.loyaltyobject
          .addmessage({
            resourceId: objectId,
            requestBody: {
              message: { id: `lab-${Date.now()}`, header: 'Tarjeta de prueba', body: o.aviso, messageType: 'TEXT_AND_NOTIFY' },
            } as any,
          })
          .catch((e: any) => this.logger.warn(`Laboratorio addMessage: ${e?.message ?? e}`));
      }
      return 'actualizado';
    } catch (e: any) {
      const code = e?.code || e?.response?.status;
      if (code === 404) return 'no_guardado';
      this.logger.warn(`Laboratorio Google PATCH (${code}): ${e?.message ?? e}`);
      return 'error';
    }
  }

  /**
   * Formatea el momento de la reserva como ISO 8601 con offset numérico
   * (`YYYY-MM-DDTHH:MM:SS±HH:MM`). Google Wallet usa este formato para
   * `dateTime.start/end`. Maneja DST: el offset se computa para ese
   * instante específico vía Intl.DateTimeFormat con timeZoneName.
   */
  private formatReservationDateTimeIso(
    date: Date,
    time: string,
    timezone: string,
    addMinutes = 0,
  ): string {
    const [h, m] = time.split(':').map(Number);
    const y = date.getUTCFullYear();
    const mo = date.getUTCMonth();
    const d = date.getUTCDate();
    // Treat the local wall time as if it were UTC to get an instant we can
    // ask Intl to render in the target TZ. Round-trip → derive offset.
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
    const offsetMs = projected - asUtc;
    const realUtc = new Date(asUtc - offsetMs + addMinutes * 60_000);

    // Componentes "wall time" en el timezone target para el instante real.
    const wallParts = fmt.formatToParts(realUtc);
    const wallGet = (t: string) =>
      String(wallParts.find((p) => p.type === t)?.value ?? '00');
    let wallH = Number(wallGet('hour'));
    if (wallH === 24) wallH = 0;
    const dateStr = `${wallGet('year')}-${wallGet('month')}-${wallGet('day')}`;
    const timeStr = `${String(wallH).padStart(2, '0')}:${wallGet(
      'minute',
    )}:${wallGet('second')}`;

    // Offset numérico ±HH:MM derivado de timeZoneName: 'shortOffset'.
    const offFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
    });
    const offParts = offFmt.formatToParts(realUtc);
    const offRaw =
      offParts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+0';
    const match = offRaw.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
    let offset = 'Z';
    if (match) {
      const sign = match[1];
      const hh = String(match[2]).padStart(2, '0');
      const mm = match[3] ? String(match[3]).padStart(2, '0') : '00';
      offset = `${sign}${hh}:${mm}`;
    }
    return `${dateStr}T${timeStr}${offset}`;
  }
}
