// Migración ADITIVA e IDEMPOTENTE: tablas PaseEnEspera y PaseEnEsperaDispositivo
// (Fase 2 de citas: el pase de la cita que se convierte en tarjeta de sellos).
//
// NO usa `prisma db push` (borraría lo que no está en el schema y producción
// tiene índices únicos parciales que Prisma no sabe expresar). Modelo:
// scripts/apply-email-config-migration.cjs — SQL crudo con IF NOT EXISTS.
//
// Correr ANTES de desplegar el backend (sin las tablas, el Apple Wallet web
// service y el escáner fallarían al buscar pases en espera):
//   railway run --service backend --environment production \
//     --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
//     node scripts/apply-pase-en-espera-migration.cjs
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const SENTENCIAS = [
  `CREATE TABLE IF NOT EXISTS "PaseEnEspera" (
     "id" TEXT NOT NULL,
     "tenantId" TEXT NOT NULL,
     "cardId" TEXT NOT NULL,
     "customerId" TEXT NOT NULL,
     "serialNumber" TEXT NOT NULL,
     "authToken" TEXT NOT NULL,
     "codigo" TEXT NOT NULL,
     "appointmentId" TEXT,
     "googleObjectId" TEXT,
     "walletPlatform" "WalletPlatform",
     "walletInstalledAt" TIMESTAMP(3),
     "activadoEn" TIMESTAMP(3),
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     "updatedAt" TIMESTAMP(3) NOT NULL,
     CONSTRAINT "PaseEnEspera_pkey" PRIMARY KEY ("id")
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PaseEnEspera_serialNumber_key" ON "PaseEnEspera"("serialNumber")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PaseEnEspera_codigo_key" ON "PaseEnEspera"("codigo")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PaseEnEspera_cardId_customerId_key" ON "PaseEnEspera"("cardId", "customerId")`,
  `CREATE INDEX IF NOT EXISTS "PaseEnEspera_tenantId_idx" ON "PaseEnEspera"("tenantId")`,
  `CREATE TABLE IF NOT EXISTS "PaseEnEsperaDispositivo" (
     "id" TEXT NOT NULL,
     "paseId" TEXT NOT NULL,
     "deviceLibraryId" TEXT NOT NULL,
     "pushToken" TEXT NOT NULL,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "PaseEnEsperaDispositivo_pkey" PRIMARY KEY ("id")
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PaseEnEsperaDispositivo_paseId_deviceLibraryId_key" ON "PaseEnEsperaDispositivo"("paseId", "deviceLibraryId")`,
  `CREATE INDEX IF NOT EXISTS "PaseEnEsperaDispositivo_deviceLibraryId_idx" ON "PaseEnEsperaDispositivo"("deviceLibraryId")`,
  `DO $$ BEGIN
     ALTER TABLE "PaseEnEsperaDispositivo"
       ADD CONSTRAINT "PaseEnEsperaDispositivo_paseId_fkey"
       FOREIGN KEY ("paseId") REFERENCES "PaseEnEspera"("id")
       ON DELETE CASCADE ON UPDATE CASCADE;
   EXCEPTION WHEN duplicate_object THEN NULL;
   END $$`,
];

(async () => {
  for (const sql of SENTENCIAS) await prisma.$executeRawUnsafe(sql);
  const tablas = await prisma.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.tables
      WHERE table_name IN ('PaseEnEspera', 'PaseEnEsperaDispositivo') ORDER BY 1`,
  );
  console.log('OK:', JSON.stringify(tablas));
})()
  .catch((e) => {
    console.error('ERROR', e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
