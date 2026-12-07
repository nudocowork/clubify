'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

// ============================================================================
//   FACTURACIÓN — Clubify POS en pruebas (BITACORA 218/219/220)
// ============================================================================
// Dos cosas en una pantalla:
//  · El prototipo de Jhon (`pos-prototipo/` en la raíz del repo). Es HTML suelto
//    sin backend: `scripts/desplegar.cjs` lo copia a `public/pos-prototipo` en
//    cada despliegue del frontend, así cada cambio que Jhon sube aparece aquí
//    sin tocar esta página.
//  · El interruptor por negocio. Hoy solo guarda a quién se le encendió y de
//    dónde quiere el sello; el escáner sigue igual para todos hasta que el POS
//    real sume sellos.

type NegocioPos = {
  tenantId: string;
  nombre: string;
  slug: string;
  estado: string;
  activo: boolean;
  selloDesde: 'scanner' | 'pos';
  activadoEl: string | null;
};

const PROTOTIPO = '/pos-prototipo/index.html';
const ROLES = [
  { id: 'gerente', label: 'Gerente' },
  { id: 'admin', label: 'Administrador' },
  { id: 'mesero', label: 'Mesero' },
] as const;

function fecha(iso: string | null) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function FacturacionPage() {
  const [pestana, setPestana] = useState<'prototipo' | 'negocios'>('prototipo');

  return (
    <div>
      <div className="flex items-center justify-between gap-3 flex-wrap mb-1">
        <h1 className="text-2xl font-bold m-0">Clubify POS</h1>
        <span className="text-xs font-semibold rounded-full px-2.5 py-1 bg-warn-soft text-warn-ink border border-warn/30">
          En pruebas
        </span>
      </div>
      <p className="text-sm text-mute mb-4 leading-relaxed">
        El módulo de facturación que está construyendo Jhon. Aquí ves cómo va y decides a qué
        negocios se les enciende para probarlo.
      </p>

      <div className="flex gap-1 mb-4 border-b border-line" role="tablist">
        {(
          [
            ['prototipo', 'Prototipo'],
            ['negocios', 'Negocios'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={pestana === id}
            onClick={() => setPestana(id)}
            className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${
              pestana === id ? 'border-brand text-ink' : 'border-transparent text-mute hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {pestana === 'prototipo' ? <Prototipo /> : <Negocios />}
    </div>
  );
}

function Prototipo() {
  const [rol, setRol] = useState<(typeof ROLES)[number]['id']>('gerente');
  const [existe, setExiste] = useState<boolean | null>(null);

  // En local la carpeta solo existe si se copió a mano: mejor decirlo que
  // enseñar un 404 dentro del recuadro.
  useEffect(() => {
    fetch(PROTOTIPO, { method: 'HEAD' })
      .then((r) => setExiste(r.ok))
      .catch(() => setExiste(false));
  }, []);

  const url = `${PROTOTIPO}?como=${rol}#/f/salon`;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-mute">Entrar como</span>
          <select className="input w-auto text-sm py-1.5" value={rol} onChange={(e) => setRol(e.target.value as typeof rol)}>
            {ROLES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <a className="btn-ghost text-sm" href={url} target="_blank" rel="noopener noreferrer">
          Abrir en pantalla completa
        </a>
      </div>
      <p className="text-xs text-mute m-0 leading-relaxed">
        Es un prototipo visual: los datos son de ejemplo (Nudo Coffee) y lo que cambies se guarda
        solo en este navegador. No toca la base ni los negocios reales.
      </p>

      {existe === false ? (
        <div className="card card-pad text-sm text-mute leading-relaxed">
          El prototipo no está en esta versión. Se copia al desplegar el frontend con{' '}
          <code>node scripts/desplegar.cjs frontend</code>; en local, copia la carpeta{' '}
          <code>pos-prototipo</code> a <code>frontend/public/pos-prototipo</code>.
        </div>
      ) : (
        <iframe
          key={rol}
          src={url}
          title="Prototipo de Clubify POS"
          className="w-full rounded-xl border border-line bg-white"
          style={{ height: 'calc(100vh - 260px)', minHeight: 560 }}
        />
      )}
    </div>
  );
}

function Negocios() {
  const [activos, setActivos] = useState<NegocioPos[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [resultados, setResultados] = useState<NegocioPos[]>([]);
  const [buscando, setBuscando] = useState(false);
  const [guardando, setGuardando] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setError(null);
    try {
      setActivos(await api<NegocioPos[]>('/admin/facturacion/negocios'));
    } catch (e) {
      // Vacío y «no se pudo preguntar» no pueden verse igual: lo segundo suele
      // ser que falta correr scripts/apply-pos-migration.cjs.
      setError(e instanceof Error ? e.message : 'No se pudo cargar la lista.');
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  useEffect(() => {
    const texto = q.trim();
    if (texto.length < 2) {
      setResultados([]);
      return;
    }
    setBuscando(true);
    const t = setTimeout(() => {
      api<NegocioPos[]>(`/admin/facturacion/buscar?q=${encodeURIComponent(texto)}`)
        .then(setResultados)
        .catch(() => setResultados([]))
        .finally(() => setBuscando(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const cambiar = async (n: NegocioPos, cambios: Partial<Pick<NegocioPos, 'activo' | 'selloDesde'>>) => {
    setGuardando(n.tenantId);
    try {
      const nuevo = await api<NegocioPos>(`/admin/facturacion/negocios/${n.tenantId}`, {
        method: 'PUT',
        body: JSON.stringify(cambios),
      });
      setResultados((rs) => rs.map((r) => (r.tenantId === nuevo.tenantId ? nuevo : r)));
      await cargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setGuardando(null);
    }
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-lg bg-bad-soft border border-bad/30 px-3.5 py-3 text-sm text-bad-ink leading-relaxed">
          {error}
        </div>
      )}

      <section className="card card-pad">
        <h2 className="text-base font-semibold m-0">Negocios con el POS encendido</h2>
        <p className="text-xs text-mute mt-1 mb-4 leading-relaxed">
          Encenderlo todavía no cambia nada para el negocio: el escáner sigue sumando sellos igual
          que hoy. La opción «Sello desde» queda guardada para cuando el POS registre ventas.
        </p>
        {activos === null && !error && <div className="pulse-soft h-20 w-full" />}
        {activos && activos.length === 0 && (
          <p className="text-sm text-mute m-0">Ningún negocio lo tiene encendido. Búscalo abajo.</p>
        )}
        {activos && activos.length > 0 && (
          <ul className="list-none p-0 m-0 divide-y divide-line">
            {activos.map((n) => (
              <Fila key={n.tenantId} n={n} ocupado={guardando === n.tenantId} onCambiar={cambiar} />
            ))}
          </ul>
        )}
      </section>

      <section className="card card-pad">
        <h2 className="text-base font-semibold m-0">Encender a un negocio</h2>
        <input
          className="input mt-3"
          placeholder="Nombre o slug del negocio"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {buscando && <div className="pulse-soft h-12 w-full mt-3" />}
        {!buscando && q.trim().length >= 2 && resultados.length === 0 && (
          <p className="text-sm text-mute mt-3 mb-0">No hay negocios con ese nombre.</p>
        )}
        {!buscando && resultados.length > 0 && (
          <ul className="list-none p-0 m-0 mt-2 divide-y divide-line">
            {resultados.map((n) => (
              <Fila key={n.tenantId} n={n} ocupado={guardando === n.tenantId} onCambiar={cambiar} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Fila({
  n,
  ocupado,
  onCambiar,
}: {
  n: NegocioPos;
  ocupado: boolean;
  onCambiar: (n: NegocioPos, c: Partial<Pick<NegocioPos, 'activo' | 'selloDesde'>>) => void;
}) {
  return (
    <li className="py-3 flex items-center justify-between gap-3 flex-wrap">
      <div className="min-w-0">
        <div className="text-sm font-semibold truncate">{n.nombre}</div>
        <div className="text-xs text-mute">
          {n.slug} · {n.estado}
          {n.activadoEl ? ` · encendido el ${fecha(n.activadoEl)}` : ''}
        </div>
      </div>
      <div className="flex items-center gap-3">
        {n.activo && (
          <label className="flex items-center gap-2 text-xs text-mute">
            Sello desde
            <select
              className="input w-auto text-xs py-1"
              value={n.selloDesde}
              disabled={ocupado}
              onChange={(e) => onCambiar(n, { selloDesde: e.target.value as NegocioPos['selloDesde'] })}
            >
              <option value="scanner">Escáner</option>
              <option value="pos">POS</option>
            </select>
          </label>
        )}
        <button
          className={n.activo ? 'btn-ghost text-sm' : 'btn-primary text-sm'}
          disabled={ocupado}
          onClick={() => onCambiar(n, { activo: !n.activo })}
        >
          {ocupado ? 'Guardando…' : n.activo ? 'Apagar' : 'Encender'}
        </button>
      </div>
    </li>
  );
}
