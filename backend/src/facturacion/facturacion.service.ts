import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../common/prisma/prisma.service';
import { accesoFacturacion, AccesoFacturacion } from './acceso-facturacion';
import { esRolFacturacion, RolFacturacion, rolEfectivo } from './roles-facturacion';

export type MiembroFacturacion = { userId: string; rol: RolFacturacion | null; fijo: boolean };

/** Lo que dura un pase al POS. La página lo renueva cada vez que se abre. */
const DURACION_PASE_MS = 8 * 60 * 60 * 1000;

@Injectable()
export class FacturacionService {
  private readonly log = new Logger(FacturacionService.name);

  constructor(private prisma: PrismaService) {}

  async acceso(tenantId: string): Promise<AccesoFacturacion & { country: string | null }> {
    const [tenant, activada] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { country: true } }),
      this.activada(tenantId),
    ]);
    return {
      ...accesoFacturacion({ country: tenant?.country, activada }),
      country: tenant?.country ?? null,
    };
  }

  /**
   * El negocio dice en qué país está. Lo usan /activar (al crear la cuenta) y
   * el panel (negocios viejos, antes de abrir Facturación).
   */
  async confirmarPais(tenantId: string, country: string, origen: 'activar' | 'panel') {
    const iso = String(country ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(iso)) throw new BadRequestException('País inválido.');
    await this.prisma.tenant.update({ where: { id: tenantId }, data: { country: iso } });
    await this.prisma.paisConfirmado.upsert({
      where: { tenantId },
      create: { tenantId, country: iso, origen },
      update: { country: iso, origen, confirmadoEl: new Date() },
    });
    return this.acceso(tenantId);
  }

  /**
   * Pase firmado para abrir el POS. El POS se sirve por una ruta del frontend
   * que lo comprueba con `verificarPase`: sin esto, quien tuviera el enlace al
   * prototipo se saltaba la regla del piloto.
   */
  async emitirPase(tenantId: string): Promise<{ pase: string; venceEl: string }> {
    const a = await this.acceso(tenantId);
    if (!a.permitido) throw new ForbiddenException('Clubify Facturación no está disponible para este negocio.');
    const vence = Date.now() + DURACION_PASE_MS;
    const cuerpo = Buffer.from(`${tenantId}.${vence}`).toString('base64url');
    return { pase: `${cuerpo}.${this.firmar(cuerpo)}`, venceEl: new Date(vence).toISOString() };
  }

  /** ¿El pase es nuestro, sigue vigente y el negocio SIGUE teniendo acceso? */
  async verificarPase(pase: string): Promise<boolean> {
    const [cuerpo, firma] = String(pase ?? '').split('.');
    if (!cuerpo || !firma) return false;
    const esperada = Buffer.from(this.firmar(cuerpo));
    const recibida = Buffer.from(firma);
    if (esperada.length !== recibida.length || !timingSafeEqual(esperada, recibida)) return false;
    const [tenantId, venceTxt] = Buffer.from(cuerpo, 'base64url').toString().split('.');
    if (!tenantId || !(Number(venceTxt) > Date.now())) return false;
    // Se vuelve a mirar la regla: si se le quita el acceso, el pase deja de
    // servir aunque no haya vencido.
    return (await this.acceso(tenantId)).permitido;
  }

  private firmar(cuerpo: string): string {
    const secreto = process.env.QR_HMAC_SECRET;
    // Sin secreto no se emite nada: firmar con una clave conocida dejaría
    // fabricar pases a cualquiera.
    if (!secreto) throw new ForbiddenException('Facturación no está configurada.');
    return createHmac('sha256', `facturacion:${secreto}`).update(cuerpo).digest('base64url');
  }

  /**
   * Rol de Facturación de cada miembro del equipo (Equipo → apartado
   * Facturación). `fijo` = el dueño, que siempre es gerente.
   */
  async equipo(tenantId: string): Promise<{ disponible: boolean; miembros: MiembroFacturacion[] }> {
    const { permitido } = await this.acceso(tenantId);
    if (!permitido) return { disponible: false, miembros: [] };
    const [usuarios, filas] = await Promise.all([
      this.prisma.user.findMany({ where: { tenantId }, select: { id: true, role: true } }),
      this.prisma.posUsuario.findMany({ where: { tenantId } }).catch((e: Error) => {
        // Tabla sin migrar: todos sin acceso, nada más se rompe.
        this.log.warn(`PosUsuario no disponible: ${e.message}`);
        return [] as Array<{ userId: string; rol: string }>;
      }),
    ]);
    const porUsuario = new Map(filas.map((f) => [f.userId, f.rol]));
    return {
      disponible: true,
      miembros: usuarios.map((u) => ({
        userId: u.id,
        rol: rolEfectivo(String(u.role), porUsuario.get(u.id)),
        fijo: String(u.role) === 'TENANT_OWNER',
      })),
    };
  }

  /** El dueño asigna (o quita, con `null`) el rol de Facturación de un miembro. */
  async asignarRol(tenantId: string, userId: string, rol: unknown): Promise<MiembroFacturacion> {
    if (rol !== null && !esRolFacturacion(rol)) {
      throw new BadRequestException('Rol inválido: mesero, administrador, gerente o sin acceso.');
    }
    if (!(await this.acceso(tenantId)).permitido) {
      throw new ForbiddenException('Clubify Facturación no está activa para este negocio.');
    }
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { tenantId: true, role: true } });
    // Otro negocio = como si no existiera: no se confirma que el id exista.
    if (!u || u.tenantId !== tenantId) throw new BadRequestException('Ese miembro no es de tu equipo.');
    if (String(u.role) === 'TENANT_OWNER') {
      throw new BadRequestException('El dueño siempre es gerente en Clubify Facturación.');
    }
    if (rol === null) {
      await this.prisma.posUsuario.deleteMany({ where: { tenantId, userId } });
    } else {
      await this.prisma.posUsuario.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        create: { tenantId, userId, rol },
        update: { rol },
      });
    }
    return { userId, rol: rol as RolFacturacion | null, fijo: false };
  }

  /** El interruptor de Master Admin (`PosNegocio.activo`). */
  private async activada(tenantId: string): Promise<boolean> {
    try {
      const fila = await this.prisma.posNegocio.findUnique({ where: { tenantId }, select: { activo: true } });
      return fila?.activo === true;
    } catch (e) {
      // Tabla sin migrar: nadie la tiene activada. Falla cerrado y no tumba el
      // panel (el interruptor de producto solo pregunta esto).
      this.log.warn(`PosNegocio no disponible: ${(e as Error).message}`);
      return false;
    }
  }
}
