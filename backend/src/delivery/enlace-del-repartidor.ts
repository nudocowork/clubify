/**
 * El ENLACE PERSONAL del domiciliario (Fase 1 de la «app del domiciliario»).
 *
 * El domiciliario no tiene cuenta: tiene un enlace secreto atado a SU moto
 * (`DeliveryVehicle`). Quien tiene el enlace ve los domicilios de esa moto y
 * puede avanzarlos. Por eso aquí se cuida lo que en un login cuidaría la
 * contraseña:
 *
 *  - El token son 32 bytes aleatorios (256 bits): no se adivina ni se recorre.
 *  - En la base se guarda su SHA-256, no el token: una copia de la base no da
 *    acceso a ninguna moto. La búsqueda se hace por el hash, con índice único.
 *  - Aparte se guarda el token CIFRADO (secret-box) solo para poder volver a
 *    mandarlo en el aviso de «tienes un domicilio» y para que la empresa lo
 *    copie otra vez. Sin `SECRETS_ENC_KEY` el enlace sirve igual; lo único que
 *    se pierde es el reenvío.
 *
 * Módulo puro (sin Nest ni Prisma) para poder probarlo sin base.
 */
import { createHash, randomBytes } from 'crypto';
import { telefonoConIndicativo, INDICATIVO_POR_PAIS } from '../common/telefono-con-indicativo';

/** Respuesta única para enlace inexistente, revocado o de una moto apagada.
 *  Un mensaje distinto por caso le diría a quien prueba enlaces cuáles
 *  existieron. */
export const ENLACE_NO_SIRVE = 'Este enlace ya no funciona. Pídele uno nuevo a tu empresa.';

/** 32 bytes en base64url = 43 caracteres, sin relleno. */
const FORMA_DEL_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function generarTokenDeAcceso(): string {
  return randomBytes(32).toString('base64url');
}

export function hashDelToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Descarta basura ANTES de tocar la base: un token con otra forma no puede
 *  ser uno emitido por nosotros. */
export function tokenConFormaValida(token: unknown): token is string {
  return typeof token === 'string' && FORMA_DEL_TOKEN.test(token);
}

export function enlaceDelRepartidor(base: string, token: string): string {
  return `${base.replace(/\/+$/, '')}/repartidor/${token}`;
}

/**
 * El teléfono listo para marcar o abrir en WhatsApp: «+573001234567».
 *
 * Sobre `telefonoConIndicativo` (que pone el indicativo del país del negocio a
 * un número nacional) corrige el caso del 0 de troncal que queda EN MEDIO:
 * quien eligió Venezuela y tecleó «0424…» quedó guardado como «+580424…», y
 * ese número no existe ni en WhatsApp ni para llamar. Se quita ese 0 solo
 * cuando sigue quedando un número nacional plausible, y nunca con Italia (+39),
 * donde el 0 SÍ es parte del número. Lo guardado no se toca: esto es solo para
 * el botón.
 */
export function telefonoParaMarcar(
  raw: string | null | undefined,
  pais: string | null | undefined,
): string | null {
  const t = telefonoConIndicativo(raw, pais);
  if (!t || !t.startsWith('+')) return null;
  const d = t.slice(1);
  if (d.length < 8 || d.length > 15) return null;
  const indicativos = Array.from(new Set(Object.values(INDICATIVO_POR_PAIS)))
    .filter((i) => i !== '39')
    .sort((a, b) => b.length - a.length);
  for (const ind of indicativos) {
    if (d.startsWith(ind) && d[ind.length] === '0') {
      const resto = d.slice(ind.length + 1);
      if (resto.length >= 7 && resto.length <= 10) return `+${ind}${resto}`;
    }
  }
  return `+${d}`;
}

/**
 * ¿Hay que cobrarle al cliente en la entrega?
 *
 * MISMA regla que la línea «Pago:» del aviso a la empresa de domicilios
 * (`courierPayLine` en orders.service): pagado online → no se cobra; con
 * método declarado y sin pagar → se cobra. Se añade un caso que la línea no
 * necesitaba: sin método declarado y sin pagar, también se cobra — al
 * domiciliario le sirve más «Cobrar $X» que el silencio, porque si no lo
 * cobra nadie lo hará.
 */
export function cobroEnLaEntrega(
  paymentStatus: string | null | undefined,
): { cobrar: boolean; pagadoOnline: boolean } {
  if (paymentStatus === 'PAID') return { cobrar: false, pagadoOnline: true };
  return { cobrar: true, pagadoOnline: false };
}
