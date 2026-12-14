/* eslint-disable */
/**
 * Carga la base de conocimiento del asistente del panel (widget «Asistente»)
 * desde un Markdown versionado en el repo, y separa lo de afiliados.
 *
 * Por qué existe: la base se cargó a mano en junio de 2026 y quedó congelada.
 * Seis meses de módulos (citas, domicilios, facturación, flujos, alianzas…) no
 * estaban, y ~25 entradas del programa de afiliados estaban marcadas para
 * «ambos», así que a un dueño de negocio le podían salir comisiones de
 * afiliado. Cargarla desde un archivo del repo deja la base revisable en git.
 *
 * Formato del Markdown:
 *   # Categoría                 → categoría de las entradas que siguen
 *   # Categoría [ambos]         → igual, pero audiencia BOTH (también la ve el
 *                                 mentor de afiliados); sin la marca: TENANT
 *   ## Título                   → una entrada; el cuerpo es hasta el próximo ##/#
 *
 * Qué hace (todo en una transacción):
 *   1. Respaldo JSON de TODAS las entradas y del prompt maestro, antes de tocar.
 *   2. Entradas viejas cargadas a mano (sin documentId) que no vienen en el
 *      archivo: las del programa de afiliados pasan a audiencia AFFILIATE; el
 *      resto se DESACTIVA (no se borran: isActive=false, reversible).
 *   3. Upsert de las entradas del archivo por (título, categoría).
 *   4. Prompt maestro del panel de negocios en `support.masterPrompt.tenant`
 *      (tiene prioridad sobre el legacy `support.masterPrompt`, que decía
 *      «Eres un asistente de Clubify» y lo usaban TODAS las marcas).
 *
 * Uso (sin --aplicar solo muestra lo que haría):
 *   railway run --service backend --environment production node scripts/cargar-conocimiento-asistente.cjs
 *   railway run --service backend --environment production node scripts/cargar-conocimiento-asistente.cjs --aplicar
 */
const fs = require('fs');
const path = require('path');
const { PrismaClient, Prisma } = require('@prisma/client');

const DIR = path.join(__dirname, 'conocimiento-asistente');
const ARCHIVO_BASE = path.join(DIR, 'negocios.md');
const ARCHIVO_PROMPT = path.join(DIR, 'prompt-negocios.md');
const APLICAR = process.argv.includes('--aplicar');

// Títulos EXACTOS (como están en producción) de las entradas del programa de
// afiliados. Van a AFFILIATE: el mentor de ventas las sigue viendo, el
// asistente de negocios no.
const TITULOS_AFILIADOS = new Set([
  'Afiliados — programa de partners',
  'Cómo empezar',
  'Influencer Vs Embajador',
  '¿Tiene costo entrar al programa',
  '¿Necesito experiencia previa en ventas',
  'Comisiones',
  '¿Cuándo se paga la comisión',
  '¿Qué pasa si el cliente cancela',
  '¿Qué pasa si Clubify hace un descuento al cliente',
  '¿Hay tope de cuánto puedo ganar',
  'Tu link y atribución',
  '¿Cómo se sabe que un cliente vino por mí',
  '¿Y si comparto el link por Instagram Stories / TikTok / YouTube',
  '¿Si alguien escribe directo en Google y se registra, sigue siendo mi referido',
  'Panel afiliado',
  'KPIs: clicks, signups, conversiones, comisión del mes y comisión total',
  '¿Puedo reclutar embajadores debajo mío',
  'Método de pagos',
  '¿Hay un mínimo para que me paguen',
  '¿Necesito facturar',
  '¿Me retienen impuestos',
  'Reglas del programa',
  '¿Puedo hacer ads pagos con la marca "Clubify"',
  '¿Qué pasa si un cliente que traje migra a otro afiliado',
  '¿Puedo hablar mal de competidores en mis posts',
  '¿Cómo doy de baja mi participación',
  '¿Qué tipos de afiliado existen',
]);

function leerBase(texto) {
  const entradas = [];
  let categoria = null;
  let audiencia = 'TENANT';
  let actual = null;
  const cerrar = () => {
    if (actual) {
      actual.content = actual.lineas.join('\n').trim();
      delete actual.lineas;
      if (actual.content) entradas.push(actual);
    }
    actual = null;
  };
  for (const linea of texto.replace(/\r\n/g, '\n').split('\n')) {
    const h1 = /^#\s+(.+)$/.exec(linea);
    const h2 = /^##\s+(.+)$/.exec(linea);
    if (h1) {
      cerrar();
      const t = h1[1].trim();
      audiencia = /\[ambos\]\s*$/i.test(t) ? 'BOTH' : 'TENANT';
      categoria = t.replace(/\s*\[ambos\]\s*$/i, '').trim();
    } else if (h2) {
      cerrar();
      if (!categoria) throw new Error(`«${h2[1]}» no tiene una «# Categoría» antes.`);
      actual = { title: h2[1].trim().slice(0, 200), category: categoria, audience: audiencia, lineas: [] };
    } else if (actual) {
      actual.lineas.push(linea);
    } else if (linea.trim() && !linea.startsWith('<!--')) {
      // Texto suelto fuera de una entrada: probablemente un error de formato.
      if (categoria) throw new Error(`Texto fuera de una entrada bajo «${categoria}»: ${linea.slice(0, 60)}`);
    }
  }
  cerrar();
  const vistos = new Set();
  for (const e of entradas) {
    const k = `${e.category}||${e.title}`;
    if (vistos.has(k)) throw new Error(`Título repetido en «${e.category}»: ${e.title}`);
    vistos.add(k);
  }
  return entradas;
}

(async () => {
  const base = leerBase(fs.readFileSync(ARCHIVO_BASE, 'utf8'));
  const prompt = fs.readFileSync(ARCHIVO_PROMPT, 'utf8').replace(/\r\n/g, '\n').trim();
  if (base.length < 20) throw new Error(`Solo ${base.length} entradas: ¿archivo equivocado?`);
  if (!prompt) throw new Error('El prompt maestro está vacío.');

  const prisma = new PrismaClient({
    datasources: { db: { url: process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL } },
  });
  try {
    const todas = await prisma.knowledgeEntry.findMany({ orderBy: { createdAt: 'asc' } });
    const prompts = await prisma.setting.findMany({ where: { key: { startsWith: 'support.masterPrompt' } } });
    const claveNueva = new Set(base.map((e) => `${e.category}||${e.title}`));

    const manuales = todas.filter((e) => !e.documentId);
    const aAfiliados = manuales.filter((e) => TITULOS_AFILIADOS.has(e.title) && e.audience !== 'AFFILIATE');
    const aDesactivar = manuales.filter(
      (e) => e.isActive && !TITULOS_AFILIADOS.has(e.title) && !claveNueva.has(`${e.category}||${e.title}`),
    );
    const existentes = new Map(manuales.map((e) => [`${e.category}||${e.title}`, e]));
    const nuevas = base.filter((e) => !existentes.has(`${e.category}||${e.title}`));
    const actualizadas = base.filter((e) => existentes.has(`${e.category}||${e.title}`));
    const afiliadosNoEncontrados = [...TITULOS_AFILIADOS].filter((t) => !manuales.some((e) => e.title === t));

    const porCategoria = {};
    for (const e of base) porCategoria[`${e.category} (${e.audience})`] = (porCategoria[`${e.category} (${e.audience})`] || 0) + 1;

    console.log(`Archivo: ${base.length} entradas, ${base.reduce((s, e) => s + e.content.length, 0)} caracteres.`);
    console.table(porCategoria);
    console.log(`Nuevas: ${nuevas.length} · Actualizadas: ${actualizadas.length}`);
    console.log(`Pasan a solo afiliados: ${aAfiliados.length}`);
    for (const e of aAfiliados) console.log(`  → AFFILIATE  ${e.title}`);
    console.log(`Se desactivan (viejas, no se borran): ${aDesactivar.length}`);
    for (const e of aDesactivar) console.log(`  ✕ ${e.category} | ${e.title}`);
    if (afiliadosNoEncontrados.length) console.log('Títulos de afiliados que no están en la base:', afiliadosNoEncontrados);
    console.log(`Prompt maestro de negocios: ${prompt.length} caracteres → support.masterPrompt.tenant`);

    if (!APLICAR) {
      console.log('\nSimulación. Nada cambió. Para aplicar: --aplicar');
      return;
    }

    const respaldo = path.join(
      __dirname,
      '..',
      `respaldo-conocimiento-asistente-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
    );
    fs.writeFileSync(respaldo, JSON.stringify({ entradas: todas, prompts }, null, 2));
    console.log(`Respaldo: ${respaldo}`);

    await prisma.$transaction(
      async (tx) => {
        for (const e of aAfiliados) {
          await tx.knowledgeEntry.update({ where: { id: e.id }, data: { audience: 'AFFILIATE' } });
        }
        for (const e of aDesactivar) {
          await tx.knowledgeEntry.update({ where: { id: e.id }, data: { isActive: false } });
        }
        for (const e of base) {
          const previa = existentes.get(`${e.category}||${e.title}`);
          // Sin embedding: la llave de Voyage no está en producción y un vector
          // viejo de un texto distinto haría que el retrieval traiga basura.
          const data = { content: e.content, audience: e.audience, isActive: true, whiteLabelId: null, embedding: Prisma.DbNull, embeddingModel: null };
          if (previa) await tx.knowledgeEntry.update({ where: { id: previa.id }, data });
          else await tx.knowledgeEntry.create({ data: { title: e.title, category: e.category, ...data } });
        }
        await tx.setting.upsert({
          where: { key: 'support.masterPrompt.tenant' },
          create: { key: 'support.masterPrompt.tenant', value: prompt },
          update: { value: prompt },
        });
      },
      { timeout: 120_000 },
    );

    const activas = await prisma.knowledgeEntry.groupBy({
      by: ['audience'],
      where: { isActive: true },
      _count: { _all: true },
    });
    console.log('Hecho. Activas por audiencia:', activas.map((a) => `${a.audience}=${a._count._all}`).join(' · '));
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
