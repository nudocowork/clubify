/**
 * Migración ADITIVA: Colaboradores (QR personal de registro por empleado).
 *
 *  - Tabla "Colaborador" (id, tenantId, nombre, codigo único, activo, createdAt).
 *  - Columna "Pass"."colaboradorId" (nullable) + índice (colaboradorId, issuedAt).
 *
 * Va ANTES de desplegar el backend: con el cliente de Prisma nuevo y la
 * columna sin crear, todo SELECT de Pass revienta con 500.
 *
 * Idempotente: IF NOT EXISTS en todo. Se puede correr varias veces.
 *
 * Uso:  railway run node scripts/apply-colaboradores-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
// Pública primero: la interna solo resuelve dentro de la red de Railway.
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

const PASOS = [
  `CREATE TABLE IF NOT EXISTS "Colaborador" (
     "id" TEXT NOT NULL,
     "tenantId" TEXT NOT NULL,
     "nombre" TEXT NOT NULL,
     "codigo" TEXT NOT NULL,
     "activo" BOOLEAN NOT NULL DEFAULT true,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
     CONSTRAINT "Colaborador_pkey" PRIMARY KEY ("id")
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Colaborador_codigo_key" ON "Colaborador"("codigo")`,
  `CREATE INDEX IF NOT EXISTS "Colaborador_tenantId_idx" ON "Colaborador"("tenantId")`,
  `ALTER TABLE "Pass" ADD COLUMN IF NOT EXISTS "colaboradorId" TEXT`,
  `CREATE INDEX IF NOT EXISTS "Pass_colaboradorId_issuedAt_idx" ON "Pass"("colaboradorId", "issuedAt")`,
];

(async () => {
  for (const sql of PASOS) await p.$executeRawUnsafe(sql);
  const tabla = await p.$queryRawUnsafe(
    `SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'Colaborador'`,
  );
  const col = await p.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'Pass' AND column_name = 'colaboradorId'`,
  );
  console.log('Colaborador: columnas =', tabla[0].n, '| Pass.colaboradorId:', col.length ? 'sí' : 'NO');
  if (tabla[0].n !== 6 || !col.length) throw new Error('La migración no quedó completa');
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
