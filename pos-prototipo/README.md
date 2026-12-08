# Clubify Facturación (POS) · prototipo visual

Prototipo funcional de pantallas del módulo POS de Clubify (Facturación), modelado en Fudo
y con las reglas aprobadas por Jhon Arias. Es HTML, CSS y JavaScript sin frameworks: **no
tiene backend ni base de datos** y no toca el resto del proyecto. Todos los datos son de
ejemplo (Nudo Coffee) y viven en `data.js` y en el `localStorage` del navegador.

Qué hay que construir y qué reglas ya están decididas: ver [`ESPECIFICACION.md`](ESPECIFICACION.md).

## Cómo verlo

```bash
cd pos-prototipo
python3 -m http.server 5180
# abrir http://127.0.0.1:5180/?como=gerente#/f/salon
```

`?como=gerente`, `?como=admin` o `?como=mesero` entra con ese rol.

## Archivos

| Archivo | Qué tiene |
|---|---|
| `index.html`, `styles.css` | Carga de scripts y todos los estilos |
| `app.js` | Menú lateral, salón y mesas, cobro ("Cerrar mesa"), dividir cuenta, ventas (historial), caja y arqueo, top de meseros |
| `data.js` | Datos de ejemplo: mesas, carta, clientes, ventas, caja, documentos DIAN |
| `inventario.js` | Inventario: productos, ingredientes, recetas, producción, ficha del producto, categorías |
| `roles.js` | Roles y permisos (cada función se puede apagar por rol) y usuarios |
| `tickets.js` | Comanda, precuenta y documento POS / factura electrónica |
| `clientes.js` | Elegir o crear cliente (datos para factura electrónica) |
| `plano.js` | Editor del plano de mesas (solo gerente) |
| `pages2.js`, `pages3.js` | Administración, impresoras, factura electrónica DIAN y paquetes de documentos |
| `automatizaciones.js` | Avisos por WhatsApp (mesa con mucho tiempo, stock mínimo, reporte, cierre de caja) |
| `asistente.js` | Asistente IA (botón flotante tipo WhatsApp) |

Las reglas de producto están descritas en los comentarios de cada archivo.
