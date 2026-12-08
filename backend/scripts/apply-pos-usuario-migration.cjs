/**
 * Migración ADITIVA: tabla `PosUsuario` (rol de cada miembro del equipo en
 * Clubify Facturación).
 *
 * El rol de Fidelización sigue siendo `User.role`; este es el de Facturación,
 * que el dueño asigna en Equipo. Sin fila = sin acceso al POS. El dueño
 * (TENANT_OWNER) es siempre gerente y no lleva fila. Usuarios y clientes son
 * los mismos de Clubify: aquí no se crea ningún usuario (ESPECIFICACION §13).
 *
 * Va en tabla aparte, no como columna de `User`: una columna nueva en User sin
 * migrar tumba el login de todos. Con tabla aparte, si el backend sale antes
 * que esto, Equipo muestra a todos «sin acceso» y nada más se rompe.
 *
 * Aditiva e idempotente. Correr ANTES de desplegar el backend. Uso (desde backend/):
 *   railway run --service backend --environment production \
 *     --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
 *     node scripts/apply-pos-usuario-migration.cjs
 */
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({
  datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
});

(async () => {
  await p.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PosUsuario" (
      "tenantId"  TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE,
      "userId"    TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "rol"       TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "PosUsuario_pkey" PRIMARY KEY ("tenantId", "userId")
    )
  `);
  await p.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "PosUsuario_userId_idx" ON "PosUsuario"("userId")`);
  const cols = await p.$queryRawUnsafe(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'PosUsuario' ORDER BY ordinal_position
  `);
  const nombres = cols.map((c) => c.column_name);
  for (const c of ['tenantId', 'userId', 'rol', 'createdAt', 'updatedAt']) {
    if (!nombres.includes(c)) throw new Error(`falta PosUsuario.${c}`);
  }
  const [{ n }] = await p.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "PosUsuario"`);
  console.log(`listo · tabla PosUsuario (${nombres.join(', ')}) · roles asignados: ${n}`);
  await p.$disconnect();
})().catch(async (e) => {
  console.error('ERROR:', e.message);
  await p.$disconnect();
  process.exit(1);
});
