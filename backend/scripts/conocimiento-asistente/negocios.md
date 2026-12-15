<!--
Base de conocimiento del asistente del panel de negocios.
Sacada del código el 2026-12-14 (pantallas de frontend/src/app/app, textos de
frontend/messages/es.json y reglas del backend). Se carga con
scripts/cargar-conocimiento-asistente.cjs.

Reglas para editarla:
- Escrita para el DUEÑO del negocio. Nombres de menús y botones EXACTOS.
- Sin nombre de marca: la usan todas las marcas (el asistente pone la suya).
- Sin precios, porcentajes de plan ni nada de afiliados.
- «# Categoría [ambos]» = también la ve el mentor de afiliados.
- Si cambias una pantalla, cambia aquí su entrada y vuelve a cargar.
-->

# Primeros pasos [ambos]

## Qué es la plataforma
Es el sistema para negocios locales (cafeterías, restaurantes, barberías, gimnasios, autolavados y más). En un mismo panel tienes:
- Tarjetas de fidelización en Apple Wallet y Google Wallet: sellos, cupón de bienvenida, cashback y VIP por niveles.
- Menú digital o catálogo con pedidos para mesa, para recoger y a domicilio.
- Notificaciones push al wallet del cliente y automatizaciones.
- Reseñas de Google filtradas, carteles QR e InfoLink (mini sitio de enlaces).
- Según lo que tenga activo tu negocio: reservas de mesa, agenda de citas, tarjeta de club, alianzas con empresas y facturación electrónica.

## Cómo está organizado el menú lateral
Arriba está «Panel», el resumen del negocio. Debajo, por grupos:
- «Tarjetas de fidelización»: Tarjetas, Clientes, Escáner, Historial de sellos, Push, Reseña de Google, y, si están activas, Alianzas y Tarjeta de Club.
- «Reservas» (si está activo): Agenda del día, Plano de mesas, Eventos, Reserva online, Informes.
- «Reservas de servicios» (si está activo): Servicios y agenda.
- «Marketing»: QR Menú, QR Mostrador, QR Descuento, QR Reseñas, QR InfoLink.
- «Menú digital» (o el nombre que le diste a tu sección principal): Menú, Menú libro, InfoLink, Traducciones, Pedidos, Analítica.
- «Cuenta»: Equipo de trabajo, Configuración y, según la marca, Referidos.
Lo que depende del rubro o lo activa el equipo de soporte puede no aparecer en todos los negocios.

## Pantallas que no están en el menú lateral
Algunas secciones se abren desde el buscador del panel (Ctrl+K en Windows, ⌘K en Mac) o desde un botón de otra pantalla:
- Automatizaciones: buscador «Automatizaciones», o desde Push → pestaña «⚡ Automatizaciones».
- Mensajes enviados: buscador «Mensajes».
- Suscripción: Configuración → último apartado → botón «Suscripción →».
- Diseño del menú público (logo, colores, estilo): botón «🎨 Configura tu Menú» en la página Menú, o buscador «Mi sitio público».
- Ubicaciones (sedes): buscador «Ubicaciones».
- Promociones del menú: botón «Promociones» en la página Menú.
- Formulario de registro de clientes: botón «Formulario» en Tarjetas.
- Insignias: no tiene enlace; es la dirección /app/badges.

## Primeros pasos recomendados
1. Configuración: revisa el nombre del negocio, el país, la moneda y la zona horaria.
2. «🎨 Configura tu Menú» (desde la página Menú): sube tu logo y elige colores y estilo; termina con «Publicar cambios».
3. Menú: crea tus categorías y productos con «+ Categoría» y «+ Producto».
4. Tarjetas: crea tu primera tarjeta de sellos con «Crear tarjeta».
5. Marketing: descarga el cartel «QR Mostrador» (para que tus clientes saquen la tarjeta) y el «QR Menú», e imprímelos.
6. Equipo de trabajo: invita a quienes van a escanear en caja.

## Cómo contactar al equipo de soporte
Abajo a la derecha del panel está el botón «?» (Ayuda) con preguntas frecuentes. Al final tiene los botones «WhatsApp soporte» y «Email». Usa el equipo de soporte para lo que no puedes hacer tú: activar módulos (reservas, citas, club, alianzas, facturación, varias cartas), configurar un dominio propio, cambiar el subdominio, activar SMS o WhatsApp propios, importar clientes o ampliar límites.

# Tarjetas de fidelización

## Tipos de tarjeta que puedes crear
En Tarjetas → «Crear tarjeta» eliges el tipo:
- Sellos ☕: el cliente acumula un sello por compra y gana un premio al completar el cartón (por ejemplo, 10 sellos = 1 café).
- Cupón 🎟: un beneficio único de bienvenida o de promoción. Al canjearlo, se puede convertir en su tarjeta de sellos.
- Cashback 💰: el cliente gana un porcentaje de cada compra como saldo y lo usa en compras siguientes.
- VIP por niveles 👑: el cliente sube de nivel según lo que gasta, y cada nivel trae sus beneficios.
Si el equipo de soporte los activó también verás: Informativa 🪪 (credencial sin sellos), Alianza con una empresa y Tarjeta de club.
Los tipos antiguos (Puntos, Descuento, Visitas, Híbrida, Regalo) ya no se pueden crear, pero las tarjetas que ya existían siguen funcionando. Para descuentos se usa Cupón.

## Cómo crear una tarjeta paso a paso
Tarjetas → «Crear tarjeta». Son 5 pasos y te mueves con «Siguiente →» y «← Anterior»:
1. Tipo: elige sellos, cupón, cashback o VIP.
2. Plantilla: una de tu rubro o «Desde cero».
3. Configurar: «Nombre de la tarjeta» (obligatorio), sede (o «Todas las sedes»), descripción, recompensa y las reglas del tipo. En sellos: «Sellos requeridos» (1 a 30) y «Monto mínimo por sello». En cashback: el porcentaje y la compra mínima. En VIP: los niveles con su gasto desde y sus beneficios. Al final: fecha de vencimiento.
4. Diseño: color principal (fondo del pase), color secundario, ícono del sello (emoji o imagen propia de hasta 5 MB), fondo del área de sellos, imagen de portada (800×400 px o más), términos y condiciones y casilla de tratamiento de datos.
5. Información: lo que va al reverso del pase (cómo ganar un sello, mensajes al ganar sello o premio, enlaces).
Termina con «Crear tarjeta» y confirma con «Activar». Te lleva a la ficha de la tarjeta.

## Vencimiento de la tarjeta
En el paso Configurar (o en «Editar» de la tarjeta), «Fecha de vencimiento de la tarjeta» tiene tres opciones:
- «Ilimitado»: nunca vence.
- «Plazo definido»: vence en una fecha concreta, que debe ser hoy o posterior.
- «Plazo después de la emisión»: vence N días después de que cada cliente la agrega (1 a 3650 días).
Con la tarjeta vencida el escáner no deja sellar ni canjear y muestra «La tarjeta está vencida desde [fecha]».

## Monto mínimo de compra por sello
En las tarjetas de sellos, «Monto mínimo por sello» hace que el escáner solo dé el sello cuando la compra es igual o mayor a ese valor. Déjalo en 0 si no quieres mínimo. Acepta cualquier valor en tu moneda (por ejemplo, 200 pesos mexicanos o 15.000 pesos colombianos). Si la compra no alcanza, el escáner avisa «Monto mínimo por sello: $X. La compra de $Y no alcanza.»

## Premios intermedios en la tarjeta de sellos
En tarjetas de sellos puede aparecer «🎁 Premios Free (intermedios)»: premios antes de completar el cartón (por ejemplo, en el sello 5). Cada uno tiene número de sello, emoji, texto de máximo 2 palabras y colores. Solo aparece si tu marca lo tiene habilitado.

## Editar una tarjeta que tus clientes ya tienen
Abre la tarjeta y pulsa «Editar». Puedes cambiar nombre, colores, logo, portada, ícono, textos, términos, vencimiento, sellos requeridos, porcentaje de cashback y niveles VIP. Al pulsar «Guardar cambios», los pases instalados y activos se actualizan solos en Apple Wallet y Google Wallet: el cliente no tiene que reinstalar nada.
Lo único que no se puede cambiar es el tipo de tarjeta: para otro tipo, crea una tarjeta nueva.
Si bajas los «Sellos requeridos», nadie pierde sellos: quien ya tenía más los conserva.
Los pases con el cartón completo sin canjear no reciben los cambios de diseño hasta que se canjean.

## Sellos de bienvenida y enlaces por campaña
En «Editar» de una tarjeta de sellos:
- «Sellos al instalar»: con cuántos sellos arranca cada cliente nuevo (0 = vacía; máximo, uno menos que los sellos requeridos).
- «Enlaces UTM (campañas)»: un enlace por canal (Facebook, Instagram…), cada uno con sus propios sellos de bienvenida. Sirve para medir de dónde vienen los clientes.

## Pausar o eliminar una tarjeta
En la ficha de la tarjeta:
- «⏸ Pausar»: nadie nuevo puede inscribirse y el enlace muestra «Tarjeta no disponible», pero los clientes que ya la tienen siguen usándola. «▶ Activar» la reabre.
- Eliminar (desde la lista de Tarjetas): borra también los pases de todos los clientes y los quita de sus wallets. No se puede deshacer.
Las tarjetas de club y de alianzas no se borran desde Tarjetas, sino desde Tarjeta de Club o Alianzas.

## Cómo consigue el cliente la tarjeta
1. Le compartes el enlace de inscripción. Está en la ficha de la tarjeta, en «QR de inscripción» (botones «Copiar» y «QR PNG»), o en el cartel «QR Mostrador» de Marketing.
2. El cliente llena el formulario (nombre, teléfono y lo que tú pidas) y pulsa «Obtener mi tarjeta →».
3. Elige «Añadir a Apple Wallet» o «Añadir a Google Wallet». No instala ninguna aplicación.
Si ese teléfono ya tenía la tarjeta, recupera la misma, con sus sellos. El teléfono debe tener al menos 8 dígitos.
También puedes emitirla a un cliente concreto: ficha de la tarjeta → «Emitir nuevo pase» → eliges al cliente → «Emitir →». Te da su enlace para enviarlo por WhatsApp. No existe emisión masiva a muchos clientes a la vez.

## Formulario de registro de la tarjeta
Tarjetas → botón «Formulario». Siempre se piden nombre y teléfono. «Correo electrónico» y «Cumpleaños» pueden ser «Obligatorio», «Opcional» o «No pedir». Con «Agregar casilla» puedes sumar hasta 8 preguntas propias (texto, número, fecha o lista de opciones). Termina con «Guardar formulario»; los clientes lo ven en unos minutos.
Si quieres enviar saludos de cumpleaños, pide el cumpleaños aquí.

## Logo de las tarjetas
Tarjetas → «Configura tu logo». Es el logo del encabezado de TODAS tus tarjetas en el wallet. Usa un PNG con fondo transparente: con fondo blanco se ve un cuadro blanco. Al cambiarlo, los pases activos se actualizan solos.

# Escáner y sellos

## Cómo sumar un sello con el escáner
Menú lateral → «Escáner». Se puede instalar en el celular como aplicación («Instalar») y la sesión dura 6 horas.
1. Apunta la cámara al código QR o de barras del pase del cliente. Si la cámara no sirve, escribe el código (empieza por CLB-) y pulsa «Verificar».
2. En una tarjeta de sellos pulsa «Confirmar compra y agregar sello», escribe el «Monto de la compra» y confirma con «Confirmar y agregar sello».
3. Si fue un regalo sin compra, usa «¿No hubo compra? Regálalo» → «☕ Cortesía» o «🎂 Fecha especial».
El monto sirve para tus estadísticas: 1 compra = 1 sello.
También puedes sumar sellos desde la ficha del cliente con «+ Sumar sello».

## Por qué no me deja dar otro sello
- Tope diario: por defecto, 1 sello por cliente cada 24 horas. Aparece «Este cliente ya recibió un sello hoy». Lo cambias en Configuración → «🎯 Sellos por día» → «Máximo / día» (1 a 20) → «Guardar máximo».
- Falta el monto: en sellos se exige el valor de la compra («Monto de compra requerido»), salvo que lo marques como cortesía o fecha especial.
- La compra no alcanza el «Monto mínimo por sello» de la tarjeta.
- El cartón ya está lleno: primero hay que canjear el premio.
- La tarjeta está vencida.
- Las tarjetas de club, alianza e informativas no llevan sellos.

## Sumar varios sellos en una compra grande
En el escáner o en la ficha del cliente, «Más sellos» suma de 2 a 30 de una vez y pide el monto de la compra. Si te pide un PIN, ese PIN lo da el equipo de soporte. Un pase nunca pasa de los sellos requeridos.

## Canjear el premio
Cuando el cartón está completo, en el escáner pulsa «Redimir» (o en la ficha del cliente «🎁 Canjear»). Se descuentan los sellos del cartón y los que sobren se conservan. Si no deja, el cartón no está completo o la tarjeta está vencida.
Cupones: «Redimir cupón». Un cupón se usa una sola vez («Este cupón ya fue redimido»), salvo que se haya configurado como «Indefinido».

## Cashback y VIP en el escáner
- Cashback: «💰 Sumar cashback» con el «Monto compra» (el sistema calcula el porcentaje) y «🎁 Canjear saldo» con el «Monto a usar». No tiene tope diario.
- VIP por niveles: «🛍 Registrar compra». Muestra el nivel actual del cliente; sube solo según lo que lleva gastado.

## Quitar un sello por error
- Desde la ficha del cliente: en su tarjeta, «Quitar un sello (corrección)».
- Desde el escáner: «− Restar sello» (solo si tu marca lo permite).
- Desde la ficha de la tarjeta: «−1 sello» en la fila del cliente.
Todo queda registrado en «Historial de sellos».

## Historial de sellos
Menú lateral → «Historial de sellos». Muestra los últimos 200 movimientos: fecha, cliente, acción (+ sellos, − sellos, ajuste, canje), quién lo hizo (empleado, automático por pedido, automático por regla) y el motivo (cortesía, fecha especial, escaneo en caja, canje). Toda corrección manual queda auditada. Algunas marcas lo tienen apagado.

## Los sellos no se ven en el wallet del cliente
Causas más comunes:
1. El cliente nunca guardó el pase en su wallet o lo borró. En Clientes, el segmento «Sin instalar» muestra quiénes tienen tarjeta pero no la descargaron.
2. El wallet todavía no se ha refrescado. En la ficha del cliente, en su tarjeta, pulsa «🔄 Refrescar Apple/Google Wallet»: el aviso dice si el pase está instalado («Apple: N dispositivos», «Google: actualizado») o no («no instalado»).
3. El cartón está completo sin canjear: ese pase no recibe cambios de diseño hasta el canje.
Si el cliente perdió el celular o borró el pase, envíale de nuevo su enlace desde su ficha: recupera los mismos sellos.

# Clientes

## La sección Clientes
Menú lateral → «Clientes». Puedes buscar por nombre, correo o teléfono, filtrar por sede, por quién escaneó y por actividad (7, 30 o 90 días), y ordenar por recientes, A→Z o día de cumpleaños.
Los segmentos rápidos son: «Nuevos 7d», «VIP» (3 o más pedidos; no es la tarjeta VIP), «Recurrentes» (2 o más pedidos), «Sin tarjeta», «Sin instalar», «Inactivos 30d+» y «Cumple este mes».
Los segmentos sirven para ver, exportar y lanzar una «Campaña WhatsApp» (abre un chat por cliente). El push masivo no se segmenta por estos grupos: se envía por tarjeta.

## Crear, editar o corregir un cliente
- Nuevo: Clientes → «Nuevo cliente» → nombre, correo, teléfono, cumpleaños → «Guardar».
- Corregir datos: abre la ficha del cliente → «Editar» → nombre, correo, teléfono (con selector de país) y cumpleaños (día y mes). Si otro cliente ya tiene ese teléfono, el sistema te avisa.
En la ficha también tienes tags, notas internas, sus tarjetas, sus pedidos, la actividad de sellos y su nivel.

## Clientes duplicados
En Clientes, el enlace «Posibles duplicados» agrupa clientes con el mismo correo o el mismo teléfono escrito distinto. Pulsa «Fusionar este grupo →» o «Conservar». También puedes fusionar desde una ficha con «🔗 Fusionar otro cliente aquí».
Fusionar no se puede deshacer: pasa pedidos, tarjetas, sellos y mensajes al cliente que queda y borra el duplicado.

## Importar clientes desde Excel
Hoy el panel no tiene opción para importar clientes desde Excel o CSV. Si necesitas cargar tu base, escríbele al equipo de soporte.

## Exportar clientes
Clientes → «⤓ Exportar ▾»: «Excel: clientes y sellos», «CSV: solo clientes» o «CSV: solo sellos». En Configuración también está «Descargar mis datos (JSON)».

## Eliminar un cliente
En su ficha → «Eliminar» y escribe ELIMINAR para confirmar. Se borran su tarjeta del wallet, sus sellos o saldo, sus pedidos y sus mensajes. No se puede deshacer.

# Push y automatizaciones

## Cómo enviar una notificación push
Menú lateral → «Push».
1. «Tarjeta (opcional)»: todas tus tarjetas o una en particular.
2. «Título» (máximo 64 caracteres) y «Mensaje» (máximo 200).
3. «Cuándo enviar»: «📤 Ahora», «📅 Fecha» (programada) o «🔁 Recurrente» (días de la semana y hora).
4. «Enviar», «Programar» o «Crear recurrencia».
Llega a todos los clientes de esa tarjeta que tengan el pase guardado en su wallet. En «📋 Plantillas» hay textos listos de remarketing y días especiales.
Para un solo cliente: en su ficha → «Push».

## Por qué un push no le llegó a alguien
El push solo llega a quien tiene el pase guardado en Apple Wallet o Google Wallet. No les llega a los clientes del segmento «Sin instalar» ni a los pases con el cartón completo sin canjear. Si el envío dice 0 destinatarios, es por eso.
El envío sigue en segundo plano aunque cierres la pantalla: no lo repitas, o les llegará dos veces.

## Logo de las notificaciones push
Push → «🔔 Logo para notificaciones push» → «Subir logo». Imagen cuadrada en PNG, JPG o WEBP. Si no subes uno, se usa el logo de las tarjetas.

## Envíos programados y recurrentes
En Push, «🗓️ Envíos programados» permite «Editar» o «Cancelar» antes de que salgan. «🔁 Recurrencias programadas» permite «⏸ Pausar», «▶ Reactivar» o «Eliminar». «📜 Historial de envíos» muestra los últimos 100. Lo programado sale con unos minutos de margen.

## Saludo de cumpleaños
Usa una automatización, no un push masivo: el push masivo le llega a todos. Ve a Automatizaciones → «Plantillas» → «Saludo de cumpleaños» → «Activar →». Sale a las 8:00 a. m. hora del negocio y solo al cumpleañero. Para que funcione, el cliente debe tener el cumpleaños registrado (pídelo en el «Formulario» de Tarjetas o cárgalo en su ficha) y el pase guardado en su wallet.

## Automatizaciones (reglas simples)
Se abren con el buscador del panel → «Automatizaciones». Solo el dueño puede entrar.
- La forma más fácil es «Plantillas»: Bienvenida al inscribirse, Cerca de la recompensa, Premio listo para canjear, Saludo de cumpleaños, Reactivación 30 días y Gracias post-canje. Pulsa «Activar →».
- «Nueva regla»: eliges «Cuando ocurra...» (cliente recibe tarjeta, sello agregado, cerca del premio, tarjeta completada, premio canjeado, cupón redimido, cliente inactivo X días, cumpleaños, pedido recibido, confirmado o entregado) y la acción («Enviar push a Wallet» o «Sumar sellos»). Termina con «Guardar».
- Cada regla se puede «Editar», «Pausar» o «Eliminar», y muestra cuántas veces se ha ejecutado.

## Flujos de automatización (constructor visual)
En Automatizaciones → «Workflows». Son secuencias: un evento que las inicia, esperas, condiciones y mensajes.
1. «+ Crear automatización» → «Desde cero» o «Desde una plantilla».
2. Elige qué inicia el flujo (nueva tarjeta, sello, cerca del premio, tarjeta completada, premio canjeado, cupón, cumpleaños, cliente sin visitar X días, eventos de pedidos).
3. Agrega pasos: «Esperar», «Enviar push», «Enviar SMS», «Enviar WhatsApp», «Condición» (ramas Sí/No) y «Finalizar». Puedes usar el nombre del cliente, la tarjeta, el premio y los sellos que le faltan.
4. «Guardar» (no lo activa) y después «Activar». Si algo falta, te muestra qué corregir con «Ir al paso →».
Solo entran los clientes que cumplan el evento desde que lo activas. «Pausar» congela a quienes ya están dentro. En la pestaña «Historial» ves quién está en cada paso y por qué no se envió un mensaje.

## Reglas y límites de los flujos
- Máximo 3 mensajes de flujos por cliente al día, y nunca el mismo texto dos veces en 24 horas.
- Los mensajes solo salen entre las 8:00 a. m. y las 9:00 p. m. hora del negocio; si un paso cae fuera, espera a las 8:00.
- Push: título de máximo 40 caracteres y cuerpo de máximo 180. SMS: máximo 480 caracteres.
- SMS y WhatsApp solo están disponibles si tu negocio tiene línea propia; si no, aparece «Tu negocio aún no tiene línea propia para SMS o WhatsApp». Esa línea la activa el equipo de soporte.
- Si el flujo empieza cuando el cliente recibe la tarjeta, solo se puede escribir por push, y el primer mensaje espera a que el pase esté en su wallet.
- «Cliente cerca del local» y «Fecha específica» todavía no están disponibles en los flujos.
- Si tienes una regla simple y un flujo con el mismo evento, el cliente recibe los dos mensajes.

## Ver los mensajes enviados
Buscador del panel → «Mensajes». Muestra los últimos 100 mensajes (WhatsApp, SMS y push) con su estado y el cliente. Es solo para consultar: desde aquí no se envían mensajes.

# Reseñas de Google

## Cómo funciona la reseña filtrada
Compartes tu enlace de reseñas o el cartel «QR Reseñas». El cliente califica de 1 a 5 estrellas: con 4 o 5 estrellas lo enviamos a dejar su reseña en Google; con 1 a 3 estrellas su comentario te llega en privado, al panel, y no se publica.

## Configurar el enlace de Google
Menú lateral → «Reseña de Google» → «🔗 Tu link de Google Reviews» → «Configurar». El enlace se saca de tu Perfil de Empresa de Google → «Pide más reseñas» → «Compartir formulario». Solo se aceptan enlaces de Google (g.page, maps.app.goo.gl, search.google.com).
Si no está configurado, los clientes felices ven un aviso pero no pueden ir a Google: es la causa más común de «no me llegan reseñas».
Después comparte el enlace de «📣 Link para compartir con tus clientes» («📋 Copiar», «⬇ QR»).

## Feedback privado y varias sedes
En Reseña de Google ves el promedio, cuántos fueron a Google, el feedback privado y los sin leer («✓ Marcar leído»). Con «🏢 Gestionar sedes» configuras hasta 20 sedes, cada una con su enlace de Google. «💬 WhatsApp para feedback» muestra un botón para que el cliente insatisfecho te escriba.

# Club y alianzas

## Tarjeta de Club
Es una suscripción que el cliente te paga a ti: cada mes recibe un cupo de beneficios (por ejemplo, 10 cafés), que se renueva el día 1 y no se acumula. El cobro lo haces tú, por fuera de la plataforma. Si no aparece en el menú, pídele al equipo de soporte que la active.
- Crear: Tarjeta de Club → «Nuevo plan»: nombre, qué recibe, cuántos al mes, precio de referencia, cada cuánto puede usarlo (máximo al día y espera entre usos) y cómo se prorratea si entra a mitad de mes.
- Socios: «Ver socios» → «Dar de alta» (por teléfono o nombre) → «Dar de alta y generar QR». Puedes pausar, reactivar o dar de baja.
- Consumo: con el escáner, botón «Consumir».

## Alianzas con empresas
Los empleados de una empresa aliada reciben un beneficio permanente en tu local. Si no aparece en el menú, pídele al equipo de soporte que la active.
- «Nueva alianza»: empresa, beneficio (% de descuento, descuento en dinero, 2x1, gratis u otro), cuántas veces lo puede usar cada persona, hasta cuándo dura y cómo compruebas que trabaja ahí (código de la empresa, lista que cargas, o cualquiera con el enlace).
- Cada alianza tiene un enlace para los empleados y otro privado para la empresa, con el que enciende o apaga beneficios y da de baja a quien se va. El beneficio necesita los dos interruptores encendidos: el tuyo y el de la empresa.
- El beneficio se aplica con el escáner, no con sellos.
- Por defecto puedes tener 3 alianzas a la vez; para más, escríbele al equipo de soporte.

## Insignias y niveles del cliente
En /app/badges («Insignias») creas insignias que el cliente gana por primera visita, número de escaneos, cartones completos, días seguidos, cashback acumulado, cumpleaños o porque tú se la das. Cada escaneo suma puntos de experiencia y el cliente sube de nivel: Bronce, Plata, Oro, Platino y Diamante.
Los niveles VIP con beneficios por lo que gasta son otra cosa: el tipo de tarjeta «VIP por niveles».

# Menú y catálogo

## Crear un producto
Menú → «+ Producto»:
1. Nombre y categoría (o «— Sin categoría —»).
2. «Tipo de precio»: «🏷 Precio fijo» o «📊 Rango» (mínimo y máximo).
3. Descripción, imagen y etiquetas («Nuevo», «Popular», «Promo», «Oferta», «2x1», «Agotado» salen con color).
4. «⭐ Destacar como Recomendado» si quieres que salga arriba.
5. Dónde se ve: «Disponible en menú mesa» y/o «Disponible en menú delivery».
6. Opcional: inventario, variantes y extras.
7. «✓ Guardar».
Los cambios tardan hasta 3 minutos en verse en el menú público.

## Categorías y subsecciones
Menú → «+ Categoría». En cada categoría puedes:
- Arrastrarla para cambiar el orden.
- ＋ Agregar subsección.
- 👁 Ocultarla del menú público sin borrarla.
- 🎨 Diseñar su portada.
- 🔔 Ponerle un aviso emergente (popup).
- Renombrarla con el lápiz.
- Eliminarla con la papelera. Ojo: eliminar una categoría borra también todos sus productos. Si solo quieres esconderla, usa 👁.

## Variantes (tamaños, tallas, porciones)
En el producto, «Variantes (Tamaños)». El nombre del grupo se puede cambiar (talla, porción, sabor…). Con «+ Variante» agregas opciones. En «Precio de las opciones» eliges «Suman al precio base» o «Cada una su precio propio». En el primer modo puedes limitar cuántas variantes se eligen.

## Adicionales o extras
En el producto, «Extras»: marcas adicionales de tu biblioteca o creas uno con «+ Extra». También puedes limitar cuántos extras se eligen por producto.
La biblioteca está en Menú → «+ Adicionales». Si editas el nombre o el precio de un adicional ahí, se actualiza en todos los productos que lo tienen y te dice en cuántos. Si lo eliminas, también se quita de esos productos.
Si un producto no se actualizó, es porque en ese producto el extra se editó a mano con otro nombre o precio y ya no coincide con la biblioteca: corrígelo en el producto.

## Productos sin stock o que desaparecieron
- En la tabla del Menú, el interruptor «Visible» / «Oculto» muestra u oculta un producto.
- Si llevas inventario («Llevar control de stock»), cada pedido descuenta. Al llegar a 0 el producto se oculta solo; al reponer stock NO vuelve a aparecer: tienes que activarlo en «Visible».
- Si un producto no se ve, revisa: que esté «Visible», que tenga marcado mesa o delivery (si no, sale «⚠️ Sin menú»), que su categoría no esté oculta y, si tienes varias cartas, que esté en la carta de esa sede.

## Fotos de productos
Formatos JPG, PNG, WebP, AVIF o GIF. El producto se recorta en cuadrado y debe pesar máximo 3 MB después del recorte. Las fotos HEIC del iPhone no se aceptan: en el iPhone ve a Ajustes → Cámara → Formatos → «Más compatible», o envíate la foto por WhatsApp y súbela desde ahí. Con la imagen cargada tienes «Ajustar», «Cambiar» y «Quitar».
Otros límites: portadas 8 MB, logo 2 MB, promociones 5 MB, páginas del menú libro 15 MB, imágenes de avisos emergentes (popups) 20 MB. Aunque se acepten pesadas, recomendamos imágenes livianas (menos de 1 MB) para que el menú y los avisos abran rápido en el celular.
Si en Safari (iPhone o Mac) la imagen no sube ni se ve que cargue, recarga la página e inténtalo de nuevo; si sigue igual, escríbele al equipo de soporte con una captura.

## Interruptores del menú público
En la parte de arriba de Menú:
- «🛒 Pedidos delivery: ON» / «📋 Delivery informativo»: con informativo, el cliente ve el menú pero no puede añadir al carrito.
- «🛍 Recoger»: permite pedir para recoger.
- «💲 Mostrar precios»: muestra u oculta los precios.
- «🎁 Promociones»: muestra la pestaña de promociones.
- «🍽 Mesa»: ofrece la opción de pedir a la mesa.
- «📅 Pedidos agendados»: permite programar domicilios y recogidas.
- «💳 Pagos»: métodos aceptados (efectivo, tarjeta, transferencia, otro). Siempre debe quedar al menos uno.

## Enlaces del menú: mesa y delivery
En Menú, la tarjeta «Links públicos» tiene dos enlaces:
- «Menú Mesa»: informativo, para leer el menú en la mesa, sin carrito.
- «Menú Delivery»: con carrito, para hacer pedidos.
Ambos con «📋 Copiar» y «↗ Abrir». Con 2 o más sedes aparecen enlaces por sede.

## Varias cartas (una por sede u oficina)
Si el equipo de soporte te activó varias cartas, en Menú verás «+ Nueva carta». Puedes copiar los productos de otra carta: quedan sincronizados en nombre, precio, foto, variantes y extras, mientras que cada carta conserva su visibilidad, su orden y su stock. A cada carta le asignas una sede («Sede que usa esta carta:»); una carta sin sede funciona como carta de oficina. Al editar, el sistema te pregunta si el cambio va en todas las cartas o solo en la actual. La carta principal no se puede borrar. Para más cartas de las permitidas, escríbele al equipo de soporte.

## Promociones del menú
Menú → «Promociones» → «Nueva promoción»: nombre, descripción, foto, precio regular (sale tachado) y precio promo. En «Opciones avanzadas» eliges el tipo (% descuento, $ descuento, 2x1, combo, producto gratis), el subtotal mínimo, los días de la semana y la vigencia. Para que se vean, activa «🎁 Promociones: SÍ» en Menú.

## Menú libro
Menú lateral → «Menú libro»: un menú tipo revista que se hojea. Activa «Activar menú libro en el público», sube las páginas como imágenes (hasta 15 MB cada una) o un PDF (hasta 20 MB y 40 páginas) y elige la dirección del deslizamiento. Puedes tener hasta 3 libros, cada uno con su QR («⬇ Descargar PNG»). Si está activo pero sin páginas, el cliente ve el menú digital.

## Traducciones del menú
El menú se traduce solo al inglés y al portugués cuando lo abre un cliente extranjero. En «Traducciones» puedes revisar y corregir: «✨ Generar con IA», editar a mano y «Guardar». Tu traducción manual se respeta siempre; si después cambias el texto en español, queda marcada como desactualizada para que la revises.

## Edité el menú y no se ve el cambio
El menú público tarda hasta 3 minutos en mostrar los cambios. Espera y recarga. Si cambiaste el diseño en «🎨 Configura tu Menú», confirma que pulsaste «Publicar cambios».

# Pedidos

## Cómo funciona el tablero de pedidos
Menú lateral → «Pedidos». Es un tablero con cuatro columnas: «Nuevos», «Confirmados», «Listos» y «Entregados». Cada pedido avanza con sus botones: «Confirmar» → «Marcar listo» → «Entregado». También puedes arrastrarlo a cualquier columna, hacia adelante o hacia atrás (por ejemplo, de «Nuevos» directo a «Entregados», o devolverlo a «Confirmados» si lo marcaste listo por error). Al cliente solo se le avisa la primera vez que el pedido llega a cada paso: moverlo de ida y vuelta no le manda mensajes repetidos ni le da otro sello.
Cada tarjeta muestra el tipo (🥡 Recoger, 🍽 Mesa, 🛵 Domicilio) y el estado del pago.
Arriba tienes el buscador, el filtro por sede, el rango (Hoy, 7d, 30d), «🔔 Sonido», «🍳 Modo cocina», «📋 Historial», «📅 Pedidos agendados», «⤓ CSV» y «+ Nuevo pedido».

## Cancelar un pedido
El botón «Cancelar» del tablero no pide confirmación, y un pedido cancelado no se puede reabrir ni mover de columna. Un pedido que ya está en «Entregados» no se puede cancelar. Desde el detalle del pedido sí pregunta antes. Los cancelados salen del tablero y se consultan en «📋 Historial».

## Aviso de pedido nuevo
- En el panel: suena y aparece «🔔 Nuevo pedido». Si no suena, revisa que «🔔 Sonido ON» esté activo en ese dispositivo y toca la página una vez (el navegador bloquea el audio hasta que interactúas).
- Por SMS: en Configuración → «Números de los pedidos», llena «Número que recibe el aviso del pedido» y marca «Avisarme por SMS de cada pedido nuevo». Si llenas ese número, recibe los pedidos de todas las sedes.

## Pantalla de cocina
En Pedidos → «🍳 Modo cocina». Columnas «Nuevos», «En cocina» y «Listos para entregar», con los botones «Aceptar», «Listo» y «Entregado». La tecla F pone pantalla completa y ESC sale. Siempre suena con los pedidos nuevos. Los pedidos se ponen de color cuando se demoran.

## Crear un pedido a mano
Pedidos → «+ Nuevo pedido»: busca al cliente o usa «Mostrador», agrega productos, elige el estado inicial y el pago, y opcionalmente la mesa, una nota interna y el valor del domicilio.

## Sello de fidelidad en los pedidos
- Domicilio: al marcar «Entregado» desde el tablero, el sistema pregunta «¿Sumas el sello de fidelidad a este pedido?». Desde el detalle del pedido, la pantalla de cocina o el portal de domicilios no pregunta: ahí el sello se da aparte, desde el escáner o desde la ficha del cliente.
- Mesa y recoger: el sello solo es automático si la tarjeta tiene activado el sello automático por pedido.
- No se puede sumar si el pedido no tiene cliente, está cancelado, ya tenía sello o no tienes una tarjeta de sellos activa.

## Pedidos agendados
Actívalo en Menú → «📅 Pedidos agendados: ON» → «⚙ Ajustes»: anticipación mínima (por defecto 48 horas) y hasta cuántos días adelante (por defecto 30). Solo aplica a domicilio y para recoger. Las horas se ofrecen cada 30 minutos dentro de tu horario de domicilios. En Pedidos, «📅 Pedidos agendados» los filtra por hoy, mañana o los próximos 7 días.

## Horario de domicilios
Configuración → «🕒 Horarios de domicilio»: «Recibo pedidos a cualquier hora» o «Solo en ciertos horarios» (los rangos pueden pasar la medianoche) → «Guardar». Fuera del horario, el cliente no puede pedir a domicilio salvo que agende.

## Los clientes no pueden hacer pedidos
Revisa en Menú que esté «🛒 Pedidos delivery: ON» y no «📋 Delivery informativo»; que estés dentro de tu horario de domicilios (Configuración → «🕒 Horarios de domicilio»); que los productos estén «Visible» y marcados para delivery; y que tengas al menos un método de pago activo.

## Pedidos de oficina
Si tienes una carta sin sede (carta de oficina), su cartel QR («🏢 Cartel para una oficina» en QR Menú) permite pedir con carrito sin escribir dirección: el pedido te llega con el nombre de la oficina y no genera seguimiento de domiciliario.

## Historial y exportación de pedidos
Pedidos → «📋 Historial»: busca por nombre, teléfono o código, filtra por fechas y estado (incluidos los cancelados) y descarga en CSV. Muestra hasta 200 resultados. La analítica completa está en «Analítica».

# Domicilios

## Empresa de domicilios
Si trabajas con una empresa de domicilios vinculada a tu negocio, cada pedido a domicilio le aparece cuando lo marcas como «Listo». No aplica a pedidos para recoger, en mesa ni de oficina. La vinculación con la empresa la hace el equipo de soporte. En el detalle del pedido tienes «💬 Chat del domicilio» para hablar con la empresa.

## Portal de la empresa de domicilios y su flota
La empresa entra a su «Portal de domicilios», donde ve los domicilios disponibles («Tomar este domicilio»), asigna una moto con el tiempo estimado y avanza los estados: Moto asignada → Recogido → En camino → Entregado.
En «🛵 Mi flota» registra cada moto (placa, conductor y teléfono). Al marcar un domicilio como entregado, el pedido del negocio también queda entregado. Cancelar el domicilio no cancela el pedido del negocio.

## Enlace personal del domiciliario
El domiciliario no necesita usuario ni contraseña. La empresa, en «Mi flota» → «🔗 Enlace del domiciliario», pulsa «Generar enlace» y se lo envía con «Enviar por WhatsApp». Con ese enlace el domiciliario ve sus domicilios, abre la dirección en Maps o Waze, llama o escribe al cliente y marca «Ya lo recogí», «Voy en camino» y «Entregado».
Si dice «Este enlace ya no funciona», la empresa generó uno nuevo o lo revocó: debe enviarle el enlace nuevo. Si la moto está desactivada, el enlace no funciona.

# Sitio público, InfoLink y QR

## Logo, colores y estilo del menú público
Menú → «🎨 Configura tu Menú» (o el buscador del panel → «Mi sitio público»). Ahí cambias el logo (cuadrado, mínimo 400×400 px, PNG transparente o JPG), la descripción corta, el estilo (Clásico, Grid, Carruseles, Limpio, Compacto, Fondo oscuro, Secciones premium), el fondo, los colores, el botón de WhatsApp e Instagram, los popups y los bloques del sitio.
Nada se guarda hasta que pulsas «Publicar cambios». Si el «Estado» está en «Borrador», el sitio no se ve.
Solo el dueño puede entrar a esta pantalla.

## Favicon (ícono de la pestaña)
El negocio no sube un favicon aparte: el ícono de tu menú público se genera solo a partir de tu logo. Para cambiarlo, cambia el logo en «🎨 Configura tu Menú».

## Subdominio y dominio propio
Tu negocio tiene un subdominio con tu nombre corto (el slug). Ese nombre queda fijo desde la creación: para cambiarlo, escríbele al equipo de soporte. Cambiar el «Nombre del negocio» en Configuración no cambia el subdominio.
Tu sitio funciona con el dominio de la plataforma y no tienes que configurar nada: no necesitas comprar un dominio. Si quieres personalizarlo con un dominio propio (por ejemplo, tunegocio.com), escríbenos en el grupo o al WhatsApp que aparece en nuestra página oficial. Con dominio propio, la página principal muestra tu InfoLink y el enlace de reservas usa tu dominio.

## InfoLink
Menú lateral → «InfoLink». Es una página tipo «link en la biografía» con tus botones (WhatsApp, menú, redes, ubicación, etc.). «Nuevo link» para crear uno; cada uno se puede editar, pausar, duplicar o eliminar, y muestra sus visitas. Guarda con «Guardar». Los cambios pueden tardar hasta 3 minutos en verse.

## Carteles QR para imprimir
Menú lateral → grupo «Marketing». Cada cartel tiene un editor (textos, formas, imágenes y plantillas) con «Guardar diseño» y «Descargar» en PNG, JPG o PDF; para imprenta elige 300 DPI o «PDF para imprenta · CMYK».
- «QR Menú»: el menú de mesa o de delivery; con varias cartas, eliges la carta o una oficina.
- «QR Mostrador»: para que el cliente saque tu tarjeta de fidelización.
- «QR Descuento»: abre el menú con un código promocional. El cartel no crea el descuento: créalo también en Promociones.
- «QR Reseñas»: la reseña filtrada de Google. Antes configura tu enlace en «Reseña de Google».
- «QR InfoLink»: tu InfoLink.
Los QR siguen funcionando aunque cambies el menú. En algunas marcas los carteles vienen listos y solo se descargan.

## Ubicaciones o sedes
Se abren con el buscador del panel → «Ubicaciones». Para agregar una: busca tu negocio en el mapa («📍 Encontrá tu negocio en el mapa»), llena el nombre del local, la dirección, el WhatsApp de pedidos de la sede, el administrador de sede (recibe las alertas de reseñas negativas), el radio para avisos por cercanía y si permite reservas. Termina con «Agregar ubicación».
La cantidad de sedes depende de tu plan; para más, escríbele al equipo de soporte. Con 2 o más sedes aparecen los enlaces por sede en el Menú y el filtro de sede en Pedidos.

## Analítica
Menú lateral → «Analítica». Rango de 7, 30 o 90 días: embudo de pedidos, embudo de fidelización, embudo de clientes (tasa de recurrencia), pedidos e ingresos por día y mapa de calor de cuándo te piden más. «⤓ Descargar» para Excel o CSV.
Los negocios que solo usan InfoLink ven «Estadísticas»: visitas, clics, escaneos y WhatsApp de sus InfoLinks en los últimos 30 días.

# Reservas de mesa

## Activar reservas de mesa
El grupo «Reservas» del menú lateral aparece cuando el equipo de soporte activa el módulo para tu negocio. Si no lo ves, pídeselo.

## Agenda del día y nuevas reservas
Reservas → «Agenda del día». Ves las reservas de hoy, los comensales esperados, la ocupación y las ausencias, con filtro por turno y sede.
- «+ Nueva reserva»: nombre, teléfono, personas, hora, zona y notas → «Crear reserva». Queda confirmada.
- «🚶 Walk-in» (cliente que llega sin reserva): nombre, personas y mesa → «Sentar walk-in».
- Cada reserva cambia de estado con «Cambiar estado»: Pendiente, Confirmada, Sentada, Completada, Cancelada o Ausente.
Al pasar una reserva a «Sentada» se da un sello si el cliente tiene teléfono y tienes una tarjeta de sellos activa.
Cada reserva ocupa 90 minutos. Si no hay cupo, el sistema avisa cuántos lugares quedan.

## Avisos de reservas
Las reservas le avisan al negocio, no al cliente: el cliente no recibe confirmación automática, así que tu equipo debe confirmarle por su cuenta. El aviso llega al número de Configuración → «Número receptor de reservas» (si está vacío, al WhatsApp general). Pruébalo con «Enviar prueba». El día anterior también te llega un recordatorio de las reservas.
Si no llega el aviso, revisa que el número esté guardado; si con «Enviar prueba» sale un error, escríbele al equipo de soporte.

## Plano de mesas
Reservas → «Plano de mesas». En modo «Editor» creas las mesas («+ Mesa»: número, capacidad, forma, sede y zona) y las zonas (salón, terraza, barra, privado), y las arrastras a su lugar. En modo «Operación» tocas una mesa para «Sentar cliente», «Liberar mesa» o «⏸ Bloquear mesa». Las mesas bloqueadas no cuentan para el cupo. Si las mesas aparecen apiladas en una esquina, pasa al modo Editor y arrástralas.

## Eventos
Reservas → «Eventos» → «+ Nuevo evento»: nombre, descripción, fecha, horario, cupo, precio (0 = gratis), imagen y estado. Con el evento «Publicado» aparece su «Enlace de invitación» con QR, y quien lo abre aparta su cupo. También puedes agregar asistentes a mano con «+ Agregar asistente». No se puede pasar del cupo.

## Reserva online
Reservas → «Reserva online». Te da el enlace público para que los clientes reserven («Copiar», «Abrir»). Configura los «Horarios disponibles» (plantillas almuerzo, cena o completo, o uno por uno), los días que aceptas reservas y las observaciones que el cliente lee antes de reservar. Grupos de 1 a 20 personas. Solo se ofrecen las sedes que permiten reservas.

## Informes de reservas
Reservas → «Informes»: reservas, completadas, ausencias y cancelaciones en 7, 30 o 90 días, horarios más pedidos, personas por día de la semana, zonas más usadas y canal de origen.

# Citas y servicios

## Activar la agenda de citas
El grupo «Reservas de servicios» → «Servicios y agenda» aparece cuando el equipo de soporte activa el módulo para tu negocio (barberías, spas, estética, consultorios). Arriba de la pantalla está «🔗 Link para tus clientes», el enlace para que agenden solos.

## Agregar servicios desde el catálogo
Servicios y agenda → pestaña «Servicios» → bloque «Desde tu catálogo»: marca los productos o servicios de tu catálogo que se pueden agendar, pon la duración y pulsa «Agregar N servicios». El nombre y el precio salen del catálogo y se actualizan solos cuando los cambias allá (salen con la etiqueta «Del catálogo»). La duración de cada uno se ajusta en su fila (entre 5 y 720 minutos).
Si un servicio no está en el catálogo, usa «O crea uno a mano»: nombre, minutos y precio → «+ Agregar servicio».
Si borras el producto del catálogo, el servicio se desactiva pero conserva sus citas.

## Profesionales
Pestaña «Profesionales» → nombre → (si tienes varios servicios, toca los que NO hace para quitarlos) → «+ Agregar». Después, en cada profesional tocas los servicios para asignárselos o quitárselos (✓ = lo hace). También puedes hacerlo desde la pestaña «Servicios»: debajo de cada servicio aparecen tus profesionales para marcar quién lo hace. Cada profesional debe hacer al menos un servicio. Si tienes un solo servicio, todos tus profesionales lo hacen: crea más servicios para repartirlos. Con profesionales, cada uno tiene su horario y el cliente elige con quién; sin profesionales, la agenda es una sola para el negocio.
Si sale «Ningún profesional realiza este servicio», asígnaselo a alguien en esta pestaña.

## Horarios de atención
Pestaña «Horarios»: por cada día agregas franjas con «+ franja». Para cerrar a mediodía usa dos franjas (por ejemplo, 8:00–12:00 y 14:00–18:00). «⧉ Copiar a…» copia un día a toda la semana, de lunes a viernes o al fin de semana. Termina con «Guardar horarios». Un día sin franjas queda «Cerrado».
Si tienes profesionales, arriba a la derecha eliges «Horario general (todos)» o un profesional. El horario general aplica a todos los profesionales que no tengan horario especial. Para que uno trabaje en otros días u horas, elígelo y toca «Darle horario especial a …»: empieza con una copia del general, lo ajustas y guardas. Para quitárselo, «Volver al horario general». Si un profesional no va a atender, desactívalo en «Profesionales».
En «Días cerrados / excepciones» marcas festivos o vacaciones con «Marcar cerrado»; aplica a todo el negocio.
Los horarios se ofrecen encadenados según la duración del servicio, en la zona horaria del negocio.

## Agenda y nuevas citas
Pestaña «Agenda»: eliges el día y ves las citas. «+ Nueva cita»: servicio, profesional, fecha, horario, nombre y teléfono del cliente → «Agendar». Cada cita se puede «Confirmar», «Completar», marcar «No asistió» o «Cancelar».
Si sale «Sin horarios disponibles», revisa que ese día tenga franjas, que no sea un día cerrado, que hayas elegido profesional y que el servicio esté activo.

## Avisos de citas
- Al negocio: un SMS con cada cita nueva y cada cita reagendada, al «Número receptor de reservas» de Configuración. Solo sale si tu negocio tiene línea de mensajes activa; si no te llegan, escríbele al equipo de soporte.
- Al cliente: no se le envía SMS. Si tiene tu tarjeta de fidelización guardada en el wallet, recibe la confirmación y un recordatorio unas 3 horas antes, como notificación del wallet. Sin tarjeta no recibe recordatorio.
Desde su enlace, el cliente puede cancelar o reagendar su cita.

# Equipo

## Invitar a alguien del equipo
Menú lateral → «Equipo de trabajo» → «Invitar al equipo»: nombre, correo, teléfono, rol y sede → «Crear y generar contraseña». Aparecen el correo y una contraseña temporal para enviarle por WhatsApp («Copiar»); solo se muestran una vez. También le llega un correo de bienvenida. Solo el dueño gestiona el equipo.

## Roles del equipo
- «Equipo»: escanea y ve pedidos.
- «Propietario»: acceso total.
- «Solo pedidos»: solo ve la sección Pedidos.
- «Personalizado»: solo las secciones que marques (escáner y sellos, clientes, pedidos de su sede, tarjetas, push, reseñas, reservas, agenda de servicios, QR y promociones, menú y catálogo, estadísticas). Los cambios los ve la próxima vez que abra el panel.
Por cada persona puedes cambiar el rol y la sede, «Desactivar», «Reset clave» (nueva contraseña temporal) o «Eliminar». No puedes cambiar tu propio rol ni eliminarte. La página muestra los sellos por miembro y por sede de los últimos 30 días.

# Configuración y cuenta

## Qué hay en Configuración
Menú lateral → «Configuración»:
- Datos personales: nombre, correo y teléfono del dueño.
- Nombre del negocio (máximo 80 caracteres).
- Documento de políticas de datos (PDF o enlace).
- Números de los pedidos: aviso por SMS y WhatsApp del cliente.
- Número receptor de reservas, con «Enviar prueba».
- Horarios de domicilio.
- Idioma, cambiar contraseña y alertas de pago por WhatsApp.
- País, zona horaria y moneda.
- Sellos por día.
- Nombre de la sección principal (Menú, Servicios, Catálogo o uno propio).
- Descargar mis datos, cerrar sesión y, al final, «Suscripción →».

## Cambiar el correo del dueño
Configuración → «Datos personales» → cambia el «Email» → «Guardar cambios». El nuevo correo no puede estar usado por otra cuenta y pasa a ser con el que entras al panel.

## País, moneda y zona horaria
Configuración → «🌎 País y moneda»: elige el país (te sugiere su moneda), la zona horaria (se usa para recordatorios, automatizaciones y agenda), la moneda y, si quieres, un símbolo propio → «Guardar moneda».

## Cambiar el nombre de la sección principal
Configuración → «🏷 Nombre de sección principal»: Menú, Servicios, Catálogo o un nombre propio (máximo 24 caracteres) → «Guardar nombre». Recarga la página para verlo en todo el panel.

## Recuperar la contraseña
En la pantalla de inicio de sesión → «¿Olvidaste tu contraseña?»:
- Por correo: escribe tu correo → «Enviar link de recuperación». El enlace vence en 30 minutos. Si no llega, revisa spam.
- Por SMS (pestaña «💬 SMS»): escribe tu teléfono → «Enviar código». El código de 6 dígitos vence en 10 minutos. Solo funciona si ese teléfono pertenece a una sola cuenta.
La nueva contraseña debe tener al menos 8 caracteres.
Ya dentro del panel: Configuración → «Cambiar contraseña» (pide la actual).

## Verificación en dos pasos
Hoy el panel del negocio no tiene verificación en dos pasos. Protege tu cuenta con una contraseña fuerte y no la compartas: invita a tu equipo con su propio usuario desde «Equipo de trabajo».

## SMS y WhatsApp propios del negocio
El negocio no configura la mensajería en su panel. Si quieres que tus flujos envíen SMS o WhatsApp, o que los avisos salgan por tu propia línea, escríbele al equipo de soporte para activarla.

# Plan y pago

## Ver mi plan y mi próximo cobro
Configuración → último apartado → «Suscripción →» (o el buscador del panel → «Suscripción»). Ahí ves el estado (activa, pago pendiente, suspendida, cancelada), el próximo cobro, tu plan y lo que incluye. Para precios o un cambio de plan, escríbele al equipo de soporte ANTES de pagar el plan nuevo: ellos hacen el cambio contigo y cancelan el anterior. Si pagas el plan nuevo por tu cuenta, puedes quedar con dos suscripciones cobrándose al mismo tiempo.

## Activar o pagar la suscripción
En Suscripción → «Activar suscripción →». Se abre el pago seguro, donde eliges la periodicidad. La suscripción se renueva sola hasta que la canceles. En la aplicación de iPhone no se puede pagar: hazlo desde el panel web.

## Si un pago falla
En el panel aparece «No pudimos cobrar tu suscripción». Tienes unos días de gracia para actualizar tu método de pago. Si se vencen sin pago, la cuenta se suspende sola. Una cuenta suspendida se reactiva sola apenas se confirma el pago.
Para recibir estos avisos, en Configuración → «Alertas de pago por WhatsApp» activa «Recibir alertas de pago» y prueba con «📤 Probar WhatsApp».

## Cancelar la suscripción
Suscripción → «Cancelar mi cuenta» → confirma «Sí, cancelar». Si te quedan días pagados, conservas el servicio hasta esa fecha. Si pagaste por una pasarela externa, confirma también allí que la suscripción quedó cancelada. Tus datos se conservan 30 días.

## Pagos por transferencia
Si tu negocio paga por transferencia y no con tarjeta, el pago lo registra el equipo de soporte: envíales el comprobante. Antes de pagar, consulta con ellos el valor y la tasa del día.

# Facturación electrónica

## Facturación electrónica
Es un módulo para negocios de Colombia. Se activa negocio por negocio: escríbele al equipo de soporte. Tu país en Configuración debe ser Colombia. Cuando está activo, debajo del nombre del negocio aparece el selector «Fidelización | Facturación». Funciona con tu misma cuenta y tu mismo equipo: en «Equipo de trabajo» asignas a cada persona su rol en Facturación (mesero, administrador o gerente).
Hoy está en piloto con pocos negocios. Si te sale «todavía no está disponible para tu negocio», aún no está activo para ti.

# Referidos

## Programa de referidos para negocios
Menú lateral → Cuenta → «Referidos» (no está en todas las marcas). Es para recomendar la plataforma a otros negocios y ganar una recompensa por cada uno que se suscriba. Pulsa «Generar mi código →» y comparte tu enlace con «Copiar link». En «Ver detalle de inscritos» ves en qué va cada negocio: inscrito, en prueba, pagando o canceló. Las condiciones y el valor de la recompensa están en esa pantalla.
No es un programa de «cliente trae cliente» para tus clientes finales: eso hoy no existe en el panel.
