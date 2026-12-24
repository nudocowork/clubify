'use client';
/**
 * Colaboradores (2026-12-24): cada empleado tiene su QR personal de registro
 * de la tarjeta. Quien se inscribe por ese QR queda atado al empleado, y aquí
 * el negocio ve el ranking del mes para premiar a quien más registró.
 *
 * El ranking ordena por clientes que AGREGARON la tarjeta al celular, no por
 * formularios llenos: eso no se puede inflar con números inventados.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '@/lib/api';
import { toast } from '@/components/Toast';
import { PanelHeader } from '@/components/PanelHeader';

type Fila = {
  id: string;
  nombre: string;
  codigo: string;
  activo: boolean;
  registros: number;
  conTarjeta: number;
};
type Ranking = { mes: string; ranking: Fila[]; totalDelMes: number; sinColaborador: number };
type Tarjeta = { id: string; name: string; type: string; isActive?: boolean };
type Registro = { passId: string; cliente: string; tarjeta: string; fecha: string; agregoLaTarjeta: boolean };

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function mesActual(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function moverMes(mes: string, delta: number): string {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(a, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function nombreDelMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return `${MESES[m - 1]} ${a}`;
}

export default function ColaboradoresPage() {
  const [mes, setMes] = useState(mesActual);
  const [datos, setDatos] = useState<Ranking | null>(null);
  const [tarjetas, setTarjetas] = useState<Tarjeta[]>([]);
  const [nombre, setNombre] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [qrDe, setQrDe] = useState<Fila | null>(null);
  const [detalleDe, setDetalleDe] = useState<Fila | null>(null);

  const cargar = useCallback(async () => {
    try {
      setDatos(await api<Ranking>(`/colaboradores?mes=${mes}`));
    } catch (e: any) {
      toast(e?.message || 'No se pudo cargar el ranking', 'error');
    }
  }, [mes]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    api<Tarjeta[]>('/cards')
      .then((cs) =>
        // La credencial (INFO) no tiene registro de clientes: no lleva QR.
        setTarjetas((cs ?? []).filter((c) => c.type !== 'INFO' && c.isActive !== false)),
      )
      .catch(() => setTarjetas([]));
  }, []);

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    if (nombre.trim().length < 2) return;
    setGuardando(true);
    try {
      await api('/colaboradores', { method: 'POST', body: JSON.stringify({ nombre: nombre.trim() }) });
      setNombre('');
      toast('Colaborador agregado', 'success');
      await cargar();
    } catch (e: any) {
      toast(e?.message || 'No se pudo agregar', 'error');
    } finally {
      setGuardando(false);
    }
  }

  async function cambiarActivo(f: Fila) {
    const accion = f.activo ? 'dar de baja' : 'reactivar';
    if (f.activo && !confirm(`¿Dar de baja a ${f.nombre}? Su QR deja de sumar registros; lo que ya registró se conserva.`)) return;
    try {
      await api(`/colaboradores/${f.id}`, { method: 'PATCH', body: JSON.stringify({ activo: !f.activo }) });
      toast(f.activo ? 'Colaborador dado de baja' : 'Colaborador reactivado', 'success');
      await cargar();
    } catch (e: any) {
      toast(e?.message || `No se pudo ${accion}`, 'error');
    }
  }

  const ranking = datos?.ranking ?? [];
  const lider = ranking.find((f) => f.registros > 0);
  const esMesActual = mes === mesActual();

  return (
    <div>
      <PanelHeader
        title="Colaboradores"
        subtitle="Cada empleado tiene su propio QR de la tarjeta. Quien se registra con él queda a su nombre, y aquí ves quién registró más en el mes."
      />

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="card card-pad min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <div className="text-[11px] uppercase tracking-[0.18em] text-mute font-semibold">Ranking del mes</div>
              <h2 className="text-lg font-semibold text-ink capitalize">{nombreDelMes(mes)}</h2>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-ghost text-xs" onClick={() => setMes((m) => moverMes(m, -1))}>
                ← Anterior
              </button>
              <button
                type="button"
                className="btn-ghost text-xs"
                disabled={esMesActual}
                onClick={() => setMes((m) => moverMes(m, 1))}
              >
                Siguiente →
              </button>
            </div>
          </div>

          {lider && (
            <div className="rounded-lg border border-line bg-bg2/40 px-4 py-3 mb-4 text-sm">
              <span className="font-semibold text-ink">{lider.nombre}</span>{' '}
              {esMesActual ? 'va primero' : 'fue el primero'} con{' '}
              <b>{lider.conTarjeta}</b> {lider.conTarjeta === 1 ? 'cliente' : 'clientes'} con la tarjeta en el celular
              {' '}({lider.registros} {lider.registros === 1 ? 'registro' : 'registros'}).
            </div>
          )}

          {!datos ? (
            <div className="h-24 rounded-lg bg-bg2 animate-pulse" />
          ) : ranking.length === 0 ? (
            <div className="text-sm text-mute py-6 text-center">
              Todavía no tienes colaboradores. Agrega el primero a la derecha y descarga su QR.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wider text-mute">
                    <th className="py-2 pr-2 w-8">#</th>
                    <th className="py-2 pr-2">Colaborador</th>
                    <th className="py-2 pr-2 text-right" title="Clientes que agregaron la tarjeta al celular">Con tarjeta</th>
                    <th className="py-2 pr-2 text-right">Registros</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {ranking.map((f, i) => (
                    <tr key={f.id} className={`border-t border-line ${f.activo ? '' : 'opacity-60'}`}>
                      <td className="py-2.5 pr-2 tabular-nums text-mute">{i + 1}</td>
                      <td className="py-2.5 pr-2">
                        <div className="font-medium text-ink">{f.nombre}</div>
                        {!f.activo && <span className="badge badge-mute mt-0.5">De baja</span>}
                      </td>
                      <td className="py-2.5 pr-2 text-right tabular-nums font-semibold text-ink">{f.conTarjeta}</td>
                      <td className="py-2.5 pr-2 text-right tabular-nums">{f.registros}</td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex gap-1">
                          {f.activo && (
                            <button type="button" className="btn-ghost text-xs px-2" onClick={() => setQrDe(f)}>
                              QR
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-ghost text-xs px-2"
                            disabled={f.registros === 0}
                            onClick={() => setDetalleDe(f)}
                          >
                            Ver registros
                          </button>
                          <button type="button" className="btn-ghost text-xs px-2" onClick={() => cambiarActivo(f)}>
                            {f.activo ? 'Dar de baja' : 'Reactivar'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {datos && datos.totalDelMes > 0 && (
            <div className="text-[11px] text-mute mt-3">
              En {nombreDelMes(mes)} se registraron {datos.totalDelMes} clientes en total;{' '}
              {datos.sinColaborador} llegaron por el QR general u otra vía.
            </div>
          )}
        </div>

        <div className="flex flex-col gap-5">
          <form onSubmit={crear} className="card card-pad">
            <label className="label">Agregar colaborador</label>
            <input
              className="input"
              placeholder="Nombre del empleado"
              value={nombre}
              maxLength={60}
              onChange={(e) => setNombre(e.target.value)}
            />
            <button type="submit" className="btn-primary w-full mt-3" disabled={guardando || nombre.trim().length < 2}>
              {guardando ? 'Agregando…' : 'Agregar'}
            </button>
          </form>
          <div className="card card-pad text-xs text-mute leading-relaxed">
            <div className="font-semibold text-ink text-sm mb-1">¿Cómo se cuenta?</div>
            Suma cada cliente que se registra por primera vez en la tarjeta con el QR del colaborador.
            «Con tarjeta» son los que además la agregaron a su celular: es la cifra que conviene
            premiar, porque no se puede inflar con registros falsos.
          </div>
        </div>
      </div>

      {qrDe && <ModalQr colaborador={qrDe} tarjetas={tarjetas} onClose={() => setQrDe(null)} />}
      {detalleDe && <ModalRegistros colaborador={detalleDe} mes={mes} onClose={() => setDetalleDe(null)} />}
    </div>
  );
}

function Modal({ titulo, onClose, children }: { titulo: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="card card-pad w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <h3 className="font-semibold text-ink">{titulo}</h3>
          <button type="button" className="btn-ghost text-xs px-2" onClick={onClose} aria-label="Cerrar">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ModalQr({ colaborador, tarjetas, onClose }: { colaborador: Fila; tarjetas: Tarjeta[]; onClose: () => void }) {
  const inicial = useMemo(
    () => (tarjetas.find((t) => t.type === 'STAMPS') ?? tarjetas[0])?.id ?? '',
    [tarjetas],
  );
  const [cardId, setCardId] = useState(inicial);
  useEffect(() => setCardId((c) => c || inicial), [inicial]);
  const [origen, setOrigen] = useState('');
  useEffect(() => setOrigen(window.location.origin), []);
  const url = cardId && origen ? `${origen}/c/${cardId}?col=${colaborador.codigo}` : '';
  const tarjeta = tarjetas.find((t) => t.id === cardId);

  function copiar() {
    navigator.clipboard.writeText(url).then(
      () => toast('Enlace copiado', 'success'),
      () => toast('No se pudo copiar', 'error'),
    );
  }

  function descargar() {
    const svg = document.querySelector<SVGElement>('#qr-colaborador');
    if (!svg) return;
    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1040;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 100, 100, 700, 700);
      ctx.fillStyle = '#111111';
      ctx.textAlign = 'center';
      ctx.font = '600 44px system-ui, sans-serif';
      ctx.fillText(colaborador.nombre, 450, 890);
      ctx.font = '30px system-ui, sans-serif';
      ctx.fillStyle = '#555555';
      ctx.fillText(tarjeta?.name ?? '', 450, 945);
      c.toBlob((b) => {
        if (!b) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = `qr-${colaborador.nombre.replace(/\s+/g, '-').toLowerCase()}.png`;
        a.click();
        URL.revokeObjectURL(a.href);
      }, 'image/png');
    };
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(xml)))}`;
  }

  return (
    <Modal titulo={`QR de ${colaborador.nombre}`} onClose={onClose}>
      {tarjetas.length === 0 ? (
        <div className="text-sm text-mute">Este negocio no tiene tarjetas activas con registro de clientes.</div>
      ) : (
        <>
          {tarjetas.length > 1 && (
            <>
              <label className="label">Tarjeta</label>
              <select className="input mb-4" value={cardId} onChange={(e) => setCardId(e.target.value)}>
                {tarjetas.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </>
          )}
          <div className="flex justify-center">
            <div className="bg-white border border-line p-4 rounded-xl">
              {url ? (
                <QRCodeSVG id="qr-colaborador" value={url} size={220} level="M" includeMargin={false} />
              ) : (
                <div className="w-[220px] h-[220px] bg-bg2 rounded animate-pulse" />
              )}
            </div>
          </div>
          <div className="text-center text-xs text-mute mt-3">
            Quien escanee este QR y se registre en <b className="text-ink">{tarjeta?.name}</b> quedará a nombre de{' '}
            <b className="text-ink">{colaborador.nombre}</b>.
          </div>
          <div className="mt-3 bg-bg2 border border-line rounded-input px-3 py-2 text-[11px] font-mono text-mute truncate" title={url}>
            {url}
          </div>
          <div className="grid grid-cols-2 gap-2 mt-3">
            <button type="button" className="btn-ghost text-xs justify-center" onClick={copiar} disabled={!url}>
              Copiar enlace
            </button>
            <button type="button" className="btn-primary text-xs justify-center" onClick={descargar} disabled={!url}>
              Descargar QR
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

function ModalRegistros({ colaborador, mes, onClose }: { colaborador: Fila; mes: string; onClose: () => void }) {
  const [filas, setFilas] = useState<Registro[] | null>(null);
  useEffect(() => {
    api<Registro[]>(`/colaboradores/${colaborador.id}/registros?mes=${mes}`)
      .then(setFilas)
      .catch(() => setFilas([]));
  }, [colaborador.id, mes]);
  return (
    <Modal titulo={`Registros de ${colaborador.nombre} · ${nombreDelMes(mes)}`} onClose={onClose}>
      {!filas ? (
        <div className="h-20 rounded-lg bg-bg2 animate-pulse" />
      ) : filas.length === 0 ? (
        <div className="text-sm text-mute">Sin registros este mes.</div>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {filas.map((r) => (
            <li key={r.passId} className="py-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium text-ink truncate">{r.cliente || 'Sin nombre'}</div>
                <div className="text-[11px] text-mute">
                  {r.tarjeta} · {new Date(r.fecha).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })}
                </div>
              </div>
              <span className={`badge ${r.agregoLaTarjeta ? 'badge-ok' : 'badge-mute'}`}>
                {r.agregoLaTarjeta ? 'Con tarjeta' : 'Sin agregar'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
