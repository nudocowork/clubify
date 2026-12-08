'use client';
import { useEffect, useMemo, useRef, useState } from 'react';

// Todos los países y territorios ISO 3166-1 alfa-2. El nombre en español lo da
// el navegador (Intl.DisplayNames), así no hay que mantener una lista a mano.
const CODIGOS =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW';

export type Pais = { code: string; nombre: string; bandera: string };

function bandera(code: string) {
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/** Sin tildes ni mayúsculas: «peru» encuentra «Perú». */
function normal(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

let cache: Pais[] | null = null;
export function paisesEnEspanol(): Pais[] {
  if (cache) return cache;
  let nombres: Intl.DisplayNames | null = null;
  try {
    nombres = new Intl.DisplayNames(['es'], { type: 'region' });
  } catch {
    nombres = null;
  }
  cache = CODIGOS.split(' ')
    .map((code) => ({ code, nombre: nombres?.of(code) ?? code, bandera: bandera(code) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  return cache;
}

/**
 * Selector de país con buscador. Guarda el código ISO de dos letras (CO, MX…).
 */
export function SelectorDePais({
  value,
  onChange,
  placeholder = 'Selecciona un país',
  id,
}: {
  value: string;
  onChange: (iso: string) => void;
  placeholder?: string;
  id?: string;
}) {
  const paises = useMemo(paisesEnEspanol, []);
  const [abierto, setAbierto] = useState(false);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const elegido = paises.find((p) => p.code === value.toUpperCase());

  useEffect(() => {
    function fuera(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false);
    }
    document.addEventListener('mousedown', fuera);
    return () => document.removeEventListener('mousedown', fuera);
  }, []);

  const filtrados = useMemo(() => {
    const t = normal(q.trim());
    return t ? paises.filter((p) => normal(p.nombre).includes(t) || p.code.toLowerCase() === t) : paises;
  }, [q, paises]);

  const elegir = (p: Pais) => {
    onChange(p.code);
    setAbierto(false);
    setQ('');
  };

  return (
    <div ref={ref} className="relative">
      <button
        id={id}
        type="button"
        className="input flex items-center gap-2 text-left"
        aria-haspopup="listbox"
        aria-expanded={abierto}
        onClick={() => setAbierto((v) => !v)}
      >
        {elegido ? (
          <>
            <span className="text-base leading-none">{elegido.bandera}</span>
            <span className="flex-1 truncate">{elegido.nombre}</span>
          </>
        ) : (
          <span className="flex-1 text-mute">{placeholder}</span>
        )}
        <span className="text-xs text-mute">▾</span>
      </button>

      {abierto && (
        <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-line rounded-input shadow-lg max-h-80 overflow-hidden flex flex-col">
          <div className="p-2 border-b border-line2">
            <input
              autoFocus
              className="input text-sm"
              placeholder="Buscar país"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (filtrados[0]) elegir(filtrados[0]);
                }
                if (e.key === 'Escape') setAbierto(false);
              }}
            />
          </div>
          <ul role="listbox" className="overflow-y-auto list-none m-0 p-0">
            {filtrados.length === 0 ? (
              <li className="px-3 py-4 text-sm text-mute text-center">Sin resultados</li>
            ) : (
              filtrados.map((p) => (
                <li key={p.code} role="option" aria-selected={p.code === elegido?.code}>
                  <button
                    type="button"
                    onClick={() => elegir(p)}
                    className={`w-full text-left px-3 py-2 hover:bg-bg2/60 flex items-center gap-2.5 text-sm ${
                      p.code === elegido?.code ? 'bg-brand-soft/40 font-semibold' : ''
                    }`}
                  >
                    <span className="text-lg leading-none">{p.bandera}</span>
                    <span className="flex-1">{p.nombre}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
