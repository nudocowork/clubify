/**
 * Migración ADITIVA: los servicios de citas salen del catálogo.
 *
 * Agrega a "Service":
 *   - "productId" TEXT NULL + índice ÚNICO "Service_productId_key" (nombre que usa Prisma)
 *
 * Aditiva e idempotente: `ADD COLUMN IF NOT EXISTS` sobre una columna nullable
 * y `CREATE UNIQUE INDEX IF NOT EXISTS`. No toca datos: los servicios que ya
 * existen quedan como «creados a mano». Postgres admite muchos NULL en un
 * índice único.
 *
 * HAY QUE CORRERLA ANTES DE DESPLEGAR EL BACKEND: Prisma pide todas las
 * columnas de "Service" al leer las citas, y sin ella el panel y la página
 * pública de reservas dan 500.
 *
 * Uso:  railway run node scripts/apply-servicio-del-catalogo-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

(async () => {
  console.log('Service."productId" (TEXT, nullable)…');
  await p.$executeRawUnsafe(`ALTER TABLE "Service" ADD COLUMN IF NOT EXISTS "productId" TEXT`);
  console.log('Índice único Service_productId_key…');
  await p.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "Service_productId_key" ON "Service"("productId")`,
  );
  const cols = await p.$queryRawUnsafe(`
    SELECT column_name, data_type, is_nullable FROM information_schema.columns
    WHERE table_name = 'Service' AND column_name = 'productId'
  `);
  console.log('\nColumna:', cols);
  const idx = await p.$queryRawUnsafe(`
    SELECT indexname FROM pg_indexes WHERE tablename = 'Service' AND indexname = 'Service_productId_key'
  `);
  console.log('Índice:', idx[0] ? idx[0].indexname : '(no se creó)');
  const [{ n }] = await p.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS n FROM "Service" WHERE "productId" IS NOT NULL`,
  );
  console.log(`Servicios enlazados al catálogo: ${n} (recién migrado debe ser 0)`);
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
