'use client';
import { textoDeLaCredencial } from '@/lib/credencial.mjs';
import { leerMonto } from '@/lib/monto-escrito.mjs';
import { useEffect, useRef, useState } from 'react';
import { api, getUser, setSession, clearSession } from '@/lib/api';
import {
  hayEscanerNativo,
  iniciarEscaneoNativo,
  detenerEscaneoNativo,
  vibrar,
  ErrorEscaner,
} from '@/lib/native-bridge';
import { useRouter } from 'next/navigation';
import { primaryHrefForUser } from '@/lib/modules';
import { Icon } from '@/components/Icon';
import { InstallPWAButton } from '@/components/InstallPWAButton';
import { ConsumoDeLaTarjeta } from '@/components/ConsumoDeLaTarjeta';
import { playScanSuccess, playScanError } from '@/lib/notify';

const SCANNER_SESSION_HOURS = 6;
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4949';

// Cards single-use: COUPON (oficial post 2026-05-15) + DISCOUNT/GIFT
// (legacy creados antes de la simplificación del wizard). Todos comparten
// la misma UX en el scanner: botón "Redimir cupón" + auto-promote a
// stamps card al redimir.
function isCouponLike(type: string | null | undefined): boolean {
  return type === 'COUPON' || type === 'DISCOUNT' || type === 'GIFT';
}

// Discriminador que manda el backend en /scanner/verify (ScanKind en
// backend/src/scanner/scanner.service.ts — espejo a mano porque el frontend
// no importa código del backend). Antes esta pantalla asumía que TODO traía
// `data.pass` y un convenio o un club, que no lo traen, la dejaba en blanco.
type ScanKind =
  | 'sellos'
  | 'cupon'
  | 'club'
  | 'convenio'
  | 'cuponera'
  | 'reserva'
  // Tarjeta Informativa: una credencial que no acumula nada. Sin esta rama
  // caía en la red de seguridad de abajo y el cajero leía «esta versión del
  // escáner no sabe mostrar este tipo de tarjeta» — que suena a escáner roto.
  | 'info';

// `unidad` viene en SINGULAR del plan del club («café», «clase», «lavada»).
// Pluralización mínima vocal→+s / consonante→+es: alcanza para las unidades
// reales de los planes sin traer una librería para un solo texto de caja.
function pluralUnidad(unidad: string, n: number) {
  if (n === 1) return unidad;
  return /[aeiouáéíóú]$/i.test(unidad) ? `${unidad}s` : `${unidad}es`;
}

// Cámara elegida a mano por el negocio. Se persiste por dispositivo: en
// varios Samsung la cámara que entrega facingMode:'environment' es la ultra
// gran angular, que tiene FOCO FIJO y nunca enfoca un código de cerca.
const CAMERA_KEY = 'clubify.scan.cameraId';

// Formatos para el BarcodeDetector nativo. PDF417 va primero porque es el
// que usan los pases de Clubify en Apple y en Google Wallet.
const NATIVE_FORMATS = [
  'pdf417',
  'qr_code',
  'code_128',
  'ean_13',
  'code_39',
  'aztec',
  'data_matrix',
];

function isPermissionError(e: any) {
  return e?.name === 'NotAllowedError' || /permission|denied/i.test(e?.message ?? '');
}

// Elige la cámara TRASERA por etiqueta. Acá antes iba cams[0], que en móvil
// suele ser la frontal → el escáner quedaba apuntando al lado equivocado.
function pickBackCamera(cams: Array<{ id: string; label: string }>) {
  return (
    cams.find((c) => /back|rear|trasera|traseira|environment/i.test(c.label ?? '')) ??
    cams[0]
  );
}

// BarcodeDetector nativo del sistema, si existe (Android Chrome con Google
// Play Services, macOS). Devuelve null en iOS/Safari y en navegadores sin
// Shape Detection API — ahí seguimos con el decodificador JS de html5-qrcode.
async function makeNativeDetector(): Promise<any | null> {
  const BD = (globalThis as any).BarcodeDetector;
  if (!BD) return null;
  try {
    const supported: string[] = await BD.getSupportedFormats();
    const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
    if (!formats.length) return null;
    return new BD({ formats });
  } catch {
    return null;
  }
}

function avatarClass(seed: string) {
  const sum = seed.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
  return `avatar-${(sum % 7) + 1}`;
}
function initials(name: string) {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
}

export default function ScanPage() {
  const router = useRouter();
  const scannerRef = useRef<any>(null);
  const [data, setData] = useState<any>(null);
  /** Canje de convenio recién registrado: qué aplicar y hasta cuándo se anula. */
  const [canjeHecho, setCanjeHecho] = useState<any>(null);
  // El último consumo de club hecho en esta pantalla, para poder deshacerlo.
  // Se borra al escanear otra tarjeta: deshacer el consumo de un cliente
  // estando ya con el siguiente delante sería peor que no poder deshacerlo.
  const [ultimoConsumo, setUltimoConsumo] = useState<string | null>(null);

  /**
   * Total del tiquete por beneficio. Un solo estado compartido hacía que, con
   * dos beneficios que piden monto, lo tecleado en uno viajara con el canje del
   * otro.
   */
  const [montoTiquete, setMontoTiquete] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  // Cuando el tope diario bloquea un sello y quien escanea es SUPER_ADMIN,
  // guardamos los argumentos del intento para poder reintentarlo forzado.
  const [topeBloqueado, setTopeBloqueado] = useState<{
    action: string;
    amount: number;
    pin?: string;
    purchaseAmount?: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState('');
  const [scanning, setScanning] = useState(false);
  // Linterna (torch) + su disponibilidad. El botón solo se muestra si el
  // equipo la soporta. Ayuda al autofocus por contraste en locales con poca
  // luz, donde muchas cámaras Android no enfocan bien.
  // ¿Corremos dentro de la app con escáner nativo? Se resuelve tras montar
  // porque leer window durante el render rompe la hidratación.
  const [esNativo, setEsNativo] = useState(false);
  const [miraNativa, setMiraNativa] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  // Loop del detector nativo + guard para que los dos motores (nativo y JS)
  // no procesen el mismo código y disparen dos /scanner/verify.
  const nativeLoopRef = useRef<any>(null);
  const handledRef = useRef(false);
  // Zoom óptico/digital del track, si el equipo lo expone.
  const [zoom, setZoom] = useState<
    { min: number; max: number; step: number; value: number } | null
  >(null);
  // Selector de cámara + línea de diagnóstico (qué cámara, qué motor y a qué
  // resolución está corriendo) para poder depurar por screenshot.
  const [cameras, setCameras] = useState<Array<{ id: string; label: string }>>([]);
  const [activeCamId, setActiveCamId] = useState<string | null>(null);
  const [diag, setDiag] = useState<string>('');
  // Sesión: si no hay user, mostrar login inline (no redirect a /login,
  // así el staff con dispositivo del local no sale del scan)
  const [user, setUser] = useState<any>(null);
  const [loginForm, setLoginForm] = useState({ email: '', password: '' });
  const [loggingIn, setLoggingIn] = useState(false);
  const [loginErr, setLoginErr] = useState<string | null>(null);
  // Modal "agregar más sellos" (requiere PIN del super admin)
  const [showMoreModal, setShowMoreModal] = useState(false);
  const [moreForm, setMoreForm] = useState({ amount: 2, pin: '' });
  const [moreErr, setMoreErr] = useState<string | null>(null);
  // Modal de compra: aparece al tocar "Agregar sello / Registrar visita".
  // Pide el monto pagado (regla de negocio: 1 scan = 1 sello, monto solo
  // informativo para analytics). Si action=VISIT, el botón dice "registrar visita".
  const [showPurchase, setShowPurchase] = useState<null | 'STAMP' | 'VISIT'>(null);
  const [purchaseAmount, setPurchaseAmount] = useState<string>('');
  const [purchaseErr, setPurchaseErr] = useState<string | null>(null);

  function stopNativeLoop() {
    if (nativeLoopRef.current) {
      clearTimeout(nativeLoopRef.current);
      nativeLoopRef.current = null;
    }
  }

  // Punto ÚNICO de entrada para un código leído, venga del detector nativo o
  // del decodificador JS de html5-qrcode.
  async function handleResult(text: string) {
    if (handledRef.current) return;
    handledRef.current = true;
    stopNativeLoop();
    // Detener primero para evitar callbacks duplicados
    try {
      await scannerRef.current?.stop();
    } catch {}
    setScanning(false);
    await verify(text);
  }

  // Loop del detector NATIVO — lee el <video> a resolución completa.
  //
  // Por qué existe: html5-qrcode NO decodifica el video, decodifica un canvas
  // que dimensiona en píxeles CSS del qrbox (`foreverScan`: drawImage del
  // recorte del video hacia un canvas de qrRegion.width × qrRegion.height).
  // En un celular eso son ~310×160 px. Un PDF417 corto tiene ~136 módulos de
  // ancho: si el código ocupa medio cuadro quedan ~1.1 px por módulo →
  // imposible de decodificar. Y como `scanContext` le pasa ESE canvas al
  // BarcodeDetector, activarlo dentro de la librería tampoco resolvía nada.
  // Leyendo el <video> directo trabajamos con los 1920×1080 reales.
  //
  // Efecto lateral bueno: este loop es independiente de `foreverScan`, así que
  // sigue escaneando aunque el setupUi de la librería falle (su validación de
  // qrbox corre dentro del listener 'playing', DESPUÉS de que start() ya
  // resolvió — si tira, la cámara se ve encendida pero nunca decodifica).
  function startNativeLoop(detector: any) {
    const tick = async () => {
      nativeLoopRef.current = null;
      if (handledRef.current || !detector) return;
      const video = document.querySelector<HTMLVideoElement>('#qr-reader video');
      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        try {
          const codes = await detector.detect(video);
          const raw = codes?.[0]?.rawValue;
          if (raw) {
            await handleResult(raw);
            return;
          }
        } catch {
          // Frame no legible o detector ocupado: se reintenta al próximo tick.
        }
      }
      if (!handledRef.current) nativeLoopRef.current = setTimeout(tick, 120);
    };
    stopNativeLoop();
    nativeLoopRef.current = setTimeout(tick, 300);
  }

  // Post-arranque, todo best-effort: nada de acá puede tumbar una cámara que
  // ya está funcionando.
  async function afterStart(detector: any) {
    const inst = scannerRef.current as any;
    // Resolución alta SOLO si hay detector nativo, porque solo él lee el video
    // completo. Con el decodificador JS es CONTRAPRODUCENTE: su canvas mide lo
    // mismo (~310 px) pidas la resolución que pidas, así que 1920 px de origen
    // implican un submuestreo de 5.7× que se come las barras finas del PDF417.
    // Sin detector nativo dejamos la que elija el driver (~640×480, ~1.9×).
    if (detector) {
      try {
        await inst?.applyVideoConstraints({
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        });
      } catch (e) {
        console.warn('[scan] resolución ideal no aplicada:', e);
      }
    }
    // Enfoque continuo: soporte parcial en Android, se ignora solo si no está.
    try {
      await inst?.applyVideoConstraints({ advanced: [{ focusMode: 'continuous' }] });
    } catch (e) {
      console.warn('[scan] focusMode continuous no soportado:', e);
    }

    let caps: any = null;
    try {
      caps = inst?.getRunningTrackCameraCapabilities?.();
    } catch {}
    try {
      setTorchSupported(!!caps?.torchFeature?.().isSupported?.());
    } catch {
      setTorchSupported(false);
    }
    setTorchOn(false);
    // Zoom: acercar hace que el código ocupe más cuadro = más píxeles reales
    // por módulo del barcode. Es el mejor remedio cuando al equipo le tocó una
    // cámara gran angular.
    try {
      const z = caps?.zoomFeature?.();
      if (z?.isSupported?.()) {
        const min = z.min() ?? 1;
        const max = Math.min(z.max() ?? 1, 5);
        const step = z.step() || 0.1;
        setZoom(max > min ? { min, max, step, value: z.value() ?? min } : null);
      } else {
        setZoom(null);
      }
    } catch {
      setZoom(null);
    }

    let settings: any = {};
    try {
      settings = inst?.getRunningTrackSettings?.() ?? {};
    } catch {}
    setActiveCamId(settings.deviceId ?? null);
    setDiag(
      `${detector ? 'nativo' : 'JS'} · ${settings.width ?? '?'}×${settings.height ?? '?'}`,
    );
    // enumerateDevices y NO Html5Qrcode.getCameras(): este último abre un
    // getUserMedia temporal para forzar el permiso, y pedir un segundo stream
    // con la cámara ya andando la puede robar en varios Android. Como el
    // permiso ya está dado, enumerateDevices trae las etiquetas igual.
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      setCameras(
        devs
          .filter((d) => d.kind === 'videoinput')
          .map((d, i) => ({ id: d.deviceId, label: d.label || `Cámara ${i + 1}` })),
      );
    } catch {
      setCameras([]);
    }

    if (detector) startNativeLoop(detector);
  }

  // Inicia (o re-inicia) el scanner. Idempotente.
  async function startScanner() {
    setErr(null);
    handledRef.current = false;

    // Dentro de la app: escáner NATIVO (MLKit). Lee bastante mejor que el
    // decodificador JS con poca luz y a distancia, que es como se escanea en
    // un mostrador. Abre su propia pantalla a pantalla completa, así que la
    // cámara web de más abajo ni se enciende.
    if (hayEscanerNativo()) {
      setScanning(true);
      setMiraNativa(true);
      try {
        await iniciarEscaneoNativo(async (texto) => {
          // El lector sigue disparando mientras el código esté a la vista:
          // handledRef corta las lecturas repetidas del MISMO escaneo.
          if (handledRef.current) return;
          await detenerEscaneoNativo();
          setMiraNativa(false);
          await vibrar('ok');
          await handleResult(texto);
        });
      } catch (e: any) {
        await detenerEscaneoNativo();
        setMiraNativa(false);
        await vibrar('error');
        setErr(
          e instanceof ErrorEscaner
            ? e.message
            : 'No se pudo abrir el escáner. Pega el código manualmente abajo.',
        );
        setScanning(false);
      }
      return;
    }

    try {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import(
        'html5-qrcode',
      );
      if (!scannerRef.current) {
        scannerRef.current = new Html5Qrcode('qr-reader', {
          // Formatos: QR + códigos de barra de wallets (PDF417 = Apple
          // Wallet, Code128/EAN13/Code39 = tarjetas físicas, etc.)
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.PDF_417,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.AZTEC,
            Html5QrcodeSupportedFormats.DATA_MATRIX,
          ],
          // Ojo: esto ya viene en true por default y sirve de poco — la
          // librería le pasa al BarcodeDetector su canvas reducido, no el
          // video. El detector nativo que sí mueve la aguja es el loop propio
          // de startNativeLoop(). Se deja explícito para que no se lea como
          // "falta activarlo".
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        });
      }
      // Se resuelve ANTES de arrancar porque decide dos cosas del arranque:
      // los fps del decodificador JS (que pasa a ser respaldo) y si conviene
      // pedirle resolución alta a la cámara.
      const detector = await makeNativeDetector();
      const scanConfig = {
        // Con detector nativo, html5-qrcode queda de red de seguridad: bajamos
        // sus fps y le sacamos el reintento espejado para no comernos la CPU
        // decodificando 1080p dos veces por frame en paralelo al loop nativo.
        fps: detector ? 4 : 10,
        disableFlip: !!detector,
        qrbox: (vw: number, vh: number) => {
          // Región de ESCANEO generosa (casi todo el cuadro). El "recuadro de
          // mira" VISIBLE ya NO lo dibuja html5-qrcode (su #qr-shaded-region se
          // oculta por CSS) — lo pintamos nosotros en el render.
          // El clamp a 50 no es cosmético: validateQrboxSize LANZA por debajo
          // de MIN_QR_BOX_SIZE, y ese throw ocurre dentro del listener
          // 'playing', o sea DESPUÉS de que start() resolvió → quedaría la
          // cámara encendida sin decodificar nunca, sin error visible.
          const width = Math.min(vw, Math.max(50, Math.round(vw * 0.92)));
          const height = Math.min(vh, Math.max(50, Math.round(vh * 0.85)));
          return { width, height };
        },
        aspectRatio: 1.5,
      };
      // OJO: html5-qrcode 2.3.8 NO acepta constraints extra en start() — su
      // createVideoConstraints exige un objeto de EXACTAMENTE 1 clave
      // (facingMode|deviceId) o un string deviceId; pasar width/height/advanced
      // lanzaba y caía al fallback = primera cámara (FRONTAL en móvil) →
      // escáner inservible. El resto se aplica post-start en afterStart().
      const tryStart = (source: any) =>
        scannerRef.current.start(source, scanConfig, handleResult, () => {});

      let saved: string | null = null;
      try {
        saved = localStorage.getItem(CAMERA_KEY);
      } catch {}

      let started = false;
      let lastErr: any = null;
      // 1) Cámara que el negocio eligió a mano (si la guardó).
      if (saved) {
        try {
          await tryStart(saved);
          started = true;
        } catch (e: any) {
          lastErr = e;
          if (isPermissionError(e)) throw e;
        }
      }
      // 2) Trasera por facingMode — el caso normal (celular del local).
      if (!started) {
        try {
          await tryStart({ facingMode: 'environment' });
          started = true;
        } catch (e: any) {
          lastErr = e;
          if (isPermissionError(e)) throw e; // no insistir, mostrar el mensaje claro
        }
      }
      // 3) Fallback (#scan 2026-06-19): en laptops/desktops sin cámara trasera
      // facingMode:'environment' falla y la cámara queda NEGRA. Elegimos por
      // etiqueta en vez de cams[0], que en móvil es la frontal.
      if (!started) {
        const cams = await Html5Qrcode.getCameras();
        if (!cams || cams.length === 0) throw lastErr ?? new Error('Sin cámaras');
        await tryStart(pickBackCamera(cams).id);
      }
      setScanning(true);
      afterStart(detector);
    } catch (e: any) {
      const msg = e?.message ?? '';
      setErr(
        msg.includes('permission') || e?.name === 'NotAllowedError'
          ? 'Permiso de cámara denegado. Habilitalo desde el icono del candado en la URL y vuelve a intentar.'
          : 'No se pudo acceder a la cámara. Pega el código manualmente abajo.',
      );
      setScanning(false);
    }
  }

  async function stopScanner() {
    stopNativeLoop();
    if (!scannerRef.current) return;
    try {
      await scannerRef.current.stop();
    } catch {}
    setScanning(false);
    setTorchSupported(false);
    setTorchOn(false);
    setZoom(null);
  }

  async function applyZoom(v: number) {
    try {
      const z = (scannerRef.current as any)
        ?.getRunningTrackCameraCapabilities?.()
        ?.zoomFeature?.();
      if (!z?.isSupported?.()) return;
      await z.apply(v);
      setZoom((prev) => (prev ? { ...prev, value: v } : prev));
    } catch (e) {
      console.warn('[scan] zoom no aplicado:', e);
    }
  }

  // Cambiar de cámara. Se persiste para que el negocio no tenga que elegirla
  // en cada turno: en Samsung la cámara "trasera" por defecto puede ser la
  // ultra gran angular (foco fijo), y ninguna cantidad de enfoque la arregla.
  async function switchCamera(id: string) {
    try {
      localStorage.setItem(CAMERA_KEY, id);
    } catch {}
    setActiveCamId(id);
    await stopScanner();
    setTimeout(() => startScanner(), 50);
  }

  // Linterna: la enciende/apaga sobre el track ya activo. Solo se llama desde
  // el botón, que a su vez solo se muestra si torchSupported === true.
  async function toggleTorch() {
    try {
      const caps = (scannerRef.current as any)?.getRunningTrackCameraCapabilities?.();
      const torch = caps?.torchFeature?.();
      if (!torch?.isSupported?.()) {
        setTorchSupported(false);
        return;
      }
      const next = !torchOn;
      await torch.apply(next);
      setTorchOn(next);
    } catch (e) {
      console.warn('[scan] no se pudo alternar la linterna:', e);
    }
  }

  // Tap-para-enfocar: si el enfoque continuo no dispara (común en gama media
  // Android), tocar la imagen fuerza un re-enfoque puntual (single-shot) y
  // luego vuelve a continuo. single-shot tiene soporte parcial → try/catch.
  async function tapToFocus() {
    if (!scanning) return;
    try {
      await (scannerRef.current as any)?.applyVideoConstraints({
        advanced: [{ focusMode: 'single-shot' }],
      });
      setTimeout(() => {
        // applyVideoConstraints LANZA sincrónicamente (getRenderedCameraOrFail)
        // si el scanner ya se detuvo — un .catch() encadenado no lo agarra y
        // quedaba como excepción suelta al escanear dentro de estos 1.2s.
        try {
          (scannerRef.current as any)
            ?.applyVideoConstraints({ advanced: [{ focusMode: 'continuous' }] })
            ?.catch(() => {});
        } catch {}
      }, 1200);
    } catch (e) {
      console.warn('[scan] tap-para-enfocar no soportado:', e);
    }
  }

  // "Escanear otro" — re-arranca la cámara sobre el mismo div
  async function scanAnother() {
    setData(null);
    setErr(null);
    // Limpiar el canje de convenio: si se quedara, el siguiente cliente vería
    // el beneficio del anterior en pantalla.
    setCanjeHecho(null);
    // Igual con el consumo de club: «Deshacer el último» con el siguiente
    // cliente ya en pantalla le devolvería el café al que no era.
    setUltimoConsumo(null);
    setMontoTiquete({});
    setTimeout(() => startScanner(), 50);
  }

  useEffect(() => {
    return () => {
      detenerEscaneoNativo();
    };
  }, []);

  useEffect(() => {
    setEsNativo(hayEscanerNativo());
    const u = getUser();
    setUser(u);
    if (!u) return; // muestra login inline en vez de redirect
    startScanner();
    return () => {
      stopScanner();
      scannerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function volverAtras() {
    // Cortar el escaneo antes de irse: si la página se desmonta con la cámara
    // nativa abierta, el usuario queda con el panel invisible por detrás.
    detenerEscaneoNativo().catch(() => null);
    stopScanner().catch(() => null);
    if (window.history.length > 1) {
      router.back();
      return;
    }
    router.push(primaryHrefForUser(getUser()));
  }

  async function doLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginErr(null);
    setLoggingIn(true);
    try {
      const res = await fetch(`${API_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: loginForm.email.trim(),
          password: loginForm.password,
          scope: 'scanner', // backend firma JWT 6h en vez del default
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || 'Credenciales inválidas');
      setSession(body.accessToken, body.user, {
        maxAgeSeconds: SCANNER_SESSION_HOURS * 3600,
        refreshToken: body.refreshToken,
      });
      setUser(body.user);
      setLoginForm({ email: '', password: '' });
      // Iniciar scanner después del login
      setTimeout(() => startScanner(), 50);
    } catch (e: any) {
      setLoginErr(e.message || 'Error de login');
    } finally {
      setLoggingIn(false);
    }
  }

  async function logout() {
    if (!confirm('¿Cerrar sesión del escáner?')) return;
    await stopScanner();
    clearSession();
    setUser(null);
    setData(null);
    setErr(null);
  }

  async function verify(qrToken: string) {
    setErr(null);
    setBusy(true);
    try {
      const res = await api('/scanner/verify', {
        method: 'POST',
        body: JSON.stringify({ qrToken }),
      });
      setData(res);
      playScanSuccess();
      // Vibración táctil corta si está disponible (Android/PWA)
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(60);
        } catch {}
      }
    } catch (e: any) {
      // Diagnóstico (2026-06-19): si no resuelve, mostramos el valor leído
      // (truncado) para identificar el formato del barcode del pase viejo.
      const shown =
        qrToken.length > 50 ? `${qrToken.slice(0, 50)}…(${qrToken.length})` : qrToken;
      setErr(`${e.message}  ·  [código leído: ${shown}]`);
      playScanError();
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate([80, 60, 80]);
        } catch {}
      }
    } finally {
      setBusy(false);
    }
  }

  async function act(
    action: string,
    amount = 1,
    pin?: string,
    purchaseAmount?: number,
    // Sello REGALADO: sin compra detras. El backend no exige monto cuando
    // viene esto, y guarda `purchaseAmount` en null — un regalo no puede
    // contar como venta del negocio.
    giftReason?: 'COURTESY' | 'SPECIAL_DATE',
    // Solo lo manda el boton "Sellar de todos modos", que aparece unicamente
    // a un SUPER_ADMIN despues de que el tope del dia haya bloqueado el sello.
    // Antes el admin se saltaba el tope sin enterarse: sellaba de mas creyendo
    // que el limite estaba puesto, y no habia forma de probar el limite desde
    // una cuenta de admin.
    override?: boolean,
  ) {
    if (!data?.pass) return;
    setBusy(true);
    try {
      const res = await api('/stamps', {
        method: 'POST',
        body: JSON.stringify({
          passId: data.pass.id,
          action,
          amount,
          ...(pin ? { pin } : {}),
          // Un regalo no manda monto: son excluyentes.
          ...(giftReason
            ? { giftReason }
            : purchaseAmount !== undefined
              ? { purchaseAmount }
              : {}),
          ...(override ? { override: true } : {}),
        }),
      });
      // El backend devuelve `pass` sin includes (solo campos del Pass).
      // Conservamos card/customer/tenant del state previo, solo
      // sobreescribimos los campos numéricos que cambiaron.
      // Si el cupón fue transformado in-place a stamps card, el
      // backend devuelve el pass completo (incluido el card nuevo
      // tipo STAMPS). Pisamos el state con el response — el spread
      // de `res.pass` SOBREESCRIBE el card viejo con el nuevo;
      // `data.pass.tenant` se conserva porque no viene en res.pass.
      if (res.transformedToStamps) {
        setData({
          ...data,
          pass: {
            ...data.pass,
            ...res.pass,
          },
          justTransformedFromCoupon: true,
          // El estado se arrastra con `...data`: sin esto, el aviso del cupón
          // indefinido de un canje anterior seguiría pintado junto al de la
          // transformación, diciendo dos cosas distintas a la vez.
          cuponIndefinidoCanjeado: false,
        });
      } else {
        setData({
          ...data,
          pass: {
            ...data.pass,
            stampsCount: res.pass.stampsCount,
            pointsBalance: res.pass.pointsBalance,
            cashbackBalance: res.pass.cashbackBalance,
            visitsCount: res.pass.visitsCount,
            currentTier: res.pass.currentTier,
            tierProgress: res.pass.tierProgress,
            status: res.pass.status,
            lastActivityAt: res.pass.lastActivityAt,
          },
          // El cupón que NO se gasta (indefinido) se canjea y todo sigue igual
          // en pantalla: mismo «Disponible», mismo botón. Sin una señal, el
          // cajero vuelve a pulsar y cada toque de más es otro canje contado y
          // otro push al cliente.
          cuponIndefinidoCanjeado:
            action === 'REDEEM' &&
            isCouponLike(data.pass.card.type) &&
            res.pass.status === 'ACTIVE',
        });
      }
      setTopeBloqueado(null);
      playScanSuccess();
    } catch (e: any) {
      setErr(e.message);
      // Si lo que bloqueo fue el tope del dia y quien escanea es admin,
      // guardamos con que argumentos reintentar para ofrecer el forzado.
      const esTope = /sello/i.test(e?.message ?? '') && /(ya recibió|máximo)/i.test(e?.message ?? '');
      setTopeBloqueado(
        esTope && user?.role === 'SUPER_ADMIN'
          ? { action, amount, pin, purchaseAmount }
          : null,
      );
      playScanError();
    } finally {
      setBusy(false);
    }
  }

  // Wallet V3 — restar un sello (-1) con confirmación. Piso 0 (el backend
  // también lo garantiza). Gateado por la marca (walletAdvanced.removeStamps).
  async function removeStamp() {
    if (!data?.pass) return;
    const isVisits = data.pass.card?.type === 'VISITS';
    const current = isVisits ? data.pass.visitsCount ?? 0 : data.pass.stampsCount ?? 0;
    if (current <= 0) {
      setErr(isVisits ? 'El cliente no tiene visitas que restar.' : 'El cliente no tiene sellos que restar.');
      playScanError();
      return;
    }
    if (!confirm(isVisits ? '¿Seguro que deseas eliminar una visita?' : '¿Seguro que deseas eliminar un sello?')) {
      return;
    }
    await act('STAMP_REMOVE', 1);
  }

  // Consumir 1 del cupo del club. La autorización REAL la da el backend con
  // su UPDATE condicional (dos cajas pueden escanear la misma tarjeta a la
  // vez): lo que se ve en pantalla nunca autoriza nada, acá solo se refleja
  // lo que él respondió.
  async function consumirClub() {
    if (!data?.membresiaId) return;
    setErr(null);
    setBusy(true);
    try {
      const res = await api(`/club/caja/consumir/${data.membresiaId}`, {
        method: 'POST',
        body: JSON.stringify({ cantidad: 1 }),
      });
      setData({
        ...data,
        saldo: res.saldo,
        // El backend solo consume membresías ACTIVA: si respondió ok, el
        // estado no cambió y poder seguir depende solo del saldo restante.
        puedeConsumir: res.saldo > 0,
      });
      // Se guarda el consumo para poder deshacerlo. Un doble toque del cajero
      // le costaba un café al cliente sin forma de devolvérselo: el backend
      // tenía la anulación hecha —con su idempotencia y su push— y aquí se
      // tiraba el identificador que hacía falta para llamarla.
      setUltimoConsumo(res.consumoId ?? null);
      playScanSuccess();
    } catch (e: any) {
      setErr(e.message);
      playScanError();
    } finally {
      setBusy(false);
    }
  }

  /**
   * Deshace el último consumo del club.
   *
   * Solo el último y solo mientras la tarjeta siga en pantalla: es para el
   * resbalón del momento, no un panel de correcciones. Lo que se puede o no
   * devolver lo decide el backend —un consumo de un período anterior no
   * devuelve nada, para no regalar cupo del mes nuevo— y aquí se refleja su
   * respuesta tal cual.
   */
  async function deshacerConsumoClub() {
    if (!ultimoConsumo) return;
    setErr(null);
    setBusy(true);
    try {
      const res = await api(`/club/caja/anular/${ultimoConsumo}`, {
        method: 'POST',
      });
      if (res.devuelto > 0 && data) {
        setData({ ...data, saldo: res.saldo, puedeConsumir: res.saldo > 0 });
      } else {
        setErr('Ese consumo ya no se puede deshacer.');
      }
      setUltimoConsumo(null);
    } catch (e: any) {
      setErr(e.message);
      playScanError();
    } finally {
      setBusy(false);
    }
  }

  /**
   * Registra el canje de un beneficio de convenio.
   *
   * Sin esto el módulo entero era decorativo: el cajero veía qué aplicar pero
   * no quedaba rastro, así que `canjesCount` no subía nunca, los topes («1 al
   * día») no mordían jamás y el informe del aliado decía 0 usos para siempre.
   *
   * La autorización REAL la da el backend dentro de su candado: dos cajas
   * pueden escanear la misma tarjeta a la vez y lo que se ve aquí nunca
   * autoriza nada.
   */
  async function canjearConvenio(cuponId: string, compraMonto?: number | null) {
    if (!data?.tarjetaId) return;
    setErr(null);
    setBusy(true);
    try {
      const res = await api('/convenios/caja/canjear', {
        method: 'POST',
        body: JSON.stringify({
          tarjetaId: data.tarjetaId,
          cuponId,
          compraMonto: compraMonto ?? null,
        }),
      });
      setCanjeHecho(res);
      playScanSuccess();
    } catch (e: any) {
      setErr(e.message);
      playScanError();
    } finally {
      setBusy(false);
    }
  }

  /** Anula el canje recién registrado. Ventana corta, del lado del servidor. */
  async function anularConvenio(canjeId: string) {
    setErr(null);
    setBusy(true);
    try {
      await api(`/convenios/caja/anular/${canjeId}`, { method: 'POST' });
      setCanjeHecho(null);
      playScanSuccess();
    } catch (e: any) {
      setErr(e.message);
      playScanError();
    } finally {
      setBusy(false);
    }
  }

  // ─── Login inline cuando no hay sesión ───
  if (!user) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center p-5">
        <div className="card card-pad max-w-sm w-full">
          <div className="text-center mb-4">
            <div className="text-4xl mb-2">📷</div>
            <h1 className="text-xl font-bold m-0">Iniciar sesión</h1>
            <p className="text-xs text-mute mt-1.5">
              La sesión del escáner dura {SCANNER_SESSION_HOURS} horas — alcanza
              para todo un turno.
            </p>
          </div>
          <form onSubmit={doLogin} className="space-y-3">
            <div>
              <label className="label">Email</label>
              <input
                type="email"
                className="input"
                value={loginForm.email}
                onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })}
                required
                autoFocus
              />
            </div>
            <div>
              <label className="label">Contraseña</label>
              <input
                type="password"
                className="input"
                value={loginForm.password}
                onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                required
              />
            </div>
            {loginErr && (
              <div className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad-ink">
                {loginErr}
              </div>
            )}
            <button className="btn-primary w-full justify-center" disabled={loggingIn}>
              {loggingIn ? 'Entrando…' : `Iniciar (sesión ${SCANNER_SESSION_HOURS}h)`}
            </button>
          </form>
          <div className="text-center mt-4">
            <a href="/login" className="text-xs text-mute hover:text-ink">
              Login normal del panel →
            </a>
          </div>
        </div>
      </div>
    );
  }

  // ── Despacho por familia de tarjeta ──
  // Las respuestas SIN `kind` pero CON `pass` se pintan con la pantalla de
  // siempre: así siguen funcionando los pases de reserva (su servicio no pasa
  // por verify()) y un backend desplegado antes que este frontend.
  const kind: ScanKind | undefined = data?.kind;
  const esPantallaDePase =
    !!data &&
    (kind === 'sellos' ||
      kind === 'cupon' ||
      // Una reserva CON tarjeta se pinta como cualquier pase: la cabecera de
      // la reserva va encima para que el cajero vea que acaba de confirmar la
      // asistencia. Sin tarjeta tiene su propia pantalla, más abajo.
      (kind === 'reserva' && !!data.pass) ||
      (kind == null && !!data.pass));
  /** Reserva confirmada de alguien que todavía no tiene tarjeta. */
  const esReservaSinTarjeta = !!data && kind === 'reserva' && !data.pass;
  const esKindDesconocido =
    !!data &&
    !esPantallaDePase &&
    !esReservaSinTarjeta &&
    kind !== 'club' &&
    kind !== 'convenio' &&
    kind !== 'cuponera' &&
    kind !== 'info';
  /** Credencial: se identifica a la persona y no se sella nada. */
  const esCredencial = !!data && kind === 'info' && !!data.pass;

  return (
    <div className="min-h-screen bg-bg">
      {/* Mira del escáner NATIVO. La cámara la pinta el sistema por detrás del
          WebView (body.escaner-nativo-activo lo deja transparente), así que
          esto es lo ÚNICO visible mientras dura el escaneo. La proporción
          2.3:1 es la del código de barras de un pase de wallet: con el
          cuadrado que trae la pantalla del sistema la gente intentaba encajar
          la tarjeta entera y no leía. */}
      {miraNativa && (
        <div className="escaner-mira fixed inset-0 z-[100] flex flex-col">
          <div className="flex-1 flex items-center justify-center px-6">
            <div
              className="relative w-full"
              style={{ maxWidth: 440, aspectRatio: '2.3 / 1' }}
            >
              <div className="absolute inset-0 rounded-2xl border-[3px] border-white/90 shadow-[0_0_0_100vmax_rgba(0,0,0,.45)]" />
              <div className="absolute -top-9 left-0 right-0 text-center text-white text-sm font-medium drop-shadow">
                Apunta al código del cliente
              </div>
            </div>
          </div>
          <div
            className="p-6 flex justify-center"
            style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom))' }}
          >
            <button
              type="button"
              onClick={async () => {
                await detenerEscaneoNativo();
                setMiraNativa(false);
                setScanning(false);
              }}
              className="bg-white text-ink font-semibold rounded-pill px-7 py-3 shadow-lg"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      <div className="w-full max-w-lg mx-auto p-3 sm:p-5">
        {/* Header — compacto en mobile */}
        <div className="flex items-center justify-between mb-2 sm:mb-3">
          <div className="flex items-center gap-2 min-w-0">
            {/* Volver: la única salida era "Salir", que cierra la SESIÓN — y en
                un mostrador eso obliga a reescribir la contraseña solo para
                consultar algo en el panel. Se vuelve por donde se entró
                (history.back); si no hay historial —se abrió el escáner
                directo— se cae al destino que corresponde al rol. */}
            <button
              type="button"
              onClick={volverAtras}
              className="btn-ghost text-xs px-2 shrink-0"
              title="Volver"
              aria-label="Volver"
            >
              ← Volver
            </button>
            <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold leading-tight">Escáner</h1>
            <div className="text-[10px] text-mute truncate">
              👤 {user.fullName ?? user.email}
            </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <InstallPWAButton className="btn-ghost text-xs hidden sm:inline-flex" label="Instalar" />
            <button
              type="button"
              onClick={logout}
              className="btn-ghost text-xs"
              title="Cerrar sesión"
            >
              <Icon name="out" size={12} /> Salir
            </button>
          </div>
        </div>

        {!data && (
          <div className="text-center text-xs text-mute mb-2">
            📷 Apunta la cámara al{' '}
            <strong className="text-ink">código de barras</strong> o QR
          </div>
        )}

        {/* Camera viewport — se ajusta EXACTO al video (ver el style de
            abajo), así el recuadro de mira queda centrado sobre la imagen y no
            sobre relleno negro. El wrapper 'relative' aloja los controles
            sobrepuestos (linterna, hint) sin que html5-qrcode los borre al
            inyectar el <video>. */}
        {esNativo && !data && (
          <div className="rounded-card border border-line bg-surface p-6 text-center">
            <div className="text-4xl mb-3">📷</div>
            <p className="text-sm text-mute leading-relaxed mb-4">
              {scanning
                ? 'Apunta la cámara al código del cliente.'
                : 'Toca para abrir la cámara y leer el código del cliente.'}
            </p>
            <button
              type="button"
              onClick={startScanner}
              className="btn-primary w-full justify-center py-3.5 text-base font-semibold"
            >
              Escanear código
            </button>
          </div>
        )}

        <div
          className="relative w-full"
          style={{ display: data || esNativo ? 'none' : 'block' }}
        >
          <div
            id="qr-reader"
            onClick={tapToFocus}
            className="rounded-card overflow-hidden bg-ink relative w-full"
            style={{
              // Altura AUTOMÁTICA: la define el <video> que inyecta
              // html5-qrcode (ancho = el del contenedor, alto intrínseco del
              // stream). Antes era min(65vh,560px) fija y el video —siempre
              // apaisado— llenaba solo el tercio superior: el recuadro de mira,
              // centrado en el contenedor, caía ENTERO sobre la zona negra de
              // abajo y la persona terminaba apuntando el código a la nada.
              // El minHeight es solo el placeholder previo a que abra la cámara.
              minHeight: scanning ? undefined : 240,
              cursor: scanning ? 'pointer' : 'default',
            }}
          />
          {/* Ocultamos el recuadro que dibuja html5-qrcode (#qr-shaded-region):
              se veía como una "línea finita" por el desajuste de coordenadas.
              En su lugar pintamos el nuestro (abajo), grueso y parejo en iOS y
              Android. */}
          <style>{`#qr-shaded-region{display:none!important}`}</style>
          {/* Recuadro de mira PROPIO — grueso, tamaño de código de barras de
              tarjeta. La región de escaneo real es más grande que esta guía,
              así que si el código cae dentro, siempre se detecta. */}
          {scanning && (
            <div className="pointer-events-none absolute inset-0 z-[5] rounded-card overflow-hidden">
              <div className="absolute inset-0 flex items-center justify-center">
                <div
                  className="relative"
                  style={{ width: '86%', maxWidth: 440, aspectRatio: '2.3 / 1' }}
                >
                  {/* Oscurece alrededor del recuadro y deja la guía más clara */}
                  <div
                    className="absolute inset-0 rounded-lg"
                    style={{ boxShadow: '0 0 0 9999px rgba(0,0,0,0.34)' }}
                  />
                  {/* 4 esquinas tipo mira */}
                  <span className="absolute -top-px -left-px w-9 h-9 border-t-[5px] border-l-[5px] border-white rounded-tl-lg" />
                  <span className="absolute -top-px -right-px w-9 h-9 border-t-[5px] border-r-[5px] border-white rounded-tr-lg" />
                  <span className="absolute -bottom-px -left-px w-9 h-9 border-b-[5px] border-l-[5px] border-white rounded-bl-lg" />
                  <span className="absolute -bottom-px -right-px w-9 h-9 border-b-[5px] border-r-[5px] border-white rounded-br-lg" />
                </div>
              </div>
            </div>
          )}
          {scanning && (
            <div className="absolute bottom-3 left-3 z-10 text-[10px] text-white/80 bg-black/50 rounded-full px-2.5 py-1 pointer-events-none select-none">
              Toca para enfocar
            </div>
          )}
          {scanning && torchSupported && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleTorch();
              }}
              className="absolute bottom-3 right-3 z-10 w-11 h-11 rounded-full flex items-center justify-center shadow-lg text-lg"
              style={{
                background: torchOn ? '#fbbf24' : 'rgba(0,0,0,0.55)',
                color: torchOn ? '#000' : '#fff',
              }}
              title={torchOn ? 'Apagar linterna' : 'Encender linterna'}
              aria-label={torchOn ? 'Apagar linterna' : 'Encender linterna'}
            >
              💡
            </button>
          )}
        </div>

        {/* Controles de cámara. El selector es clave en Samsung: la cámara que
            entrega facingMode:'environment' puede ser la ultra gran angular,
            que en varios modelos tiene FOCO FIJO y nunca enfoca un código de
            cerca — ahí no hay enfoque ni linterna que sirva, hay que cambiar
            de lente. La elección queda guardada en el equipo. */}
        {!data && scanning && !esNativo && (
          <div className="mt-2 space-y-2">
            {cameras.length > 1 && (
              <select
                className="input text-xs py-2"
                value={activeCamId ?? ''}
                onChange={(e) => switchCamera(e.target.value)}
                aria-label="Cámara"
              >
                {cameras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
            {zoom && (
              <label className="flex items-center gap-2 text-[11px] text-mute">
                🔍
                <input
                  type="range"
                  className="flex-1"
                  min={zoom.min}
                  max={zoom.max}
                  step={zoom.step}
                  value={zoom.value}
                  onChange={(e) => applyZoom(Number(e.target.value))}
                  aria-label="Zoom"
                />
                <span className="w-9 text-right tabular-nums">
                  {zoom.value.toFixed(1)}x
                </span>
              </label>
            )}
            {diag && (
              <div className="text-[10px] text-mute text-center">
                detector {diag}
              </div>
            )}
          </div>
        )}

        {!data && err && !scanning && (
          <button
            type="button"
            className="btn-primary w-full mt-3 justify-center py-3.5"
            onClick={() => startScanner()}
          >
            <Icon name="check" /> Reintentar cámara
          </button>
        )}

        {!data && (
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              // Guard: no mandar el verify si está vacío (evita el 400
              // "Código vacío" confuso cuando el campo quedó en blanco).
              let v = manual.trim();
              if (!v) {
                setErr('Escaneá un código o pegá el código del pase (CLB-…).');
                return;
              }
              // El serial siempre es mayúscula; el qrToken (QR-<nanoid>) NO
              // — por eso se normaliza solo el CLB- en vez de forzar
              // autoCapitalize sobre todo el campo, que rompía los QR-.
              if (/^clb-/i.test(v)) v = v.toUpperCase();
              verify(v);
            }}
          >
            <input
              className="input flex-1"
              placeholder="Pegar código manualmente (CLB-…)"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              inputMode="text"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <button className="btn-primary px-4">Verificar</button>
          </form>
        )}

        {err && (
          <div className="mt-3 rounded-lg bg-bad-soft px-3 py-2.5 text-sm text-bad-ink">
            {err}
            {/* Forzar el sello por encima del tope: solo para admin y solo
                despues de que el tope haya bloqueado. Queda anotado en el
                historial del sello para poder distinguirlo despues. */}
            {topeBloqueado && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const t = topeBloqueado;
                  setTopeBloqueado(null);
                  setErr(null);
                  // `undefined` = sin motivo de regalo; el `true` final es
                  // el override del tope. Sin este hueco, el true caia en
                  // giftReason y el forzado dejaba de funcionar.
                  void act(
                    t.action,
                    t.amount,
                    t.pin,
                    t.purchaseAmount,
                    undefined,
                    true,
                  );
                }}
                className="mt-2 block w-full text-center text-xs font-semibold px-3 py-2 rounded-md bg-white/70 border border-bad-ink/20 hover:bg-white disabled:opacity-50"
              >
                Sellar de todos modos (queda registrado)
              </button>
            )}
          </div>
        )}

        {/* Sellos, visitas, cashback, puntos, membresía y cupones: la
            pantalla clásica sobre `data.pass`, sin cambios. */}
        {/* Fase 2 de citas: el pase de la cita acaba de convertirse en su
            tarjeta, o el cliente llegó con su tarjeta y tenía cita hoy. Va
            encima de la tarjeta para que el cajero sepa qué acaba de pasar. */}
        {esPantallaDePase && data.paseDeCita && (
          <div
            className="mt-3 rounded-[12px] px-3 py-2.5 text-sm"
            style={
              data.paseDeCita.avisoSello
                ? { background: '#fffbeb', color: '#92400e' }
                : { background: '#f0fdf4', color: '#166534' }
            }
          >
            <div className="font-semibold">
              {data.paseDeCita.tarjetaNueva
                ? 'Tarjeta creada desde su cita'
                : 'Su tarjeta ya estaba creada'}
            </div>
            <div className="text-[13px] mt-0.5">
              {data.paseDeCita.tarjetaNueva
                ? data.paseDeCita.selloDeLaVisita
                  ? 'Se sumó el sello de esta visita.'
                  : data.paseDeCita.avisoSello
                : 'No se sumó otro sello. Súmalo solo si es una visita nueva.'}
            </div>
          </div>
        )}
        {esPantallaDePase && data.citaDeHoy && (
          <div
            className="mt-2 rounded-[12px] px-3 py-2.5 text-[13px]"
            style={{ background: '#eff6ff', color: '#1e3a8a' }}
          >
            <span className="font-semibold">Cita de hoy</span>
            {data.citaDeHoy.servicio ? `: ${data.citaDeHoy.servicio}` : ''}
            {data.citaDeHoy.startAt
              ? ` · ${new Intl.DateTimeFormat('es-CO', {
                  hour: 'numeric',
                  minute: '2-digit',
                }).format(new Date(data.citaDeHoy.startAt))}`
              : ''}
            {' — marcada como completada.'}
          </div>
        )}

        {esPantallaDePase && (
          <div className="card card-pad mt-3">
            <div className="flex items-center gap-3">
              <div
                className={`avatar w-12 h-12 text-base ${avatarClass(
                  data.pass.customer.fullName,
                )}`}
              >
                {initials(data.pass.customer.fullName)}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold truncate">{data.pass.customer.fullName}</div>
                <div className="text-xs text-mute truncate">{data.pass.card.name}</div>
              </div>
              <span className="badge badge-info shrink-0">✓</span>
            </div>

            {/* Mensaje post-transformación: aparece cuando el cupón se acaba
                de redimir y se transformó in-place a stamps card. El
                pass.card.type ya cambió a 'STAMPS' a este punto. */}
            {data.justTransformedFromCoupon && (
              <div className="mt-3 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm leading-relaxed text-center">
                <div className="text-2xl mb-1">🎉</div>
                <div className="font-semibold text-base mb-1">
                  Cupón redimido correctamente
                </div>
                <div className="text-xs text-emerald-800/80">
                  La tarjeta del cliente se actualizó automáticamente
                  a sellos. Ya puede empezar a acumular.
                </div>
              </div>
            )}

            {data.cuponIndefinidoCanjeado && (
              <div className="mt-3 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm leading-relaxed text-center">
                <div className="text-2xl mb-1">✅</div>
                <div className="font-semibold text-base mb-1">
                  Cupón canjeado
                </div>
                <div className="text-xs text-emerald-800/80">
                  Este cupón no se gasta: el cliente lo puede volver a usar en
                  su próxima visita. No hace falta volver a pulsar.
                </div>
              </div>
            )}

            {isCouponLike(data.pass.card.type) && (
              <>
                {/* Display central del cupón: estado + recompensa + descuento */}
                <div className="mt-4 p-4 rounded-xl bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-200 text-center">
                  <div className="text-3xl mb-1">🎟</div>
                  <div className="text-[10px] uppercase tracking-wider text-amber-700/70 font-semibold">
                    Cupón
                  </div>
                  <div className="text-lg font-bold text-amber-900 mt-1 leading-tight">
                    {data.pass.card.rewardText || 'Beneficio especial'}
                  </div>
                  {/* El "% OFF" solo se muestra si NO hay premio custom: cuando el
                      negocio define un premio (ej. "Reclama Gratis 1 Americano"),
                      ese es el beneficio y el % sería incongruente. */}
                  {data.pass.card.discountPercent &&
                  !data.pass.card.rewardText?.trim() ? (
                    <div className="text-2xl font-extrabold text-amber-700 mt-1">
                      {data.pass.card.discountPercent}% OFF
                    </div>
                  ) : null}
                  <div
                    className={`inline-block mt-3 px-3 py-1 rounded-full text-xs font-semibold ${
                      data.pass.status === 'COMPLETED'
                        ? 'bg-mute/20 text-mute'
                        : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {data.pass.status === 'COMPLETED'
                      ? '✓ Redimido'
                      : '● Disponible'}
                  </div>
                </div>

              </>
            )}

            {(data.pass.card.type === 'STAMPS' || data.pass.card.type === 'HYBRID') && (
              <>
                <div className="flex flex-wrap gap-1.5 sm:gap-2 mt-4 justify-center">
                  {Array.from({ length: data.pass.card.stampsRequired ?? 10 }).map(
                    (_, i) => (
                      <span
                        key={i}
                        className="w-8 h-8 sm:w-9 sm:h-9 rounded-full border-2 flex items-center justify-center text-base shrink-0"
                        style={{
                          background:
                            i < data.pass.stampsCount ? '#22C55E' : 'transparent',
                          borderColor:
                            i < data.pass.stampsCount ? '#22C55E' : '#E5E7EB',
                          color: i < data.pass.stampsCount ? '#fff' : 'transparent',
                        }}
                      >
                        ✓
                      </span>
                    ),
                  )}
                </div>
                <div className="flex items-center justify-between mt-3 text-sm">
                  <strong className="text-base">
                    {data.pass.stampsCount} / {data.pass.card.stampsRequired ?? 10}
                  </strong>
                  <span className="text-mute text-xs">
                    faltan{' '}
                    {Math.max(
                      0,
                      (data.pass.card.stampsRequired ?? 10) - data.pass.stampsCount,
                    )}
                  </span>
                </div>
              </>
            )}

            {data.pass.card.type === 'VISITS' && (
              <div className="mt-4 p-4 rounded-xl bg-bg2/50 text-center">
                <div className="text-4xl font-bold">
                  {data.pass.visitsCount ?? 0}
                  <span className="text-mute text-base"> / {data.pass.card.visitsRequired ?? 10}</span>
                </div>
                <div className="text-xs text-mute mt-1">visitas registradas</div>
              </div>
            )}

            {data.pass.card.type === 'CASHBACK' && (
              <div className="mt-4 p-4 rounded-xl bg-emerald-50 text-center">
                <div className="text-3xl font-bold text-emerald-700">
                  ${Number(data.pass.cashbackBalance ?? 0).toLocaleString('es-CO')}
                </div>
                <div className="text-xs text-emerald-700/70 mt-1">
                  saldo de cashback disponible
                </div>
              </div>
            )}

            {data.pass.card.type === 'POINTS' && (
              <div className="mt-4 p-4 rounded-xl bg-bg2/50 text-center">
                <div className="text-3xl font-bold">
                  {Math.round(Number(data.pass.pointsBalance ?? 0))} <span className="text-mute text-base">pts</span>
                </div>
              </div>
            )}

            {data.pass.card.type === 'MEMBERSHIP' && (
              <NivelVip
                tiers={data.pass.card.tiers}
                tierMetric={data.pass.card.tierMetric}
                currentTier={data.pass.currentTier}
                tierProgress={data.pass.tierProgress}
              />
            )}

            {/* Antes de los botones: es lo que el cajero mira para decidir el
                premio. */}
            {['STAMPS', 'HYBRID', 'VISITS'].includes(data.pass.card.type) && (
              <ConsumoDeLaTarjeta passId={data.pass.id} version={data.pass.lastActivityAt} />
            )}

            {/* Acciones según el tipo de tarjeta */}
            {isCouponLike(data.pass.card.type) && (
              <>
                {data.pass.status === 'COMPLETED' ? (
                  <button
                    className="w-full justify-center py-5 text-lg mt-5 rounded-lg bg-mute/10 text-mute font-semibold cursor-not-allowed flex items-center gap-2"
                    disabled
                    title="Este cupón ya fue redimido y no se puede usar de nuevo"
                  >
                    🚫 Cupón ya redimido
                  </button>
                ) : (
                  <button
                    className="btn-primary w-full justify-center py-5 text-lg mt-5"
                    disabled={busy}
                    onClick={() => act('REDEEM')}
                  >
                    <Icon name="gift" /> Redimir cupón
                  </button>
                )}
              </>
            )}

            {(data.pass.card.type === 'STAMPS' || data.pass.card.type === 'HYBRID') && (
              <>
                <button
                  className="btn-primary w-full justify-center py-5 text-lg mt-5"
                  disabled={busy}
                  onClick={() => {
                    setPurchaseAmount('');
                    setPurchaseErr(null);
                    setShowPurchase('STAMP');
                  }}
                >
                  <Icon name="plus" /> Confirmar compra y agregar sello
                </button>
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <button
                    className="btn-ghost justify-center py-3.5 text-sm"
                    disabled={busy}
                    onClick={() => act('REDEEM')}
                  >
                    <Icon name="gift" /> Redimir
                  </button>
                  <button
                    className="btn-ghost justify-center py-3.5 text-sm text-mute"
                    disabled={busy}
                    onClick={() => {
                      setMoreErr(null);
                      setMoreForm({ amount: 2, pin: '' });
                      setShowMoreModal(true);
                    }}
                    title="Requiere PIN del super admin"
                  >
                    🔐 Más sellos
                  </button>
                </div>
                {/* Wallet V3 — restar sello (-1). Solo si la marca lo permite. */}
                {data.walletAdvanced?.removeStamps !== false && (
                  <button
                    className="btn-ghost w-full justify-center py-3 text-sm mt-2"
                    style={{ color: '#dc2626' }}
                    disabled={busy || (data.pass.stampsCount ?? 0) <= 0}
                    onClick={removeStamp}
                  >
                    − Restar sello
                  </button>
                )}
              </>
            )}

            {data.pass.card.type === 'VISITS' && (
              <>
                <button
                  className="btn-primary w-full justify-center py-5 text-lg mt-5"
                  disabled={busy}
                  onClick={() => {
                    setPurchaseAmount('');
                    setPurchaseErr(null);
                    setShowPurchase('VISIT');
                  }}
                >
                  <Icon name="plus" /> Confirmar compra y registrar visita
                </button>
                <button
                  className="btn-ghost w-full justify-center py-3.5 text-sm mt-2"
                  disabled={busy}
                  onClick={() => act('REDEEM')}
                >
                  <Icon name="gift" /> Canjear recompensa
                </button>
                {/* Wallet V3 — restar visita (-1). Solo si la marca lo permite. */}
                {data.walletAdvanced?.removeStamps !== false && (
                  <button
                    className="btn-ghost w-full justify-center py-3 text-sm mt-2"
                    style={{ color: '#dc2626' }}
                    disabled={busy || (data.pass.visitsCount ?? 0) <= 0}
                    onClick={removeStamp}
                  >
                    − Restar visita
                  </button>
                )}
              </>
            )}

            {data.pass.card.type === 'CASHBACK' && (
              <CashbackActions
                onAdd={(amt, purchaseAmt) =>
                  act('CASHBACK_ADD', amt, undefined, purchaseAmt)
                }
                onRedeem={(amt) => act('CASHBACK_REDEEM', amt)}
                cashbackPercent={data.pass.card.cashbackPercent ?? 5}
                busy={busy}
              />
            )}

            {data.pass.card.type === 'POINTS' && (
              <PointsActions
                onAdd={(amt) => act('POINTS_ADD', amt)}
                onDeduct={(amt) => act('POINTS_DEDUCT', amt)}
                pointsPerCurrency={Number(data.pass.card.pointsPerCurrency ?? 0.001)}
                busy={busy}
              />
            )}

            {/* VIP por gasto (la métrica por defecto): el nivel sube con lo
                que el cliente PAGA, así que sin monto el escaneo no servía de
                nada. Por visitas o sellos, basta con registrar la visita. */}
            {data.pass.card.type === 'MEMBERSHIP' &&
              metricaVip(data.pass.card.tierMetric) === 'spend' && (
                <VipCompraActions
                  onAdd={(compra) => act('VISIT', 1, undefined, compra)}
                  busy={busy}
                />
              )}
            {data.pass.card.type === 'MEMBERSHIP' &&
              metricaVip(data.pass.card.tierMetric) !== 'spend' && (
                <button
                  className="btn-primary w-full justify-center py-5 text-lg mt-5"
                  disabled={busy}
                  onClick={() => act('VISIT', 1)}
                >
                  <Icon name="plus" /> Registrar visita
                </button>
              )}

            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* ── CLUB: suscripción con cupo por período. No acumula, descuenta:
            se muestra cuánto queda y se consume de a 1. ── */}
        {data && kind === 'club' && (
          <div className="card card-pad mt-3">
            <div className="flex items-center gap-3">
              <div
                className={`avatar w-12 h-12 text-base ${avatarClass(data.titular ?? '')}`}
              >
                {initials(data.titular ?? '')}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold truncate">{data.titular}</div>
                <div className="text-xs text-mute truncate">{data.plan}</div>
              </div>
              <span className="badge badge-info shrink-0">✓</span>
            </div>

            <div className="mt-4 p-4 rounded-xl bg-bg2/50 text-center">
              <div className="text-4xl font-bold">
                {data.saldo}
                <span className="text-mute text-base"> / {data.cupoDelPeriodo}</span>
              </div>
              <div className="text-sm mt-1">
                {data.saldo === 1 ? 'Te queda' : 'Te quedan'} {data.saldo} de{' '}
                {data.cupoDelPeriodo}{' '}
                {pluralUnidad(data.unidad || 'beneficio', data.saldo)}
              </div>
            </div>

            {data.puedeConsumir ? (
              <button
                className="btn-primary w-full justify-center py-5 text-lg mt-5"
                disabled={busy}
                onClick={consumirClub}
              >
                <Icon name="check" /> Consumir
              </button>
            ) : (
              // Sin botón cuando no se puede: ofrecerlo y que falle se lee
              // como "el escáner está roto". Se dice el porqué y listo.
              <div className="mt-5 rounded-lg bg-bad-soft px-3 py-2.5 text-sm text-bad-ink text-center">
                {data.status === 'PAUSADA'
                  ? 'La membresía está pausada: no se puede consumir.'
                  : data.status === 'CANCELADA'
                    ? 'La membresía está cancelada.'
                    : 'Sin cupo disponible en este período.'}
              </div>
            )}

            {ultimoConsumo && (
              <button
                className="btn-ghost mt-3 w-full justify-center"
                disabled={busy}
                onClick={deshacerConsumoClub}
              >
                Deshacer el último
              </button>
            )}

            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* ── CONVENIO: beneficios de empresa aliada. Se pinta el estado que
            calculó el backend (todos los cupones, también los agotados, con
            su motivo — esconderlos hacía creer que el escáner fallaba). ── */}
        {/* Con el canje ya hecho se esconde la lista: dejarla debajo invitaba a
            pulsar «Canjear» otra vez sobre el mismo cliente. */}
        {data && kind === 'convenio' && !canjeHecho && (
          <div className="card card-pad mt-3">
            <div className="flex items-center gap-3">
              <div
                className={`avatar w-12 h-12 text-base ${avatarClass(
                  data.titular?.nombre ?? '',
                )}`}
              >
                {initials(data.titular?.nombre ?? '')}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold truncate">{data.titular?.nombre}</div>
                <div className="text-xs text-mute truncate">
                  {data.convenio?.name}
                  {data.titular?.documento4
                    ? ` · documento ${data.titular.documento4}`
                    : ''}
                </div>
              </div>
              <span className="badge badge-info shrink-0">✓</span>
            </div>

            {data.motivoGlobal && (
              <div className="mt-3 rounded-lg bg-bad-soft px-3 py-2.5 text-sm text-bad-ink text-center">
                {data.motivoGlobal}
              </div>
            )}

            <div className="mt-4 space-y-2">
              {(data.cupones ?? []).length === 0 && (
                <div className="text-sm text-mute text-center">
                  Este convenio no tiene beneficios configurados.
                </div>
              )}
              {(data.cupones ?? []).map((c: any) => (
                <div
                  key={c.id}
                  className={`p-3 rounded-xl border ${
                    c.disponible
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-line bg-bg2/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-sm truncate">{c.name}</div>
                    <span
                      className={`text-xs font-semibold shrink-0 ${
                        c.disponible ? 'text-emerald-700' : 'text-mute'
                      }`}
                    >
                      {c.disponible ? '● Disponible' : 'No disponible'}
                    </span>
                  </div>
                  <div
                    className={`text-base font-bold mt-1 ${
                      c.disponible ? 'text-emerald-900' : 'text-mute'
                    }`}
                  >
                    {c.aplicar}
                  </div>
                  {c.description ? (
                    <div className="text-xs text-mute mt-0.5">{c.description}</div>
                  ) : null}
                  <div className="text-[11px] text-mute mt-1">
                    {c.topeTexto}
                    {c.compraMinima != null
                      ? ` · Compra mínima $${Number(c.compraMinima).toLocaleString('es-CO')}`
                      : ''}
                  </div>
                  {/* El motivo global ya se mostró arriba: repetirlo en cada
                      cupón era puro ruido para el cajero. */}
                  {!c.disponible && c.motivo && c.motivo !== data.motivoGlobal && (
                    <div className="text-xs text-bad-ink mt-1">{c.motivo}</div>
                  )}

                  {c.disponible && (
                    <>
                      {/* El total se pide en TODO beneficio: es lo único que
                          dice cuánto consumió cada empleado, y la empresa lo
                          necesita para cruzarlo con su nómina (Javier,
                          2026-10-12). Antes solo salía con compra mínima o con
                          un %, y en «bebida gratis» no había dónde anotarlo.
                          Sigue siendo opcional salvo con compra mínima. */}
                      <input
                        className="input mt-2 text-sm"
                        type="text"
                        inputMode="decimal"
                        placeholder={
                          c.compraMinima != null
                            ? `Total del tiquete (mínimo $${Number(c.compraMinima).toLocaleString('es-CO')})`
                            : 'Total de la compra (opcional)'
                        }
                        value={montoTiquete[c.id] ?? ''}
                        // Se guarda lo escrito (dígitos, punto y coma) y
                        // `leerMonto` lo interpreta al registrar: «12.500» es
                        // doce mil quinientos y «25,50» lleva decimales.
                        // Antes se borraba todo lo que no fuera dígito y los
                        // decimales desaparecían (2026-10-08).
                        onChange={(e) =>
                          setMontoTiquete({
                            ...montoTiquete,
                            [c.id]: e.target.value.replace(/[^\d.,]/g, ''),
                          })
                        }
                      />
                      <button
                        className="btn btn-primary w-full justify-center mt-2"
                        disabled={busy}
                        onClick={() => {
                          const escrito = montoTiquete[c.id] ?? '';
                          const monto = escrito ? leerMonto(escrito) : null;
                          if (escrito && monto == null) {
                            setErr('Ese total no es un monto válido. Escríbelo así: 25000, 25.500 o 25,50.');
                            return;
                          }
                          canjearConvenio(c.id, monto);
                        }}
                      >
                        {/* Dice las DOS cosas que tiene que hacer: el descuento
                            lo mete él en la caja, esto solo lo registra. */}
                        {busy ? 'Registrando…' : 'Aplicar y registrar'}
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>

            {/* El error, AQUÍ. El bloque general de errores se pinta cientos de
                líneas más arriba, o sea fuera de la pantalla del móvil: el
                cajero pulsaba «Aplicar y registrar», el servidor lo rechazaba
                —compra mínima sin monto, cupón apagado entre el escaneo y el
                clic— y a él le parecía que el botón no hacía nada. */}
            {err && (
              <div className="mt-3 rounded-lg bg-bad-soft px-3 py-2.5 text-sm text-bad-ink">
                {err}
              </div>
            )}

            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* Confirmación del canje. Va aparte y en grande porque es lo que el
            cajero mira con el cliente delante: qué aplicar, y el botón de
            deshacer por si se equivocó de beneficio. */}
        {data && kind === 'convenio' && canjeHecho && (
          <div className="card card-pad mt-3 border-emerald-200 bg-emerald-50">
            <div className="text-center">
              <div className="text-3xl">✓</div>
              <div className="text-lg font-bold text-emerald-900 mt-1">
                {canjeHecho.aplicar}
              </div>
              <div className="text-xs text-mute mt-1">
                Registrado para {canjeHecho.titular}
                {canjeHecho.descuentoMonto != null
                  ? ` · descuento $${Number(canjeHecho.descuentoMonto).toLocaleString('es-CO')}`
                  : ''}
              </div>
            </div>
            <div className="flex gap-2 mt-4">
              <button
                className="btn flex-1 justify-center"
                disabled={busy}
                onClick={() => anularConvenio(canjeHecho.canjeId)}
              >
                Anular
              </button>
              <button
                className="btn btn-primary flex-1 justify-center"
                onClick={scanAnother}
              >
                📷 Escanear otro
              </button>
            </div>
          </div>
        )}

        {/* ── CUPONERA (aliado tipo A): se escaneó la tarjeta de un miembro de
            la cuponera de la que este negocio es aliado. Acá solo se INFORMA:
            los endpoints de canje del aliado exigen sesión del portal de
            aliados (allyBusinessId), que la sesión de staff del escáner no
            tiene — un botón de canje aquí devolvería 403. ── */}
        {data && kind === 'cuponera' && (
          <div className="card card-pad mt-3">
            <div className="flex items-center gap-3">
              <div
                className={`avatar w-12 h-12 text-base ${avatarClass(
                  data.memberName ?? '',
                )}`}
              >
                {initials(data.memberName ?? '')}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold truncate">{data.memberName}</div>
                <div
                  className={`text-xs truncate font-semibold ${
                    data.membershipActive ? 'text-emerald-700' : 'text-bad-ink'
                  }`}
                >
                  {data.membershipActive
                    ? `Miembro activo${data.planName ? ` · ${data.planName}` : ''}`
                    : 'Membresía inactiva'}
                </div>
              </div>
              <span className="badge badge-info shrink-0">✓</span>
            </div>

            <div className="mt-4 space-y-2">
              {(data.benefits ?? []).length === 0 && (
                <div className="text-sm text-mute text-center">
                  No tienes promociones activas para esta cuponera.
                </div>
              )}
              {(data.benefits ?? []).map((b: any) => (
                <div
                  key={b.id}
                  className={`p-3 rounded-xl border ${
                    b.canRedeem
                      ? 'border-emerald-200 bg-emerald-50'
                      : 'border-line bg-bg2/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-sm truncate">{b.title}</div>
                    <span
                      className={`text-xs font-semibold shrink-0 ${
                        b.canRedeem ? 'text-emerald-700' : 'text-mute'
                      }`}
                    >
                      {b.canRedeem ? '● Disponible' : 'No disponible'}
                    </span>
                  </div>
                  <div className="text-[11px] text-mute mt-1">
                    {b.perMemberLeft == null
                      ? 'Sin límite por miembro'
                      : `${b.perMemberLeft} usos restantes`}
                    {b.totalLeft != null ? ` · ${b.totalLeft} en total` : ''}
                  </div>
                </div>
              ))}
            </div>

            {(data.stampPrograms ?? []).length > 0 && (
              <div className="mt-4">
                <div className="text-[11px] font-semibold text-mute mb-2">
                  SELLOS DE LA CUPONERA
                </div>
                <div className="space-y-2">
                  {(data.stampPrograms ?? []).map((p: any) => (
                    <div key={p.id} className="p-3 rounded-xl border border-line">
                      <div className="font-semibold text-sm">
                        {p.name}{' '}
                        <span className="text-mute text-xs">
                          · {p.stampsCount}/{p.stampsRequired}
                        </span>
                      </div>
                      <div className="text-[11px] text-mute mt-0.5">
                        {p.rewardReady
                          ? `🎁 Premio listo: ${p.rewardText}`
                          : p.rewardText}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="text-[11px] text-mute text-center mt-3">
              Los canjes y sellos de la cuponera se registran desde tu panel de
              aliado.
            </div>

            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* RESERVA CONFIRMADA, SIN TARJETA.
            Antes esto caía en la red de seguridad de abajo y el cajero leía
            «esta versión del escáner no sabe mostrar este tipo de tarjeta» —
            que suena a que el escáner está roto cuando lo que pasa es que la
            persona aún no tiene tarjeta. Reportado por Ricuras Paisas el
            2026-09-13. Escanear una reserva NO crea tarjeta ni da sellos (así
            se decidió el 2026-06-30): esto solo lo explica bien. */}
        {esReservaSinTarjeta && (
          <div className="card card-pad mt-3 text-center">
            <div className="text-3xl mb-2">✅</div>
            <div className="font-semibold">Reserva confirmada</div>
            {data?.reservation && (
              <div className="text-sm mt-2 leading-relaxed">
                <div className="font-medium">{data.reservation.customerName}</div>
                <div className="text-mute">
                  {data.reservation.party
                    ? `${data.reservation.party} ${data.reservation.party === 1 ? 'persona' : 'personas'}`
                    : null}
                  {data.reservation.time ? ` · ${data.reservation.time}` : null}
                  {data.reservation.tableNumber
                    ? ` · mesa ${data.reservation.tableNumber}`
                    : null}
                  {data.reservation.zoneName ? ` · ${data.reservation.zoneName}` : null}
                </div>
              </div>
            )}
            {typeof data?.message === 'string' && data.message && (
              <div className="text-sm text-mute mt-3 leading-relaxed">{data.message}</div>
            )}
            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* CREDENCIAL (Tarjeta Informativa).
            No se sella ni se canjea: lo único que hace el cajero es comprobar
            que la persona es quien dice. Así que la pantalla es el NOMBRE en
            grande y nada más — sin botones que aquí no significan nada.

            Si está retirada, se dice en rojo y arriba: un cajero que ve la
            tarjeta bonita da por bueno el trato, y esa es justo la decisión
            que esta pantalla tiene que ayudar a tomar. */}
        {esCredencial && data?.pass && (
          <div className="card card-pad mt-3 text-center">
            {data.pass.status === 'REVOKED' ? (
              <>
                <div className="text-3xl mb-2">🚫</div>
                <div className="font-semibold text-bad">
                  Credencial desactivada
                </div>
                <div className="text-sm text-mute mt-1">
                  Esta credencial ya no está vigente.
                </div>
              </>
            ) : (
              <>
                <div className="text-3xl mb-2">🪪</div>
                <div className="text-[11px] uppercase tracking-wider text-mute font-semibold">
                  {data.pass.card?.name || 'Credencial'}
                </div>
              </>
            )}
            <div className="text-xl font-bold mt-2 leading-tight break-words">
              {data.pass.customer?.fullName || '—'}
            </div>
            {data.pass.status !== 'REVOKED' && (
              <div className="text-sm text-mute mt-1">
                {textoDeLaCredencial({
                  revocada: false,
                  textoDelNegocio: data.pass.card?.rewardText,
                })}
              </div>
            )}
            <div className="text-[11px] text-mute2 font-mono mt-3">
              {data.pass.serialNumber}
            </div>
            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* Red de seguridad: un `kind` que este frontend no conoce (backend
            más nuevo) o una respuesta sin pase muestra un aviso legible en vez
            de dejar la pantalla en blanco por un TypeError. */}
        {esKindDesconocido && (
          <div className="card card-pad mt-3 text-center">
            <div className="text-3xl mb-2">🤔</div>
            <div className="font-semibold">
              Código leído, pero no se pudo mostrar la tarjeta
            </div>
            <div className="text-sm text-mute mt-1 leading-relaxed">
              {typeof data?.message === 'string' && data.message
                ? data.message
                : 'El código es válido, pero esta versión del escáner no sabe mostrar este tipo de tarjeta. Recargá la página; si sigue pasando, avisá a soporte.'}
            </div>
            <button
              className="btn-link mt-4 w-full justify-center text-sm"
              onClick={scanAnother}
            >
              📷 Escanear otro
            </button>
          </div>
        )}

        {/* Modal: agregar varios sellos (requiere PIN) */}
        {showMoreModal && data && (
          <div
            className="fixed inset-0 z-50 bg-ink/60 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setShowMoreModal(false)}
          >
            <div
              className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="font-semibold text-lg m-0">🔐 Agregar más sellos</h3>
              <p className="text-xs text-mute mt-1.5 leading-relaxed">
                Cada escaneada normal agrega 1 sello. Para agregar varios
                ingresa el <b>PIN</b> que te dio el super admin.
              </p>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setMoreErr(null);
                  if (!moreForm.pin.trim()) {
                    setMoreErr('Ingresa el PIN');
                    return;
                  }
                  if (moreForm.amount < 2 || moreForm.amount > 30) {
                    setMoreErr('Cantidad entre 2 y 30');
                    return;
                  }
                  setBusy(true);
                  try {
                    await act('STAMP', moreForm.amount, moreForm.pin);
                    setShowMoreModal(false);
                  } catch (err: any) {
                    setMoreErr(err?.message ?? 'Error');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="mt-4 space-y-3"
              >
                <div>
                  <label className="label">Cantidad de sellos</label>
                  <input
                    type="number"
                    min={2}
                    max={30}
                    className="input"
                    value={moreForm.amount}
                    onChange={(e) =>
                      setMoreForm({ ...moreForm, amount: Number(e.target.value) })
                    }
                  />
                </div>
                <div>
                  <label className="label">PIN del super admin</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    className="input font-mono tracking-widest"
                    value={moreForm.pin}
                    onChange={(e) =>
                      setMoreForm({ ...moreForm, pin: e.target.value })
                    }
                    autoFocus
                  />
                </div>
                {moreErr && (
                  <div className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad-ink">
                    {moreErr}
                  </div>
                )}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    className="btn-ghost flex-1 justify-center"
                    onClick={() => setShowMoreModal(false)}
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="btn-primary flex-1 justify-center"
                    disabled={busy}
                  >
                    {busy ? 'Agregando…' : `Agregar ${moreForm.amount}`}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Modal: confirmar compra y agregar 1 sello / 1 visita */}
        {showPurchase && data && (
          <div
            className="fixed inset-0 z-50 bg-ink/60 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setShowPurchase(null)}
          >
            <div
              className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="font-semibold text-lg m-0">
                {showPurchase === 'STAMP' ? '🛍 Registrar compra' : '🚶 Registrar visita'}
              </h3>
              <p className="text-xs text-mute mt-1.5 leading-relaxed">
                Cliente: <strong>{data.pass.customer.fullName}</strong>
                <br />
                Tarjeta: <strong>{data.pass.card.name}</strong>
                <br />
                {showPurchase === 'STAMP'
                  ? `Sellos: ${data.pass.stampsCount} / ${data.pass.card.stampsRequired ?? 10}`
                  : `Visitas: ${data.pass.visitsCount ?? 0} / ${data.pass.card.visitsRequired ?? 10}`}
              </p>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setPurchaseErr(null);
                  const amt = leerMonto(purchaseAmount);
                  if (!amt || amt <= 0) {
                    setPurchaseErr('Ingresa el monto de la compra (puede llevar decimales: 25,50)');
                    return;
                  }
                  setBusy(true);
                  try {
                    await act(showPurchase, 1, undefined, amt);
                    setShowPurchase(null);
                    setPurchaseAmount('');
                  } catch (err: any) {
                    setPurchaseErr(err?.message ?? 'Error');
                  } finally {
                    setBusy(false);
                  }
                }}
                className="mt-4 space-y-3"
              >
                <div>
                  <label className="label">Monto de la compra</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-mute font-semibold">
                      $
                    </span>
                    <input
                      // Texto y no `type="number"`: con el teclado en español
                      // (coma decimal) Chrome para Android deja vacío un
                      // número escrito con coma. `leerMonto` acepta los dos.
                      type="text"
                      autoFocus
                      inputMode="decimal"
                      className="input pl-7 text-lg font-semibold"
                      value={purchaseAmount}
                      onChange={(e) => setPurchaseAmount(e.target.value.replace(/[^\d.,]/g, ''))}
                      placeholder="0,00"
                    />
                  </div>
                  <div className="text-[11px] text-mute mt-1.5 leading-snug">
                    El monto es <b>solo informativo</b> (alimenta los KPIs de
                    facturación). No cambia cuántos sellos se otorgan: 1 compra = 1 sello.
                  </div>
                </div>

                {/* Regalo: sin compra detrás. Antes había que inventarse un
                    monto para poder sellar una cortesía, y esa cifra entraba a
                    la facturación del negocio como si alguien hubiera pagado. */}
                <div className="rounded-lg border border-line p-3">
                  <div className="text-[11px] font-semibold text-mute mb-2">
                    ¿No hubo compra? Regálalo
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setPurchaseErr(null);
                        await act(showPurchase, 1, undefined, undefined, 'COURTESY');
                        setShowPurchase(null);
                        setPurchaseAmount('');
                      }}
                      className="btn-ghost text-xs justify-center py-2.5 disabled:opacity-50"
                    >
                      ☕ Cortesía
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setPurchaseErr(null);
                        await act(
                          showPurchase,
                          1,
                          undefined,
                          undefined,
                          'SPECIAL_DATE',
                        );
                        setShowPurchase(null);
                        setPurchaseAmount('');
                      }}
                      className="btn-ghost text-xs justify-center py-2.5 disabled:opacity-50"
                    >
                      🎂 Fecha especial
                    </button>
                  </div>
                  <div className="text-[10px] text-mute mt-1.5 leading-snug">
                    Queda registrado como regalo y <b>no suma a tus ventas</b>.
                  </div>
                </div>
                {purchaseErr && (
                  <div className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad-ink">
                    {purchaseErr}
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="btn-primary flex-1 justify-center"
                  >
                    {busy
                      ? 'Procesando…'
                      : showPurchase === 'STAMP'
                      ? 'Confirmar y agregar sello'
                      : 'Confirmar y registrar visita'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPurchase(null)}
                    disabled={busy}
                    className="btn-ghost"
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Acciones cashback (sumar/canjear saldo) ───
function CashbackActions({
  onAdd,
  onRedeem,
  cashbackPercent,
  busy,
}: {
  onAdd: (amt: number, purchaseAmount: number) => void;
  onRedeem: (amt: number) => void;
  cashbackPercent: number;
  busy: boolean;
}) {
  // Lo escrito, tal cual; el número sale de `leerMonto` (admite decimales con
  // coma o punto, y «12.500» como miles).
  const [purchaseTxt, setPurchaseTxt] = useState('');
  const [redeemTxt, setRedeemTxt] = useState('');
  const purchase = leerMonto(purchaseTxt) ?? 0;
  const redeem = leerMonto(redeemTxt) ?? 0;
  const earned = Math.round((purchase * cashbackPercent) / 100);
  return (
    <div className="mt-5 space-y-3">
      <div className="p-3 rounded-xl border border-line">
        <div className="text-xs font-semibold mb-2">💰 Sumar cashback</div>
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="decimal"
            placeholder="Monto compra"
            className="input flex-1"
            value={purchaseTxt}
            onChange={(e) => setPurchaseTxt(e.target.value.replace(/[^\d.,]/g, ''))}
          />
          <button
            className="btn-primary px-4"
            disabled={busy || earned <= 0}
            onClick={() => {
              onAdd(earned, purchase);
              setPurchaseTxt('');
            }}
          >
            +${earned.toLocaleString('es-CO')}
          </button>
        </div>
        <div className="text-[11px] text-mute mt-1">
          {cashbackPercent}% sobre la compra → saldo del cliente. El monto
          alimenta los KPIs de facturación del programa.
        </div>
      </div>
      <div className="p-3 rounded-xl border border-line">
        <div className="text-xs font-semibold mb-2">🎁 Canjear saldo</div>
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="decimal"
            placeholder="Monto a usar"
            className="input flex-1"
            value={redeemTxt}
            onChange={(e) => setRedeemTxt(e.target.value.replace(/[^\d.,]/g, ''))}
          />
          <button
            className="btn-ghost px-4"
            disabled={busy || redeem <= 0}
            onClick={() => {
              onRedeem(redeem);
              setRedeemTxt('');
            }}
          >
            -${redeem.toLocaleString('es-CO')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── VIP por niveles ───
// Mismo criterio que el backend (`stamps/nivel-vip.ts`): sin métrica guardada,
// la tarjeta sube por gasto.
function metricaVip(m: unknown): 'spend' | 'visits' | 'stamps' {
  return m === 'visits' || m === 'stamps' ? m : 'spend';
}

const pesosVip = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`;

/**
 * Nivel actual y cuánto le falta para el siguiente. El cajero es quien se lo
 * cuenta al cliente («te faltan $40.000 para Oro»), y antes solo veía el nombre
 * del nivel —y nada si el cliente aún no tenía ninguno—.
 */
function NivelVip({
  tiers,
  tierMetric,
  currentTier,
  tierProgress,
}: {
  tiers: unknown;
  tierMetric: unknown;
  currentTier: string | null | undefined;
  tierProgress: unknown;
}) {
  const metrica = metricaVip(tierMetric);
  const progreso = Number(tierProgress ?? 0) || 0;
  const niveles = (Array.isArray(tiers) ? tiers : [])
    .filter((t: any) => t && typeof t.name === 'string' && t.name.trim() !== '')
    .map((t: any) => ({ name: String(t.name).trim(), threshold: Number(t.threshold) || 0 }))
    .sort((a, b) => a.threshold - b.threshold);
  const siguiente = niveles.find((t) => t.threshold > progreso);
  const falta = siguiente ? siguiente.threshold - progreso : 0;
  const unidad = (n: number) =>
    metrica === 'spend'
      ? pesosVip(n)
      : `${Math.round(n)} ${metrica === 'visits' ? (Math.round(n) === 1 ? 'visita' : 'visitas') : Math.round(n) === 1 ? 'sello' : 'sellos'}`;
  return (
    <div className="mt-4 p-4 rounded-xl bg-amber-50 text-center">
      <div className="text-3xl font-bold text-amber-700">{currentTier || 'Sin nivel'}</div>
      <div className="text-xs text-amber-700/70 mt-1">
        Nivel actual · {metrica === 'spend' ? 'gastado' : 'acumulado'}: {unidad(progreso)}
      </div>
      {siguiente ? (
        <div className="text-xs text-amber-800 mt-1 font-semibold">
          Le faltan {unidad(falta)} para {siguiente.name}
        </div>
      ) : niveles.length > 0 ? (
        <div className="text-xs text-amber-800 mt-1 font-semibold">Ya está en el nivel más alto</div>
      ) : null}
    </div>
  );
}

/** Compra de la VIP por gasto: el monto es lo que sube el nivel. */
function VipCompraActions({
  onAdd,
  busy,
}: {
  onAdd: (purchaseAmount: number) => void;
  busy: boolean;
}) {
  // Lo escrito, tal cual; el número sale de `leerMonto`, igual que en cashback.
  const [compraTxt, setCompraTxt] = useState('');
  const compra = leerMonto(compraTxt) ?? 0;
  return (
    <div className="mt-5 p-3 rounded-xl border border-line">
      <div className="text-xs font-semibold mb-2">🛍 Registrar compra</div>
      <div className="flex gap-2">
        <input
          type="text"
          inputMode="decimal"
          placeholder="Monto compra"
          className="input flex-1"
          value={compraTxt}
          onChange={(e) => setCompraTxt(e.target.value.replace(/[^\d.,]/g, ''))}
        />
        <button
          className="btn-primary px-4"
          disabled={busy || compra <= 0}
          onClick={() => {
            onAdd(compra);
            setCompraTxt('');
          }}
        >
          Registrar compra
        </button>
      </div>
      <div className="text-[11px] text-mute mt-1">
        Lo que pagó el cliente suma a su nivel y a la facturación del negocio.
      </div>
    </div>
  );
}

// ─── Acciones puntos ───
function PointsActions({
  onAdd,
  onDeduct,
  pointsPerCurrency,
  busy,
}: {
  onAdd: (amt: number) => void;
  onDeduct: (amt: number) => void;
  pointsPerCurrency: number;
  busy: boolean;
}) {
  // El monto admite decimales (`leerMonto`); los puntos a quitar son enteros.
  const [purchaseTxt, setPurchaseTxt] = useState('');
  const purchase = leerMonto(purchaseTxt) ?? 0;
  const [deduct, setDeduct] = useState<number>(0);
  const earnedPts = Math.round(purchase * pointsPerCurrency);
  return (
    <div className="mt-5 space-y-3">
      <div className="p-3 rounded-xl border border-line">
        <div className="text-xs font-semibold mb-2">⭐ Sumar puntos</div>
        <div className="flex gap-2">
          <input
            type="text"
            inputMode="decimal"
            placeholder="Monto compra"
            className="input flex-1"
            value={purchaseTxt}
            onChange={(e) => setPurchaseTxt(e.target.value.replace(/[^\d.,]/g, ''))}
          />
          <button
            className="btn-primary px-4"
            disabled={busy || earnedPts <= 0}
            onClick={() => {
              onAdd(earnedPts);
              setPurchaseTxt('');
            }}
          >
            +{earnedPts} pts
          </button>
        </div>
      </div>
      <div className="p-3 rounded-xl border border-line">
        <div className="text-xs font-semibold mb-2">🎁 Canjear puntos</div>
        <div className="flex gap-2">
          <input
            type="number"
            min={0}
            step={10}
            placeholder="Puntos a quitar"
            className="input flex-1"
            value={deduct || ''}
            onChange={(e) => setDeduct(Number(e.target.value))}
          />
          <button
            className="btn-ghost px-4"
            disabled={busy || deduct <= 0}
            onClick={() => {
              onDeduct(deduct);
              setDeduct(0);
            }}
          >
            -{deduct} pts
          </button>
        </div>
      </div>
    </div>
  );
}
