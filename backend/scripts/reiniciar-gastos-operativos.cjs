/**
 * Borra TODOS los gastos operativos para empezar de cero (Javier, 2026-12-08:
 * «elimina todos los registros y empecemos desde 0»). Se borran:
 *   - las filas de `RecurringExpense`;
 *   - sus `Setting` de historial (`gastoOperativo.`), baja (`gastoOperativoBaja.`)
 *     y alta (`gastoOperativoAlta.`).
 * No toca egresos (`Expense`) ni cierres. Se niega si algún egreso apunta a un
 * gasto recurrente o si hay meses cerrados: ahí borrar descuadraría algo.
 *
 * Antes de borrar escribe una copia en JSON (argumento --copia <ruta>).
 * Sin --borrar es un ensayo. Uso (desde backend/):
 *   railway run --service backend --environment production \
 *     --project ba90d94d-7e6d-4056-85ad-0e3f24e8d43a \
 *     node scripts/reiniciar-gastos-operativos.cjs --copia <ruta.json> [--borrar]
 */
const fs = require('node:fs');
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } } });
const BORRAR = process.argv.includes('--borrar');
const iCopia = process.argv.indexOf('--copia');
const COPIA = iCopia > -1 ? process.argv[iCopia + 1] : null;
const PREFIJOS = ['gastoOperativo.', 'gastoOperativoBaja.', 'gastoOperativoAlta.'];

(async () => {
  if (!COPIA) throw new Error('falta --copia <ruta.json>');
  const recs = await p.recurringExpense.findMany();
  const sets = await p.setting.findMany({ where: { OR: PREFIJOS.map((x) => ({ key: { startsWith: x } })) } });
  const ligados = await p.expense.count({ where: { recurringId: { not: null } } });
  const cierres = await p.financialClose.count();
  if (ligados > 0) throw new Error(`${ligados} egresos apuntan a un gasto recurrente: no se borra nada`);
  if (cierres > 0) throw new Error(`hay ${cierres} meses cerrados: no se borra nada`);
  fs.writeFileSync(COPIA, JSON.stringify({ fecha: new Date().toISOString(), recurringExpense: recs, settings: sets }, null, 2));
  console.log(`copia: ${COPIA} · ${recs.length} gastos · ${sets.length} ajustes`);
  if (!BORRAR) {
    console.log('ENSAYO. Nada borrado. Repite con --borrar.');
    return;
  }
  const [s, r] = await p.$transaction([
    p.setting.deleteMany({ where: { OR: PREFIJOS.map((x) => ({ key: { startsWith: x } })) } }),
    p.recurringExpense.deleteMany({}),
  ]);
  console.log(`BORRADO · ${r.count} gastos · ${s.count} ajustes`);
})()
  .catch((e) => {
    console.error('ERROR:', e.message);
    process.exitCode = 1;
  })
  .finally(() => p.$disconnect());
