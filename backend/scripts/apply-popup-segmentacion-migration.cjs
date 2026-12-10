/**
 * Migración ADITIVA: segmentación de los popups de difusión.
 *
 *   Broadcast."tenantIds"  TEXT[]  default '{}'  → negocios a los que va (vacío = todos)
 *   Broadcast."modulo"     TEXT    nullable      → ruta del panel donde sale
 *   Broadcast."vecesMax"   INT     default 1     → cuántas veces le sale a cada persona
 *   tabla "BroadcastVista"                       → contador por persona
 *
 * Los defaults dejan cada popup existente exactamente como estaba: a todos,
 * en cualquier página, una vez.
 *
 * Idempotente (IF NOT EXISTS). Correr ANTES de desplegar el backend: Prisma
 * pide las columnas nuevas en cada consulta de popups y sin ellas da 500.
 *
 * Uso:  railway run node scripts/apply-popup-segmentacion-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

const SENTENCIAS = [
  `ALTER TABLE "Broadcast" ADD COLUMN IF NOT EXISTS "tenantIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`,
  `ALTER TABLE "Broadcast" ADD COLUMN IF NOT EXISTS "modulo" TEXT`,
  `ALTER TABLE "Broadcast" ADD COLUMN IF NOT EXISTS "vecesMax" INTEGER NOT NULL DEFAULT 1`,
  `CREATE TABLE IF NOT EXISTS "BroadcastVista" (
     "id" TEXT NOT NULL,
     "broadcastId" TEXT NOT NULL,
     "userId" TEXT NOT NULL,
     "veces" INTEGER NOT NULL DEFAULT 0,
     "ultimaVez" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "BroadcastVista_pkey" PRIMARY KEY ("id"),
     CONSTRAINT "BroadcastVista_broadcastId_fkey" FOREIGN KEY ("broadcastId")
       REFERENCES "Broadcast"("id") ON DELETE CASCADE ON UPDATE CASCADE
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "BroadcastVista_broadcastId_userId_key"
     ON "BroadcastVista"("broadcastId", "userId")`,
];

(async () => {
  for (const s of SENTENCIAS) {
    await p.$executeRawUnsafe(s);
  }
  const cols = await p.$queryRawUnsafe(`
    SELECT column_name, data_type, column_default FROM information_schema.columns
    WHERE table_name = 'Broadcast' AND column_name IN ('tenantIds','modulo','vecesMax')
    ORDER BY column_name
  `);
  console.log('Columnas en Broadcast:', cols);
  const t = await p.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS n FROM "BroadcastVista"`,
  );
  console.log('BroadcastVista existe, filas:', t[0].n);
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
