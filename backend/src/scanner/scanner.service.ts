import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { StampAction } from '@prisma/client';
import { verify, decode } from 'jsonwebtoken';
import { PrismaService } from '../common/prisma/prisma.service';
import { AppConfigService } from '../common/config/app-config.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { CuponeraService } from '../cuponera/cuponera.service';
import { ReservationsService } from '../reservations/reservations.service';
import { resolveWalletAdvanced } from '../common/white-label/wallet-advanced.util';
import { ConveniosCanjeService } from '../convenios/convenios-canje.service';
import { ClubService } from '../club/club.service';
import { ServiceReservationsService } from '../service-reservations/service-reservations.service';
import { StampsService } from '../stamps/stamps.service';
import { PROTOCOLO_CITA } from '../wallet/pase-en-espera';

const QR_RESERVATION_PROTOCOL = 'clubify-reservation:';

/**
 * Qué familia de tarjeta resolvió el escaneo. Viaja como `kind` en la
 * respuesta de /scanner/verify para que el frontend despache la pantalla de
 * caja sin adivinar por la forma del payload: adivinar terminaba en pantalla
 * en blanco cuando llegaba un convenio o un club, que no traen `pass`.
 */
/**
 * Qué clase de cosa acaba de leer el escáner.
 *
 * `reserva` se añade el 2026-09-13: el QR de una reserva YA se atendía —se
 * confirma la asistencia— pero se devolvía SIN `kind`, así que el frontend no
 * tenía forma de saber qué estaba mirando y caía en su red de seguridad
 * («esta versión del escáner no sabe mostrar este tipo de tarjeta»). Reportado
 * por Ricuras Paisas: la reserva se confirmaba y el cajero veía un error.
 */
export type ScanKind =
  | 'sellos'
  | 'cupon'
  | 'club'
  | 'convenio'
  | 'cuponera'
  | 'reserva'
  | 'info';

@Injectable()
export class ScannerService {
  constructor(
    private cuponera: CuponeraService,
    private prisma: PrismaService,
    private appConfig: AppConfigService,
    private reservations: ReservationsService,
    private convenios: ConveniosCanjeService,
    private club: ClubService,
    // Fase 2 de citas. @Optional para que las pruebas que montan el escáner
    // con sus seis dependencias de siempre sigan compilando; Nest las inyecta.
    @Optional() private citas?: ServiceReservationsService,
    @Optional() private stamps?: StampsService,
  ) {}

  async verifyQr(user: AuthUser, qrToken: string) {
    const value = qrToken?.trim();
    // 400 (no 401): el token vacío es bug del cliente, no sesión expirada.
    // Devolver 401 hacía que el frontend api.ts redirigiera a /login?expired
    // como si el usuario hubiera perdido la sesión.
    if (!value) throw new BadRequestException('Código vacío');

    // PASE DE CITA (Fase 2): `clubify-cita:<código>`. El pase en espera que el
    // cliente guardó al agendar se convierte en su tarjeta de sellos, se suma
    // el sello de la visita y el cajero cae en la pantalla de sellos de
    // siempre, con la tarjeta recién creada. Mismo patrón que la reserva de
    // mesa: se reconoce por el prefijo y se delega.
    if (value.startsWith(PROTOCOLO_CITA)) {
      return this.escanearPaseDeCita(user, value.slice(PROTOCOLO_CITA.length).trim());
    }

    // Pase de reserva: clubify-reservation:<id>. El scanner del staff lo
    // detecta acá → delega a ReservationsService.handleScannedReservation
    // que marca SEATED + dispara grantReservationStamp + devuelve el Pass
    // de sellos resultante (o respuesta especial si no hay STAMPS card).
    if (value.startsWith(QR_RESERVATION_PROTOCOL)) {
      const reservationId = value.slice(QR_RESERVATION_PROTOCOL.length).trim();
      if (!reservationId) throw new BadRequestException('Reserva inválida');
      return this.reservations.handleScannedReservation(user, reservationId);
    }

    // Orden de resolución del barcode:
    //  1. qrToken corto (formato actual 2026-06-17: `QR-...`, inforjable).
    //  2. JWT firmado (legacy fix #1 2026-06-16) — pases instalados antes
    //     del refresh global todavía muestran el JWT largo en el barcode.
    //  3. serial plano (legacy pre-fix) — fallback final.
    let pass = await this.findByQrToken(value);
    if (!pass) pass = await this.findByJwt(value);
    if (!pass) pass = await this.findBySerial(value);
    if (!pass)
      throw new NotFoundException(
        'Pase no encontrado. El código del cliente puede estar desactualizado: ' +
          'escribí el código del pase (CLB-…) en el campo de abajo, o pedile al ' +
          'cliente que reinstale el pase en su billetera.',
      );

    // TARJETA DE CUPONERA escaneada por un ALIADO TIPO A (spec §16): un negocio
    // que ya es cliente de la marca blanca y no debería necesitar un segundo
    // escáner. Mismo patrón que el QR de reservas de más arriba: se detecta que
    // el código es de otra naturaleza y se delega al módulo que sabe atenderlo.
    //
    // Va ANTES de la guarda de abajo y solo cuando los tenants NO coinciden, así
    // que el flujo de siempre (escanear la tarjeta propia del negocio) ni pasa
    // por acá. `scanMemberAsTenantAlly` devuelve null si no aplica —el pase no
    // es de una cuponera, la campaña no está activa, o este negocio no es aliado
    // APROBADO de ella— y entonces cae en el ForbiddenException de siempre.
    // Fail-closed: la excepción hay que ganársela, no es el default.
    if (user.role !== 'SUPER_ADMIN' && user.tenantId !== pass.tenantId) {
      const cuponera = await this.cuponera.scanMemberAsTenantAlly(user, {
        id: pass.id,
        tenantId: pass.tenantId,
        customerId: pass.customerId,
      });
      if (cuponera) return { kind: 'cuponera' as const, ...cuponera };
    }

    if (user.role !== 'SUPER_ADMIN' && user.tenantId !== pass.tenantId) {
      // Mensaje en español y accionable: en negocios con varias sedes/cuentas
      // este error se leía como "el escáner está roto". Sin nombrar el otro
      // negocio (aislamiento entre tenants).
      throw new ForbiddenException(
        'Esta tarjeta pertenece a otro negocio. Verificá que iniciaste sesión ' +
          'con la cuenta de la sede correcta.',
      );
    }

    // RAMA NUEVA — tarjeta de CONVENIO (empleados de una empresa aliada).
    //
    // Se añade, no se reescriben las condiciones de arriba: un pase de
    // convenio se resuelve exactamente igual (mismo qrToken, mismos fallbacks
    // por JWT y serial), y solo cambia QUÉ se le devuelve al cajero. Todo lo
    // de sellos sigue por su camino sin enterarse.
    //
    // El desvío se decide leyendo `card.convenioId`, que ya viene incluido en
    // el pase: ni una consulta extra para los millones de escaneos normales.
    if ((pass.card as any).convenioId) {
      // `kind` va por fuera y el payload queda intacto: lo que ya lea
      // `tipo`/`cupones` de esta respuesta no se entera del cambio.
      const convenio = await this.convenios.resolverParaCaja(
        user,
        pass.id,
        (user as any).locationId ?? null,
      );
      return { kind: 'convenio' as const, ...convenio };
    }

    // RAMA CLUB — el cliente paga una suscripción al negocio y gasta de un
    // cupo mensual. Se decide igual que la de convenio, leyendo un campo que
    // ya viene en el pase: ni una consulta extra para los escaneos normales.
    //
    // Va DESPUÉS de convenio y ANTES de los sellos: una tarjeta de club no
    // acumula nada, descuenta.
    if ((pass.card as any).clubPlanId) {
      const club = await this.club.resolverParaCaja(user, pass.id);
      return { kind: 'club' as const, ...club };
    }

    // RAMA INFORMATIVA — una credencial que no acumula nada. Va ANTES de leer
    // los sellos porque no tiene ninguno que leer, y sobre todo porque la línea
    // de abajo manda a la pantalla de sellos TODO lo que no sea un cupón: sin
    // este desvío, el cajero vería el botón de sellar sobre una tarjeta que no
    // se sella. Es el mismo agujero que tuvieron el club y las alianzas.
    //
    // Se decide por `card.type`, no por un campo colgado: ver el comentario del
    // enum en schema.prisma.
    if (pass.card.type === 'INFO') {
      return { kind: 'info' as const, pass };
    }

    // CITA DE HOY (Fase 2): el cliente que ya tenía tarjeta llega con ella; si
    // tenía cita hoy, queda como completada y el cajero la ve. Solo en negocios
    // con citas: el resto de escaneos no paga ni una consulta.
    const citaDeHoy =
      this.citas && (pass as any).tenant?.serviceReservationsEnabled && pass.customerId
        ? await this.citas.marcarLlegada(pass.tenantId, pass.customerId).catch(() => null)
        : null;

    const recent = await this.prisma.stamp.findMany({
      where: { passId: pass.id },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });

    // Wallet V3 — flags de la marca para el escáner (mostrar/ocultar -1, etc).
    const walletAdvanced = resolveWalletAdvanced(
      (pass as any).tenant?.whiteLabel?.walletAdvanced,
    );

    // El camino clásico comparte pantalla en el frontend: `kind` solo separa
    // el cupón single-use oficial ('cupon') del resto ('sellos'); el detalle
    // fino (visitas, cashback, cupones legacy DISCOUNT/GIFT…) se sigue
    // decidiendo por card.type dentro de esa pantalla, como siempre.
    const kind: ScanKind = pass.card.type === 'COUPON' ? 'cupon' : 'sellos';
    return { kind, pass, recent, walletAdvanced, ...(citaDeHoy ? { citaDeHoy } : {}) };
  }

  /**
   * El pase de la cita se convierte en la tarjeta de sellos.
   *
   * 1. `activarPaseEnEspera` crea la tarjeta (idempotente) y marca la cita.
   * 2. Si la tarjeta es NUEVA, se suma el sello de la visita con
   *    `stamps.record`, el mismo camino que cualquier sello: tope diario,
   *    monto mínimo, premios. Si una regla lo frena (p. ej. la tarjeta exige el
   *    monto de la compra), la tarjeta queda creada y se le dice al cajero que
   *    lo sume a mano. Un segundo escaneo NO vuelve a sumar.
   * 3. Se sigue por el camino normal con el `qrToken` de la tarjeta nueva: el
   *    cajero ve la misma pantalla de sellos de siempre.
   */
  private async escanearPaseDeCita(user: AuthUser, codigo: string) {
    if (!codigo) throw new BadRequestException('Pase de cita inválido');
    if (!this.citas) throw new BadRequestException('Las citas no están disponibles en este escáner.');
    const r = await this.citas.activarPaseEnEspera(user, codigo);

    let selloDeLaVisita = false;
    let avisoSello: string | null = null;
    if (r.nueva && this.stamps) {
      try {
        await this.stamps.record(user, {
          passId: r.passId,
          action: StampAction.STAMP,
          locationId: (user as any).locationId ?? undefined,
        });
        selloDeLaVisita = true;
      } catch (e: any) {
        avisoSello =
          `La tarjeta quedó creada, pero el sello de esta visita no se sumó solo ` +
          `(${e?.message ?? 'error'}). Súmalo con el botón de sellar.`;
      }
    }

    const pass = await this.prisma.pass.findUnique({
      where: { id: r.passId },
      select: { qrToken: true },
    });
    if (!pass) throw new NotFoundException('Tarjeta no encontrada');
    const normal: any = await this.verifyQr(user, pass.qrToken);
    return {
      ...normal,
      citaDeHoy: r.cita ?? normal.citaDeHoy ?? null,
      paseDeCita: { tarjetaNueva: r.nueva, selloDeLaVisita, avisoSello },
    };
  }

  private passInclude = {
    card: true,
    customer: true,
    tenant: {
      select: {
        brandName: true,
        primaryColor: true,
        logoUrl: true,
        // Fase 2 de citas: solo con citas activas se busca la cita de hoy.
        serviceReservationsEnabled: true,
        // Wallet V3 — permisos de la marca para gatear el escáner (botón -1,
        // ver historial/auditoría). Aislado por el whiteLabel del tenant.
        whiteLabel: { select: { walletAdvanced: true } },
      },
    },
  } as const;

  private async findByQrToken(value: string) {
    // Token opaco actual: `QR-<nanoid>`. Búsqueda directa por índice @unique.
    // No es un JWT (sin puntos) → evita el verify innecesario.
    if (value.includes('.')) return null;
    const direct = await this.prisma.pass.findUnique({
      where: { qrToken: value },
      include: this.passInclude,
    });
    // Un cupón CERRADO cuyo QR heredó la tarjeta de sellos en la que se fundió
    // (`stamps.service`, canje con tarjeta de sellos ya instalada): el cliente
    // sigue enseñando el cupón y el cajero tiene que caer en la tarjeta que
    // suma, no en un «ya fue redimido». Antes el cupón se borraba y el QR
    // llegaba solo por el respaldo de abajo; ahora se conserva cerrado.
    if (direct && direct.card.type === 'COUPON' && direct.status === 'COMPLETED') {
      const heredero = await this.prisma.pass.findFirst({
        where: { legacyQrTokens: { has: value }, id: { not: direct.id } },
        include: this.passInclude,
      });
      if (heredero) return heredero;
    }
    if (direct) return direct;
    // Fallback: token ANTERIOR (pass fusionado/regenerado). Garantiza que un
    // código ya instalado en la billetera del cliente NUNCA deje de escanear
    // aunque su pass se haya fusionado en otro (customers.merge) o rotado.
    return this.prisma.pass.findFirst({
      where: { legacyQrTokens: { has: value } },
      include: this.passInclude,
    });
  }

  private async findByJwt(value: string) {
    if (!value.includes('.') || value.split('.').length !== 3) return null;
    let payload: any = null;
    try {
      payload = verify(value, this.appConfig.QR_HMAC_SECRET) as any;
    } catch {
      // FIX 2026-06-19 (scan VALMONT): si la firma NO valida (rotación de
      // secreto o pases viejos del período JWT 2026-06-16), decodificamos el
      // JWT SIN verificar para extraer el `pid` y resolver el pase igual. Es
      // seguro acá: el endpoint /scanner es staff-only (Roles) y verifyQr
      // valida abajo que el pase pertenezca al tenant del usuario, así que un
      // pid forjado solo podría apuntar a pases del propio negocio.
      try {
        payload = decode(value) as any;
      } catch {
        payload = null;
      }
    }
    if (!payload?.pid) return null;
    return this.prisma.pass.findUnique({
      where: { id: payload.pid },
      include: this.passInclude,
    });
  }

  private async findBySerial(value: string) {
    return this.prisma.pass.findFirst({ where: { serialNumber: value }, include: this.passInclude });
  }
}
