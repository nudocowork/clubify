/**
 * Interruptor del LANZAMIENTO OFICIAL de Clubify Facturación.
 *
 * Apagado (por defecto): solo Nudo Session entra (piloto).
 * Encendido: entran los negocios con país CO confirmado.
 *
 * Se enciende SOLO cuando Jhon lo autorice (decisión 2026-12-08).
 *
 * Uso (desde backend/, con el railway run de siempre delante):
 *   node scripts/facturacion-lanzamiento.cjs estado
 *   node scripts/facturacion-lanzamiento.cjs encender --si-jhon-lo-autorizo
 *   node scripts/facturacion-lanzamiento.cjs apagar
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
});
const CLAVE = 'facturacion.lanzamientoOficial';
const [accion, confirmacion] = process.argv.slice(2);

(async () => {
  if (accion === 'encender') {
    if (confirmacion !== '--si-jhon-lo-autorizo') {
      throw new Error('Para encender hay que escribir: encender --si-jhon-lo-autorizo');
    }
    await p.setting.upsert({ where: { key: CLAVE }, create: { key: CLAVE, value: 'true' }, update: { value: 'true' } });
  } else if (accion === 'apagar') {
    await p.setting.upsert({ where: { key: CLAVE }, create: { key: CLAVE, value: 'false' }, update: { value: 'false' } });
  } else if (accion !== 'estado') {
    throw new Error('Acción: estado | encender --si-jhon-lo-autorizo | apagar');
  }
  const s = await p.setting.findUnique({ where: { key: CLAVE } });
  let confirmadosCo = '¿?';
  try {
    const [{ n }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "PaisConfirmado" WHERE "country" = 'CO'`);
    confirmadosCo = n;
  } catch {
    confirmadosCo = 'tabla sin migrar';
  }
  console.log(
    `Lanzamiento oficial: ${s?.value === 'true' ? 'ENCENDIDO' : 'apagado'}` +
      ` · negocios con CO confirmado: ${confirmadosCo}`,
  );
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
