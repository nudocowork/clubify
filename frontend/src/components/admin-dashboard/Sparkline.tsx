'use client';

/**
 * Sparkline: la chispa de 12 semanas que acompaña a una tarjeta de cobros.
 *
 * NO usa Recharts a propósito. MiniLineChart monta un ResponsiveContainer con
 * ejes y tooltip — para una marca de 96×28 px eso es medir el contenedor en
 * cada render y arrastrar la librería a una tarjeta que solo quiere una línea.
 * Aquí el SVG se calcula una vez y se dibuja inline.
 *
 * Decisiones de dibujo:
 *  - Trazo gris recesivo: la línea da contexto, no compite con la cifra.
 *  - Solo el último punto lleva color y marca — es el dato que la tarjeta
 *    muestra en grande, así que la chispa lo señala en vez de repetirlo.
 *  - Sin ejes ni rejilla: una sparkline responde «¿esto es normal?», no
 *    «¿cuánto exactamente?». El detalle está a un clic, en la tarjeta.
 */

export function Sparkline({
  data,
  width = 96,
  height = 28,
  accent = '#9CA3AF',
  ariaLabel,
}: {
  data: number[];
  width?: number;
  height?: number;
  /** Color del punto final. El resto de la línea siempre es gris. */
  accent?: string;
  ariaLabel?: string;
}) {
  // Menos de dos puntos no es una tendencia: no dibujamos una línea que
  // sugiera una historia que no tenemos.
  if (!data || data.length < 2) {
    return <div style={{ width, height }} aria-hidden="true" />;
  }

  const pad = 4; // sitio para el radio del punto final, que si no se recorta
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min;

  const x = (i: number) => pad + (i * (width - pad * 2)) / (data.length - 1);
  // span === 0 (serie plana, p. ej. doce semanas en cero) dividiría por cero:
  // la dibujamos centrada en vertical.
  const y = (v: number) =>
    span === 0 ? height / 2 : height - pad - ((v - min) / span) * (height - pad * 2);

  const points = data.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const lastX = x(data.length - 1);
  const lastY = y(data[data.length - 1]);

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      style={{ display: 'block', flex: 'none' }}
    >
      <polyline
        points={points}
        fill="none"
        stroke="#9CA3AF"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={lastX} cy={lastY} r={3.5} fill={accent} />
    </svg>
  );
}
