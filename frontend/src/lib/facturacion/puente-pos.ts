// ============================================================================
//   Puente entre el POS (iframe) y la barra lateral de Clubify
// ============================================================================
// El POS de Jhon trae su propio riel de íconos (Restaurante, Ventas, …). Dentro
// del panel eso dejaba dos menús lado a lado, y el de Clubify vacío bajo el
// interruptor Fidelización | Facturación. Este puente:
//   1. lee el menú que el POS acaba de pintar (con permisos por rol, contadores
//      y página activa ya resueltos por el POS) y se lo manda a la página padre,
//      que lo pinta en la barra lateral con el estilo de Clubify;
//   2. esconde el riel del POS solo cuando la barra lateral de Clubify está a la
//      vista (pantallas lg, ≥1024 px, y la barra no guardada con su flecha). En
//      el celular el POS conserva su barra de abajo, porque ahí la lateral de
//      Clubify es un cajón escondido;
//   3. navega cuando la barra lateral se lo pide.
// Se inyecta al servir index.html (ver la ruta del pase) para no tocar los
// archivos de `pos-prototipo/`, que Jhon sigue editando.

export const TIPO_MENU = 'clubify-pos-menu';
export const TIPO_IR = 'clubify-pos-ir';

export type PaginaPos = { href: string; nombre: string; icono: string; on: boolean; cuenta: string; aviso: string };
export type SeccionPos = { nombre: string; icono: string; cuenta: string; on: boolean; paginas: PaginaPos[] };

/**
 * El prototipo decide si un negocio tiene Facturación con su propio «Master
 * Admin» de prueba (`window.masterSeed` + localStorage), que solo conoce sus
 * negocios de ejemplo: con el id real de la subcuenta decía «Clubify
 * Facturación no está activa». Quien decide de verdad es Clubify — el
 * interruptor de Master Admin y el país, comprobados al emitir el pase — así
 * que, si el POS llegó a servirse, el negocio está activado y es de Colombia.
 * Esto se lo dice al prototipo. Va justo después de data.js (que define
 * masterSeed) y antes de negocio.js (que lo lee).
 */
export const SCRIPT_ACTIVACION_POS = `<script>
(function () {
  var q = new URLSearchParams(location.search), id = q.get('negocio');
  if (!id || id === 'nudo' || typeof window.masterSeed !== 'function') return;
  var entrada = { id: id, nombre: q.get('nombre') || 'Tu negocio', pais: 'Colombia', ciudad: '', plan: '',
    fidelizacion: true, facturacion: true, automatizaciones: false, wa: '', mensajes: 0,
    cuenta: {}, usuarios: [], clientes: [] };
  var semilla = window.masterSeed;
  window.masterSeed = function () {
    var s = semilla();
    if (!s.negocios.some(function (n) { return n.id === id; })) s.negocios.push(entrada);
    return s;
  };
  try {
    var K = 'clubify2-master-v1', M = JSON.parse(localStorage.getItem(K));
    if (M && M.negocios) {
      var n = M.negocios.filter(function (x) { return x.id === id; })[0];
      if (n) { n.facturacion = true; n.pais = 'Colombia'; } else M.negocios.push(entrada);
      localStorage.setItem(K, JSON.stringify(M));
    }
  } catch (e) { /* sin almacenamiento: vale la semilla */ }
})();
</script>`;

export const SCRIPT_PUENTE_POS = `<script>
(function () {
  if (window.parent === window) return;
  var raiz = document.documentElement;
  var estilo = document.createElement('style');
  estilo.textContent =
    'html.clubify-incrustado aside.rx{display:none!important}' +
    'html.clubify-incrustado .shell.shell-rx{grid-template-columns:minmax(0,1fr)!important}' +
    'html.clubify-incrustado .shell-rx>.main{grid-column:1!important}';
  document.head.appendChild(estilo);

  // Con la barra de Clubify guardada (flecha «), el POS vuelve a mostrar su
  // riel angosto: si no, no quedaría ningún menú a la vista.
  var ancho, raizPadre;
  try { ancho = window.parent.matchMedia('(min-width: 1024px)'); raizPadre = window.parent.document.documentElement; } catch (e) { ancho = null; }
  function ajustar() {
    var guardada = !!(raizPadre && raizPadre.hasAttribute('data-barra-guardada'));
    raiz.classList.toggle('clubify-incrustado', !!(ancho && ancho.matches) && !guardada);
  }
  ajustar();
  if (ancho && ancho.addEventListener) ancho.addEventListener('change', ajustar);
  if (raizPadre) new MutationObserver(ajustar).observe(raizPadre, { attributes: true, attributeFilter: ['data-barra-guardada'] });

  function texto(el) { return el ? (el.textContent || '').trim() : ''; }
  var ultimo = '';
  function leer() {
    var rx = document.querySelector('aside.rx');
    var secciones = !rx ? [] : [].slice.call(rx.querySelectorAll('.rx-sec:not(.rx-logo)')).map(function (sec) {
      var b = sec.querySelector('.rx-btn');
      var spans = b ? b.querySelectorAll('span:not(.rx-b)') : [];
      return {
        nombre: texto(spans[spans.length - 1]),
        icono: b && b.querySelector('svg') ? b.querySelector('svg').outerHTML : '',
        cuenta: texto(b && b.querySelector('.rx-b')),
        on: !!(b && b.classList.contains('on')),
        paginas: [].slice.call(sec.querySelectorAll('.rx-fly a')).map(function (a) {
          var em = a.querySelector('em:not(.warn)'), w = a.querySelector('em.warn');
          return {
            href: a.getAttribute('href') || '',
            nombre: texto(a.querySelector('span')),
            icono: a.querySelector('svg') ? a.querySelector('svg').outerHTML : '',
            on: a.classList.contains('on'),
            cuenta: texto(em),
            aviso: texto(w)
          };
        })
      };
    });
    var json = JSON.stringify(secciones);
    if (json === ultimo) return;
    ultimo = json;
    window.parent.postMessage({ tipo: '${TIPO_MENU}', secciones: secciones }, location.origin);
  }
  var pendiente = 0;
  function programar() { if (!pendiente) pendiente = setTimeout(function () { pendiente = 0; leer(); }, 50); }
  new MutationObserver(programar).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', programar);
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || e.data.tipo !== '${TIPO_IR}') return;
    if (e.data.pedir) { ultimo = ''; leer(); return; }
    var h = String(e.data.href || '');
    if (/^#\\/f\\/[\\w-]+$/.test(h)) location.hash = h;
  });
  programar();
})();
</script>`;
