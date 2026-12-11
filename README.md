# Gemelo Digital 3D Articulado y Controlador Unificado de 4 Modalidades · Grúa RC IoT (Práctica 5.4)

Aplicación web responsiva (**HTML5 semántico + CSS3 + Bootstrap 5.3.3 SRI + JavaScript ES6+ modular + Three.js PBR**) diseñada para GitHub Pages y conectada a la infraestructura real en AWS (`https://grua-abraham.duckdns.org`) de la unidad **ID #1 · Grúa RC IoT (`MOD-GRUA-12F`)**.

Desarrollado por **Abraham Falcon Recinas · CONTROL + Gemelo Digital IoT (5.4) · 2026**.

---

## 1. Arquitectura Multipágina y Flujo de Sesión (`index.html` ↔ `gemelo.html`)

La aplicación unifica la experiencia visual y de navegación entre `./index.html` (Login, Registro, Google Sign-In, Exhibición, Mis Vehículos, Administración, Mando 2D 4.1 y Monitoreo) y **`./gemelo.html`** (Gemelo Digital 3D + 4 Modalidades 5.4), compartiendo la misma cabecera `.app-header` con pestañas `#appNav` dinámicas por rol, barra compacta de 4 semáforos (`WSS | AWS | RDS | IA`) y modal nativo **Ajustes 3D (`#modalTwinSettings`)**.

```mermaid
flowchart LR
    IDX["./index.html\nPlataforma SPA original\n(app.js + ui.js + admin.js + guest.js)"]
    GEM["./gemelo.html\nGemelo Digital 3D (Three.js PBR)\n+ 4 Modalidades (twin-app.js)"]

    IDX -->|"#btnAuthGemeloDemo / #btnUserWorkspaceGemelo /\n#btnMandoOpenGemelo / Admin→Unidades\n./gemelo.html?vehiculo={id}"| GEM
    GEM -->|"#twinAppNav (./index.html?view=admin|user-vehicles|control|monitor|guest|auth)\nParo limpio + detener cámara/sensores/mic + WSS off"| IDX

    STORE[("Storage compartido\niot_jwt_session_v43\niot_selected_vehicle_id")]
    IDX <--> STORE
    GEM <--> STORE
```

### Almacenamiento compartido y prioridad de vehículo
- **`iot_jwt_session_v43`** (`{ accessToken, refreshToken, usuario, sesionInvitado }`):
  - En `localStorage` para `ADMIN` y `USUARIO`.
  - En `sessionStorage` para `INVITADO`.
- **`iot_selected_vehicle_id`** (en `sessionStorage`): sincroniza el vehículo activo al pasar entre `./index.html` y `./gemelo.html`.
- **Orden de resolución de unidad en `gemelo.html` (`js/session-nav.js`):**
  1. Parámetro de URL `?vehiculo=<id>` (entero positivo).
  2. `sessionStorage['iot_selected_vehicle_id']`.
  3. `sesionInvitado.id_vehiculo` (si hay reserva activa de invitado).
  4. Primera unidad operable devuelta por `GET /api/vehiculos/`.
  5. Respaldo `ID #1` en modo `DEMO`.

### Comportamiento por rol entre páginas

| Rol | Al entrar a `./index.html` | Enlaces a `./gemelo.html` | Al entrar a `./gemelo.html` |
| --- | --- | --- | --- |
| **`ANON`** | Ve `#authView` (con aviso contextual si llega por `?returnTo=gemelo`) o `#guestView` (`?view=guest`) | `#btnAuthGemeloDemo` en `#authView` | Cabecera con pestañas `Iniciar Sesión`, `Exhibición`, `Gemelo 3D` (activo); unidad `#1` en `DEMO` (`0` POST); pulsar `REAL` mantiene `DEMO` y ofrece enlace guiado al login |
| **`ADMIN`** | Entra a `#adminView` (o vista `?view=monitor|control`) y sincroniza `#adminVehiculoSelect` con `iot_selected_vehicle_id` | Menú `Abrir en Gemelo 3D` en `Unidades` + `Mando 2D` (`?vehiculo=<id>`) | Mismas pestañas (`Administración`, `Mando 2D`, `Monitoreo`, `Gemelo 3D` activo), selector de unidad, catálogo/permisos en vivo y `DEMO` por defecto |
| **`USUARIO`** | Entra a `#userVehiclesView` (o vista `?view=monitor|control`) con acceso directo `#btnUserWorkspaceGemelo` | `#btnUserWorkspaceGemelo` en `Mis Vehículos` y `#mandoView` | Mismas pestañas (`Mis Vehículos`, `Mando 2D`, `Monitoreo`, `Gemelo 3D` activo), permisos en tiempo real en `REAL` y `DEMO` libre |
| **`INVITADO`** | Restaura reserva (`#mandoView` o `#guestView`) | `#btnMandoOpenGemelo` / `#btnMandoDesktopGemelo` en `#mandoView` tras reservar | Conserva `sesionInvitado` de `sessionStorage`, muestra `#guestSessionBanner` con cronómetro y botón `Finalizar prueba`, aplica restricciones de invitado en `REAL` y vuelve a `./index.html?view=guest` al finalizar |

### URLs en GitHub Pages (exclusivamente rutas relativas)
- **Plataforma principal (SPA):** `./index.html`
- **Gemelo Digital 3D (5.4):** `./gemelo.html` (o `./gemelo.html?vehiculo=1`)

---

## 2. Arquitectura Interna del Gemelo 3D (SOLID: SRP, OCP, DIP)

```mermaid
flowchart LR
    subgraph Input["4 Modalidades Exclusivas (1 activa a la vez)"]
        M1["4.1 Joystick / Botonera + Teclado"]
        M2["5.1 Visión por Computadora\n(MediaPipe 0.10.14 local)"]
        M3["5.2 Sensores Inerciales\n(Orientación + Sacudida Z)"]
        M4["5.3 Voz IA\n(/voice/interpret + Confirmación explícita)"]
    end

    MC["js/modality-controller.js\nSelección exclusiva · DETENER (12) al cambiar"]
    SYNC["js/twin-sync.js\nMáquina de estados DEMO / REAL\nDedup · vehicle_id · Sin replay"]
    MOT["js/twin-motion.js\nMotor cinemático puro\n(v, ω, límites, pulso acotado)"]
    MODEL["js/twin-model.js\nVisor Three.js 0.170.0 PBR\n6 vistas · Pistones · 60 FPS"]

    API["assets/js/api.js\nPOST /api/vehiculos/{id}/movimiento"]
    WSS["assets/js/ws.js\nWSS /ws/vehiculo/{id}?token=***"]
    AWS["Backend AWS FastAPI + RDS\ngrua-abraham.duckdns.org"]

    M1 --> MC
    M2 --> MC
    M3 --> MC
    M4 -->|"Solo tras clic Confirmar"| MC
    MC --> SYNC

    SYNC -->|"Modo DEMO (0 REST)"| MOT
    SYNC -->|"Modo REAL ARMADO (SOLICITADO -> ACEPTADO_HTTP)"| API
    API --> AWS
    AWS -->|"Evento WSS real"| WSS
    WSS -->|"Única fuente que anima en REAL"| SYNC
    SYNC -->|"EVENTO_WSS_RECIBIDO -> POSE_ESTIMADA"| MOT
    MOT --> MODEL
```

### Principios de diseño aplicados
- **SRP:** `twin-motion.js` (cinemática pura sin DOM/red), `twin-sync.js` (seguridad, modos DEMO/REAL y filtrado WSS), `modality-controller.js` (arbitraje exclusivo de las 4 entradas y confirmación obligatoria de Voz IA), `session-nav.js` (resolución pura de vehículo y navegación), `twin-model.js` (escena 3D PBR) y `twin-app.js` (enlace DOM).
- **OCP / DIP:** Todos los motores reciben adaptadores e inyección de reloj/red por constructor, permitiendo pruebas unitarias deterministas con `node --test` y reutilizando `assets/js/{config,auth,api,ws}.js` sin duplicar contratos HTTP ni WebSocket.

---

## 3. Árbol de Archivos y Dependencias Fijadas

```text
frontend_vehiculo_iot/
├── index.html                        # Plataforma SPA original (Login, Exhibición, Mis Vehículos, Admin, Control 4.1, Monitoreo) + enlaces a ./gemelo.html
├── gemelo.html                       # Gemelo Digital 3D (Three.js PBR) + 4 Modalidades con botón ← Plataforma
├── package.json                      # Configuración ESM para pruebas unitarias con node --test
├── .nojekyll                         # Conservado para publicación directa en GitHub Pages
├── manifest.webmanifest
├── css/
│   └── twin.css                      # Diseño responsivo 2 columnas (escritorio) / 1 columna sin desborde (móvil) para gemelo.html
├── js/
│   ├── session-nav.js                # Resolución pura de vehículo, URLs relativas y contador invitado
│   ├── twin-motion.js                # Motor cinemático puro (diferencial, brazo, límites, duración acotada)
│   ├── twin-sync.js                  # Sincronización DEMO/REAL, dedup WSS, latencia WSS→render, safety disconnect
│   ├── modality-controller.js        # Arbitraje exclusivo de 4 modalidades + confirmación obligatoria Voz IA
│   ├── twin-model.js                 # Modelo 3D articulado PBR Three.js (1:64), pistones, calcomanías y 6 vistas
│   ├── twin-app.js                   # Orquestador UI de gemelo.html (100 % textContent, 0 innerHTML)
│   ├── cv/                           # Portado de Práctica 5.1 (MediaPipe Hand Landmarker)
│   │   ├── camera.js
│   │   ├── gesture-engine.js
│   │   └── hand-tracker.js
│   ├── sensors/                      # Portado de Práctica 5.2 (Sensores inerciales + simulador)
│   │   ├── orientation-engine.js
│   │   ├── sensor-manager.js
│   │   └── shake-engine.js
│   └── voice/                        # Portado de Práctica 5.3 (AudioCaptureManager + VoiceAIClient)
│       ├── ai-client.js
│       └── audio-manager.js
├── assets/
│   ├── icons/favicon.svg             # Favicon SVG propio
│   ├── css/{style,mobile}.css        # Estilos originales de la SPA index.html
│   └── js/{config,auth,api,ws,app,...} # Contratos REST/WSS/JWT y módulos originales compartidos
└── tests/
    ├── twin-motion.test.mjs          # Pruebas cinemáticas, signos, límites y auto-detención
    ├── twin-sync.test.mjs            # Pruebas DEMO (0 REST), REAL (solo WSS), dedup, obsoletos y reconexión
    ├── modality-controller.test.mjs  # Pruebas exclusividad 4 modalidades + DETENER (12) + confirmación Voz IA
    └── navigation-session.test.mjs   # Pruebas de resolución de vehículo, URLs relativas y expiración invitado
```

### Dependencias externas con versión fijada
| Dependencia | Versión fijada | Origen / Integridad | Uso |
| --- | :---: | --- | --- |
| **Three.js (ESM + `OrbitControls`)** | `0.170.0` | `cdn.jsdelivr.net/npm/three@0.170.0` (importmap) | Escena WebGL PBR, iluminación, sombras y modelo articulado |
| **Bootstrap CSS + JS** | `5.3.3` | `cdn.jsdelivr.net/npm/bootstrap@5.3.3` (SRI `sha384`) | Offcanvas técnico, formularios y utilidades responsivas |
| **MediaPipe Tasks Vision** | `0.10.14` | `cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14` + `hand_landmarker.task` | Seguimiento local de 21 landmarks de manos (modalidad Visión 5.1) |

---

## 3. Dimensiones de Referencia vs. Modelo Virtual 3D (Escala 1:64)

Sistema de coordenadas derecho en **metros**: plano de apoyo del suelo en `y = 0`, eje `+Y` vertical ascendente, frente del vehículo en `+Z`, lado izquierdo en `+X`.

> **Declaración transparente de fuentes dimensionales:**
> - **Medidas base declaradas (envolvente real):** largo total en pose de trabajo `0.170 m` (`17.0 cm`), ancho total borde a borde de orugas `0.045 m` (`4.5 cm`) y altura total al codo del brazo `0.080 m` (`8.0 cm`).
> - **Proporciones derivadas consistentes con la envolvente:** subensambles internos (orugas, chasis, plataforma/torreta, cabina, brazo principal, brazo secundario y cucharón) dimensionados geométricamente para ajustar la envolvente real sin interpenetraciones y con pasadores mecánicos en los pivotes (`turret_pivot`, `boom_pivot`, `stick_pivot`, `bucket_pivot`).

| Componente / Magnitud | Origen | Referencia (m) | Modelo Virtual 3D (m) | Error relativo (%) | Notas cinemáticas / visuales |
| --- | :---: | :---: | :---: | :---: | --- |
| **Largo total (pose neutra de trabajo)** | **Base** | `0.170` | `0.170` | `0.00 %` | Desde contrapeso (`z = -0.044`) hasta borde frontal del cucharón (`z = +0.126`) |
| **Ancho total (borde a borde orugas)** | **Base** | `0.045` | `0.045` | `0.00 %` | Orugas en `x = ±0.017` con ancho `0.011` (`[-0.0225, +0.0225]`) |
| **Altura total (punto alto pose neutra)** | **Base** | `0.080` | `0.0815` | `+1.88 %` | Codo `boom_pivot` (`boom = 42°`) desde plano de suelo `y = 0` |
| Orugas (`track_left` / `track_right`) | Derivada | `0.068 × 0.011 × 0.018` | `0.068 × 0.011 × 0.018` | `0.00 %` | Rodillos, ruedas motrices y textura `CanvasTexture` animable |
| Separación entre centros de orugas (`L`) | Derivada | `0.034` | `0.034` | `0.00 %` | Parámetro `L` usado en `ω = (vR - vL) / L` |
| Carrocería / torreta (`turret_pivot`) | Derivada | `0.072 × 0.042 × 0.028` | `0.072 × 0.042 × 0.028` | `0.00 %` | Amarillo `#e5a11c`, cubierta grafito `#2c3036`, calcomanía `970 / TOP / !` |
| Cabina (`cab`) | Derivada | `0.032 × 0.020 × 0.028` | `0.031 × 0.020 × 0.028` | `-3.13 %` | Frente-izquierda (`+X`), rejilla negra, LED superior emisivo (`9 · Luces`) |
| Brazo principal (`boom_pivot`) | Derivada | `0.074` (pin a pin) | `0.074` | `0.00 %` | Pasador en `(-0.004, 0.032, 0.020)`, calcomanía lateral `TRUCK` |
| Brazo secundario (`stick_pivot`) | Derivada | `0.044` (pin a pin) | `0.044` | `0.00 %` | Pasador en extremo de `boom_pivot` `(0, 0, 0.074)` |
| Cucharón metálico (`bucket_pivot`) | Derivada | `0.026 × 0.022 × 0.020` | `0.026 × 0.022 × 0.020` | `0.00 %` | Acero `#6b7280` (`metalness 0.72`, `roughness 0.35`) con **5 dientes** |

### Jerarquía cinemática verificada
`excavator_root` → `chassis` → (`track_left`, `track_right`, `turret_pivot`) → (`cab`, `boom_pivot`) → `stick_pivot` → `bucket_pivot` + 4 pistones hidráulicos dinámicos (`lookAt` entre anclajes reales).

---

## 4. Mapeo Real de Códigos `MOD-GRUA-12F` (`1–14`)

Cinemática aplicada al comportamiento físico real de la unidad:
- **Tracción diferencial de orugas (`1`, `2`, `7`, `8`):** $v = (v_R + v_L) / 2$ y $\omega = (v_R - v_L) / L$, con $L = 0.034\text{ m}$ (`ω > 0` antihorario/izquierda; `ω < 0` horario/derecha).
- **Giro independiente de plataforma (`3`, `4`):** rota únicamente `turret_pivot` alrededor de `Y` (arrastrando cabina, brazo y pistones) con **tope mecánico en `[-150°, +150°]`** (al alcanzar `±150°` se detiene hasta recibir el giro contrario), manteniendo chasis y orugas inmóviles (`vL = vR = 0`).
- **Ciclo continuo acoplado de brazo/pala (`5`, `6`):** avanza/retrocede la fase `armCyclePhase ∈ [0, 2π)` acoplando `boom_pivot`, `stick_pivot`, `bucket_pivot` y pistones hidráulicos mediante ondas desfasadas dentro de límites seguros (`y >= 0.002 m`), deteniéndose de inmediato en la pose alcanzada ante `12 · DETENER` o vencimiento de duración autorizada (`defaultPulseMs = 850 ms`, `maxPulseMs = 1200 ms`, temporizados hasta `10000 ms`).
- **Paso de integración:** `dt = Math.min(deltaSec, 0.05)`.

| Código | Comando real | Articulaciones / Elementos | Signo / Cinemática | Límites / Seguridad | Velocidad por defecto (calibrable) |
| :---: | --- | --- | --- | --- | --- |
| `1` | **Avanzar** | `excavator_root`, `track_left`, `track_right` | `vL = +v`, `vR = +v`, `ω = 0` (`+Z`) | Radio `0.48 m`, auto-stop al vencer pulso | `0.065 m/s` |
| `2` | **Retroceder** | `excavator_root`, `track_left`, `track_right` | `vL = -v`, `vR = -v`, `ω = 0` (`-Z`) | Radio `0.48 m`, auto-stop al vencer pulso | `-0.065 m/s` |
| `3` | **Girar derecha** | **Solo `turret_pivot`** (`cab`, brazo, pistones por jerarquía); `chassis` y orugas inmóviles | Rotación `Y` negativa (horaria vista desde `+Y`), `vL = vR = 0` | Tope mecánico en **`-150°`** (se detiene hasta giro contrario `4`) | `1.35 rad/s` (`≈ 77.3 °/s`) |
| `4` | **Girar izquierda** | **Solo `turret_pivot`** (`cab`, brazo, pistones por jerarquía); `chassis` y orugas inmóviles | Rotación `Y` positiva (antihoraria vista desde `+Y`), `vL = vR = 0` | Tope mecánico en **`+150°`** (se detiene hasta giro contrario `3`) | `+1.35 rad/s` (`≈ 77.3 °/s`) |
| `5` | **Alzar pala** | `boom_pivot`, `stick_pivot`, `bucket_pivot`, pistones | Ciclo continuo acoplado `+armCycleSpeed·dt` (`phase ∈ [0, 2π)`) | `boom [18°, 68°]`, `stick [-118°, -52°]`, `bucket [-75°, 15°]`, `y >= 0.002 m`; congela pose al detener/expirar | `2.4 rad/s` (`~2.62 s/ciclo`) |
| `6` | **Bajar pala** | `boom_pivot`, `stick_pivot`, `bucket_pivot`, pistones | Ciclo continuo acoplado en sentido inverso `-armCycleSpeed·dt` | `boom [18°, 68°]`, `stick [-118°, -52°]`, `bucket [-75°, 15°]`, `y >= 0.002 m`; congela pose al detener/expirar | `-2.4 rad/s` (`~2.62 s/ciclo`) |
| `7` | **Diagonal derecha** | `excavator_root`, `track_left`, `track_right` | `vL = +v`, `vR = +0.42·v` (`v > 0, ω < 0`) | Auto-stop al vencer pulso | `0.065 / 0.027 m/s` |
| `8` | **Diagonal izquierda** | `excavator_root`, `track_left`, `track_right` | `vL = +0.42·v`, `vR = +v` (`v > 0, ω > 0`) | Auto-stop al vencer pulso | `0.027 / 0.065 m/s` |
| `9` | **Luces** | `cab` LED superior emisivo + `PointLight` + haz | Alterna encendido/apagado | Solo activo con unidad energizada (`13`) | Instantáneo |
| `10` | **Sonido** | Anillo concéntrico sobre `cab` | Pulso expansivo visual (`1.1 s`) | No bloquea tracción ni paro | `1100 ms` |
| `11` | **Demo fábrica** | `turret_pivot`, brazo completo y orugas | Secuencia acotada de 7 fases (`6.4 s`) | Interrumpible al instante por `12 · DETENER` | `55 °/s` torreta, `38 °/s` brazo |
| `12` | **Detener** | Todo el conjunto | Cero inmediato (`v = 0, ω = 0`, cancela demo) | Prioridad absoluta (`Espacio` / `Esc` / botón rojo) | Inmediato |
| `13` | **Encender** | LED de estado en `chassis` | Estado visual energizado (verde) | Habilita faros/animación | Instantáneo |
| `14` | **Apagar** | Todo el conjunto + LED en `chassis` | Detiene movimiento y pasa a reposo | Apaga luces emisivas | Instantáneo |

---

## 5. Guía de Pruebas, Calibración y Rendimiento

### A. Pruebas unitarias automatizadas (`node --test`)
```powershell
cd frontend_vehiculo_iot
node --test tests\*.test.mjs
```
Valida cinemática diferencial, límites sin penetración del suelo, auto-detención sin `STOP`, aislamiento de `DEMO` (0 peticiones REST), requisito obligatorio de evento WSS en `REAL`, deduplicación/rechazo de obsoletos/no-replay al reconectar, cambio exclusivo entre las 4 modalidades emitiendo `12 · DETENER` y confirmación explícita obligatoria en Voz IA.

### B. Pruebas en Modo `DEMO` (predeterminado, 0 peticiones REST)
1. Abrir la app (localmente con `python -m http.server 5500` o en GitHub Pages).
2. Confirmar modo `DEMO` activo y probar las 4 modalidades (Joystick, Visión con MediaPipe, Sensores o su simulador plegable de escritorio, y Voz IA verificando la tarjeta **Confirmación explícita obligatoria**).
3. Abrir el modal **Ajustes 3D** (`#btnOpenTwinSettings`) desde la barra del visor para probar individualmente los 6 ejes en **Articulaciones individuales** (bloqueado automáticamente en `REAL`) y ajustar velocidades/pulsos (incluyendo `Vel. torreta rad/s`) en **Calibración cinemática**.
4. Verificar que **Restablecer vista (solo cámara)** mueve únicamente la cámara 3D y nunca envía comandos.

### C. Validación WSS externa con Postman (sin hardware físico conectado)
1. Iniciar sesión mediante el login único de `./index.html` (o pulsar `Ingresar` / `REAL` en `gemelo.html` para el flujo guiado `?returnTo=gemelo`) y confirmar los 4 semáforos `WSS`, `AWS`, `RDS` e `IA` en línea.
2. Cambiar el interruptor a **REAL** (verificando el aviso automático de seguridad física `#realSafetyNotice`) y presionar **Armar**.
3. Desde Postman (con el mismo JWT Bearer) enviar:
   - `POST https://grua-abraham.duckdns.org/api/vehiculos/1/movimiento`
   - Body JSON: `{"id_comando": 1, "es_emergencia": false}`
4. Observar en el navegador que:
   - El gemelo NO se mueve al hacer clic ni al recibir HTTP 201 (`Aceptado HTTP`), sino únicamente al recibir `MOVIMIENTO_INDIVIDUAL` por WSS (`Evento WSS recibido → Pose estimada`) registrando la latencia `WSS→render (ms)`.
   - Al desconectar y reconectar WSS, la etiqueta cambia a `Pose estimada / Desconocida` y no reproduce órdenes antiguas.

### D. Pruebas `REAL` supervisadas con hardware físico
1. Confirmar área libre de obstáculos, batería estable y parada física local a la mano.
2. Verificar que el firmware ESP8266 tenga activo el watchdog de seguridad (`MAX_DURACION_SEGURA_MS = 10000 ms`) y auto-paro ante pérdida de WiFi/WSS.
3. Realizar primero pruebas de pulsos cortos (`500–850 ms`) y verificar el botón `■ DETENER (12)` y las teclas `Espacio` / `Esc`.

### E. Métricas observadas (escritorio y móvil)
- **Rendimiento:** `60 FPS` estables en WebGL (modelo procedural ligero sin mallas externas `.glb`/`.fbx`, peso de `js/twin-model.js` ≈ `23 KB` sin comprimir).
- **Layout:** `0` desbordamiento horizontal en escritorio (`1366×768`) y móvil (`390×844`), `0` errores JS y `0` violaciones CSP.

---

## 6. Checklist de Seguridad y Publicación en GitHub Pages

### Checklist de seguridad
- [x] **0 usos de `innerHTML`** con datos remotos (renderizado exclusivo vía `textContent` y DOM API).
- [x] **0 secretos, contraseñas o tokens** en el repositorio.
- [x] Enmascaramiento obligatorio `?token=***` en consola y etiquetas WSS.
- [x] Conexión exclusiva a `/ws/vehiculo/{id_vehiculo}?token={JWT}` (nunca `/ws/dispositivo/...`).
- [x] Ninguna escritura por `GET`; solo `POST /api/vehiculos/{id}/movimiento`.
- [x] Confirmación explícita obligatoria en Voz IA antes de ejecutar cualquier propuesta.
- [x] Desarmado automático y paro condicional al caer WSS o perder visibilidad (`visibilitychange`), sin afirmar paro físico si no hay red.
- [x] Pastilla **RDS** muestra exactamente `Sin verificar` cuando falta diagnóstico o falla `/api/health`.

### Publicación en GitHub Pages
1. Toda la aplicación usa exclusivamente rutas relativas (`./css/...`, `./js/...`, `./assets/...`) y conserva `.nojekyll`.
2. Para publicar esta rama en GitHub Pages:
   ```powershell
   git push -u origin practica-5-4-gemelo-digital
   ```
   y posteriormente integrar a `main` mediante Pull Request o merge cuando decidas promoverla sobre la versión previa de `main` (el workflow `.github/workflows/pages.yml` desplegará automáticamente al hacer push a `main`).
