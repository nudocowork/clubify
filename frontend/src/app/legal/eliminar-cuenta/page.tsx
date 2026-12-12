import { resolveLegalBrand } from '@/lib/legal-brand';

// Google Play exige un enlace público donde pedir la eliminación de la cuenta,
// aunque las cuentas se creen fuera de la app. Esta es la URL que va en la
// ficha (Seguridad de los datos). Lo que dice aquí debe coincidir con la
// sección "Retención de datos" de /legal/privacy.
export const metadata = {
  title: 'Eliminar tu cuenta',
};

export default async function EliminarCuentaPage() {
  const brand = await resolveLegalBrand();
  const asunto = encodeURIComponent(`Eliminar mi cuenta de ${brand.brandName}`);
  const cuerpo = encodeURIComponent(
    'Quiero eliminar mi cuenta y los datos asociados.\n\nNombre del negocio:\nCorreo con el que entro:\n',
  );
  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight mb-1">Eliminar tu cuenta</h1>
      <p className="text-sm text-mute">
        Cómo pedir que borremos tu cuenta de {brand.brandName} y sus datos, también si
        usas la app para iPhone o Android.
      </p>

      <section className="mt-8 space-y-5 text-sm leading-relaxed">
        <h2 className="text-lg font-semibold mt-6">Cómo pedirlo</h2>
        <ol className="list-decimal pl-5 space-y-1">
          <li>
            Escríbenos a{' '}
            <a
              href={`mailto:${brand.privacyEmail}?subject=${asunto}&body=${cuerpo}`}
              className="text-brand"
            >
              {brand.privacyEmail}
            </a>{' '}
            <b>desde el correo con el que entras</b> a {brand.brandName}, para que podamos
            comprobar que la cuenta es tuya.
          </li>
          <li>Indica el nombre de tu negocio.</li>
          <li>Te respondemos por correo para confirmar y te avisamos cuando esté hecho.</li>
        </ol>

        <h2 className="text-lg font-semibold mt-6">Qué se borra</h2>
        <ul className="list-disc pl-5 space-y-1">
          <li>Tu usuario y los de tu equipo.</li>
          <li>La información de tu negocio: nombre, logo, catálogo y configuración.</li>
          <li>
            Los datos de tus clientes: nombre, teléfono, correo, sellos, tarjetas e
            historial de pedidos.
          </li>
          <li>Los dispositivos registrados para recibir notificaciones.</li>
        </ul>

        <h2 className="text-lg font-semibold mt-6">Qué se conserva</h2>
        <p>
          Solo los datos de facturación que la ley nos obliga a guardar, durante el
          plazo que fije la ley. Las copias de seguridad cifradas se renuevan cada 30
          días, así que lo eliminado desaparece también de ellas en ese plazo.
        </p>

        <h2 className="text-lg font-semibold mt-6">Si eres cliente de un negocio</h2>
        <p>
          Si tienes una tarjeta de un negocio que usa {brand.brandName}, pídele a ese
          negocio que borre tus datos, o escríbenos al mismo correo indicando el negocio
          y tu teléfono.
        </p>
      </section>
    </>
  );
}
