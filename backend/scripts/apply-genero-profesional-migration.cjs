/**
 * Migración ADITIVA: "ServiceProvider"."genero" (TEXT, nullable).
 *
 * Elige el ícono y «Barbero/Barbera» del aviso de cita al negocio.
 *
 * Va ANTES de desplegar el backend: con el cliente de Prisma nuevo y la
 * columna sin crear, todo SELECT de ServiceProvider revienta con 500 (y con
 * él la página pública de citas).
 *
 * Idempotente: IF NOT EXISTS. Se puede correr varias veces.
 *
 * Uso:  railway run node scripts/apply-genero-profesional-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
// Pública primero: la interna solo resuelve dentro de la red de Railway.
const p = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL },
  },
});

(async () => {
  await p.$executeRawUnsafe(`ALTER TABLE "ServiceProvider" ADD COLUMN IF NOT EXISTS "genero" TEXT`);
  const col = await p.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'ServiceProvider' AND column_name = 'genero'`,
  );
  console.log('ServiceProvider.genero:', col.length ? 'sí' : 'NO');
  if (!col.length) throw new Error('La migración no quedó completa');
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
