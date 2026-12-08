import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../common/prisma/prisma.service';
import {
  accesoFacturacion,
  AccesoFacturacion,
  CLAVE_LANZAMIENTO_FACTURACION,
} from './acceso-facturacion';

/** Lo que dura un pase al POS. La página lo renueva cada vez que se abre. */
const DURACION_PASE_MS = 8 * 60 * 60 * 1000;

@Injectable()
export class FacturacionService {
  private readonly log = new Logger(FacturacionService.name);

  constructor(private prisma: PrismaService) {}

  async acceso(tenantId: string): Promise<AccesoFacturacion & { country: string | null }> {
    const [tenant, confirmado, lanzamiento] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { country: true } }),
      this.paisConfirmado(tenantId),
      this.lanzamientoOficial(),
    ]);
    return {
      ...accesoFacturacion({
        tenantId,
        country: tenant?.country,
        paisConfirmado: confirmado,
        lanzamientoOficial: lanzamiento,
      }),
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

  private async paisConfirmado(tenantId: string): Promise<boolean> {
    try {
      return Boolean(await this.prisma.paisConfirmado.findUnique({ where: { tenantId } }));
    } catch (e) {
      // Tabla sin migrar: nadie tiene el país confirmado. Falla cerrado y no
      // tumba el panel (el selector solo pregunta esto).
      this.log.warn(`PaisConfirmado no disponible: ${(e as Error).message}`);
      return false;
    }
  }

  private async lanzamientoOficial(): Promise<boolean> {
    const s = await this.prisma.setting.findUnique({ where: { key: CLAVE_LANZAMIENTO_FACTURACION } });
    return s?.value === 'true';
  }
}
