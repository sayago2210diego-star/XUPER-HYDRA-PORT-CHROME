<div align="center">

<img src="public/assets/aistudio/logo_af2c7f07.png" alt="Hydra TV for Chrome" width="96" />

# Hydra TV for Chrome

**Reproductor de escritorio para Google Chrome y Microsoft Edge (Windows)** — TV en vivo, películas, series, anime y novelas con interfaz cinematográfica 10-foot, **Modo Fluido** mediante FFmpeg local, instalador de un clic y actualizador automático.

![Plataforma](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D6?style=flat-square&logo=windows&logoColor=white)
![Navegadores](https://img.shields.io/badge/Navegador-Chrome%20%7C%20Edge-4285F4?style=flat-square&logo=googlechrome&logoColor=white)
![Versión](https://img.shields.io/badge/Versi%C3%B3n-3.2.1-e50914?style=flat-square)
![Resolución](https://img.shields.io/badge/Interfaz-1920%C3%971080%20%28escalable%29-0b7285?style=flat-square)
![Auto-Updater](https://img.shields.io/badge/Auto--Updater-Windows%20ZIP-2ea44f?style=flat-square)
![Licencia](https://img.shields.io/badge/Licencia-MIT-6e7681?style=flat-square)

[Novedades v3.2.1](#-novedades-y-mejoras-v321) ·
[Instalación rápida](#-instalación-rápida-en-windows) ·
[Actualizaciones](#-actualizaciones-automáticas) ·
[Funcionalidades](#-funcionalidades-principales) ·
[Capturas](#-capturas) ·
[Desarrollo y compilación](#-desarrollo-y-empaquetado) ·
[Problemas frecuentes](#-problemas-frecuentes)

</div>

> [!NOTE]
> **Créditos al proyecto base:** Este proyecto está basado en el port comunitario para LG webOS creado por [**cristianco7 (CristiancoDEV)**](https://github.com/cristianco7/XUPER-HYDRA-PORT-WEBOS), adaptado y optimizado aquí como aplicación de escritorio para **Windows + Google Chrome / Microsoft Edge** con servidor local integrado, instalador de un clic y sistema de auto-actualización.

![Vista principal de Hydra TV for Chrome](docs/screenshots/home.jpg)

---

## ✨ Novedades y mejoras (v3.2.1)

La versión **3.2.1** reúne mejoras profundas de estabilidad en TV en vivo, optimización de recursos y un sistema completo de instalación y actualización automática para Windows:

### 📺 TV en vivo más estable y sin pantallas negras
- **Cambio rápido y fiable entre canales:** Se corrigió el bloqueo que impedía abrir nuevos canales tras iniciar la emisión por defecto, garantizando el cierre limpio de la sesión anterior antes de iniciar el siguiente stream.
- **Recuperación automática ante congelamientos:** Si un canal se congela por microcortes del origen aunque el proxy siga activo, el reproductor detecta el estancamiento y reinicia la sesión de forma transparente.
- **Prevención de pantallas negras al salir y reingresar:** Destrucción ordenada de la instancia de reproducción y del contenedor `<video>` al abandonar o cambiar un canal congelado, evitando sesiones truncadas.
- **Respaldo automático entre servidores:** Reintento transparente y conmutación entre orígenes alternativos ante errores HTTP (`403` / `409`) o cortes de red.
- **Transición continua miniatura ↔ pantalla completa:** Cambio fluido entre la vista previa del panel de canales y el modo pantalla completa sin recargar ni cortar la transmisión.

### ⚡ Optimización de rendimiento y menor consumo
- **Menor carga de CPU/GPU en interfaz:** Reducción de desenfoques costosos (`backdrop-filter`) en paneles y tarjetas para lograr desplazamientos y animaciones más suaves en equipos modestos.
- **Renderizado y memoria optimizados:** Agrupación de lecturas/escrituras del DOM al navegar y hacer scroll para evitar *layout thrashing*, además de decodificación asíncrona (`decoding="async"`) en carátulas y pósters.
- **Menos trabajo en segundo plano:** Pausa automática de temporizadores no visibles cuando estás fuera de la pantalla correspondiente y reducción de registros repetitivos en consola durante la reproducción en vivo.
- **Servidor local más rápido:** Conexiones HTTP persistentes (*keep-alive*) hacia los orígenes de contenido y envío eficiente de archivos estáticos por *streaming* con validación `ETag` (`304 Not Modified`) y `no-cache` en scripts y hojas de estilo para evitar problemas de caché tras actualizar.
- **Buffer de video intacto:** Se conservaron íntegros los tiempos y configuración de `hls.js` para mantener la máxima estabilidad percibida durante la reproducción.

### 🖥️ Identidad, usabilidad y actualizaciones
- **Nueva identidad en la interfaz:** Logotipo actualizado a **Hydra TV for Chrome** en la barra superior con el número de versión activa (`v3.2.1`) visible debajo del nombre.
- **Botón dedicado en el menú:** Se retiró la comprobación de actualizaciones de *Sobre nosotros* y se creó la sección **Actualizaciones** directamente en el menú lateral de ajustes para que cualquier usuario pueda comprobar e instalar nuevas versiones con un clic.
- **Instalador profesional para Windows:** Instalación automatizada con acceso directo en el Escritorio y Menú Inicio, icono personalizado, detección de instancia ya abierta y descarga automática del runtime portable (`Node.js` + `FFmpeg`) sin configuración manual.
- **Sistema de auto-actualización:** Comprobación automática silenciosa al iniciar y actualización guiada en segundo plano desde GitHub Releases.

---

## 🚀 Instalación rápida en Windows

No necesitas instalar Node.js, Python ni herramientas técnicas por separado.

1. Descarga **`HydraTV-Chrome-Setup.zip`** (o **`Instalar-Hydra-TV.exe`**) desde la página de [**Releases**](https://github.com/sayago2210diego-star/XUPER-HYDRA-PORT-CHROME/releases/latest).
2. Si descargaste el `.zip`, extráelo y haz **doble clic en `INSTALAR-HYDRA-TV.bat`**.
3. El instalador copiará la aplicación, descargará automáticamente la primera vez el entorno portable oficial (`node.exe` y `ffmpeg.exe` en `%LocalAppData%\XuperTV\runtime`) y creará el acceso directo **Hydra TV** en tu Escritorio.
4. Abre **Hydra TV** desde el acceso directo. Si Chrome está instalado lo usará en modo aplicación; si no, abrirá automáticamente en Microsoft Edge.

> [!TIP]
> **Modo portátil sin instalar:** Si descargaste el código completo del repositorio, también puedes ejecutar directamente **`ABRIR-HYDRA-CHROME.bat`** (o `INICIAR-CHROME.bat`) con doble clic. Si el servidor ya estaba encendido, abrirá o enfocará la ventana activa sin duplicar procesos.

---

## 🔄 Actualizaciones automáticas

**Hydra TV for Chrome** incorpora un sistema de actualización integrado para Windows:

- **Comprobación automática al abrir:** Cada vez que inicias la aplicación, consulta en segundo plano si existe una versión más reciente en GitHub.
- **Comprobación manual accesible:** Ve al icono de perfil/ajustes (arriba a la derecha) → **Actualizaciones** → **Buscar actualizaciones**.
- **Proceso limpio de extremo a extremo:**
  1. Descarga la nueva versión en una carpeta temporal del sistema y verifica su integridad (SHA-256 cuando está disponible).
  2. Cierra limpiamente el servidor local anterior para liberar puertos y archivos bloqueados.
  3. Descomprime e instala la nueva versión conservando tu historial, favoritos y preferencias.
  4. Limpia los archivos temporales descargados, reinicia el servidor y recarga automáticamente la pestaña del navegador en la nueva versión.

---

## 🧩 Funcionalidades principales

| Área | Detalles |
|---|---|
| **Inicio y catálogo VOD** | Pestañas de **TV**, **Destacados**, **Película**, **Series**, **Kids**, **Anime**, **Novelas** e **Historial**, con carrusel destacado y filas horizontales infinitas. |
| **TV en vivo** | Lista de canales con 38+ categorías del portal, buscador rápido, favoritos persistentes, atajo con tecla amarilla y foco estable al filtrar. |
| **Detalle y series** | Sinopsis, reparto, géneros, recomendaciones y selector de temporadas/episodios estilo Netflix dentro del reproductor. |
| **Modo Fluido (FFmpeg)** | Transmuxing local en tiempo real (`-c copy` a fMP4) seleccionable por título para contenidos con tirones o pistas de audio múltiples, con respaldo automático si tarda en arrancar. |
| **Audio y subtítulos** | Selector de pista de audio y personalización completa de subtítulos (idioma, tamaño, color y fondo). |
| **Listas externas (M3U)** | Gestor integrado de addons y listas IPTV M3U/M3U8 desde el panel de TV en vivo. |
| **Evasión de bloqueos DNS** | Resolutor **DNS-over-HTTPS (DoH)** multi-proveedor integrado en el servicio local junto con el panel **Ajustes → Diagnóstico**. |
| **Escalado inteligente** | Lienzo base `1920×1080` adaptado automáticamente a pantallas 720p, 1080p y 4K, con modo de compatibilidad HD en ajustes. |

---

## 📸 Capturas

| TV en vivo · Lista de canales | Categorías en vivo |
|---|---|
| ![Panel de canales](docs/screenshots/live-panel.png) | ![Categorías](docs/screenshots/live-categories.png) |

| Filtro por categoría | Búsqueda inteligente |
|---|---|
| ![Deportes](docs/screenshots/live-panel-filtered.png) | ![Búsqueda](docs/screenshots/search.jpg) |

---

## 🛠️ Desarrollo y empaquetado

### Ejecutar en entorno local

Requisitos: [Node.js 18+](https://nodejs.org/) (opcional en Windows gracias al runtime portable de los `.bat`).

```bash
# Clonar el repositorio
git clone https://github.com/sayago2210diego-star/XUPER-HYDRA-PORT-CHROME.git
cd XUPER-HYDRA-PORT-CHROME

# Iniciar servidor local y abrir navegador
node tools/chrome-server.mjs --open

# O iniciar el entorno de desarrollo del proyecto
npm run dev
```

### Ejecutar pruebas y verificaciones

```bash
# Verificar sintaxis del servidor y scripts
npm run lint

# Ejecutar suite de pruebas de regresión UI (20 tests)
node --test tests/ui-regression.test.js
```

### Generar el instalador de Windows (`dist/`)

Desde PowerShell en Windows dentro de la raíz del proyecto:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-windows-installer.ps1
```

Esto generará:
- `dist\HydraTV-Chrome-Setup.zip`: paquete limpio con `INSTALAR-HYDRA-TV.bat` y los archivos de aplicación listos para distribuir y ser consumidos por el auto-actualizador.
- `dist\Instalar-Hydra-TV.exe`: ejecutable autoextraíble nativo de Windows (si `iexpress.exe` está presente en el sistema).

### Arquitectura general

```text
┌─────────────────────────── Navegador (Chrome / Edge) ───────────────────────────┐
│  webos/fidelity/                                                                │
│  ├─ index.html + css/              Interfaz 1920×1080 escalable y temas         │
│  ├─ js/app.js                      Navegación, catálogo, HLS.js y auto-updater  │
│  └─ data/portal.js                 Snapshot inicial para pintado instantáneo    │
└───────────────────────────────────────┬─────────────────────────────────────────┘
                                        │ HTTP / API local (puerto dinámico o 3000)
                                        ▼
┌────────────────────── Servidor Local (tools/chrome-server.mjs) ─────────────────┐
│  ├─ Servicio de portal (magis.js)  Catálogo, búsqueda, detalle y TV en vivo     │
│  ├─ Proxy de medios (proxy.js)     Loopback HLS/TS, subtítulos y keep-alive     │
│  ├─ Relay FFmpeg (ffmpeg-relay.js) Modo Fluido local hacia fMP4                 │
│  ├─ Resolutor DoH (dnsx.js)        Resolución segura multi-proveedor            │
│  └─ Updater (apply-desktop-update) Descarga, cierre limpio, reinstalación       │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---

## ❓ Problemas frecuentes

| Síntoma | Causa probable y solución |
|---|---|
| **La app muestra la versión anterior después de actualizar** | El servidor `v3.2.1` desactiva el caché persistente de scripts (`no-cache` + `ETag`). Pulsa `Ctrl + F5` una vez si venías de una compilación anterior. |
| **Un canal en vivo no abre o muestra error temporal** | Comprueba tu conexión o abre **Ajustes → Diagnóstico** para verificar si tu operador está bloqueando el DNS (el servicio usa DoH automáticamente). |
| **El Modo Fluido no arranca en Windows** | Asegúrate de que exista `ffmpeg.exe` en `%LocalAppData%\XuperTV\runtime` (el lanzador `ABRIR-HYDRA-CHROME.bat` lo descarga automáticamente si falta). |
| **La actualización automática indica que no está disponible** | El auto-actualizador funciona cuando ejecutas la app instalada en Windows mediante `INSTALAR-HYDRA-TV.bat` (si la ejecutas como código fuente suelto, actualiza con `git pull` o descarga la última release). |
| **La interfaz se ve muy grande o recortada en pantallas HD** | Ve a **Ajustes → Pantalla y compatibilidad** y selecciona el modo **HD (Compatibilidad)**. |

---

## 📜 Licencia y créditos

- **Proyecto base original (LG webOS):** [**cristianco7 / XUPER-HYDRA-PORT-WEBOS**](https://github.com/cristianco7/XUPER-HYDRA-PORT-WEBOS).
- **Adaptación Chrome / Windows y mejoras recientes:** `sayago2210diego-star/XUPER-HYDRA-PORT-CHROME`.
- **Aviso legal:** Proyecto comunitario **no oficial**, sin afiliación con XuperTV ni LG. No aloja ni distribuye contenido audiovisual.
- **Licencias:** El código propio del repositorio se distribuye bajo licencia **MIT** (ver [`LICENSE`](LICENSE)). Detalles de componentes y binarios de terceros en [`THIRD_PARTY.md`](THIRD_PARTY.md).
