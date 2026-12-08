'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { toast } from '@/components/Toast';

/**
 * Interruptor de Clubify Facturación de un negocio (Master Admin → ficha).
 *
 * Regla de Jhon (pos-prototipo/ESPECIFICACION.md §13): Facturación se activa A
 * MANO sobre la MISMA cuenta de Fidelización, solo para negocios en Colombia.
 * No se crea otro negocio, usuario ni cliente: el dueño entra con su cuenta.
 *
 * El backend valida el país al encender y la regla de acceso lo vuelve a mirar
 * en cada entrada. Una marca blanca recibe 403 y la tarjeta no se pinta.
 */

type Estado = {
  activo: boolean;
  activadoEl: string | null;
  pais: string | null;
  disponible: boolean;
};

const fecha = (s: string | null) =>
  s ? new Date(s).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Bogota' }) : '';

export function FacturacionNegocioCard({ tenantId }: { tenantId: string }) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [oculta, setOculta] = useState(false);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    api<Estado>(`/admin/facturacion/negocios/${tenantId}`)
      .then(setEstado)
      .catch(() => setOculta(true));
  }, [tenantId]);

  if (oculta || !estado) return null;

  const cambiar = async (activo: boolean) => {
    if (!activo && !window.confirm('¿Apagar Clubify Facturación para este negocio? Dejará de poder entrar al POS.')) return;
    setGuardando(true);
    try {
      const r = await api<Estado>(`/admin/facturacion/negocios/${tenantId}`, {
        method: 'PUT',
        body: JSON.stringify({ activo }),
      });
      setEstado(r);
      toast(activo ? 'Clubify Facturación activada' : 'Clubify Facturación apagada', 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'No se pudo cambiar.', 'error');
    } finally {
      setGuardando(false);
    }
  };

  const etiqueta = !estado.disponible
    ? { texto: 'No disponible', clase: 'badge-mute' }
    : estado.activo
      ? { texto: 'Activada', clase: 'badge-ok' }
      : { texto: 'Sin activar', clase: 'badge-mute' };

  return (
    <div className="card card-pad mb-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold m-0">Clubify Facturación</h2>
            <span className={`badge ${etiqueta.clase}`}>{etiqueta.texto}</span>
          </div>
          <p className="text-sm text-mute mt-1 mb-0 leading-relaxed">
            {!estado.disponible
              ? `Solo Colombia por ahora. País de este negocio: ${estado.pais || 'sin país'}.`
              : estado.activo
                ? `Activada${estado.activadoEl ? ` el ${fecha(estado.activadoEl)}` : ''}. El dueño entra con su misma cuenta y queda como gerente; sus usuarios y clientes son los de Fidelización.`
                : 'Se activa sobre la misma cuenta de Fidelización: no se crea otro negocio, usuario ni cliente.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={estado.activo}
          aria-label="Clubify Facturación"
          disabled={guardando || (!estado.disponible && !estado.activo)}
          onClick={() => cambiar(!estado.activo)}
          title={!estado.disponible && !estado.activo ? 'Solo Colombia' : undefined}
          className={`relative h-7 w-12 flex-none rounded-full transition disabled:opacity-45 disabled:cursor-not-allowed ${
            estado.activo ? 'bg-[#4CC764]' : 'bg-gray-300'
          }`}
        >
          <span
            className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${estado.activo ? 'left-6' : 'left-1'}`}
          />
        </button>
      </div>
    </div>
  );
}
