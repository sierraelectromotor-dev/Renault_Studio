# Renault Studio v1.0 — By Sierra Electromotor / [StandardIO](https://www.standardio.dev/)

Aplicación open-source multiplataforma (**Windows USB / Wi-Fi TCP** + **Android Bluetooth SPP / USB OTG**) de diagnóstico electrónico automotriz, pruebas en ruta, actuadores, codificación y rutinas especiales sobre **UDS (ISO 14229-1)**, **KWP2000** e **ISO-TP (ISO 15765-2)**, enfocada inicialmente en vehículos **Renault y Dacia** y preparada para escalar a otras marcas mediante detección automática de **WMI** en el VIN.

> Desarrollado por **[StandardIO](https://www.standardio.dev/)** — Estudio de ingeniería de hardware, diseño de PCB, sistemas embebidos, ingeniería inversa y software técnico a la medida desde Cartagena, Colombia para Latinoamérica y España.

---

## Capturas de Pantalla

### Diagnóstico de Red, Códigos de Falla (DTC) y Datos en Vivo Personalizados
Escaneo completo de módulos CAN, lectura de códigos de falla con contexto/Freeze Frame, listas personalizadas de parámetros en vivo, gráficas combinadas, grabación CSV e informes PDF Pre/Post-Scan.

![Renault Studio — Diagnóstico de Módulos, DTCs y Datos en Vivo](docs/screenshots/diagnostico-datos-en-vivo.jpg)

### Modo de Pruebas en Ruta — Transmisión Automática JATCO JR710E / RE7R01A (Alaskan D23)
Telemetría en vivo sobre trama `21 01` (`10 C0`) comparada en tiempo real contra las tablas oficiales **ATSG Pág. 5–6**: velocidad actual MTR vs sensor OSS A/T (detección `P0720`), marcha activa, relación actual vs esperada, cobertura de marchas recorridas, tabla de 9 solenoides `SOL MON` con estado `OK / MOD / FUERA` y matriz de embragues, frenos y sprags aplicados.

![Renault Studio — Modo de Pruebas en Ruta JATCO JR710E](docs/screenshots/prueba-en-ruta-jr710e.jpg)

---

## Base de Datos DDT2000 (Requisito Obligatorio)

> **OBLIGATORIO:** Para disponer de las listas completas de **Datos en Vivo nativos Renault/Nissan**, descripciones de **códigos DTC**, emparejamiento automático de ECUs y actuadores específicos por vehículo, **es indispensable contar con la base de datos `DDT2000data`** (~339 MB comprimidos, >3.000 archivos `.xml`).

- **Enlace oficial de descarga (`DDT2000data.zip`):**  
  👉 **[Descargar DDT2000data.zip desde Google Drive](https://drive.google.com/file/d/1gkH252wx66UCR--M3W9KnP3fyYgiXbAi/view?usp=sharing)**

### Opción A — Descarga e instalación automática (Recomendada)
Al clonar este repositorio y ejecutar `npm install`, el script [scripts/download-ddt2000.mjs](scripts/download-ddt2000.mjs) (`postinstall`) **detecta automáticamente si falta `DDT2000data`**, descarga `DDT2000data.zip` desde el enlace oficial y lo descomprime en `C:\DDT2000data` (o en `./DDT2000data` si no hay permisos en `C:\`).

```bash
git clone https://github.com/sierraelectromotor-dev/Renault_Studio.git
cd Renault_Studio
npm install
```

También puedes ejecutar o reintentar la descarga en cualquier momento con:
```bash
npm run ddt:download
```
*(Si necesitas omitir la descarga automática en un entorno sin internet o CI, ejecuta `SKIP_DDT2000_DOWNLOAD=1 npm install`.)*

### Opción B — Instalación manual obligatoria (si prefieres descargar desde el navegador)
1. Descarga **`DDT2000data.zip`** desde:  
   https://drive.google.com/file/d/1gkH252wx66UCR--M3W9KnP3fyYgiXbAi/view?usp=sharing
2. Descomprime el archivo en la raíz del disco `C:\` de modo que quede exactamente esta estructura:
   ```text
   C:\DDT2000data\
   └── ecus\
       ├── N_H60B_TCM_20160331_20170127T130720.xml
       ├── EDC17C42_...xml
       └── ... (+3.000 archivos .xml)
   ```
   *(Evita que quede duplicada como `C:\DDT2000data\DDT2000data\ecus`. También puedes ubicarla en `D:\DDT2000data\ecus`, dentro del proyecto en `./DDT2000data/ecus`, o definir la variable de entorno `DDT2000_DATA_DIR`.)*
3. Inicia Renault Studio con `npm run dev`: el puente local detectará los XML automáticamente al arrancar.

---

## 1. Vehículos e Interfaces Soportadas

### Modelos Renault / Dacia (Base DDT4ALL/EcuTweaker desacoplada)
- **Duster I / II** (`H79` / `XJD` / `HJD`)
- **Logan II / Sandero II / Stepway** (`L52` / `B52` / `X52`)
- **Master III** (`X62`)
- **Master II** (`X70` — Bosch EDC16C36 / EDC15C3, soporte **CAN 500k `ATSP6`** y **K-Line KWP2000 Fast Init `ATSP5`**)
- **Trafic III** (`X82`)
- **Alaskan** (`D23`)
- **Megane III / Fluence** (`X95` / `L38`)

### Interfaces OBD2 Compatibles
| Interfaz | Chipset | Windows (Web Serial USB) | Android (Capacitor) | Notas |
| --- | --- | :---: | :---: | --- |
| **vLinker FS USB** | STN2255 / STN2120 + FTDI | ✅ | ✅ (USB OTG) | Recomendado (`STCSEGR 1`, alta velocidad) |
| **vLinker FD / MC** | STN2120 / STN2255 BT | ✅ (COM BT) | ✅ (Bluetooth SPP) | Ideal para tablet/móvil Android |
| **OBDLink EX / SX / MX+** | STN11xx / STN2120 | ✅ | ✅ | Soporte nativo `STCSEGR 1` |
| **ELM327 v1.5 / v2.3 genuino** | PIC18F25K80 | ✅ | ✅ | Reensamblado ISO-TP por software |
| **Simulador de Banco** | Integrado en TS | ✅ | ✅ | Pruebas completas sin cable ni vehículo |

---

## 2. Arquitectura Monorepo

```text
renault-studio/
├── package.json                        # Workspaces NPM compartiendo @renault-studio/core-uds
├── README.md
├── packages/
│   └── core-uds/                       # Núcleo UDS 100% TypeScript agnóstico de plataforma
│       ├── index.ts
│       ├── transport.interface.ts      # Interfaz IOBDTransport (connect, sendRaw, disconnect, listDevices)
│       ├── bench_simulator.ts          # Simulador CAN/UDS de 6 ECUs Renault/Dacia sin cable
│       ├── stn_driver.ts               # Driver AT / STN2120 (ATSP6, STCSEGR 1, AT RV, AT SH/CRA/FC)
│       ├── uds_engine.ts               # Motor ISO 14229-1 (10, 11, 14, 19, 22, 27, 2E, 31, 3E + NRC)
│       ├── wmi_router.ts               # Enrutador por WMI del VIN (VF1, 9FB, 8A1, UU1, 93Y...)
│       ├── backup_manager.ts           # Respaldos obligatorios (.json + .bin + CRC32) pre-escritura
│       └── brands/
│           └── renault_dacia/
│               ├── ecu_definitions.json # Base JSON compatible con DDT4ALL / EcuTweaker
│               ├── security_access.ts   # Arquitectura modular Seed & Key (27 01 / 27 02)
│               └── wizards/
│                   ├── eps_wizard.ts    # Dirección Asistida (EPS): respaldo + virginización / Clear Immo
│                   ├── airbag_wizard.ts # Airbag SRS: respaldo + limpieza de Crash Data y desbloqueo
│                   ├── uch_keys.ts      # UCH/HFM: lectura de ISK/PIN y aprendizaje de llaves
│                   ├── injectors_dpf.ts # Codificación inyectores IMA/C2I + Regeneración forzada DPF
│                   └── cluster_uch.ts   # Codificación visual ON/OFF de Cuadro (TdB) y UCH
└── apps/
    └── studio-app/                     # UI React + Vite + TailwindCSS + Capacitor
        ├── capacitor.config.ts
        ├── src/
        │   ├── transports/
        │   │   ├── windows_webserial.ts # Web Serial API para Windows USB (vLinker FS / FTDI)
        │   │   └── android_capacitor.ts # Bridge Capacitor hacia OBDLinkPlugin (BT SPP + USB OTG)
        │   ├── storage/
        │   │   └── platform_backup.ts   # File System Access API (PC) / Capacitor Filesystem (Android)
        │   ├── components/              # TopBar, EcuTree, EcuInspector, WizardsPanel, UdsConsole, HexViewer, BackupModal
        │   └── App.tsx
        └── android/                     # Proyecto nativo Android (Kotlin/Java) + OBDLinkPlugin.kt
```

---

## 3. Instalación y Ejecución en Windows (USB / Simulador)

### Requisitos Previos
- **Node.js 18+** (recomendado 20 o 22 LTS) y **npm 9+**.
- Navegador **Google Chrome** o **Microsoft Edge** (requerido para **Web Serial API** y **File System Access API**).
- Drivers FTDI VCP instalados en Windows si usa **vLinker FS USB** (Windows Update suele instalarlos automáticamente).

### Pasos
```bash
# 1. Instalar dependencias y descargar automáticamente DDT2000data si aún no existe
npm install

# (Opcional) Descargar/reparar manualmente la base DDT2000data
npm run ddt:download

# 2. Ejecutar suite de pruebas unitarias del motor core-uds
npm test

# 3. Verificación estricta de tipos TypeScript
npm run typecheck

# 4. Iniciar Renault Studio en modo desarrollo (Windows / Navegador)
npm run dev
```

Abre `http://localhost:5173` en Chrome o Edge:
- **Sin cable (modo banco):** selecciona **Simulador de Banco (vLinker FS STN2120)** y pulsa **Conectar OBD2**.
- **Con cable vLinker FS USB:** conecta el cable al puerto OBD2 y al USB de Windows, selecciona **Windows USB — Web Serial** y elige el puerto COM FTDI en el selector del navegador.
- **Carpeta de respaldos en PC:** abre **Respaldos → Vincular Carpeta Local (PC)** para guardar automáticamente todos los `.json` y `.bin` en tu disco duro.

### Compilación de Producción (Web / Desktop)
```bash
npm run build
```

---

## 4. Compilación de APK para Android (Bluetooth SPP + USB OTG)

### Requisitos Previos
- **Android Studio** (Jellyfish / Ladybug o superior) con **Android SDK 34** y **JDK 17**.
- Teléfono o tablet Android 7.0+ (API 24+), idealmente con cable adaptador **USB OTG** para vLinker FS o **Bluetooth** para vLinker FD.

### Pasos para Generar el APK
```bash
# 1. Compilar el núcleo UDS y la app web React
npm run build

# 2. Sincronizar assets web y plugins Capacitor hacia apps/studio-app/android
npm run cap:sync

# 3. Abrir el proyecto nativo en Android Studio
npm run cap:android
```

O compilar directamente desde terminal con Gradle:
```bash
cd apps/studio-app/android
./gradlew assembleDebug
# El APK quedará en: apps/studio-app/android/app/build/outputs/apk/debug/app-debug.apk
```

### Notas de Uso en Android
- **Bluetooth SPP (vLinker FD):** empareja primero el adaptador en *Ajustes → Bluetooth* de Android. Al abrir Renault Studio, acepta los permisos `BLUETOOTH_CONNECT` / `BLUETOOTH_SCAN`.
- **USB OTG (vLinker FS / FTDI / CP210x / CH340):** conecta el adaptador mediante cable OTG. El archivo `res/xml/device_filter.xml` solicitará automáticamente permiso USB Host y abrirá la comunicación serial mediante `usb-serial-for-android`.
- **Respaldos en Android:** todos los snapshots `.json` y `.bin` se guardan automáticamente en `Documents/RenaultStudio/Backups/`.

---

## 5. Seguridad Operativa y Extensibilidad

1. **Respaldo Obligatorio Pre-Escritura:** Ningún asistente (`EPS`, `Airbag`, `UCH`, `Inyectores`, `Codificación`) escribe en memoria sin antes generar un respaldo `.json` + `.bin` con checksum **CRC32**.
2. **Protección por Voltaje (`AT RV`):** Los procedimientos críticos verifican voltaje de batería antes de iniciar (≥ 12.2V en EPS/Airbag/UCH, ≥ 12.0V en Inyectores/DPF).
3. **Seed & Key Modular (`security_access.ts`):** El proyecto incluye un proveedor de banco para pruebas seguras y expone `SecurityAccessManager.registerProvider(...)` para conectar módulos externos/licenciados por ECU sin modificar el núcleo UDS.
4. **Escalabilidad Multi-Marca (`wmi_router.ts`):** Registra nuevos WMI con `defaultWmiRouter.registerWmi(...)` y añade nuevos paquetes bajo `packages/core-uds/brands/<marca>/`.

---

## Desarrollado por StandardIO

**Renault Studio** es un caso real de ingeniería de software automotriz y comunicación sobre bus CAN desarrollado por **[StandardIO](https://www.standardio.dev/)**.

Si tu empresa necesita desarrollar hardware electrónico a la medida, software técnico/CANbus, telemetría industrial o rescatar equipos sin soporte del fabricante (atención desde Cartagena, Colombia para toda Latinoamérica y España):

- **Sitio web y portafolio:** [www.standardio.dev](https://www.standardio.dev/)
- **Diseño de productos electrónicos (Colombia, LATAM y España):** [standardio.dev/diseno-electronico-colombia-latam-espana](https://www.standardio.dev/diseno-electronico-colombia-latam-espana)
- **Ingeniería inversa y repuestos electrónicos sin soporte:** [standardio.dev/repuestos-electronicos-descontinuados](https://www.standardio.dev/repuestos-electronicos-descontinuados)
- **Contacto directo con ingeniería:** [standardio.dev/#contacto](https://www.standardio.dev/#contacto)

---

## Licencia
MIT — Proyecto de código abierto para diagnóstico educativo, investigación y taller automotriz.
