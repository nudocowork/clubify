// Datos de ejemplo del prototipo. Nada de esto sale de la base real de Clubify.
window.DATA = {
  // Igual que una tarjeta de sellos de Clubify: stampsRequired, rewardText, multiRewards,
  // stampIcon, minAmountPerStamp y autoStampAmount (1 sello por pedido).
  tarjeta: { nombre: 'Tarjeta Nudo', icono: '☕', total: 10, premio: 'Cappuccino grande gratis', premioValor: 11500, medio: { en: 5, premio: 'Pandebono gratis', valor: 4500 }, minimo: 15000, porCompra: 1 },
  negocio: { nombre: 'Nudo Coffee', sede: 'Sede Laureles', usuario: 'Jhon Arias', rol: 'Administrador' },

  salones: [
    { id: 'principal', nombre: 'Salón principal' },
    { id: 'terraza', nombre: 'Terraza' },
    { id: 'barra', nombre: 'Barra' },
  ],

  // Plano: x, y, w, h en un lienzo de 720 × 460. cocina: sin-enviar | enviado | despachado (color de la mesa).
  // Etiquetas de venta para clasificar las mesas al abrirlas (como en Fudo).
  etiquetas: ['Consumo en el local', 'Coworking', 'Reunión', 'Evento', 'Cumpleaños', 'Cortesía'],
  meseros: { Laura: ['LR', '#EA580C'], 'Andrés': ['AC', '#7C3AED'], Camila: ['CT', '#0284C7'] },
  muros: {
    principal: [['Barra', 30, 384, 300, 46, 'bar'], ['Entrada', 560, 404, 130, 40, 'door'], ['Ventanal', 30, 6, 660, 8, 'win']],
    terraza: [['Jardinera', 40, 392, 640, 30, 'bar'], ['Puerta al salón', 560, 6, 130, 30, 'door']],
    barra: [['Barra de café', 40, 230, 640, 56, 'bar']],
  },
  mesas: [
    { n: 1, salon: 'principal', estado: 'ocupada', cocina: 'enviado', personas: 2, total: 38400, min: 24, mesero: 'Laura', forma: 'square', x: 30, y: 40, w: 104, h: 90 },
    { n: 2, salon: 'principal', estado: 'libre', forma: 'square', x: 166, y: 40, w: 104, h: 90 },
    { n: 3, salon: 'principal', estado: 'ocupada', cocina: 'despachado', cuenta: true, personas: 4, total: 126500, min: 71, mesero: 'Andrés', forma: 'square', x: 302, y: 40, w: 104, h: 90 },
    { n: 4, salon: 'principal', estado: 'ocupada', cocina: 'despachado', personas: 3, total: 64700, min: 38, mesero: 'Laura', forma: 'round', x: 440, y: 34, w: 104, h: 104 },
    { n: 5, salon: 'principal', estado: 'libre', forma: 'round', x: 580, y: 34, w: 104, h: 104 },
    { n: 6, salon: 'principal', estado: 'libre', forma: 'square', x: 30, y: 200, w: 104, h: 90 },
    { n: 7, salon: 'principal', estado: 'ocupada', cocina: 'sin-enviar', personas: 2, total: 21000, min: 9, mesero: 'Andrés', forma: 'square', x: 166, y: 200, w: 104, h: 90 },
    { n: 8, salon: 'principal', estado: 'libre', forma: 'square', x: 302, y: 200, w: 104, h: 90 },
    { n: 9, salon: 'principal', estado: 'libre', forma: 'round', x: 440, y: 192, w: 104, h: 104 },
    { n: 10, salon: 'principal', estado: 'ocupada', cocina: 'enviado', personas: 6, total: 214300, min: 52, mesero: 'Camila', forma: 'rect', x: 572, y: 200, w: 118, h: 140 },
    { n: 11, salon: 'terraza', estado: 'ocupada', cocina: 'despachado', personas: 2, total: 46800, min: 17, mesero: 'Camila', forma: 'round', x: 60, y: 80, w: 112, h: 112 },
    { n: 12, salon: 'terraza', estado: 'libre', forma: 'round', x: 230, y: 80, w: 112, h: 112 },
    { n: 13, salon: 'terraza', estado: 'ocupada', cocina: 'enviado', personas: 3, total: 58200, min: 64, mesero: 'Camila', forma: 'round', x: 400, y: 80, w: 112, h: 112 },
    { n: 14, salon: 'terraza', estado: 'libre', forma: 'rect', x: 560, y: 80, w: 130, h: 180 },
    { n: 15, salon: 'barra', estado: 'ocupada', cocina: 'sin-enviar', personas: 1, total: 12500, min: 6, mesero: 'Laura', forma: 'round', x: 120, y: 110, w: 92, h: 92 },
    { n: 16, salon: 'barra', estado: 'libre', forma: 'round', x: 260, y: 110, w: 92, h: 92 },
    { n: 17, salon: 'barra', estado: 'ocupada', cocina: 'despachado', personas: 2, total: 27400, min: 33, mesero: 'Laura', forma: 'round', x: 400, y: 110, w: 92, h: 92 },
  ],

  // Pedido de ejemplo que se muestra al abrir cualquier mesa ocupada.
  // Precio al público (con impuesto) de cada producto de la carta. Es la única lista de precios:
  // la usan las mesas y los tickets (el inventario guarda los suyos para lo que maneja).
  precios: {
    'Americano': 8000, 'Cappuccino grande': 11500, 'Latte mediano': 9800, 'Cold brew': 11000, 'Chai latte': 12500, 'Jugo natural': 9500,
    'Agua con gas': 6500, 'Coca-Cola 400 ml': 4500, 'Croissant de jamón y queso': 14900, 'Pandebono': 3500, 'Torta de zanahoria': 13800,
    'Brownie': 7800, 'Sándwich de pollo': 24900,
  },
  // Pedido de cada mesa ocupada. El total de la mesa siempre es la suma de sus productos (sin los eliminados).
  pedidos: {
    1: { cliente: null, items: [{ q: 2, nombre: 'Latte mediano', precio: 9800 }, { q: 1, nombre: 'Croissant de jamón y queso', precio: 14900 }] },
    3: { cliente: 'Carlos Mejía', items: [{ q: 2, nombre: 'Oficina piso 2 · hora', precio: 45000, clase: 'servicio', imp: { tipo: 'IVA', tarifa: 19 } }, { q: 4, nombre: 'Cappuccino grande', precio: 11500 }, { q: 2, nombre: 'Sándwich de pollo', precio: 24900 }, { q: 2, nombre: 'Torta de zanahoria', precio: 13800 }] },
    4: { cliente: 'Martina Gómez', items: [
      { q: 2, nombre: 'Cappuccino grande', mod: 'Leche de almendras', precio: 11500 },
      { q: 1, nombre: 'Croissant de jamón y queso', precio: 14900 },
      { q: 1, nombre: 'Torta de zanahoria', mod: 'Para compartir', precio: 13800 },
      { q: 2, nombre: 'Agua con gas', precio: 6500, pendiente: true },
    ] },
    7: { cliente: null, items: [{ q: 1, nombre: 'Americano', precio: 8000 }, { q: 1, nombre: 'Chai latte', precio: 12500, pendiente: true }] },
    10: { cliente: 'Andrea Lopera', items: [{ q: 6, nombre: 'Cappuccino grande', precio: 11500 }, { q: 3, nombre: 'Sándwich de pollo', precio: 24900 }, { q: 6, nombre: 'Pandebono', precio: 3500 }, { q: 3, nombre: 'Jugo natural', precio: 9500 }] },
    11: { cliente: null, items: [{ q: 2, nombre: 'Cold brew', precio: 11000 }, { q: 1, nombre: 'Brownie', precio: 7800 }] },
    13: { cliente: null, items: [{ q: 3, nombre: 'Latte mediano', precio: 9800 }, { q: 3, nombre: 'Croissant de jamón y queso', precio: 14900 }] },
    15: { cliente: null, items: [{ q: 1, nombre: 'Americano', precio: 8000, pendiente: true }] },
    17: { cliente: null, items: [{ q: 2, nombre: 'Coca-Cola 400 ml', precio: 4500 }, { q: 1, nombre: 'Sándwich de pollo', precio: 24900 }] },
  },
  // Opciones del sistema que el negocio enciende o apaga en Administración → Preferencias.
  config: { serviciosYProductos: true },
  // Servicios que se cobran por hora (cowork): llevan IVA 19% y no generan propina.
  servicios: [
    { nombre: 'Oficina piso 2 · hora', precio: 45000 },
    { nombre: 'Puesto de coworking · hora', precio: 12000 },
    { nombre: 'Sala de reuniones · hora', precio: 60000 },
    { nombre: 'Día completo de coworking', precio: 50000 },
  ],
  // Carta del POS por categorías (los precios salen de "precios" o del inventario).
  carta: [
    ['Café', ['Americano', 'Cappuccino grande', 'Latte mediano', 'Cold brew', 'Chai latte']],
    ['Bebidas', ['Jugo natural', 'Agua con gas', 'Coca-Cola 400 ml']],
    ['Panadería', ['Croissant de jamón y queso', 'Pandebono']],
    ['Postres', ['Torta de zanahoria', 'Brownie']],
    ['Cocina', ['Sándwich de pollo']],
  ],
  // Respuesta simulada de Clubify Fidelización al escanear el código de la wallet del cliente.
  // El POS no ve los sellos: solo recibe "sello registrado" y, si hay, el premio autorizado
  // con los productos que se pueden regalar.
  wallet: {
    'CLB-48213': { nombre: 'Martina Gómez', premio: { nombre: 'Bebida caliente gratis', opciones: ['Americano', 'Cappuccino grande', 'Latte mediano', 'Chai latte'] } },
    'CLB-30991': { nombre: 'Andrea Lopera', premio: { nombre: 'Postre gratis', opciones: ['Brownie', 'Torta de zanahoria', 'Pandebono'] } },
    'CLB-10777': { nombre: 'Carlos Mejía', premio: null },
  },
  // Documentos electrónicos (POS y factura): se compran por paquetes y no vencen. Cada documento
  // emitido descuenta uno. Precios de ejemplo iguales a los de Fudo (dic-2026); los de Clubify están por definir.
  feDocs: {
    disponibles: 857, consumoMes: 490,
    paquetes: [[100, 9000], [200, 17000], [500, 39000], [1000, 62500], [2000, 115000], [3000, 168900], [6000, 317900]],
    historial: [['24/10/26', 500, 39000], ['12/10/26', 1000, 62500], ['24/09/26', 500, 39000], ['08/09/26', 500, 39000], ['02/03/26', 2000, 115000]],
  },
  // Consecutivos de la DIAN: el siguiente número que se emite.
  consecutivos: { pos: 3382, factura: 1382, venta: 4822 },

  rapidos: ['Americano', 'Cappuccino grande', 'Latte mediano', 'Chai latte', 'Croissant de jamón y queso', 'Pandebono', 'Brownie', 'Jugo natural', 'Agua con gas', 'Coca-Cola 400 ml'],





  ventas: [
    { id: 4821, hora: '6:42 p. m.', tipo: 'Salón', mesa: 'Mesa 3', mesero: 'Andrés', cliente: 'Carlos Mejía', pago: 'Tarjeta', total: 126500, propina: 11500, estado: 'Cerrada', fe: true },
    { id: 4820, hora: '6:31 p. m.', tipo: 'Salón', mesa: 'Mesa 5', mesero: 'Kevin', cliente: 'Juan Pablo Henao', pago: 'Nequi', total: 16000, propina: 0, estado: 'Cerrada', fe: false },
    { id: 4819, hora: '6:18 p. m.', tipo: 'Salón', mesa: 'Mesa 8', mesero: 'Laura', cliente: '—', pago: 'Efectivo', total: 33000, propina: 0, estado: 'Cerrada', fe: false },
    { id: 4818, hora: '6:05 p. m.', tipo: 'Salón', mesa: 'Mesa 10', mesero: 'Camila', cliente: '—', pago: '—', total: 214300, propina: 0, estado: 'Abierta', fe: false },
    { id: 4817, hora: '5:52 p. m.', tipo: 'Salón', mesa: 'Mesa 4', mesero: 'Laura', cliente: 'Martina Gómez', pago: '—', total: 92700, propina: 0, estado: 'Abierta', fe: false },
    { id: 4816, hora: '5:40 p. m.', tipo: 'Salón', mesa: 'Mesa 2', mesero: 'Laura', cliente: 'Sara Velásquez', pago: 'Daviplata', total: 35200, propina: 0, estado: 'Cerrada', fe: true },
    { id: 4815, hora: '5:21 p. m.', tipo: 'Salón', mesa: 'Mesa 2', mesero: 'Andrés', cliente: '—', pago: 'Efectivo', total: 48900, propina: 4400, estado: 'Cerrada', fe: false },
    { id: 4814, hora: '5:02 p. m.', tipo: 'Salón', mesa: 'Mesa 9', mesero: 'Laura', cliente: 'Valentina P.', pago: 'Tarjeta', total: 26400, propina: 0, estado: 'Cerrada', fe: true },
    { id: 4813, hora: '4:47 p. m.', tipo: 'Salón', mesa: 'Mesa 7', mesero: 'Camila', cliente: '—', pago: 'Efectivo', total: 0, propina: 0, estado: 'Eliminada', fe: false },
    { id: 4812, hora: '4:30 p. m.', tipo: 'Salón', mesa: 'Mesa 11', mesero: 'Camila', cliente: 'Andrea Lopera', pago: 'Mixto', total: 87600, propina: 8000, estado: 'Cerrada', fe: true },
  ],

  // Top de meseros: acumulado de la semana y del mes ANTES de hoy (lo de hoy sale de las ventas del día).
  topMeseros: {
    semana: { Laura: [212, 6284000, 512000, 61], 'Andrés': [168, 5902000, 448000, 52], Camila: [174, 4718000, 401000, 55], Kevin: [96, 1512000, 88000, 0] },
    mes: { Laura: [902, 26840000, 2195000, 260], 'Andrés': [711, 24410000, 1902000, 221], Camila: [760, 20380000, 1688000, 238], Kevin: [402, 6390000, 371000, 0] },
  },
  arqueo: {
    caja: 'Caja principal', abre: 'Laura Restrepo', desde: '7:02 a. m.', inicial: 200000,
    // Ventas del día por medio de pago. El efectivo además suma la base y los movimientos de caja.
    ventas: { 'Efectivo': 1077500, 'Tarjeta (datáfono)': 2146800, 'Nequi': 618400, 'Daviplata': 203600, 'Transferencia': 150000 },
    contado: { 'Efectivo': 1281000, 'Tarjeta (datáfono)': 2146800, 'Nequi': 618400, 'Daviplata': 203600, 'Transferencia': 155000 },
    movimientos: [
      { t: 'Egreso', d: 'Compra de hielo', v: -18000, h: '11:40 a. m.' },
      { t: 'Egreso', d: 'Compra de leche', v: -35000, h: '2:15 p. m.' },
      { t: 'Ingreso', d: 'Abono cuenta corriente Andrea L.', v: 60000, h: '4:05 p. m.' },
    ],
    historial: [
      { f: '1 dic', caja: 'Caja principal', usuario: 'Laura R.', total: 4892300, diff: 0 },
      { f: '30 nov', caja: 'Caja principal', usuario: 'Andrés C.', total: 5320100, diff: -12000 },
      { f: '29 nov', caja: 'Caja principal', usuario: 'Laura R.', total: 6108900, diff: 4500 },
      { f: '28 nov', caja: 'Caja principal', usuario: 'Camila T.', total: 4410700, diff: 0 },
    ],
  },

  productos: [
    { nombre: 'Cappuccino grande', cat: 'Café', precio: 11500, costo: 3100, stock: null, activo: true },
    { nombre: 'Latte mediano', cat: 'Café', precio: 9800, costo: 2700, stock: null, activo: true },
    { nombre: 'Americano', cat: 'Café', precio: 8000, costo: 1500, stock: null, activo: true },
    { nombre: 'Cold brew', cat: 'Café', precio: 11000, costo: 2900, stock: 18, activo: true },
    { nombre: 'Chai latte', cat: 'Bebidas', precio: 12500, costo: 3800, stock: null, activo: true },
    { nombre: 'Jugo natural', cat: 'Bebidas', precio: 9500, costo: 3200, stock: null, activo: true },
    { nombre: 'Agua con gas', cat: 'Bebidas', precio: 6500, costo: 2400, stock: 6, activo: true },
    { nombre: 'Croissant de jamón y queso', cat: 'Panadería', precio: 14900, costo: 5200, stock: 12, activo: true },
    { nombre: 'Pandebono', cat: 'Panadería', precio: 4500, costo: 1300, stock: 34, activo: true },
    { nombre: 'Torta de zanahoria', cat: 'Postres', precio: 13800, costo: 4600, stock: 3, activo: true },
    { nombre: 'Brownie', cat: 'Postres', precio: 7800, costo: 2100, stock: 0, activo: false },
    { nombre: 'Sándwich de pollo', cat: 'Cocina', precio: 24900, costo: 9800, stock: null, activo: true },
  ],

  clientes: [
    { nombre: 'Sofka Technologies S.A.S.', tel: '604 448 2200', tipoDoc: 'NIT', doc: '900123456', correo: 'facturacion@sofka.com.co', fe: true, compras: 18, ultima: 'Hace 3 días', gastado: 2150000, sellos: 4, premios: [], seg: 'Fiel', visitas: 18 },
    { nombre: 'Martina Gómez', tel: '300 412 8890', tipoDoc: 'CC', doc: '1036552018', correo: 'martina.gomez@correo.com', fe: false, compras: 14, ultima: 'Hoy', gastado: 612000, sellos: 9, premios: [{ nombre: 'Pandebono gratis', valor: 4500 }], seg: 'Fiel', visitas: 14 },
    { nombre: 'Carlos Mejía', tel: '311 208 4471', tipoDoc: 'CC', doc: '71884210', correo: 'carlos.mejia@correo.com', fe: true, compras: 9, ultima: 'Hoy', gastado: 498300, sellos: 6, premios: [{ nombre: 'Pandebono gratis', valor: 4500 }], seg: 'Habitual', visitas: 9 },
    { nombre: 'Andrea Lopera', tel: '315 887 1204', tipoDoc: 'CC', doc: '43221908', correo: 'andrea.lopera@correo.com', fe: false, compras: 22, ultima: 'Hoy', gastado: 1204800, sellos: 3, premios: [{ nombre: 'Cappuccino grande gratis', valor: 11500 }], seg: 'Fiel', visitas: 22 },
    { nombre: 'Juan Pablo Henao', tel: '304 551 9032', compras: 3, ultima: 'Hoy', gastado: 64000, sellos: 3, seg: 'Nuevo' },
    { nombre: 'Sara Velásquez', tel: '320 718 6655', compras: 6, ultima: 'Hoy', gastado: 211400, sellos: 6, seg: 'Habitual' },
    { nombre: 'Felipe Mora', tel: '318 902 3344', compras: 1, ultima: 'Hoy', gastado: 31500, sellos: 1, seg: 'Nuevo' },
    { nombre: 'Daniela Ruiz', tel: '301 664 2210', compras: 11, ultima: 'Hace 41 días', gastado: 389000, sellos: 8, seg: 'Dormido' },
    { nombre: 'Tomás Arango', tel: '312 445 7781', compras: 7, ultima: 'Hace 63 días', gastado: 254600, sellos: 7, seg: 'Dormido' },
  ],

  kds: {
    'Pendiente': [
      { id: 'Mesa 10', area: 'Barra', items: [[3, 'Cappuccino'], [2, 'Chai latte'], [1, 'Agua con gas']], min: 2 },
      { id: 'D-2042', area: 'Cocina', items: [[1, 'Bowl de frutas']], min: 1, nota: 'Sin banano' },
    ],
    'En preparación': [
      { id: 'Mesa 4', area: 'Cocina', items: [[1, 'Sándwich de pollo'], [1, 'Croissant']], min: 14, nota: 'Alergia al maní' },
      { id: 'M-118', area: 'Barra', items: [[2, 'Latte mediano']], min: 4 },
      { id: 'Mesa 1', area: 'Cocina', items: [[2, 'Torta de zanahoria']], min: 22 },
    ],
    'Terminado': [
      { id: 'M-117', area: 'Barra', items: [[1, 'Americano'], [1, 'Brownie']], min: 9 },
      { id: 'Mesa 7', area: 'Barra', items: [[2, 'Jugo natural']], min: 6 },
    ],
  },

  ventasHora: [[7, 180], [8, 420], [9, 610], [10, 520], [11, 380], [12, 690], [13, 740], [14, 410], [15, 350], [16, 470], [17, 560], [18, 820]],
  top: [['Cappuccino grande', 64, 736000], ['Latte mediano', 51, 499800], ['Croissant de jamón y queso', 38, 566200], ['Americano', 35, 280000], ['Torta de zanahoria', 22, 303600]],

  tablas: {
    propinas: {
      cols: ['Fecha', 'Mesero', 'Venta', 'Medio de pago', 'Propina'],
      rows: [['Hoy 6:42 p. m.', 'Andrés', '#4821', 'Tarjeta', 12650], ['Hoy 5:21 p. m.', 'Andrés', '#4815', 'Efectivo', 4890], ['Hoy 4:30 p. m.', 'Camila', '#4812', 'Nequi', 8760], ['Hoy 1:12 p. m.', 'Laura', '#4790', 'Tarjeta', 6200]],
      money: [4],
    },
    descuentos: {
      cols: ['Nombre', 'Tipo', 'Valor', 'Usos este mes', 'Estado'],
      rows: [['Cumpleaños', 'Porcentual', '15%', 23, 'Activo'], ['Empleados', 'Porcentual', '30%', 41, 'Activo'], ['Combo desayuno', 'Fijo', '$ 3.000', 112, 'Activo'], ['Black Friday', 'Porcentual', '20%', 0, 'Inactivo']],
      status: 4,
    },
    gastos: {
      cols: ['Fecha', 'Proveedor', 'Categoría', 'Comprobante', 'Vence', 'Total', 'Estado'],
      rows: [['2 dic', 'Café de Altura SAS', 'Insumos · Café', 'FE-2231', '—', 842000, 'Pagado'], ['1 dic', 'Lácteos del Valle', 'Insumos · Lácteos', 'FV-9910', '15 dic', 318400, 'A pagar'], ['30 nov', 'EPM', 'Servicios públicos', '—', '10 dic', 486200, 'A pagar'], ['28 nov', 'Panadería La Espiga', 'Insumos · Panadería', 'FE-118', '—', 214000, 'Pagado'], ['25 nov', 'Arriendo local', 'Arriendo', '—', '—', 3200000, 'Pagado']],
      money: [5], status: 6,
    },
    inventario: {
      cols: ['Ingrediente', 'Unidad', 'Stock actual', 'Mínimo', 'Costo unitario', 'Estado'],
      rows: [['Café en grano', 'kg', '7,4', '5', 68000, 'OK'], ['Leche entera', 'L', '12', '20', 4200, 'Bajo'], ['Leche de almendras', 'L', '3', '4', 14500, 'Bajo'], ['Harina de trigo', 'kg', '18', '10', 3900, 'OK'], ['Vasos 12 oz', 'und', '240', '300', 320, 'Bajo'], ['Zanahoria', 'kg', '4', '2', 2800, 'OK']],
      money: [4], status: 5,
    },
    proveedores: {
      cols: ['Proveedor', 'NIT', 'Contacto', 'Compras del mes', 'Saldo por pagar'],
      rows: [['Café de Altura SAS', '901.442.118-3', '310 220 4411', 2526000, 0], ['Lácteos del Valle', '890.118.442-1', '604 448 1122', 1273600, 318400], ['Panadería La Espiga', '900.887.210-6', '312 998 1020', 856000, 0], ['Desechables Antioquia', '901.002.331-9', '604 332 7788', 412000, 412000]],
      money: [3, 4],
    },
    finanzas: {
      cols: ['Cuenta', 'Tipo', 'Saldo', 'Último movimiento'],
      rows: [['Bancolombia ahorros ****4821', 'Banco', 18420300, 'Hoy'], ['Nequi negocio', 'Billetera', 2318400, 'Hoy'], ['Caja fuerte', 'Efectivo', 3150000, 'Ayer'], ['Cuentas por cobrar', 'Clientes', 642000, '28 nov']],
      money: [2],
    },
    facturas: {
      cols: ['Número', 'Fecha', 'Cliente', 'Tipo', 'Total', 'Estado DIAN'],
      rows: [['NUDF-1381', 'Hoy 6:42 p. m.', 'Carlos Mejía', 'Factura electrónica', 126500, 'Aceptada'], ['NUDP-3380', 'Hoy 5:40 p. m.', 'Sara Velásquez', 'POS electrónico', 35200, 'Aceptada'], ['NUDP-3379', 'Hoy 5:02 p. m.', 'Valentina P.', 'POS electrónico', 26400, 'Aceptada'], ['NUDF-1380', 'Hoy 4:30 p. m.', 'Andrea Lopera', 'Factura electrónica', 87600, 'Con notificación'], ['NUDP-3377', 'Ayer', 'Consumidor final', 'POS electrónico', 18200, 'Rechazada']],
      money: [4], status: 5,
    },
  },
};

// ---------- Cuentas de Clubify (las de Fidelización), para el Master Admin ----------
// Los negocios son las cuentas de Clubify Fidelización. Facturación no crea negocios, usuarios ni
// clientes: se enciende a mano sobre la misma cuenta y solo para negocios en Colombia (por ahora).
// "cuenta" y "clientes" son lo que el negocio ya tiene en Fidelización.
window.masterSeed = () => ({
  negocios: [
    { id: 'nudo', nombre: 'Nudo Coffee', pais: 'Colombia', ciudad: 'Medellín', plan: 'Pro', fidelizacion: true, facturacion: true, automatizaciones: true, wa: '+57 300 412 8890', mensajes: 214 },
    { id: 'gloriosa', nombre: 'La Gloriosa', pais: 'Colombia', ciudad: 'Medellín', plan: 'Pro', fidelizacion: true, facturacion: false, automatizaciones: false, wa: '', mensajes: 0,
      cuenta: { nombre: 'Valentina', apellidos: 'Restrepo', correo: 'valentina@lagloriosa.co', cel: '304 778 1290', tel: '604 322 1188', dir: 'Cra 43A # 10-15' },
      usuarios: [{ nombre: 'Mateo Uribe', correo: 'mateo@lagloriosa.co' }, { nombre: 'Daniela Cano', correo: 'daniela@lagloriosa.co' }],
      clientes: [{ nombre: 'Julián Arango', tel: '300 555 1201', compras: 12, sellos: 7, seg: 'Fiel' }, { nombre: 'Mariana Vélez', tel: '311 448 9087', compras: 5, sellos: 5, seg: 'Habitual' }, { nombre: 'Santiago Ríos', tel: '320 117 4432', compras: 2, sellos: 2, seg: 'Nuevo' }] },
    { id: 'tostado', nombre: 'Café Tostado SAS', pais: 'Colombia', ciudad: 'Bogotá', plan: 'Avanzado', fidelizacion: true, facturacion: false, automatizaciones: false, wa: '', mensajes: 0,
      cuenta: { nombre: 'Felipe', apellidos: 'Duarte', correo: 'felipe@cafetostado.co', cel: '310 902 4411', tel: '', dir: 'Calle 85 # 12-30' }, usuarios: [], clientes: [] },
    { id: 'pizza70', nombre: 'Pizzería La 70', pais: 'Colombia', ciudad: 'Medellín', plan: 'Pro', fidelizacion: true, facturacion: false, automatizaciones: true, wa: '+57 315 880 1122', mensajes: 96,
      cuenta: { nombre: 'Carolina', apellidos: 'Mesa', correo: 'caro@pizzeria70.co', cel: '315 880 1122', tel: '', dir: 'Cra 70 # 45-10' }, usuarios: [], clientes: [] },
    { id: 'andino', nombre: 'Café Andino', pais: 'Ecuador', ciudad: 'Quito', plan: 'Inicial', fidelizacion: true, facturacion: false, automatizaciones: false, wa: '', mensajes: 0, cuenta: { nombre: 'Andrés', apellidos: 'Paredes', correo: 'andres@cafeandino.ec', cel: '099 812 3344' }, usuarios: [], clientes: [] },
    { id: 'tacos', nombre: 'Tacos El Güero', pais: 'México', ciudad: 'Guadalajara', plan: 'Pro', fidelizacion: true, facturacion: false, automatizaciones: false, wa: '', mensajes: 0, cuenta: { nombre: 'Rodrigo', apellidos: 'Salas', correo: 'rodrigo@elguero.mx', cel: '33 1234 5678' }, usuarios: [], clientes: [] },
  ],
});
