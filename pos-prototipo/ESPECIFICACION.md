# Clubify Facturación (POS): qué hay que construir

Especificación del prototipo aprobado por Jhon Arias, al 8 de diciembre de 2026.

**El prototipo es la referencia visual.** Es HTML/CSS/JS sin frameworks, con datos de ejemplo de "Nudo Coffee", y vive en `AGENTES/CLUBIFY-2.0` del MacBook de Jhon.

- **Para verlo:** se sirve con `python3 -m http.server 5180`. El link es `http://127.0.0.1:5180/?como=gerente#/f/salon`; `?como=` cambia el rol de prueba.
- **Copia en GitHub:** `nudocowork/clubify`, carpeta `pos-prototipo/`, actualizada al 8-dic-2026.

Este documento dice **qué** debe hacer el sistema real y **qué reglas ya están decididas**. Lo marcado como decidido no se vuelve a discutir.

---

## 1. Qué es

Clubify tiene dos productos. Al entrar, el usuario ve dos botones:

1. **Clubify Fidelización**: tarjetas de **sellos** (nunca puntos) en la wallet del cliente. Ya existe.
2. **Clubify Facturación**: un POS para restaurantes y cafés, modelado en las funciones de **Fudo** pero con marca Clubify. Es lo que hay que construir.

Hay además un **Master Admin** (`#/master`) para el equipo de Clubify. Ahí se enciende o apaga, por negocio, lo que compró: Fidelización, Facturación y Automatizaciones de WhatsApp. Si un módulo se apaga, el negocio lo ve como "No contratado".

## 2. Reglas generales (decididas)

- **Toda función se puede desactivar por rol.** Cada botón lleva su permiso.
  - Por defecto todos los roles pueden todo, salvo las excepciones de la sección 4.
  - El gerente apaga permisos en Administración → Roles y permisos.
- **Eliminar es solo del gerente.**
  - Lo eliminado de una mesa queda **tachado** como historial.
  - Eliminar siempre pide confirmación: "¿Eliminar X? Esta acción no se puede deshacer.", con un botón rojo "Sí, eliminar".
- **Montos:**
  - Todo monto se calcula de los pedidos; no hay totales guardados a mano.
  - Impuesto por producto: INC 8% por defecto, con precio de venta con impuesto incluido.
  - Propina sugerida: máximo 10%. La propina sale solo de productos, nunca de servicios.
- **Opción "Cuenta con servicios y productos"** (para coworks como Nudo): permite servicios por hora con IVA 19% y sin propina.
- **Una sola caja por negocio**, que se abre y se cierra por turno. No hay "Abrir otra caja".
- **Quedan fuera de Facturación** (Jhon lo pidió; no agregarlos):
  - Tienda online y QR (son de Fidelización).
  - Domicilios, Reservas, Venta rápida y Mostrador: toda venta es en mesa.
  - Modificadores y Listas de precios.
  - La frase "La propina es voluntaria…" en el ticket.
- **El POS no muestra sellos ni premios.** Al escanear la tarjeta Clubify:
  - se registra el sello;
  - si el cliente tiene premio, se elige el producto a regalar y entra a la cuenta a $0, descontando inventario.
- **Escaneo de la tarjeta:**
  - Con la cámara: BarcodeDetector, o ZXing si el navegador no lo tiene. Lee QR, PDF417, Aztec y Code 128.
  - Con lector USB/Bluetooth, que escribe el código y da Enter.
  - Acepta "48213" o "CLB-48213". Solo cuenta la primera lectura.

## 3. Menú y estructura

### Menú lateral (opción 5, como Teams/Toast)

- Es un riel oscuro de 84 px. Cada sección muestra su ícono con el nombre debajo; al pasar el cursor sale el menú con sus páginas.
- El logo de arriba cambia entre Fidelización y Facturación.
- En celular y tablet (≤900 px) el riel pasa a ser una **barra fija abajo**, y las páginas de cada sección suben desde abajo.

| Sección | Páginas |
|---|---|
| Restaurante | Salón y mesas |
| Ventas | Ventas (Historial), Top de meseros, Caja y arqueos, Movimientos de caja, Factura electrónica, Propinas, Descuentos |
| Productos | Inventario, Ficha técnica |
| Personas | Clientes, Cuentas corrientes, Proveedores |
| Dinero | Gastos, Finanzas, Indicadores |
| Operación | Monitor de cocina, Automatizaciones, Administración |

### Barra superior

- Título de la página con su sección encima.
- Pastilla verde de caja abierta.
- Campanita de avisos internos.
- Tarjeta de cuenta (avatar, nombre y rol). En el prototipo, esa tarjeta tiene el menú "Probar como", que agrupa a las personas por rol.

### Asistente IA

- Es un botón verde flotante abajo a la derecha (en el salón va a la izquierda para no tapar "Cerrar mesa").
- Abre un chat estilo WhatsApp que responde con los datos del negocio y respeta los permisos (permiso `asistente`).

## 4. Roles y permisos

Roles: **Gerente**, **Administrador**, **Mesero** (más Cajero y Cocina como usuarios).

Lista completa de permisos (los marcados **solo gerente** no se pueden dar a otros roles):

| Grupo | Permiso | Qué permite |
|---|---|---|
| Mesas | mesas.ver | Ver el salón y las mesas |
| | mesas.abrir | Abrir mesas |
| | mesas.tomar | Agregar productos a una mesa |
| | mesas.cocina | Enviar pedidos a cocina |
| | mesas.precuenta | Imprimir precuenta |
| | mesas.dividir | Dividir cuentas |
| | mesas.mover | Cambiar una cuenta de mesa |
| | mesas.servicios | Servicios por horas (cowork) |
| | mesas.cobrar | Cobrar y cerrar mesas |
| | mesas.descuento | Descuentos y canjear premios |
| | mesas.eliminar | Eliminar productos de una mesa (**solo gerente**) |
| Venta | cocina | Monitor de cocina |
| Caja | caja.ver / caja.abrir / caja.movimientos / caja.arqueo / caja.cierre | Ver, abrir, ingresos/egresos, arqueo, cierre |
| Inventario | inv.ver | Ver inventario (y Ficha técnica) |
| | inv.crear | Crear productos, combos, ingredientes y fichas técnicas |
| | inv.categorias | Crear, renombrar y eliminar categorías |
| | inv.entrada | Entradas de mercancía |
| | inv.produccion | Registrar producción |
| | inv.editar / inv.ajustar | Editar productos y recetas / ajustar existencias |
| | inv.eliminar | Eliminar del inventario (**solo gerente**) |
| Ventas y reportes | ventas.ver / ventas.exportar | Ver ventas, propinas y descuentos / Excel |
| | ventas.topMeseros | Top de meseros |
| | ventas.anular | Anular ventas cerradas con nota crédito (**solo gerente**) |
| | reportes | Indicadores |
| | asistente | Asistente IA |
| | fe.ver / fe.anular | Factura electrónica: ver y emitir / anular o corregir |
| Personas y dinero | clientes / gastos / finanzas | Clientes y cuentas corrientes / gastos y proveedores / finanzas |
| Automatizaciones | avisos.ver / automatizaciones | Ver avisos / configurar avisos y números de WhatsApp |
| Administración | admin.ver | Entrar a Administración |
| | plano.editar, usuarios, roles, plan | Editar plano, usuarios, permisos y plan (**solo gerente**) |

**Por defecto, el mesero NO tiene:** `ventas.topMeseros`, `inv.crear`, `inv.entrada`, `inv.produccion`. Agregar productos es del administrador y el gerente.

Cada pantalla exige un permiso para abrirse; por ejemplo, `ficha-tecnica` exige `inv.ver`. Si falta, se muestra la pantalla "Sin permiso".

## 5. Salón y mesas (pantalla principal)

### Distribución en computador

- **Izquierda:**
  - Pestañas de salón (Salón principal, Terraza, Barra) y el botón "Editar plano".
  - La leyenda: Ocupada / Libre, y el semáforo con límites configurables (< 30′, 30′, 1:00).
  - El plano.
- **Derecha:** el panel de la mesa, siempre visible y de toda la altura (~370–400 px). Nunca es un cajón escondido.
- La página no hace scroll; el plano y el panel tienen cada uno su propio scroll.
- No hay resumen "9 ocupadas · 25 personas" (Jhon lo quitó).

### Plano

- Es fijo para todos. Solo el gerente usa "Editar plano": trabaja en borrador y termina con "Confirmar plano".
- Las mesas se dibujan vistas desde arriba, con sus sillas:
  - cuadrada con 2 sillas (izquierda y derecha), redonda con 4 alrededor, rectangular con 6 en los lados largos; el número de sillas sigue los puestos de la mesa;
  - ocupada: tapa verde oscuro #1F5135 con texto blanco (número, personas y total) y sillas verde claro #CFE5D5 con borde #1F5135 y respaldo más grueso;
  - libre: la misma figura en verde muy claro (#E6F0E9), punteada, con sillas pálidas.
- Lo único con color es la pastilla del reloj (semáforo verde/amarillo/rojo). Tiempos de 60 min o más se escriben 1:00, 1:30.
- Cada mesa muestra el avatar del mesero, el número, las personas y el total.
- Pendiente de confirmar con Jhon: objetos 3D isométricos (aprobó el estilo, no está integrado).

### Mesa libre

El panel muestra el formulario de Fudo:

- Personas* con − / +.
- Etiqueta de venta.
- Cliente: sin nombre, de la base o uno nuevo.
- Mesero y comentario.
- "Abrir mesa", que queda apagado hasta poner personas.

### Mesa ocupada

El plano nunca se reemplaza; todo pasa en el panel:

1. Barra de color con "MESA N", "Venta NNNN" (cada mesa tiene número de venta desde que se abre) y ✕.
2. La línea "3 personas, Laura, hace 38 min · Cocina despachó todo", y el cliente con "Cambiar".
3. **ADICIONAR:**
   - Botón + que abre la carta completa en una ventana.
   - Buscador "Buscar producto…"; Enter agrega el primero.
   - Sin botones de sugerencias.
4. Lista de productos con cantidad, nombre, nota y precio, más el ícono de eliminar (gerente).
   - Lo no enviado dice "· sin enviar".
   - Lo eliminado queda tachado.
5. Barra **"Total: $X"**. El panel **no** muestra impuestos ni porcentajes.
6. Botones **"% Aplicar descuento"** y **"Cerrar mesa N"**.
7. Fila pequeña con solo tres botones: **Cocina**, **Precuenta** y **Sellos** (escanear tarjeta).

Un descuento es una línea negativa calculada.

### Ventana "Cerrar mesa" (como Fudo, colores "Bosque sobrio")

- **Colores:** #0B1F14, #14532D, #166534, acento #22C55E, planos y sin degradados.
- **Izquierda:** Adiciones, Subtotal, Propina X % y Total.
- **Derecha:** PROPINA y PAGO, cada uno por medio de pago.
  - Con + se agrega otro medio (pago mixto).
  - Vuelto: solo el efectivo da vuelto. El medio por defecto es Efectivo; si eligen otro, sale el aviso "Solo el efectivo da vuelto".
- **Abajo:** "Dividir cuenta", "⇄ Cambiar de mesa", Cancelar y Cerrar mesa.
- **Dividir cuenta** tiene dos modos:
  - Por productos: lo cobrado sale de la mesa.
  - En partes iguales:
    - Cada parte lleva su documento DIAN.
    - La última parte cobra exacto lo que falta y es la que descuenta el inventario.
    - Mientras tanto no se agregan productos.
- Si el cliente está marcado "pide factura electrónica", se emite FE en lugar de POS.
  - Para FE, el cliente necesita **Nombres y Apellidos**; los apellidos son obligatorios salvo que tenga NIT.

### Tickets

Comanda, precuenta ("Control de mesa") y factura/POS copian los tickets reales de Nudo Cowork & Coffee.

- Precuenta y factura muestran el total sin propina, la propina y el total con propina.
- Cada producto imprime en su área (cocina o barra), según su ficha.

## 6. Ventas (igual a Fudo)

**Barra de pestañas** arriba de 5 pantallas: Historial · Movimientos de caja · Arqueos de caja [Abierto] · Propinas · Descuentos.

### Historial (dos columnas)

**Izquierda:**

- Botón "Cerrar caja" y exportar a Excel.
- Filtros de fecha: Hora inicio, Turno, Diario, día, mes y año.
- Filtros de venta: Estado, Cam/Rep, Cliente, Medio de pago, Mesa y Facturación, con "Quitar filtros".
- Resumen: rango y nº de registros, Ventas, Promedio por venta, Personas, Promedio por persona y Total.
  - "Más info" agrega: total sin propina, propinas, descuentos, cada medio de pago y "en curso (sin cobrar)".
- Tabla con: ID, hora inicio, hora cierre, estado (**En curso** en rojo, Cerrada, Anulada), mesa, mesero, cliente, Facturado (POS/Factura) o No facturado, total, y descargar/imprimir el documento.
  - Incluye las mesas abiertas como "En curso".

**Derecha:** panel fijo verde claro con el detalle de la venta seleccionada.

- Barra "VENTA N" con acciones: cobrar, precuenta, ir a la mesa, documento y anular.
- Datos: horas, creada por, tipo, estado, mesa, personas y mesero.
- ADICIONES, subtotal y total.
- Sin selección dice "‹ Selecciona un ítem del listado".
- **Anular venta** genera nota crédito y saca el dinero de la caja (solo gerente).

**En celular** los filtros quedan recogidos tras un botón "Filtros", y el detalle se abre a pantalla completa.

### Las demás páginas de Ventas

- **Top de meseros:** vendido sin propina; hoy, semana y mes.
- **Caja y arqueos:** arqueo por medio de pago, sistema contra contado.
  - "Finalizar arqueo" muestra el WhatsApp antes de enviarlo y lo manda a los números de la regla "Resumen del cierre de caja".
  - Ese resumen lleva: cobrado, propinas, cada medio, cuadró o no, sobrante/faltante, neto, movimientos, mesas abiertas sin cobrar, docs DIAN, top de meseros y comentario.
- **Movimientos de caja, Propinas, Descuentos:** listados del turno.
- **Factura electrónica:** documentos emitidos y su estado DIAN.

## 7. Productos

### Inventario

- **Arriba:** 4 tarjetas que filtran al tocarlas: Listas para vender, Puedes preparar, Ingredientes y Stock bajo.
- **Filtro:** desplegable con ícono, sin cantidades: Todo, Productos, Ingredientes, Recetas (combos) y Stock bajo.
- **Buscador.**
- **Tabla:** Artículo, Tipo, En inventario, Puedes preparar, Estado y acciones.
  - Bajo el nombre solo va **"Cód. X"** (y "Inactivo" si aplica).
  - Acciones de producto, con íconos estilo Fudo:
    - ＋ existencias, o producción si es elaborado;
    - ✎ editar;
    - ⧉ clonar (copia sin código);
    - 🗑 eliminar, solo gerente y con confirmación.
  - Acciones de ingrediente: ＋ y Ajustar.
  - **No hay botón "Vender"** en el inventario.
- **Botones de arriba:** Categorías y "+ Agregar inventario". Este último lo ven solo el administrador y el gerente.
- **Categorías:** se eligen de una lista, nunca se escriben al crear un producto.
  - Se administran en Inventario → Categorías: crear, renombrar (mueve los productos), y eliminar solo si está vacía.
- **Guía "Prueba los flujos":** plegada por defecto (es del prototipo).

### Tipos de artículo

- Producto listo para vender, con stock.
- Producto elaborado, con receta de ingredientes. "Puedes preparar" se calcula con los ingredientes disponibles.
- Combos/recetas.
- Ingredientes, con código, unidad base y costo por unidad.

**Ingredientes al crear un producto con receta:**

- Buscador "Nombre ítem" con lista, y "+ Crear … como ingrediente nuevo".
- Cantidad + unidad, y botón +.
- Tabla Cod. / Ítem / Cantidad / Costo unitario / Costo total, con su total.
- Costo de mano de obra y Otros costos por unidad.
- Muestra el costo por unidad y la ganancia sobre el precio sin impuesto.

### Ficha del producto (clic en un producto)

- Encabezado "← Producto: X".
- **Detalles:** nombre, categoría, precio, costo (sale de la receta si tiene), área de impresión, **código** (único), activo y foto.
  - Si el código se repite: "El código X ya existe: es de Y".
- **Control de stock:** proveedor, controlar stock y vender sin stock.
- **A la derecha:** Receta o Productos asociados, y Grupos modificadores.
- "Guardar" se activa solo cuando hay cambios. Un producto inactivo no sale en la carta.
- Botón "+ Ficha técnica" o "Ver ficha técnica".

### Ficha técnica (como Fudo y el PDF "Nudo Chicken")

- **Lista:** Cód., Tipo y Nombre, con imprimir, abrir y eliminar (gerente); filtro por nombre.
- **Editor:**
  - producto, raciones, tamaño de ración y comentarios;
  - receta: ingrediente + cantidad neta, que se puede traer de la receta del inventario;
  - tiempos;
  - procedimiento por pasos;
  - presentación, notas y equipamiento.
- **Vista de impresión** igual al PDF.
- Crear y editar exige `inv.crear` (el mesero no lo tiene).

## 8. Personas y dinero

- **Clientes:**
  - Segmentos Fiel (más de 10 compras), Habitual (4–10), Nuevo (menos de 4) y Dormido (30+ días sin venir).
  - "Enviar campaña a dormidos".
  - Ficha con Nombres y Apellidos, celular, documento/NIT y "pide factura electrónica".
- **Cuentas corrientes:** clientes que consumen a crédito y pagan después (fiado), con saldo por cliente. *Jhon no ha decidido si se construye o se quita.*
- **Proveedores, Gastos, Finanzas, Indicadores:** pantallas de apoyo con datos de ejemplo.

## 9. Operación

- **Monitor de cocina:** pedidos enviados, por área.
- **Automatizaciones de WhatsApp:** reglas de avisos con horarios y números. Ejemplo: "Resumen del cierre de caja".
  - El módulo se enciende por negocio desde el Master Admin.
  - Los avisos internos llegan a la campanita.
- **Administración:** cuadrícula de tarjetas (ícono, título, descripción y flecha →). Jhon probó una lista lateral y pidió volver a las tarjetas. Las tarjetas son:
  - Salones y mesas.
  - Impresoras (asistente para conectar y elegir qué imprime cada una).
  - Usuarios (meseros, cajeros, cocina y su PIN).
  - Roles y permisos.
  - Caja y turnos.
  - Medios de pago (efectivo, datáfono, Nequi, Daviplata).
  - Comprobantes (ticket, POS electrónico, factura).
  - Factura electrónica DIAN: habilitación, resolución, envío y compra de paquetes de documentos.
  - Integraciones/apps, Exportaciones, Preferencias (incluye "Cuenta con servicios y productos") y Plan.

## 10. Factura electrónica DIAN (decidido: opción A)

- **Modelo:** Clubify es proveedor tecnológico por API y **revende paquetes de documentos con ganancia**, como Fudo.
- **Precios de Fudo:** 100 = 9.000; 200 = 17.000; 500 = 39.000; 1000 = 62.500; 2000 = 115.000; 3000 = 168.900; 6000 = 317.900 COP. No vencen.
- **Proveedor propuesto: MATIAS API.**
  - Modelo Casa de Software: bolsa anual compartida entre NITs que vence al año.
  - Precios de la bolsa: 5.000 = $220k … 1M = $10M.
  - Firma digital: $104.000/año por NIT.
- **Pantalla de compra de paquetes**, como la de Fudo pero compacta: selector de paquete, total, "Pagar" y medios de pago, más el historial de compras.
- **En el Master Admin**, una tabla de margen: costo MATIAS por bolsa contra precio de venta, con la comisión de Wompi aproximada.
- **Integración técnica (docs MATIAS v3.12.0):**
  - Sandbox: `https://sandbox-api.matias-api.com/api/ubl2.1`.
  - Cada negocio es una subcuenta: `POST /company/{uuid}/customer`, y se actúa con `?client_uuid=`.
  - Por negocio:
    - certificado;
    - software DIAN tipo 1 (FE) y tipo 4 (POS);
    - resoluciones: POS = `type_document_id` 20, FE = 7, notas POS 93/94;
    - habilitación con `POST /document/run-test`.
  - **Propina:** va como `allowance_charges` del documento con `charge_indicator: true`; no entra a la base gravable.
  - **Impuestos:** INC = tax_id 4, IVA = tax_id 1.
  - **Validez:** el documento solo es válido si `IsValid "true"` y `StatusCode "00"`; un rechazo también llega con HTTP 200. Hay que mandar un `uuid` propio para no duplicar.
  - **Webhooks:** firmados con HMAC-SHA256 (`X-Webhook-Signature`).
  - **Saldo de la bolsa:** `GET /memberships/summary`.
  - **Falta preguntar a MATIAS:** PDF de 80 mm y la contingencia POS.

## 11. Responsive

- Probado sin desbordes a 375, 768, 1024, 1280 y 1440 px. La pantalla de Jhon es MacBook Air (~1280×720 en Chrome).
- **≤900 px:**
  - el menú va abajo;
  - el encabezado se acomoda en dos líneas;
  - el plano se desliza de lado;
  - la mesa y el detalle de venta se abren a pantalla completa;
  - las pestañas se deslizan;
  - las tarjetas de resumen van de 2 en 2.
- Las tablas anchas se deslizan de lado.

## 12. Pendientes y decisiones abiertas

- Cuentas corrientes: construir o quitar.
- MATIAS: enviarle las preguntas (PDF de 80 mm, contingencia) y contratar.
- Plano 3D isométrico: aprobado el estilo, falta confirmar la integración.

### Reglas para tocar el repo real (`nudocowork/clubify`)

- Solo una rama propia; nunca main.
- Sin force, sin reset, rebase, merge ni pull.
- No desplegar.
- No tocar bases de datos ni variables de entorno.
- Commit solo de los archivos propios, por ruta.

## 13. Activar Facturación a un negocio de Fidelización (sin duplicar nada)

**Regla (decidida por Jhon):** Clubify Facturación no es otro producto con sus propias cuentas. Todo negocio de Clubify Fidelización puede tener Facturación **sobre la misma cuenta**. Nunca se crea otro negocio, otro usuario ni otro cliente.

- **Solo Colombia por ahora.** Cada negocio tiene su país (el de su cuenta de Fidelización). Fuera de Colombia, el interruptor de Facturación está apagado y bloqueado ("Solo Colombia"), y al entrar ven "Por ahora Clubify Facturación solo está disponible en Colombia".
- **Se activa a mano:** en la configuración de Clubify (Master Admin) cada negocio tiene el interruptor **Facturación**. Ejemplo: La Gloriosa (Medellín, Colombia) → encender Facturación → listo. No hay botón de "crear negocio" para Facturación.
- **Qué se reutiliza de Fidelización (no se vuelve a pedir ni a crear):**
  - el negocio: nombre y ciudad (solo lectura en el asistente);
  - el dueño: entra con **su misma cuenta** y queda como gerente; en Facturación solo se le pide un PIN de 4 números para la caja;
  - sus usuarios: aparecen en "Ya tienen usuario en tu Clubify" y se agregan con un rol (mesero o administrador) y un PIN. Si alguien escribe a mano el nombre de un usuario que ya existe, el asistente no deja seguir y pide agregarlo desde la lista;
  - sus clientes: la base de clientes de Facturación **es la misma** de Fidelización (no se copia).
- **Qué es propio de Facturación y arranca en cero:** salones y mesas, carta e inventario, ventas, caja y arqueos, consecutivos y documentos DIAN, roles y PIN del POS.
- **Asistente al primer ingreso** (8 pasos, guarda el borrador): 1) Tu negocio: completa razón social, NIT, dirección, teléfono, tipo y "servicios por hora". 2) Tu cuenta: PIN. 3) Equipo. 4) Salones y mesas (cuadradas 2 puestos, redondas 4, rectangulares 6; máx. 15 por salón). 5) Carta (se puede dejar para después). 6) Caja y pagos (medios, propina 0/5/10%, base). 7) DIAN: "todavía no facturo electrónicamente" o resolución POS (prefijo, número, desde, hasta, vence). 8) Revisar y activar.
- **Negocio sin facturación electrónica:** vende con **tiquete de venta** normal (sin numeración DIAN ni CUFE). Con resolución, para emitir POS electrónico primero compra un paquete de documentos.
- **Master Admin:** columna País, interruptor de Facturación por negocio, estado (Sin activar / Sin configurar / Configurada / No disponible), "Entrar" y "Reiniciar" (borra solo lo de Facturación de ese negocio; Fidelización no se toca).
- **En el sistema real:** todo registro de Facturación lleva el id del negocio (el mismo de Fidelización) y el servidor nunca deja leer ni escribir datos de otro negocio. Usuarios y clientes son las mismas tablas de Clubify, con un rol/PIN de POS adicional.
