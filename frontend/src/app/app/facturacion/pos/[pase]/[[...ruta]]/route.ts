import { NextResponse } from 'next/server';
import { ARCHIVOS_POS } from '@/lib/facturacion/prototipo-pos.generado';
import { SCRIPT_ACTIVACION_POS, SCRIPT_PUENTE_POS } from '@/lib/facturacion/puente-pos';

// Entrega el POS (prototipo de Jhon) SOLO a quien trae un pase firmado por el
// backend. Es el candado de servidor del piloto: sin pase válido, abrir la
// dirección directa da 403. Los archivos van empaquetados, no en `public/`.
export const dynamic = 'force-dynamic';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

// El POS pide ~13 archivos al abrir: se recuerda un minuto el pase ya
// verificado para no preguntarle al backend por cada uno. Un minuto es lo
// que tarda en dejar de servir un pase al que se le quitó el acceso.
const verificados = new Map<string, number>();
const RECUERDO_MS = 60_000;

async function paseValido(pase: string): Promise<boolean> {
  const hasta = verificados.get(pase);
  if (hasta && hasta > Date.now()) return true;
  try {
    const r = await fetch(`${API}/api/facturacion/verificar?pase=${encodeURIComponent(pase)}`, {
      cache: 'no-store',
    });
    const ok = r.ok && (await r.json())?.valido === true;
    if (ok) {
      if (verificados.size > 500) verificados.clear();
      verificados.set(pase, Date.now() + RECUERDO_MS);
    }
    return ok;
  } catch {
    return false;
  }
}

export async function GET(
  _req: Request,
  { params }: { params: { pase: string; ruta?: string[] } },
) {
  const cabeceras = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' };

  if (!(await paseValido(params.pase))) {
    return new NextResponse(
      '<!doctype html><meta charset="utf-8"><title>Clubify Facturación</title>' +
        '<p style="font-family:system-ui;padding:2rem">Clubify Facturación no está disponible ' +
        'para este negocio, o el acceso venció. Vuelve a abrirla desde tu panel.</p>',
      { status: 403, headers: { ...cabeceras, 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }

  const clave = (params.ruta?.length ? params.ruta : ['index.html']).join('/');
  const archivo = clave.includes('..') ? undefined : ARCHIVOS_POS[clave];
  if (!archivo) return new NextResponse('No encontrado', { status: 404, headers: cabeceras });

  let texto = archivo.texto;
  // El menú del POS se muestra en la barra lateral de Clubify: ver puente-pos.ts.
  if (clave === 'index.html' && texto !== undefined) {
    // Activación que ya decidió Clubify, antes de que el POS lea sus negocios.
    texto = texto.replace(/(<script src="data\.js[^"]*"><\/script>)/, `$1${SCRIPT_ACTIVACION_POS}`);
    texto = texto.includes('</body>')
      ? texto.replace('</body>', `${SCRIPT_PUENTE_POS}</body>`)
      : texto + SCRIPT_PUENTE_POS;
  }
  const cuerpo = texto ?? Buffer.from(archivo.base64 ?? '', 'base64');
  return new NextResponse(cuerpo, { headers: { ...cabeceras, 'Content-Type': archivo.tipo } });
}
