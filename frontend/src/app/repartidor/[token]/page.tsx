'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { DeliveryChat, type ChatMessage } from '@/components/DeliveryChat';

/**
 * La «app» del domiciliario: se abre con su ENLACE PERSONAL, sin cuenta.
 *
 * Pensada para el celular, con una mano y en la calle: una columna, botones
 * grandes, un solo botón para el siguiente paso y los datos que hacen falta
 * para llegar (llamar, WhatsApp, mapa) a un toque.
 *
 * Sin `api()` de `@/lib/api` a propósito: ese cliente manda la sesión del
 * panel y, ante un 401, lleva al login. Aquí no hay sesión: el token de la URL
 * es la credencial.
 */

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
const ACENTO = '#0ea5e9';
const REFRESCO_MS = 20_000;

type Estado = 'COURIER_ASSIGNED' | 'PICKED_UP' | 'ON_THE_WAY' | 'DELIVERED';

type Domicilio = {
  id: string;
  estado: Estado;
  codigo: string | null;
  etaMinutes: number | null;
  entregadoEn: string | null;
  negocio: {
    nombre: string;
    telefono: string | null;
    sede: { nombre: string; direccion: string | null } | null;
  };
  cliente: { nombre: string; telefono: string | null };
  direccion: string | null;
  articulos: { cantidad: number; nombre: string; extras: string[]; nota: string | null }[];
  total: number | null;
  moneda: string;
  cobro: { cobrar: boolean; pagadoOnline: boolean; metodo: string | null };
  agendado: { iso: string; hora: string; corto: string; esHoy: boolean } | null;
  notas: string | null;
};

type Datos = {
  conductor: { nombre: string; placa: string };
  empresa: { nombre: string; logoUrl: string | null };
  domicilios: Domicilio[];
};

const ETIQUETA: Record<Estado, string> = {
  COURIER_ASSIGNED: 'Por recoger',
  PICKED_UP: 'Recogido',
  ON_THE_WAY: 'En camino',
  DELIVERED: 'Entregado',
};
const COLOR: Record<Estado, { bg: string; fg: string }> = {
  COURIER_ASSIGNED: { bg: '#dbeafe', fg: '#1d4ed8' },
  PICKED_UP: { bg: '#e0e7ff', fg: '#4338ca' },
  ON_THE_WAY: { bg: '#cffafe', fg: '#0e7490' },
  DELIVERED: { bg: '#dcfce7', fg: '#15803d' },
};
const SIGUIENTE: Partial<Record<Estado, { a: Estado; texto: string }>> = {
  COURIER_ASSIGNED: { a: 'PICKED_UP', texto: 'Ya lo recogí' },
  PICKED_UP: { a: 'ON_THE_WAY', texto: 'Voy en camino' },
  ON_THE_WAY: { a: 'DELIVERED', texto: 'Entregado' },
};

function dinero(moneda: string, n: number | null): string {
  if (n == null) return '—';
  return `${moneda}${n.toLocaleString('es-CO')}`;
}

/** wa.me solo acepta dígitos (sin «+» ni espacios). El teléfono ya llega con
 *  indicativo desde el servidor, que sabe el país del negocio. */
function enlaceWa(telefono: string, texto: string): string {
  return `https://wa.me/${telefono.replace(/\D/g, '')}?text=${encodeURIComponent(texto)}`;
}

export default function RepartidorPage() {
  const { token } = useParams<{ token: string }>();
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cargando, setCargando] = useState(true);
  const [enlaceMuerto, setEnlaceMuerto] = useState(false);
  const [sinRed, setSinRed] = useState(false);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/public/repartidor/${encodeURIComponent(token)}`, {
        cache: 'no-store',
      });
      if (r.status === 404) {
        setEnlaceMuerto(true);
        setDatos(null);
        return;
      }
      if (!r.ok) throw new Error(String(r.status));
      setDatos(await r.json());
      setSinRed(false);
    } catch {
      // Sin señal en la calle pasa a cada rato: se deja lo último que se vio
      // y un aviso discreto, en vez de vaciar la pantalla.
      setSinRed(true);
    } finally {
      setCargando(false);
    }
  }, [token]);

  useEffect(() => {
    cargar();
    const t = setInterval(cargar, REFRESCO_MS);
    // Al volver a la pestaña (después de llamar o de abrir el mapa) se
    // refresca al momento, sin esperar los 20 s.
    const alVolver = () => document.visibilityState === 'visible' && cargar();
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', alVolver);
    };
  }, [cargar]);

  async function avanzar(d: Domicilio) {
    const sig = SIGUIENTE[d.estado];
    if (!sig) return;
    if (sig.a === 'DELIVERED') {
      const cobro =
        d.cobro.cobrar && d.total != null
          ? `\n\nRecuerda: hay que cobrar ${dinero(d.moneda, d.total)}.`
          : '';
      if (!window.confirm(`¿Entregaste el pedido #${d.codigo ?? ''} a ${d.cliente.nombre}?${cobro}`)) {
        return;
      }
    }
    setOcupado(d.id);
    try {
      const r = await fetch(
        `${API}/api/public/repartidor/${encodeURIComponent(token)}/domicilios/${d.id}/estado`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: sig.a }),
        },
      );
      if (r.status === 404 && !datos) setEnlaceMuerto(true);
      if (!r.ok) {
        const j = await r.json().catch(() => null);
        window.alert(j?.message ?? 'No se pudo cambiar el estado. Intenta de nuevo.');
        await cargar();
        return;
      }
      setDatos(await r.json());
    } catch {
      window.alert('Sin conexión. Revisa tu señal e intenta de nuevo.');
    } finally {
      setOcupado(null);
    }
  }

  const activos = useMemo(
    () => (datos?.domicilios ?? []).filter((d) => d.estado !== 'DELIVERED'),
    [datos],
  );
  const entregados = useMemo(
    () => (datos?.domicilios ?? []).filter((d) => d.estado === 'DELIVERED'),
    [datos],
  );

  if (enlaceMuerto) {
    return (
      <Pantalla>
        <div
          className="mt-16 rounded-[16px] p-6 text-center"
          style={{ background: 'white', border: '1px solid #e7e9ec' }}
        >
          <div className="text-4xl mb-3">🔒</div>
          <div className="font-bold text-[17px]" style={{ color: '#16241c' }}>
            Este enlace ya no funciona
          </div>
          <p className="text-[14px] mt-2" style={{ color: '#6b7785' }}>
            Pídele uno nuevo a tu empresa.
          </p>
        </div>
      </Pantalla>
    );
  }

  return (
    <Pantalla>
      <header
        className="barra-superior sticky top-0 z-20 -mx-3.5 px-4 py-3 flex items-center gap-3"
        style={{ background: ACENTO, color: 'white', boxShadow: '0 2px 8px rgba(0,0,0,.12)' }}
      >
        <div
          className="w-10 h-10 rounded-[11px] flex items-center justify-center text-xl overflow-hidden shrink-0"
          style={{ background: 'rgba(255,255,255,.2)' }}
        >
          {datos?.empresa.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={datos.empresa.logoUrl} alt="" className="w-full h-full object-contain" />
          ) : (
            '🛵'
          )}
        </div>
        <div className="min-w-0">
          <div className="font-extrabold text-[16px] leading-tight truncate">
            {datos?.empresa.nombre ?? 'Mis domicilios'}
          </div>
          {datos && (
            <div className="text-[12.5px] opacity-90 leading-snug truncate">
              {datos.conductor.nombre} · {datos.conductor.placa}
            </div>
          )}
        </div>
      </header>

      {sinRed && (
        <div
          className="mt-3 text-[13px] rounded-[10px] px-3 py-2"
          style={{ background: '#fef9c3', color: '#a16207' }}
        >
          Sin conexión. Mostrando lo último que se cargó.
        </div>
      )}

      {cargando && !datos && (
        <div className="mt-8 text-center text-sm" style={{ color: '#9aa4af' }}>
          Cargando…
        </div>
      )}

      {datos && activos.length === 0 && (
        <div
          className="mt-5 rounded-[16px] p-8 text-center"
          style={{ background: 'white', border: '1px dashed #d8dce0' }}
        >
          <div className="text-4xl mb-2">🛵</div>
          <div className="font-bold text-[16px]" style={{ color: '#16241c' }}>
            No tienes domicilios asignados ahora
          </div>
          <p className="text-[13.5px] mt-1" style={{ color: '#6b7785' }}>
            Cuando tu empresa te asigne uno, aparecerá aquí solo.
          </p>
        </div>
      )}

      <div className="mt-4 space-y-4">
        {activos.map((d) => (
          <TarjetaDomicilio
            key={d.id}
            d={d}
            token={token}
            conductor={datos?.conductor.nombre ?? ''}
            ocupado={ocupado === d.id}
            onAvanzar={() => avanzar(d)}
          />
        ))}
      </div>

      {entregados.length > 0 && (
        <details className="mt-6">
          <summary
            className="text-[13px] font-bold uppercase cursor-pointer"
            style={{ color: '#15803d', letterSpacing: 0.5 }}
          >
            ✅ Entregados hoy ({entregados.length})
          </summary>
          <div className="mt-2 space-y-2">
            {entregados.map((d) => (
              <div
                key={d.id}
                className="rounded-[12px] px-4 py-3 text-[14px]"
                style={{ background: 'white', border: '1px solid #e7e9ec', color: '#334155' }}
              >
                <span className="font-semibold">#{d.codigo}</span> · {d.negocio.nombre} →{' '}
                {d.cliente.nombre}
              </div>
            ))}
          </div>
        </details>
      )}
    </Pantalla>
  );
}

function Pantalla({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#f4f5f7',
        fontFamily: '"Figtree", system-ui, sans-serif',
      }}
    >
      <main style={{ maxWidth: 560, margin: '0 auto', padding: '0 14px 60px' }}>{children}</main>
    </div>
  );
}

function TarjetaDomicilio({
  d,
  token,
  conductor,
  ocupado,
  onAvanzar,
}: {
  d: Domicilio;
  token: string;
  conductor: string;
  ocupado: boolean;
  onAvanzar: () => void;
}) {
  const [chat, setChat] = useState(false);
  const sig = SIGUIENTE[d.estado];
  const c = COLOR[d.estado];
  const saludo = `Hola ${d.cliente.nombre}, soy ${conductor}, el domiciliario de ${d.negocio.nombre}. Voy con tu pedido #${d.codigo ?? ''}.`;
  const base = `${API}/api/public/repartidor/${encodeURIComponent(token)}/domicilios/${d.id}/chat`;
  const miNombre = `${conductor} (domiciliario)`;
  // Estables entre refrescos: el chat vuelve a cargar cuando cambian, y la
  // tarjeta se repinta cada 20 s con el sondeo de la lista.
  const cargarChat = useCallback(async (): Promise<ChatMessage[]> => {
    const r = await fetch(base, { cache: 'no-store' });
    if (!r.ok) throw new Error('No se pudo cargar el chat.');
    return r.json();
  }, [base]);
  const enviarChat = useCallback(
    async (body: string): Promise<ChatMessage[]> => {
      const r = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      if (!r.ok) throw new Error('No se pudo enviar el mensaje.');
      return r.json();
    },
    [base],
  );

  return (
    <article
      className="rounded-[16px] p-4"
      style={{ background: 'white', border: '1px solid #e7e9ec', boxShadow: '0 1px 2px rgba(16,24,40,.04)' }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-extrabold text-[18px]" style={{ color: '#16241c' }}>
            #{d.codigo ?? '—'}
          </div>
          <div className="text-[14px] font-semibold mt-0.5 truncate" style={{ color: '#334155' }}>
            {d.negocio.nombre}
            {d.negocio.sede ? ` · ${d.negocio.sede.nombre}` : ''}
          </div>
        </div>
        <span
          className="text-[12px] font-bold px-3 py-1 rounded-full shrink-0"
          style={{ background: c.bg, color: c.fg }}
        >
          {ETIQUETA[d.estado]}
        </span>
      </div>

      {d.agendado && (
        <div
          className="mt-3 rounded-[12px] px-3.5 py-2.5 text-[15px] font-bold"
          style={{ background: '#fef3c7', color: '#92400e' }}
        >
          🕒{' '}
          {d.agendado.esHoy
            ? `Programado para las ${d.agendado.hora}`
            : `Programado: ${d.agendado.corto}`}
        </div>
      )}

      {/* Recoger: el negocio */}
      {d.estado === 'COURIER_ASSIGNED' && (
        <Bloque titulo="Recoger en">
          <div className="text-[15px] font-semibold" style={{ color: '#16241c' }}>
            {d.negocio.nombre}
          </div>
          {d.negocio.sede?.direccion && (
            <div className="text-[14px] mt-0.5" style={{ color: '#475569' }}>
              {d.negocio.sede.direccion}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 mt-2.5">
            {d.negocio.telefono && (
              <BotonEnlace href={`tel:${d.negocio.telefono}`} texto="📞 Llamar al negocio" />
            )}
            {d.negocio.sede?.direccion && (
              <BotonEnlace
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.negocio.sede.direccion)}`}
                texto="🗺️ Cómo llegar"
                nuevaPestana
              />
            )}
          </div>
        </Bloque>
      )}

      {/* Entregar: el cliente */}
      <Bloque titulo="Entregar a">
        <div className="text-[15px] font-semibold" style={{ color: '#16241c' }}>
          {d.cliente.nombre}
        </div>
        {d.direccion && (
          <div className="text-[15px] mt-0.5" style={{ color: '#334155' }}>
            📍 {d.direccion}
          </div>
        )}
        {d.cliente.telefono && (
          <div className="grid grid-cols-2 gap-2 mt-2.5">
            <BotonEnlace href={`tel:${d.cliente.telefono}`} texto="📞 Llamar" />
            <BotonEnlace href={enlaceWa(d.cliente.telefono, saludo)} texto="💬 WhatsApp" nuevaPestana />
          </div>
        )}
        {d.direccion && (
          <div className="grid grid-cols-2 gap-2 mt-2">
            <BotonEnlace
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.direccion)}`}
              texto="🗺️ Google Maps"
              nuevaPestana
            />
            <BotonEnlace
              href={`https://waze.com/ul?q=${encodeURIComponent(d.direccion)}&navigate=yes`}
              texto="🚗 Waze"
              nuevaPestana
            />
          </div>
        )}
      </Bloque>

      <Bloque titulo="Pedido">
        <ul className="space-y-1">
          {d.articulos.map((a, i) => (
            <li key={i} className="text-[14.5px]" style={{ color: '#334155' }}>
              <span className="font-bold">{a.cantidad} ×</span> {a.nombre}
              {a.extras.length > 0 && (
                <span style={{ color: '#6b7785' }}> (+ {a.extras.join(', ')})</span>
              )}
              {a.nota && (
                <div className="text-[13px]" style={{ color: '#6b7785' }}>
                  Nota: {a.nota}
                </div>
              )}
            </li>
          ))}
        </ul>
        {d.notas && (
          <div
            className="mt-2 text-[13.5px] rounded-[10px] px-3 py-2"
            style={{ background: '#f8fafc', color: '#475569' }}
          >
            📝 {d.notas}
          </div>
        )}
      </Bloque>

      {d.cobro.cobrar ? (
        <div
          className="mt-3 rounded-[12px] px-4 py-3 flex items-center justify-between"
          style={{ background: '#fef2f2', border: '1px solid #fecaca' }}
        >
          <span className="text-[16px] font-extrabold" style={{ color: '#b91c1c' }}>
            💵 Cobrar {dinero(d.moneda, d.total)}
          </span>
          {d.cobro.metodo && (
            <span className="text-[13px] font-semibold" style={{ color: '#b91c1c' }}>
              {d.cobro.metodo}
            </span>
          )}
        </div>
      ) : (
        <div
          className="mt-3 rounded-[12px] px-4 py-2.5 text-[14px] font-semibold"
          style={{ background: '#f0fdf4', color: '#15803d' }}
        >
          ✅ Pagado online — no cobrar
        </div>
      )}

      {sig && (
        <button
          onClick={onAvanzar}
          disabled={ocupado}
          className="mt-4 w-full text-[17px] font-extrabold text-white rounded-[14px] py-4"
          style={{
            background: sig.a === 'DELIVERED' ? '#22c55e' : ACENTO,
            opacity: ocupado ? 0.6 : 1,
          }}
        >
          {ocupado ? '…' : sig.texto}
        </button>
      )}

      <button
        onClick={() => setChat((v) => !v)}
        className="mt-3 w-full text-[14px] font-semibold rounded-[12px] py-2.5"
        style={{ background: '#f1f5f9', color: '#334155' }}
      >
        {chat ? 'Ocultar chat' : '💬 Chat con el cliente y el negocio'}
      </button>
      {chat && (
        <div className="mt-2">
          <DeliveryChat
            meRole="COMPANY"
            primary={ACENTO}
            heightPx={260}
            esMio={(m: ChatMessage) => m.senderRole === 'COMPANY' && m.senderName === miNombre}
            load={cargarChat}
            send={enviarChat}
          />
        </div>
      )}
    </article>
  );
}

function Bloque({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="mt-3 pt-3" style={{ borderTop: '1px solid #f1f5f9' }}>
      <div
        className="text-[11px] font-bold uppercase mb-1.5"
        style={{ color: '#9aa4af', letterSpacing: 0.5 }}
      >
        {titulo}
      </div>
      {children}
    </section>
  );
}

function BotonEnlace({
  href,
  texto,
  nuevaPestana,
}: {
  href: string;
  texto: string;
  nuevaPestana?: boolean;
}) {
  return (
    <a
      href={href}
      {...(nuevaPestana ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
      className="flex items-center justify-center text-[14px] font-semibold rounded-[12px] py-3 text-center"
      style={{ background: '#f1f5f9', color: '#16241c', border: '1px solid #e2e8f0' }}
    >
      {texto}
    </a>
  );
}
