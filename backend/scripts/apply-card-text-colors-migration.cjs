/**
 * Migración ADITIVA: agrega `Card.textColor` y `Card.labelColor` (texto, nullable).
 *
 * Son los colores del texto del pase de Apple. Hasta hoy iban en duro (blanco
 * y crema) y un negocio con fondo claro no podía hacer legible su tarjeta.
 * null = el color de siempre, así que ninguna tarjeta existente cambia.
 *
 * Va ANTES de desplegar el backend: con el cliente de Prisma nuevo y la
 * columna sin crear, todo SELECT de Card revienta con 500.
 *
 * Aditiva e idempotente: `ADD COLUMN IF NOT EXISTS`. Se puede correr varias veces.
 *
 * Uso:  railway run node scripts/apply-card-text-colors-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
// Pública primero: la interna solo resuelve dentro de la red de Railway.
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

(async () => {
  for (const col of ['textColor', 'labelColor']) {
    await p.$executeRawUnsafe(
      `ALTER TABLE "Card" ADD COLUMN IF NOT EXISTS "${col}" TEXT`,
    );
  }
  const cols = await p.$queryRawUnsafe(`
    SELECT column_name, data_type, is_nullable FROM information_schema.columns
    WHERE table_name = 'Card' AND column_name IN ('textColor', 'labelColor')
    ORDER BY column_name
  `);
  console.log('Columnas en Card:', cols);
  if (cols.length !== 2) throw new Error('No quedaron las dos columnas');
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
