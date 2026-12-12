# Ficha de Google Play — Clubify

Borrador para llenar Play Console. Entre paréntesis va el límite de Google y,
al final de cada texto, lo que ocupa. La ficha de Apple está en
[`APP-STORE.md`](APP-STORE.md); la cuenta demo es la misma.

---

## Antes de poder llenar nada

- **La cuenta ya existe** (2026-12-12): es **personal**, a nombre de Jhon
  Arias, y en ella ya está Conecta. La app Clubify todavía no está creada:
  hay que crearla con el paquete `com.soyclubify.app`.
- Por ser cuenta personal, antes de pedir producción hace falta una prueba
  cerrada con **12 testers durante 14 días seguidos**. Los días cuentan desde
  que 12 **aceptan** la invitación, no desde que se envía.
- Las apps nuevas deben apuntar a **API 36** desde el 2026-08-31. `mobile/`
  sigue en Capacitor 6 (API 34): hay que subir a Capacitor 8 antes de la
  primera subida.
- ~~Compras ocultas también en Android.~~ Hecho el 2026-12-12:
  `hidesPurchases()` oculta en las dos apps.
- **Push:** el proyecto de Firebase existe (`clubify-eea5f`), pero sin la app
  Android registrada. Falta registrarla, bajar `google-services.json` a
  `mobile/android/app/` y programar el envío por FCM v1.

## Detalles de la app

| Campo | Valor |
|---|---|
| Nombre (30) | **Clubify** (7) |
| Idioma predeterminado | Español (Latinoamérica) — `es-419` |
| App o juego | App |
| Gratis o de pago | Gratis |
| Categoría | Empresa |
| Correo de contacto | jhonarias888@gmail.com (soyclubify.com no tiene correo: ninguna dirección @soyclubify.com recibe) |
| Sitio web | https://soyclubify.com |
| Política de privacidad | https://soyclubify.com/legal/privacy |

## Descripción breve (80)

> Escanea tarjetas, recibe pedidos al instante y fideliza a tus clientes.

## Descripción completa (4000)

Play no interpreta Markdown: los títulos van en mayúsculas.

> Clubify es el sistema operativo de tu negocio local.
>
> Tarjetas de fidelización en el celular de tus clientes, pedidos por WhatsApp, reservas, catálogo digital y toda tu operación en un solo lugar. Ya lo usan restaurantes, cafeterías, barberías y gimnasios en toda Latinoamérica.
>
> ESCÁNER INTEGRADO
> Registra sellos, visitas y compras apuntando la cámara a la tarjeta del cliente. Lee los códigos de Google Wallet y los QR de la tarjeta digital con el lector nativo del teléfono.
>
> PEDIDOS EN TIEMPO REAL
> Recibe una notificación en cuanto entra un pedido. Confírmalo, márcalo listo o pásalo a domicilio sin salir de la app.
>
> TUS CLIENTES, SIEMPRE A MANO
> Consulta el historial de compras, los cumpleaños de la semana y quiénes llevan tiempo sin volver. La información que necesitas para que regresen.
>
> FIDELIZACIÓN QUE SÍ SE USA
> Tarjetas de sellos, puntos, cupones y membresías que viven en Google Wallet. Sin plásticos y sin apps que tus clientes tengan que instalar.
>
> VARIOS NEGOCIOS, UNA SOLA CUENTA
> Si administras más de un local o trabajas con varias marcas, la app te muestra al entrar solo lo que te corresponde según tu cuenta.
>
> Clubify es una herramienta para negocios que ya tienen una cuenta activa.

*A diferencia de la ficha de Apple, aquí no se menciona que el servicio se
contrata en la web: Google puede leerlo como invitar a pagar fuera de Play.*

## Gráficos

Generados en `mobile/resources/play/`:

| Recurso | Requisito de Google | Archivo |
|---|---|---|
| Icono | 512×512 PNG, ≤1 MB | `icon-512.png` |
| Gráfico de funciones | 1024×500 PNG/JPG sin transparencia | `feature-graphic.png` |
| Capturas de teléfono | 2 a 8, lado mayor ≤ 2× el menor | **pendientes**: tomarlas de la app de Android. Las del iPhone (1320×2868) pasan de esa proporción y muestran la barra de estado de iOS |

---

## Contenido de la app (sección Política)

**Acceso a la app** — Todas o algunas funciones están restringidas. Credenciales
de la cuenta demo: las de `APP-STORE.md`. Instrucciones:

> Clubify is a business management tool for local businesses. Log in with the
> demo account to reach a sample business with anonymized data. The Scanner
> module reads loyalty pass barcodes; a sample QR code is included so the
> reviewer can register a stamp by pointing the camera at it.

**Anuncios** — No contiene anuncios.

**Público objetivo** — 18 años o más. Es una herramienta para negocios.

**Clasificación de contenido** — Cuestionario IARC, categoría *Utilidad,
productividad, comunicación u otro*. Sin violencia, sexo, lenguaje ni compras
digitales. Revisar dos respuestas antes de enviar:

- *Interacción entre usuarios*: el panel tiene chats con clientes → **sí**.
- *Apuestas o sorteos*: los sorteos son promociones del negocio para sus
  clientes, sin dinero real apostado → confirmar cómo lo clasifica el
  cuestionario.

**Seguridad de los datos**

| Pregunta | Respuesta |
|---|---|
| ¿Recopila o comparte datos? | Recopila; no comparte con terceros |
| ¿Cifrados en tránsito? | Sí (todo por HTTPS) |
| Información personal | Nombre, correo, teléfono — de la cuenta y de los clientes que el negocio registra. Finalidad: funcionalidad de la app y gestión de la cuenta. Obligatorios |
| IDs del dispositivo | Token de notificaciones push. Finalidad: funcionalidad de la app |
| Cámara | No se declara: lee el código en el dispositivo, no guarda ni envía la imagen |
| Eliminación de la cuenta | Google pide el enlace aunque las cuentas se creen fuera de la app: https://soyclubify.com/legal/eliminar-cuenta |

**Apps gubernamentales, funciones financieras, salud** — No aplica.
