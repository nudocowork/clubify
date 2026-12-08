/**
 * Empaqueta el prototipo del POS de Jhon (`pos-prototipo/`, en la raíz del
 * repo) dentro de un módulo TypeScript del frontend.
 *
 * Por qué no `public/`: lo que está en `public/` lo abre cualquiera con el
 * enlace, y Clubify Facturación solo la puede ver Nudo Session mientras dure el
 * piloto. Empaquetado, lo entrega `app/app/facturacion/pos/[pase]/...` y solo a
 * quien trae un pase firmado por el backend.
 *
 * Lo corre `scripts/desplegar.cjs frontend` en la copia limpia antes de subir a
 * Vercel (Vercel solo sube `frontend/` y no ve `pos-prototipo/`). En git queda
 * la versión vacía; para probar en local: `npm run pos:empaquetar`.
 *
 * Uso: node scripts/empaquetar-prototipo-pos.cjs [carpeta] [--vacio]
 */
const fs = require('fs');
const path = require('path');

const SALIDA = path.join(__dirname, '..', 'src', 'lib', 'facturacion', 'prototipo-pos.generado.ts');
const vacio = process.argv.includes('--vacio');
const origen = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('--')) ?? path.join(__dirname, '..', '..', 'pos-prototipo'));

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};
const DE_TEXTO = new Set(['.html', '.css', '.js', '.svg', '.json']);

function recorrer(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...recorrer(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

const archivos = {};
if (!vacio && fs.existsSync(origen)) {
  for (const rel of recorrer(origen)) {
    const ext = path.extname(rel).toLowerCase();
    if (!TIPOS[ext]) continue; // README y demás no se sirven
    const buf = fs.readFileSync(path.join(origen, rel));
    archivos[rel] = DE_TEXTO.has(ext)
      ? { tipo: TIPOS[ext], texto: buf.toString('utf8') }
      : { tipo: TIPOS[ext], base64: buf.toString('base64') };
  }
} else if (!vacio) {
  console.warn(`  ⚠ No encontré ${origen}: el POS saldrá como «no disponible».`);
}

const cuerpo =
  `// GENERADO por scripts/empaquetar-prototipo-pos.cjs — no editar a mano.\n` +
  `// En git va vacío; desplegar.cjs lo llena con pos-prototipo/ al desplegar.\n` +
  `export type ArchivoPos = { tipo: string; texto?: string; base64?: string };\n\n` +
  `export const ARCHIVOS_POS: Record<string, ArchivoPos> = ${JSON.stringify(archivos)};\n`;
fs.mkdirSync(path.dirname(SALIDA), { recursive: true });
fs.writeFileSync(SALIDA, cuerpo, 'utf8');
console.log(`  Prototipo del POS empaquetado: ${Object.keys(archivos).length} archivos.`);
