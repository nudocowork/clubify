import type { Metadata } from 'next';

/**
 * Pantalla del domiciliario. La URL ES su credencial (lleva el token), así que:
 *  - `no-referrer`: al tocar «Google Maps», «Waze» o «WhatsApp», el navegador
 *    no le cuenta a esos sitios de qué URL viene;
 *  - nada de indexar;
 *  - vista previa neutra: el enlace se manda por WhatsApp y la tarjeta no debe
 *    llevar la marca de la plataforma ni datos del pedido.
 */
export const metadata: Metadata = {
  title: 'Mis domicilios',
  description: 'Tus domicilios asignados.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
  openGraph: { title: 'Mis domicilios', description: 'Tus domicilios asignados.' },
  appleWebApp: { capable: true, title: 'Mis domicilios', statusBarStyle: 'default' },
};

export default function RepartidorLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
