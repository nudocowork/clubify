/**
 * Migración ADITIVA: varios menús libro por negocio.
 *
 * - Tabla `MenuBook` (los libros EXTRA; el principal no tiene fila).
 * - Columna `MenuBookSection.bookId` (null = libro principal).
 *
 * Correr ANTES de desplegar el backend: el código nuevo filtra las secciones
 * por `bookId`, y sin la columna el menú libro de TODOS los negocios da 500.
 * No mueve ninguna sección: todas quedan en el libro principal, como estaban.
 *
 * Aditiva e idempotente. Uso (desde backend/):
 *   railway run --service backend --environment production \
 *     --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
 *     node scripts/apply-menu-books-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
});

(async () => {
  await p.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MenuBook" (
      "id"        TEXT PRIMARY KEY,
      "tenantId"  TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "name"      TEXT NOT NULL,
      "slug"      TEXT NOT NULL,
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL
    )
  `);
  await p.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "MenuBook_tenantId_slug_key" ON "MenuBook"("tenantId", "slug")`,
  );
  await p.$executeRawUnsafe(`ALTER TABLE "MenuBookSection" ADD COLUMN IF NOT EXISTS "bookId" TEXT`);
  // La FK aparte: ADD CONSTRAINT no admite IF NOT EXISTS.
  await p.$executeRawUnsafe(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MenuBookSection_bookId_fkey') THEN
        ALTER TABLE "MenuBookSection" ADD CONSTRAINT "MenuBookSection_bookId_fkey"
          FOREIGN KEY ("bookId") REFERENCES "MenuBook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
      END IF;
    END $$;
  `);
  await p.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "MenuBookSection_bookId_idx" ON "MenuBookSection"("bookId")`,
  );

  const col = await p.$queryRawUnsafe(`
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'MenuBookSection' AND column_name = 'bookId'
  `);
  if (!col.length) throw new Error('falta MenuBookSection.bookId');
  const [{ libros }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS libros FROM "MenuBook"`);
  const [{ fuera }] = await p.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS fuera FROM "MenuBookSection" WHERE "bookId" IS NOT NULL`,
  );
  console.log(`listo · tabla MenuBook (${libros} libros extra) · MenuBookSection.bookId (${fuera} secciones fuera del principal)`);
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
