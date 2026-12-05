// Migración ADITIVA e IDEMPOTENTE: agrega Appointment.customerEmail (correo
// opcional que el cliente deja al agendar una cita).
//
// NO usa `prisma db push` (borraría lo que no está en el schema y producción
// tiene índices únicos parciales que Prisma no sabe expresar). Modelo copiado
// de scripts/apply-email-config-migration.cjs: SQL crudo con IF NOT EXISTS.
//
// Correr (producción):
//   railway run --service backend --environment production \
//     --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
//     node scripts/apply-appointment-email-migration.cjs
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  await prisma.$executeRawUnsafe(
    'ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "customerEmail" TEXT;',
  );
  console.log('OK: columna Appointment.customerEmail asegurada (IF NOT EXISTS).');
})()
  .catch((e) => {
    console.error('ERROR', e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
