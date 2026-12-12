/**
 * Migración ADITIVA: el enlace personal del domiciliario.
 *
 * Agrega a "DeliveryVehicle":
 *   - "accessTokenHash"     TEXT NULL  + índice ÚNICO (nombre que usa Prisma)
 *   - "accessTokenEnc"      TEXT NULL
 *   - "accessTokenIssuedAt" TIMESTAMP(3) NULL
 *
 * Aditiva e idempotente: `ADD COLUMN IF NOT EXISTS` sobre columnas nullable y
 * `CREATE UNIQUE INDEX IF NOT EXISTS`. No toca datos: ninguna moto nace con
 * enlace, la empresa lo genera desde «Mi flota». Postgres admite muchos NULL
 * en un índice único, así que las motos sin enlace no chocan entre sí.
 *
 * HAY QUE CORRERLA ANTES DE DESPLEGAR EL BACKEND: Prisma pide todas las
 * columnas del modelo al listar la flota, y sin ellas «Mi flota» da 500.
 *
 * Uso:  railway run node scripts/apply-repartidor-acceso-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
// `railway run` inyecta la DATABASE_URL INTERNA, que solo resuelve dentro de
// Railway; se prefiere la PÚBLICA para poder correrlo desde un portátil (mismo
// criterio que apply-email-config-migration.cjs).
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

const COLUMNAS = [
  ['accessTokenHash', 'TEXT'],
  ['accessTokenEnc', 'TEXT'],
  ['accessTokenIssuedAt', 'TIMESTAMP(3)'],
];

(async () => {
  for (const [col, tipo] of COLUMNAS) {
    console.log(`DeliveryVehicle."${col}" (${tipo}, nullable)…`);
    await p.$executeRawUnsafe(
      `ALTER TABLE "DeliveryVehicle" ADD COLUMN IF NOT EXISTS "${col}" ${tipo}`,
    );
  }
  console.log('Índice único DeliveryVehicle_accessTokenHash_key…');
  await p.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "DeliveryVehicle_accessTokenHash_key" ON "DeliveryVehicle"("accessTokenHash")`,
  );

  const cols = await p.$queryRawUnsafe(`
    SELECT column_name, data_type, is_nullable FROM information_schema.columns
    WHERE table_name = 'DeliveryVehicle' AND column_name LIKE 'accessToken%'
    ORDER BY column_name
  `);
  console.log('\nColumnas:', cols);
  const idx = await p.$queryRawUnsafe(`
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'DeliveryVehicle' AND indexname = 'DeliveryVehicle_accessTokenHash_key'
  `);
  console.log('Índice:', idx[0] ? idx[0].indexname : '(no se creó)');
  const [{ n }] = await p.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS n FROM "DeliveryVehicle" WHERE "accessTokenHash" IS NOT NULL`,
  );
  console.log(`Motos con enlace: ${n} (recién migrado debe ser 0)`);
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
