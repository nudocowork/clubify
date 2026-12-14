# Clubify — apps iOS / Android

Shell nativo (Capacitor) que carga el panel de producción
(`https://app.soyclubify.com`) dentro de un WebView y le agrega funciones
nativas. Lee primero [`capacitor.config.ts`](capacitor.config.ts): ahí está el
porqué de cada decisión.

**No forma parte del build de Vercel.** `mobile/` vive fuera de `frontend/`
justo para eso: sus dependencias no entran al bundle del panel.

---

## Estado

| | |
|---|---|
| Proyecto Capacitor + config | ✅ |
| Proyecto Android (`android/`) | ✅ Capacitor 8 / API 36, compila y firma (2026-12-14) |
| Proyecto iOS (`ios/`) | ✅ pods instalados, compila (verificado en simulador) |
| Lanzador por rol (`/hub` en el panel) | ✅ desplegable |
| Escáner nativo, push, biometría | ⛔ pendiente (fase 3) |
| Fichas de tienda | ⛔ pendiente |

---

## Requisitos de la máquina que compila

Ninguno de estos estaba instalado cuando se creó el proyecto:

```bash
# iOS — Xcode desde la App Store (~10 GB), luego:
sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer
sudo gem install cocoapods

# Android — Android Studio + JDK 17
brew install --cask android-studio temurin@17
```

Con eso listo, completar el proyecto iOS:

```bash
cd mobile
npx cap sync            # instala los Pods y enlaza los 8 plugins
npm run ios             # abre Xcode
npm run android         # abre Android Studio
```

---

## Flujo de trabajo

El contenido de las apps es la web de producción: **un deploy del frontend ya
actualiza las dos apps**, sin pasar por revisión de tienda. Solo hay que
recompilar y volver a subir el binario cuando cambia algo del shell nativo
(plugins, permisos, iconos, versión).

```bash
npx cap sync            # tras tocar capacitor.config.ts o agregar plugins
CLUBIFY_APP_URL=http://192.168.1.X:3000 npx cap sync   # apuntar a tu máquina para probar
```

---

## Antes de enviar a revisión

**Apple 3.1.1 — compras.** Si dentro de la app iOS se puede comprar o renovar
plan, comprar créditos o pagar el PRO de Infolinks, Apple exige su compra
in-app (30%) o rechaza. Hay que ocultar esos flujos en iOS con
`useHidesPurchases()` de `frontend/src/lib/native.ts` (el helper ya existe;
falta aplicarlo). Incluye: `/pagar`, checkout de Hotmart, "Mejorar plan",
"Comprar créditos" y el checkout Stripe de Sellea Infolinks.

**Apple 4.2 — funcionalidad mínima.** Una app que solo abre un sitio se
rechaza. El argumento son el escáner MLKit, las notificaciones push, la
biometría y los enlaces universales: hasta que estén, no conviene enviar.

**Apple 4.3 — clones.** Las marcas blancas (Sellea, Fideliso…) **no** se
publican como apps separadas desde la cuenta de Clubify: Apple las marca como
spam. Siguen usando la PWA instalable, que ya sirve manifest e iconos por
marca. Si alguna quiere app propia, se publica desde SU cuenta de
desarrollador.

**Cuenta demo para el revisor.** Apple siempre la pide. Debe ser un negocio de
prueba con datos realistas y acceso a todos los módulos que se ven en las
capturas.

**Política de privacidad.** Ya existe en `/legal`; hay que declarar en la
ficha qué datos se recogen (cámara, notificaciones, cuenta).

---

## Capacitor 8 (desde el 2026-12-14)

El shell está en **Capacitor 8 / API 36**, que es lo que Google Play exige a las
apps nuevas desde el 2026-08-31. Para compilar hace falta **Node 22+ y Java 21**.

- El parche de MLKit (`patches/`) se borró. El plugin 8.x ya pide GoogleMLKit
  8.0.0, que trae GoogleToolboxForMac 4.2.1 con su manifiesto de privacidad
  (ITMS-91061). Compruébalo tras `pod install`:
  `grep "GoogleToolboxForMac/Logger (" ios/App/Podfile.lock` debe decir 4.2.1.
- iOS ahora arranca con `SceneDelegate.swift` (lo exige Capacitor 8). El
  reenvío de APNs sigue en `AppDelegate.swift`.

## Android: firma y compilación

La llave de subida está **fuera del repo**, en `~/.clubify-android/`
(`clubify-subida.jks` + `keystore.properties`). `app/build.gradle` la usa si
existe. **Haz copia de esa carpeta**: si se pierde, Google puede reponerla
(firma él la versión final), pero hay que pedirlo y tarda días.

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@21
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
npx cap sync android
cd android && ./gradlew bundleRelease   # → app/build/outputs/bundle/release/app-release.aab
```

Antes de cada subida a Play, sube `versionCode` en `android/app/build.gradle`.

## Identidad de la app

- **Bundle id:** `com.soyclubify.app` — es **permanente** una vez publicado.
- **Nombre:** Clubify
- **Icono y splash:** poner `resources/icon.png` (1024×1024) y
  `resources/splash.png` (2732×2732) y correr `npm run assets`.
