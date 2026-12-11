/**
 * twin-app.js
 * Orquestador principal de la Práctica 5.4: Gemelo Digital 3D (Three.js PBR) + Controlador de 4 Modalidades.
 * Integrado con cabecera unificada (#twinAppNav), modal nativo Ajustes 3D (#modalTwinSettings) y permisos en vivo.
 *
 * Reutiliza sin duplicar contratos:
 * - ../assets/js/config.js
 * - ../assets/js/auth.js
 * - ../assets/js/api.js
 * - ../assets/js/ws.js
 *
 * Seguridad:
 * - Uso exclusivo de textContent / DOM API (CERO innerHTML).
 * - Enmascaramiento obligatorio de ?token=*** en cualquier registro o etiqueta.
 * - Modo DEMO predeterminado (0 peticiones REST de movimiento); REAL inicia DESARMADO.
 */

import { CONFIG } from '../assets/js/config.js';
import { auth } from '../assets/js/auth.js';
import { api } from '../assets/js/api.js';
import { wsService } from '../assets/js/ws.js';

import { createTwinMotionEngine, DEFAULT_CALIBRATION, MOD_GRUA_12F_CATALOG } from './twin-motion.js';
import { createTwinSync, maskUrlToken, SYNC_STAGES, TWIN_MODES } from './twin-sync.js';
import { createModalityController, MODALITIES } from './modality-controller.js';
import { createTwinViewer } from './twin-model.js';
import {
  buildGemeloUrl,
  buildPlatformLoginUrl,
  buildPlatformViewUrl,
  computeGuestRemainingSeconds,
  formatCountdownMMSS,
  formatSessionPillLabel,
  parsePositiveIntId,
  resolveTargetVehicleId,
  SELECTED_VEHICLE_STORAGE_KEY,
} from './session-nav.js';

import { createCameraManager } from './cv/camera.js';
import { createHandTracker } from './cv/hand-tracker.js';
import { createNeutralCalibration as createCvCalibration, evaluateGestures } from './cv/gesture-engine.js';

import { createSensorManager } from './sensors/sensor-manager.js';
import {
  createInitialOrientationState,
  createNeutralCalibration as createSensorCalibration,
  evaluateOrientation,
} from './sensors/orientation-engine.js';
import { createInitialShakeState, evaluateShake } from './sensors/shake-engine.js';

import { AudioCaptureManager } from './voice/audio-manager.js';
import { VoiceAIClient } from './voice/ai-client.js';

const MEDIAPIPE_PINNED_CONFIG = Object.freeze({
  defaultMirrorView: true,
  defaultSwapMpHandedness: false,
  defaultMaxFps: 24,
  mediapipe: Object.freeze({
    version: '0.10.14',
    bundleUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs',
    wasmBaseUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
    handLandmarkerModelUrl:
      'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    numHands: 2,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.55,
    minTrackingConfidence: 0.55,
  }),
});

const ROLE_LABELS = Object.freeze({
  ADMIN: 'Admin',
  USUARIO: 'Usuario',
  INVITADO: 'Invitado',
});

const ROLE_BADGE_CLASSES = Object.freeze({
  ADMIN: 'text-bg-warning text-dark',
  USUARIO: 'text-bg-info text-dark',
  INVITADO: 'text-bg-secondary',
});

function formatShortTime() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Fallback local determinista para probar flujo de confirmación de Voz IA en modo DEMO sin sesión JWT.
 */
function interpretLocalDemoPhrase(text) {
  const clean = String(text || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const started = performance.now();
  const patterns = [
    { re: /\b(deten|detener|detente|alto|para|parar|stop|frena)\b/, code: 12, name: 'Detener', ms: 0 },
    { re: /\b(diagonal derecha)\b/, code: 7, name: 'Diagonal derecha', ms: 850 },
    { re: /\b(diagonal izquierda)\b/, code: 8, name: 'Diagonal izquierda', ms: 850 },
    { re: /\b(avanza|avanzar|adelante)\b/, code: 1, name: 'Avanzar', ms: 850 },
    { re: /\b(retrocede|retroceder|atras|reversa)\b/, code: 2, name: 'Retroceder', ms: 850 },
    { re: /\b(gira.*izquierda|izquierda)\b/, code: 3, name: 'Girar izquierda', ms: 850 },
    { re: /\b(gira.*derecha|derecha)\b/, code: 4, name: 'Girar derecha', ms: 850 },
    { re: /\b(alza|sube|levanta|eleva).*(pala|brazo)\b/, code: 5, name: 'Alzar pala', ms: 900 },
    { re: /\b(baja|desciende).*(pala|brazo)\b/, code: 6, name: 'Bajar pala', ms: 900 },
    { re: /\b(luces|luz|faros)\b/, code: 9, name: 'Luces', ms: 0 },
    { re: /\b(sonido|claxon|bocina|pita)\b/, code: 10, name: 'Sonido', ms: 0 },
    { re: /\b(demo|demostracion)\b/, code: 11, name: 'Demo fábrica', ms: 0 },
    { re: /\b(enciende|encender|prender)\b/, code: 13, name: 'Encender', ms: 0 },
    { re: /\b(apaga|apagar)\b/, code: 14, name: 'Apagar', ms: 0 },
  ];

  const match = patterns.find((p) => p.re.test(clean));
  const latency = Math.max(1, Math.round(performance.now() - started));
  if (!match) {
    return {
      valido: false,
      transcripcion: text,
      codigo: null,
      duracion_ms: 0,
      motivo_rechazo: 'Frase no reconocida en el catálogo MOD-GRUA-12F (modo DEMO local).',
      proveedor: 'demo-local',
      latencia_ms: latency,
      nombre_comando: null,
    };
  }
  return {
    valido: true,
    transcripcion: text,
    codigo: match.code,
    duracion_ms: match.ms,
    motivo_rechazo: null,
    proveedor: 'demo-local',
    latencia_ms: latency,
    nombre_comando: match.name,
  };
}

class TwinApplication {
  constructor() {
    this.$ = {};
    this._motion = createTwinMotionEngine(DEFAULT_CALIBRATION);
    this._voiceClient = new VoiceAIClient({ baseUrl: CONFIG.VOICE_BASE_URL });
    this._viewer = null;
    this._healthTimer = null;

    // Estado de modalidades
    this._cv = {
      camera: null,
      tracker: null,
      calibration: null,
      prevState: null,
      lastHands: [],
      holdKey: null,
      holdSinceMs: 0,
      lastDispatchedCode: null,
      lastDispatchMs: 0,
    };

    this._sensors = {
      manager: null,
      calibration: { alpha0: 0, beta0: 0, gamma0: 0, screenAngle: 0 },
      oriState: createInitialOrientationState(),
      shakeState: createInitialShakeState(),
      lastOrientationSample: null,
      lastDispatchedCode: 12,
    };

    this._voice = {
      audio: null,
      recording: false,
    };

    this._keyboardActiveCode = null;
    this._holdRepeatTimer = null;
    this._guestCountdownTimer = null;
    this._exited = false;
  }

  _readStoredVehicleId() {
    try {
      return parsePositiveIntId(sessionStorage.getItem(SELECTED_VEHICLE_STORAGE_KEY));
    } catch {
      return null;
    }
  }

  _saveStoredVehicleId(vehicleId) {
    const validId = parsePositiveIntId(vehicleId);
    if (!validId) return;
    try {
      sessionStorage.setItem(SELECTED_VEHICLE_STORAGE_KEY, String(validId));
    } catch {
      // sessionStorage no disponible
    }
  }

  _clearStoredVehicleId() {
    try {
      sessionStorage.removeItem(SELECTED_VEHICLE_STORAGE_KEY);
    } catch {
      // noop
    }
  }

  _replaceUrlVehicle(vehicleId) {
    try {
      window.history.replaceState(null, '', buildGemeloUrl(vehicleId));
    } catch {
      // history.replaceState no disponible
    }
  }

  init() {
    this._cacheDom();
    const initialVehicleId = resolveTargetVehicleId({
      search: window.location.search,
      storedVehicleId: this._readStoredVehicleId(),
      guestSession: auth.getGuestSession(),
      fallbackId: CONFIG.VEHICLE_ID,
    });
    api.setVehicleId(initialVehicleId);
    this._initEngines(initialVehicleId);
    this._initViewer();
    this._bindHeaderAndGlobalEvents();
    this._bindJoystickEvents();
    this._bindVisionEvents();
    this._bindSensorsEvents();
    this._bindVoiceEvents();
    this._bindSettingsAndSessionEvents();
    this._bindWsEvents();

    if (this.$.envBadge) {
      this.$.envBadge.textContent = CONFIG.ENV === 'local' ? 'LOCAL' : 'AWS';
      this.$.envBadge.className =
        CONFIG.ENV === 'local'
          ? 'badge bg-warning-subtle text-warning border border-warning-subtle d-none d-md-inline-block'
          : 'badge bg-info-subtle text-info border border-info-subtle d-none d-md-inline-block';
    }

    if (this.$.sensorSimDetails && typeof window.matchMedia === 'function') {
      this.$.sensorSimDetails.open = window.matchMedia(
        '(hover: hover) and (pointer: fine) and (min-width: 768px)',
      ).matches;
    }

    this.$.headerVehicleLabel.textContent = `Unidad #${initialVehicleId} · MOD-GRUA-12F`;
    this._syncHeaderSessionUi(null);
    this._syncNavLinks(initialVehicleId);

    this._restoreAuthSession();
    this._startHealthChecks();

    this._log('info', `Modo DEMO · Unidad #${initialVehicleId}`);
    this._renderAllUi();
  }

  _cacheDom() {
    const ids = [
      'envBadge', 'headerVehicleLabel', 'twinAppNav', 'twinNavGemelo',
      'headerUserWrap', 'headerUserRole', 'headerUserName', 'btnLogout',
      'anonHeaderWrap', 'pillSession', 'pillSessionText', 'btnGemeloHeaderLogin',
      'pillWss', 'pillWssText', 'pillApi', 'pillApiText', 'pillRds', 'pillRdsText', 'pillIa', 'pillIaText',
      'guestSessionBanner', 'guestBannerUnit', 'pillGuestTimerText', 'btnGuestFinish',
      'vehicleSelectWrap', 'vehicleSelect', 'btnReconnectWss',
      'btnModeDemo', 'btnModeReal', 'btnArmToggle', 'btnEmergencyStop',
      'anonRealPromptBanner', 'btnGemeloGoLogin', 'realSafetyNotice',
      'viewerCard', 'twinStage', 'btnResetCamera', 'btnFullscreen', 'btnOpenTwinSettings',
      'badgePoseStatus', 'badgeFps', 'badgeLatency', 'badgeMotionState', 'badgeViewerHealth',
      'stageSolicitado', 'stageAceptado', 'stageWss', 'stagePose', 'lastEventStamp', 'poseCoordsText',
      'inlineSafetyAlert', 'guestExpiredBanner', 'guestExpiredText', 'btnQuickResetPose',
      'btnCvStart', 'btnCvStop', 'btnCvCalibrate', 'cvHandMode', 'cvVideo', 'cvCanvas', 'cvStatusText', 'cvGestureText',
      'btnSensorsStart', 'btnSensorsStop', 'btnSensorsCalibrate',
      'sensorsStatusText', 'sensorsCandidateText', 'sensorsTiltText', 'sensorsYawText', 'sensorSimDetails',
      'simBeta', 'simBetaVal', 'simGamma', 'simGammaVal', 'simAlpha', 'simAlphaVal',
      'btnSimShakeUp', 'btnSimShakeDown', 'btnSimNeutral',
      'btnVoiceRecord', 'btnVoiceStopRecord', 'voiceProvider', 'voiceWaveCanvas', 'voiceStatusText',
      'voiceFallbackForm', 'voiceFallbackInput', 'btnVoiceTextSend',
      'voiceProposalCard', 'voicePropTranscript', 'voicePropCommand', 'voicePropMeta', 'btnVoiceConfirm', 'btnVoiceCancel',
      'modalTwinSettings', 'manualJointsSection', 'manualJointsBadge', 'btnResetPosePanel',
      'jointTurret', 'jointTurretVal', 'jointBoom', 'jointBoomVal', 'jointStick', 'jointStickVal',
      'jointBucket', 'jointBucketVal', 'jointTrackL', 'jointTrackLVal', 'jointTrackR', 'jointTrackRVal',
      'calLinear', 'calLinearVal', 'calTurn', 'calTurnVal', 'calArm', 'calArmVal', 'calPulse', 'calPulseVal',
    ];
    for (const id of ids) {
      this.$[id] = document.getElementById(id);
    }
  }

  _syncNavLinks(vehicleId = null) {
    document.querySelectorAll('#twinAppNav a[data-platform-view]').forEach((link) => {
      const view = link.dataset.platformView;
      const includeVehicle = view === 'control' || view === 'monitor' || view === 'user-vehicles' || view === 'admin';
      link.setAttribute(
        'href',
        buildPlatformViewUrl({ view, vehicleId: includeVehicle ? vehicleId : null }),
      );
    });
    if (this.$.twinNavGemelo) {
      this.$.twinNavGemelo.setAttribute('href', buildGemeloUrl(vehicleId));
    }
    const loginHref = buildPlatformLoginUrl({ returnTo: 'gemelo', vehicleId });
    if (this.$.btnGemeloGoLogin) {
      this.$.btnGemeloGoLogin.setAttribute('href', loginHref);
    }
    if (this.$.btnGemeloHeaderLogin) {
      this.$.btnGemeloHeaderLogin.setAttribute('href', loginHref);
    }
  }

  _syncHeaderSessionUi(user = null) {
    const rol = user?.rol ? String(user.rol).trim().toUpperCase() : null;
    const isAuth = Boolean(rol);

    if (this.$.headerUserWrap) {
      this.$.headerUserWrap.classList.toggle('d-flex', isAuth);
      this.$.headerUserWrap.classList.toggle('d-none', !isAuth);
      this.$.headerUserWrap.hidden = !isAuth;
    }
    if (this.$.anonHeaderWrap) {
      this.$.anonHeaderWrap.classList.toggle('d-flex', !isAuth);
      this.$.anonHeaderWrap.classList.toggle('d-none', isAuth);
      this.$.anonHeaderWrap.hidden = isAuth;
    }

    if (isAuth) {
      if (this.$.headerUserRole) {
        this.$.headerUserRole.textContent = ROLE_LABELS[rol] || rol;
        this.$.headerUserRole.className = `badge ${ROLE_BADGE_CLASSES[rol] || 'text-bg-secondary'}`;
      }
      if (this.$.headerUserName) {
        this.$.headerUserName.textContent = user.nombre || user.correo || '';
      }
      this.$.anonRealPromptBanner?.classList.add('d-none');
    } else {
      if (this.$.headerUserRole) this.$.headerUserRole.textContent = '';
      if (this.$.headerUserName) this.$.headerUserName.textContent = '';
      if (this.$.pillSessionText) {
        this.$.pillSessionText.textContent = formatSessionPillLabel(null);
      }
      this.$.vehicleSelectWrap?.classList.add('d-none');
      this.$.vehicleSelectWrap?.classList.remove('d-flex');
      this.$.btnReconnectWss?.classList.add('d-none');
    }

    document.querySelectorAll('#twinAppNav [data-roles]').forEach((el) => {
      const allowed = String(el.dataset.roles || '')
        .split(',')
        .map((r) => r.trim().toUpperCase())
        .filter(Boolean);
      const key = rol || 'ANON';
      el.hidden = !allowed.includes(key);
    });
  }

  _initEngines(initialVehicleId = CONFIG.VEHICLE_ID) {
    this._sync = createTwinSync({
      motionEngine: this._motion,
      vehicleId: initialVehicleId,
      sendRestMovement: ({ vehicleId, idComando, esEmergencia, keepalive }) =>
        api.enviarMovimiento(idComando, { vehicleId, esEmergencia, keepalive }),
      fetchVehicleState: (vehicleId) => api.obtenerEstado(vehicleId),
      onStateChange: () => this._renderSyncUi(),
      onLog: (level, msg) => this._log(level, msg),
    });

    this._modality = createModalityController({
      dispatchCommand: async (code, opts) => {
        const res = await this._sync.requestCommand(code, { ...opts, role: auth.getRole() });
        if (res?.ok && res.mode === TWIN_MODES.DEMO) {
          const name = MOD_GRUA_12F_CATALOG.find((c) => c.code === Number(code))?.name || `Cód. ${code}`;
          this._log('info', `DEMO · ${name} (${code})`);
        }
        return res;
      },
      initialModality: MODALITIES.JOYSTICK,
      onStateChange: () => this._renderModalityUi(),
      onLog: (level, msg) => this._log(level, msg),
    });

    this._modality.registerAdapter(MODALITIES.JOYSTICK, {
      stop: () => this._stopJoystickHold(),
    });
    this._modality.registerAdapter(MODALITIES.VISION, {
      stop: () => this._stopVision(),
    });
    this._modality.registerAdapter(MODALITIES.SENSORS, {
      stop: () => this._stopSensors(),
    });
    this._modality.registerAdapter(MODALITIES.VOICE, {
      stop: () => this._stopVoice(),
    });
  }

  _initViewer() {
    this._viewer = createTwinViewer({
      container: this.$.twinStage,
      getMotionSnapshot: () => this._motion.getSnapshot(),
      stepMotion: (dt) => this._motion.step(dt),
      onFrameRendered: ({ fps, nowMs, shouldUpdateHud, snapshot }) => {
        const measuredLatency = this._sync.markFrameRendered(nowMs);
        if (measuredLatency !== null) {
          this.$.badgeLatency.textContent = `WSS→render: ${measuredLatency} ms`;
        }
        if (shouldUpdateHud) {
          this.$.badgeFps.textContent = `FPS: ${fps}`;
          this._renderMotionHud(snapshot);
        }
      },
      onError: (err) => {
        this.$.badgeViewerHealth.textContent = `Error WebGL: ${err?.message || 'No disponible'}`;
        this._log('error', `Error visor 3D: ${err?.message || err}`);
      },
    });
    this.$.badgeViewerHealth.textContent = 'Modelo 3D activo · 1:64 (0.170 × 0.045 × 0.080 m)';
  }

  _bindHeaderAndGlobalEvents() {
    this.$.btnModeDemo.addEventListener('click', () => {
      this.$.anonRealPromptBanner?.classList.add('d-none');
      this._showInlineSafety(null);
      this._sync.setMode(TWIN_MODES.DEMO);
      this._renderAllUi();
    });

    this.$.btnModeReal.addEventListener('click', () => {
      if (!auth.isAuthenticated()) {
        this.$.anonRealPromptBanner?.classList.remove('d-none');
        this._log('warn', 'Modo REAL requiere iniciar sesión.');
        this._renderAllUi();
        return;
      }
      this.$.anonRealPromptBanner?.classList.add('d-none');
      this._sync.setMode(TWIN_MODES.REAL);
      this._renderAllUi();
    });

    this.$.btnArmToggle.addEventListener('click', () => {
      const next = !this._sync.armed;
      const res = this._sync.setArmed(next);
      if (!res.ok) {
        this._showInlineSafety(res.message);
        this._log('warn', res.message);
      } else {
        this._showInlineSafety(null);
      }
      this._renderAllUi();
    });

    // Paro de emergencia prioritario (12 · DETENER)
    this.$.btnEmergencyStop.addEventListener('click', () => {
      this._stopJoystickHold();
      this._modality.emergencyStop('HEADER_EMERGENCY_STOP');
      this._log('warn', 'DETENER (12) prioritario');
    });

    // Atajos globales: Espacio y Esc => DETENER (12); Esc permite cerrar el Modal Ajustes 3D
    window.addEventListener('keydown', (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.code === 'Escape') {
        const modalOpen = this.$.modalTwinSettings?.classList.contains('show');
        this._stopJoystickHold();
        if (this._sync.mode === TWIN_MODES.REAL && this._sync.armed) {
          this._modality.emergencyStop('SHORTCUT_Escape');
        }
        if (!modalOpen) {
          e.preventDefault();
          this._modality.emergencyStop('SHORTCUT_Escape');
        }
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        this._stopJoystickHold();
        this._modality.emergencyStop(`SHORTCUT_${e.code}`);
        return;
      }

      if (this._modality.activeModality !== MODALITIES.JOYSTICK) return;
      const keyMap = {
        KeyW: 1, ArrowUp: 1,
        KeyS: 2, ArrowDown: 2,
        KeyA: 3, ArrowLeft: 3,
        KeyD: 4, ArrowRight: 4,
        KeyQ: 5, KeyE: 6,
      };
      const code = keyMap[e.code];
      if (code && this._keyboardActiveCode !== code) {
        const perm = this._sync.isCommandAllowed(code, { role: auth.getRole() });
        if (!perm.allowed) {
          this._showInlineSafety(perm.message);
          return;
        }
        e.preventDefault();
        this._keyboardActiveCode = code;
        this._startJoystickHold(code);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (this._keyboardActiveCode === null) return;
      const keyMap = {
        KeyW: 1, ArrowUp: 1,
        KeyS: 2, ArrowDown: 2,
        KeyA: 3, ArrowLeft: 3,
        KeyD: 4, ArrowRight: 4,
        KeyQ: 5, KeyE: 6,
      };
      if (keyMap[e.code] === this._keyboardActiveCode) {
        this._keyboardActiveCode = null;
        this._stopJoystickHold();
        this._modality.dispatchFromModality(MODALITIES.JOYSTICK, 12);
      }
    });

    // Selector de 6 vistas de cámara
    document.querySelectorAll('.cam-btn[data-cam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.cam;
        document.querySelectorAll('.cam-btn[data-cam]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this._viewer?.setCameraPreset(preset);
      });
    });

    // Restablecer vista (solo cámara — nunca afecta al vehículo físico)
    this.$.btnResetCamera.addEventListener('click', () => {
      document.querySelectorAll('.cam-btn[data-cam]').forEach((b) => {
        b.classList.toggle('active', b.dataset.cam === 'iso45');
      });
      this._viewer?.resetCameraView();
      this._log('info', 'Reset visual de cámara (solo visor)');
    });

    // Pantalla completa del visor 3D
    this.$.btnFullscreen.addEventListener('click', async () => {
      try {
        if (!document.fullscreenElement) {
          await this.$.viewerCard.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch (err) {
        this._log('warn', `Pantalla completa no disponible: ${err?.message || err}`);
      }
    });

    // Selector exclusivo de las 4 modalidades
    document.querySelectorAll('.modality-tab[data-modality]').forEach((tab) => {
      tab.addEventListener('click', () => {
        this._modality.selectModality(tab.dataset.modality);
      });
    });

    // Seguridad ante cambio de pestaña / pérdida de foco
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this._stopJoystickHold();
        this._modality.stopAllModalities();
        this._sync.handleSafetyDisconnect('VISIBILITY_HIDDEN');
      }
    });

    // Salida limpia al navegar hacia ./index.html desde cualquier enlace de cabecera o aviso
    document.querySelectorAll('#twinAppNav a[data-platform-view], #btnGemeloHeaderLogin, #btnGemeloGoLogin').forEach((link) => {
      link.addEventListener('click', () => {
        this._performSafeExit('NAV_TO_PLATFORM');
      });
    });

    this.$.btnGuestFinish?.addEventListener('click', () => {
      this._stopGuestCountdown();
      this._sync.setArmed(false);
      this._sync.setMode(TWIN_MODES.DEMO);
      auth.logout();
      this._clearStoredVehicleId();
      this._performSafeExit('GUEST_FINISH');
      window.location.assign('./index.html?view=guest');
    });

    window.addEventListener('pagehide', () => {
      this._performSafeExit('PAGE_HIDE');
    });

    window.addEventListener('beforeunload', () => {
      this._performSafeExit('PAGE_UNLOAD');
    });
  }

  _performSafeExit(reason = 'PAGE_UNLOAD') {
    if (this._exited) return;
    this._exited = true;

    this._stopJoystickHold();
    this._stopGuestCountdown();
    if (this._healthTimer !== null) {
      clearInterval(this._healthTimer);
      this._healthTimer = null;
    }

    this._modality.stopAllModalities();
    if (this._sync.mode === TWIN_MODES.REAL && this._sync.armed) {
      this._sync.handleSafetyDisconnect(reason);
    } else {
      this._motion.stopAll(reason);
    }

    wsService.disconnect('Salida de Gemelo 3D');
    this._viewer?.stop();
  }

  // =========================================================================
  // Modalidad 1: Joystick / Botonera táctil (4.1)
  // =========================================================================
  _bindJoystickEvents() {
    document.querySelectorAll('#pane-joystick .ctrl-btn[data-cmd]').forEach((btn) => {
      const code = Number(btn.dataset.cmd);
      const isHold = btn.dataset.hold === 'true';

      if (isHold) {
        const onStart = (ev) => {
          if (btn.disabled) return;
          ev.preventDefault();
          btn.classList.add('pressing');
          this._startJoystickHold(code);
        };
        const onEnd = (ev) => {
          if (!btn.classList.contains('pressing')) return;
          ev.preventDefault();
          btn.classList.remove('pressing');
          this._stopJoystickHold();
          this._modality.dispatchFromModality(MODALITIES.JOYSTICK, 12);
        };
        btn.addEventListener('pointerdown', onStart);
        btn.addEventListener('pointerup', onEnd);
        btn.addEventListener('pointercancel', onEnd);
        btn.addEventListener('pointerleave', onEnd);
      } else {
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          this._modality.dispatchFromModality(MODALITIES.JOYSTICK, code, {
            esEmergencia: code === 12,
          });
        });
      }
    });

    const resetPoseAction = () => {
      this._motion.resetVisualPose();
      this._syncSlidersFromMotion();
      this._log('info', 'Pose visual reiniciada (solo simulador)');
    };
    this.$.btnQuickResetPose?.addEventListener('click', resetPoseAction);
    this.$.btnResetPosePanel?.addEventListener('click', resetPoseAction);
  }

  _startJoystickHold(code) {
    this._stopJoystickHold();
    this._modality.dispatchFromModality(MODALITIES.JOYSTICK, code);
    this._holdRepeatTimer = setInterval(() => {
      if (this._modality.activeModality !== MODALITIES.JOYSTICK) {
        this._stopJoystickHold();
        return;
      }
      this._modality.dispatchFromModality(MODALITIES.JOYSTICK, code);
    }, 550);
  }

  _stopJoystickHold() {
    if (this._holdRepeatTimer !== null) {
      clearInterval(this._holdRepeatTimer);
      this._holdRepeatTimer = null;
    }
  }

  // =========================================================================
  // Modalidad 2: Visión por Computadora (5.1)
  // =========================================================================
  _bindVisionEvents() {
    this._cv.camera = createCameraManager({
      videoEl: this.$.cvVideo,
      canvasEl: this.$.cvCanvas,
      onStatusChange: ({ detail }) => {
        this.$.cvStatusText.textContent = detail;
      },
      onLog: (lvl, msg) => this._log(lvl, `[CV] ${msg}`),
    });

    this._cv.tracker = createHandTracker({
      config: MEDIAPIPE_PINNED_CONFIG,
      videoEl: this.$.cvVideo,
      canvasEl: this.$.cvCanvas,
      onStatusChange: ({ detail }) => {
        this.$.cvStatusText.textContent = detail;
      },
      onLog: (lvl, msg) => this._log(lvl, `[CV] ${msg}`),
      onFrameResults: (hands, nowMs) => this._handleCvFrame(hands, nowMs),
    });

    this.$.btnCvStart.addEventListener('click', async () => {
      this.$.btnCvStart.disabled = true;
      try {
        await this._cv.camera.start();
        await this._cv.tracker.start();
        this.$.btnCvStop.disabled = false;
        this.$.btnCvCalibrate.disabled = false;
      } catch (err) {
        this.$.btnCvStart.disabled = false;
        this.$.cvStatusText.textContent = err?.message || 'Error al iniciar CV';
      }
    });

    this.$.btnCvStop.addEventListener('click', () => this._stopVision());

    this.$.btnCvCalibrate.addEventListener('click', () => {
      const sample = this._cv.lastHands[0];
      if (!sample) {
        this._log('warn', '[CV] Muestra una mano abierta para calibrar');
        return;
      }
      this._cv.calibration = createCvCalibration(sample.landmarks, {
        mirrorView: true,
        handedness: sample.handedness,
      });
      this._log('success', `[CV] Postura neutral calibrada (${Math.round(this._cv.calibration.rollOffsetDeg)}°)`);
    });
  }

  _handleCvFrame(hands, nowMs) {
    this._cv.lastHands = hands || [];
    const mode = this.$.cvHandMode.value || 'two_hands';
    const evalRes = evaluateGestures({
      hands: this._cv.lastHands,
      mode,
      calibration: this._cv.calibration,
      previousState: this._cv.prevState,
    });
    this._cv.prevState = evalRes.nextState;
    this.$.cvGestureText.textContent = evalRes.gestureLabel;

    if (this._modality.activeModality !== MODALITIES.VISION) {
      return evalRes;
    }

    if (evalRes.immediate && evalRes.physicalCode === 12) {
      if (this._cv.lastDispatchedCode !== 12) {
        this._cv.lastDispatchedCode = 12;
        this._cv.lastDispatchMs = nowMs;
        this._modality.dispatchFromModality(MODALITIES.VISION, 12, { esEmergencia: evalRes.isEmergency });
      }
      this._cv.holdKey = null;
      return evalRes;
    }

    if (evalRes.status === 'COMMAND' && Number.isInteger(evalRes.physicalCode)) {
      const holdRequiredMs = [11, 13, 14].includes(evalRes.physicalCode) ? 550 : 250;
      if (this._cv.holdKey !== evalRes.gestureKey) {
        this._cv.holdKey = evalRes.gestureKey;
        this._cv.holdSinceMs = nowMs;
      } else if (nowMs - this._cv.holdSinceMs >= holdRequiredMs && nowMs - this._cv.lastDispatchMs >= 450) {
        this._cv.lastDispatchedCode = evalRes.physicalCode;
        this._cv.lastDispatchMs = nowMs;
        this._modality.dispatchFromModality(MODALITIES.VISION, evalRes.physicalCode);
      }
    } else if (evalRes.status === 'NEUTRO' || evalRes.status === 'NO_HAND') {
      this._cv.holdKey = null;
      if (this._cv.lastDispatchedCode !== null && this._cv.lastDispatchedCode !== 12) {
        this._cv.lastDispatchedCode = 12;
        this._cv.lastDispatchMs = nowMs;
        this._modality.dispatchFromModality(MODALITIES.VISION, 12);
      }
    }

    return evalRes;
  }

  _stopVision() {
    this._cv.tracker?.stop();
    this._cv.camera?.stop({ silent: false });
    this._cv.holdKey = null;
    this._cv.lastDispatchedCode = null;
    this.$.btnCvStart.disabled = false;
    this.$.btnCvStop.disabled = true;
    this.$.btnCvCalibrate.disabled = true;
    this.$.cvStatusText.textContent = 'Detenido';
    this.$.cvGestureText.textContent = 'Sin mano';
  }

  // =========================================================================
  // Modalidad 3: Sensores Inerciales / Giroscopio (5.2)
  // =========================================================================
  _bindSensorsEvents() {
    this._sensors.manager = createSensorManager({
      onStatusChange: ({ detail }) => {
        this.$.sensorsStatusText.textContent = detail;
      },
      onLog: (lvl, msg) => this._log(lvl, `[Sensores] ${msg}`),
      onStale: () => {
        if (this._modality.activeModality === MODALITIES.SENSORS) {
          this._modality.dispatchFromModality(MODALITIES.SENSORS, 12);
        }
      },
      onSample: (sample) => this._handleSensorSample(sample),
    });

    this.$.btnSensorsStart.addEventListener('click', async () => {
      const res = await this._sensors.manager.activar();
      if (res.ok) {
        this.$.btnSensorsStart.disabled = true;
        this.$.btnSensorsStop.disabled = false;
      }
    });

    this.$.btnSensorsStop.addEventListener('click', () => this._stopSensors());

    this.$.btnSensorsCalibrate.addEventListener('click', () => {
      if (this._sensors.lastOrientationSample) {
        const cal = createSensorCalibration(this._sensors.lastOrientationSample);
        if (cal) {
          this._sensors.calibration = cal;
          this._log('success', '[Sensores] Postura neutral calibrada');
          return;
        }
      }
      this._sensors.calibration = { alpha0: 0, beta0: 0, gamma0: 0, screenAngle: 0 };
      this._log('info', '[Sensores] Calibración neutral restablecida');
    });

    const onSimTiltChange = () => {
      const beta = Number(this.$.simBeta.value);
      const gamma = Number(this.$.simGamma.value);
      const alpha = Number(this.$.simAlpha.value);
      this.$.simBetaVal.textContent = `${beta}°`;
      this.$.simGammaVal.textContent = `${gamma}°`;
      this.$.simAlphaVal.textContent = `${alpha}°`;

      this._handleSensorSample({
        type: 'orientation',
        timestampMs: performance.now(),
        screenAngle: 0,
        orientation: { alpha, beta, gamma, screenAngle: 0, timestampMs: performance.now() },
        stale: false,
      });
    };

    this.$.simBeta.addEventListener('input', onSimTiltChange);
    this.$.simGamma.addEventListener('input', onSimTiltChange);
    this.$.simAlpha.addEventListener('input', onSimTiltChange);

    this.$.btnSimShakeUp.addEventListener('click', () => this._simulateVerticalShake(+4.2));
    this.$.btnSimShakeDown.addEventListener('click', () => this._simulateVerticalShake(-4.2));
    this.$.btnSimNeutral.addEventListener('click', () => {
      this.$.simBeta.value = '0';
      this.$.simGamma.value = '0';
      this.$.simAlpha.value = '0';
      onSimTiltChange();
    });
  }

  _simulateVerticalShake(az) {
    this._handleSensorSample({
      type: 'motion',
      timestampMs: performance.now(),
      screenAngle: 0,
      orientation: { alpha: 0, beta: 0, gamma: 0 },
      linearAccel: { x: 0, y: 0, z: az },
      gravityReliable: true,
      stale: false,
    });
  }

  _handleSensorSample(sample) {
    if (this._modality.activeModality !== MODALITIES.SENSORS) return;

    if (sample.type === 'orientation' && sample.orientation) {
      this._sensors.lastOrientationSample = sample.orientation;
      const res = evaluateOrientation(sample.orientation, this._sensors.calibration, {}, this._sensors.oriState);
      this._sensors.oriState = res.state;
      const code = res.candidate.physicalCode;
      this.$.sensorsCandidateText.textContent = `${code} · ${res.candidate.label}`;
      this.$.sensorsTiltText.textContent = `${Math.round(res.telemetry.filtered.beta)}° / ${Math.round(res.telemetry.filtered.gamma)}°`;
      this.$.sensorsYawText.textContent = `${Math.round(res.telemetry.filtered.alpha)}° / 0.0 m/s²`;

      if (code !== this._sensors.lastDispatchedCode) {
        this._sensors.lastDispatchedCode = code;
        this._modality.dispatchFromModality(MODALITIES.SENSORS, code);
      }
      return;
    }

    if (sample.type === 'motion' && sample.linearAccel && sample.orientation) {
      const shakeRes = evaluateShake(sample, {}, this._sensors.shakeState);
      this._sensors.shakeState = shakeRes.state;
      this.$.sensorsYawText.textContent = `${Math.round(this._sensors.oriState.filtered.alpha)}° / ${shakeRes.telemetry.azWorld.toFixed(1)} m/s²`;

      if (shakeRes.detected && shakeRes.candidate) {
        const code = shakeRes.candidate.physicalCode;
        this.$.sensorsCandidateText.textContent = `${code} · ${shakeRes.candidate.label}`;
        this._modality.dispatchFromModality(MODALITIES.SENSORS, code);
      }
    }
  }

  _stopSensors() {
    this._sensors.manager?.desactivar();
    this._sensors.oriState = createInitialOrientationState();
    this._sensors.shakeState = createInitialShakeState();
    this._sensors.lastDispatchedCode = 12;
    this.$.btnSensorsStart.disabled = false;
    this.$.btnSensorsStop.disabled = true;
    this.$.sensorsStatusText.textContent = 'Inactivos';
    this.$.sensorsCandidateText.textContent = '12 · Detener';
  }

  // =========================================================================
  // Modalidad 4: Voz IA (5.3) — Confirmación explícita obligatoria
  // =========================================================================
  _bindVoiceEvents() {
    this._voice.audio = new AudioCaptureManager({
      onWaveform: (data) => this._drawVoiceWave(data),
      onProgress: (elapsed, maxSec) => {
        this.$.voiceStatusText.textContent = `Grabando audio... ${elapsed.toFixed(1)} s / ${maxSec} s`;
      },
      onAutoStop: (result) => {
        this._voice.recording = false;
        this.$.btnVoiceRecord.classList.remove('d-none');
        this.$.btnVoiceStopRecord.classList.add('d-none');
        if (result?.error) {
          this.$.voiceStatusText.textContent = result.error.message;
          return;
        }
        if (result?.blob) {
          this._submitVoiceAudio(result);
        }
      },
    });

    this.$.btnVoiceRecord.addEventListener('click', async () => {
      try {
        await this._voice.audio.start();
        this._voice.recording = true;
        this.$.btnVoiceRecord.classList.add('d-none');
        this.$.btnVoiceStopRecord.classList.remove('d-none');
      } catch (err) {
        this.$.voiceStatusText.textContent = err?.message || 'Micrófono no disponible.';
        this._log('warn', `[Voz IA] ${err?.message || err}`);
      }
    });

    this.$.btnVoiceStopRecord.addEventListener('click', async () => {
      try {
        const result = await this._voice.audio.stop();
        this._voice.recording = false;
        this.$.btnVoiceRecord.classList.remove('d-none');
        this.$.btnVoiceStopRecord.classList.add('d-none');
        if (!result.cancelled && result.blob) {
          await this._submitVoiceAudio(result);
        }
      } catch (err) {
        this._voice.recording = false;
        this.$.btnVoiceRecord.classList.remove('d-none');
        this.$.btnVoiceStopRecord.classList.add('d-none');
        this.$.voiceStatusText.textContent = err?.message || 'Error al procesar audio.';
      }
    });

    this.$.voiceFallbackForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const text = this.$.voiceFallbackInput.value.trim();
      if (!text) return;
      await this._submitVoiceFallbackText(text);
    });

    this.$.btnVoiceConfirm.addEventListener('click', async () => {
      const res = await this._modality.confirmVoiceProposal();
      if (res.ok) {
        this.$.voiceStatusText.textContent = `Confirmado y enviado: ${res.proposal.nombre_comando} (cód. ${res.proposal.codigo}).`;
      } else {
        this.$.voiceStatusText.textContent = res.dispatchResult?.message || res.message || 'No se pudo ejecutar la propuesta.';
      }
    });

    this.$.btnVoiceCancel.addEventListener('click', () => {
      this._modality.cancelVoiceProposal();
      this.$.voiceStatusText.textContent = 'Propuesta cancelada. Ningún comando fue ejecutado.';
    });
  }

  async _submitVoiceAudio(recording) {
    const jwt = auth.getAccessToken();
    const provider = this.$.voiceProvider.value || 'groq';
    this.$.voiceStatusText.textContent = `Interpretando audio con ${provider}...`;
    try {
      const { proposal, clientLatencyMs } = await this._voiceClient.interpretAudio({
        audioBlob: recording.blob,
        mimeType: recording.mimeType,
        provider,
        vehicleId: this._sync.vehicleId,
        durationSeconds: recording.durationSeconds,
        jwt,
      });
      this._presentVoiceProposal(proposal, clientLatencyMs);
    } catch (err) {
      this.$.voiceStatusText.textContent = err?.message || 'Error consultando /voice/interpret.';
      this._log('error', `[Voz IA] ${err?.message || err}`);
    }
  }

  async _submitVoiceFallbackText(text) {
    const jwt = auth.getAccessToken();
    const provider = this.$.voiceProvider.value || 'groq';

    if (jwt) {
      this.$.voiceStatusText.textContent = `Consultando /voice/interpret (${provider})...`;
      try {
        const { proposal, clientLatencyMs } = await this._voiceClient.interpretFallbackText({
          text,
          provider,
          vehicleId: this._sync.vehicleId,
          jwt,
        });
        this._presentVoiceProposal(proposal, clientLatencyMs);
        return;
      } catch (err) {
        this.$.voiceStatusText.textContent = err?.message || 'Error consultando /voice/interpret.';
        this._log('error', `[Voz IA] ${err?.message || err}`);
        return;
      }
    }

    if (this._sync.mode === TWIN_MODES.DEMO) {
      const localProp = interpretLocalDemoPhrase(text);
      this._presentVoiceProposal(localProp, localProp.latencia_ms);
      return;
    }

    this.$.voiceStatusText.textContent = 'Inicia sesión desde la cabecera para consultar /voice/interpret en modo REAL.';
  }

  _presentVoiceProposal(proposal, clientLatencyMs) {
    const staged = this._modality.stageVoiceProposal(proposal);
    if (!staged.ok) {
      this.$.voiceStatusText.textContent = `Propuesta rechazada: ${staged.reason}`;
      this._log('warn', `[Voz IA] Rechazada: ${staged.reason}`);
      return;
    }
    this.$.voiceStatusText.textContent = `Propuesta lista (${clientLatencyMs} ms). Confirma explícitamente para ejecutar.`;
    this._log('info', `[Voz IA] Propuesta ${staged.proposal.codigo} (${staged.proposal.nombre_comando})`);
  }

  _drawVoiceWave(dataArray) {
    const canvas = this.$.voiceWaveCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#020617';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = dataArray ? '#38bdf8' : '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (!dataArray) {
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
    } else {
      const step = Math.max(1, Math.floor(dataArray.length / w));
      for (let x = 0; x < w; x += 1) {
        const idx = Math.min(dataArray.length - 1, x * step);
        const v = (dataArray[idx] - 128) / 128;
        const y = h / 2 + v * (h * 0.42);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  _stopVoice() {
    this._voice.audio?.cancel();
    this._voiceClient.abort();
    this._voice.recording = false;
    this.$.btnVoiceRecord.classList.remove('d-none');
    this.$.btnVoiceStopRecord.classList.add('d-none');
    this._drawVoiceWave(null);
  }

  // =========================================================================
  // Ajustes 3D (Modal nativo), Selector de Unidad y Sesión
  // =========================================================================
  _bindSettingsAndSessionEvents() {
    this.$.btnLogout?.addEventListener('click', () => {
      this._stopGuestCountdown();
      this._sync.setArmed(false);
      this._sync.setMode(TWIN_MODES.DEMO);
      wsService.disconnect('Sesión cerrada');
      auth.logout();
      this._clearStoredVehicleId();
      this._replaceUrlVehicle(null);
      this._sync.setConnectivity({ authenticated: false, wsConnected: false });
      this._syncHeaderSessionUi(null);
      this._syncNavLinks(null);
      this.$.guestExpiredBanner?.classList.add('d-none');
      this.$.anonRealPromptBanner?.classList.add('d-none');
      this.$.realSafetyNotice?.classList.add('d-none');
      this._showInlineSafety(null);
      this._log('info', 'Sesión cerrada · Modo DEMO');
      this._renderAllUi();
    });

    this.$.vehicleSelect?.addEventListener('change', () => {
      const vid = parsePositiveIntId(this.$.vehicleSelect.value) || 1;
      api.setVehicleId(vid);
      this._sync.setVehicleId(vid);
      this._saveStoredVehicleId(vid);
      this._replaceUrlVehicle(vid);
      this._syncNavLinks(vid);
      const selectedLabel = this.$.vehicleSelect.options[this.$.vehicleSelect.selectedIndex]?.textContent || `Unidad #${vid}`;
      this.$.headerVehicleLabel.textContent = selectedLabel.replace(/^ID\s*/i, '');
      if (auth.isAuthenticated()) {
        this._loadVehicleCatalog(vid);
        wsService.connect(vid);
      }
    });

    this.$.btnReconnectWss?.addEventListener('click', () => {
      if (!auth.isAuthenticated()) {
        this._log('warn', 'Inicia sesión para conectar WSS.');
        return;
      }
      wsService.resetAndReconnect(this._sync.vehicleId);
    });

    // Sliders manuales de articulaciones (exclusivos en DEMO)
    const applyManualJoints = () => {
      const allowManual = this._sync.mode === TWIN_MODES.DEMO;
      const res = this._motion.setManualJoints(
        {
          turretDeg: Number(this.$.jointTurret.value),
          boomDeg: Number(this.$.jointBoom.value),
          stickDeg: Number(this.$.jointStick.value),
          bucketDeg: Number(this.$.jointBucket.value),
          trackLeftDeltaM: Number(this.$.jointTrackL.value),
          trackRightDeltaM: Number(this.$.jointTrackR.value),
        },
        { allowManual },
      );
      if (res.applied) {
        this._syncSlidersFromMotion();
      }
    };

    [
      this.$.jointTurret,
      this.$.jointBoom,
      this.$.jointStick,
      this.$.jointBucket,
      this.$.jointTrackL,
      this.$.jointTrackR,
    ].forEach((input) => input?.addEventListener('input', applyManualJoints));

    // Sliders de calibración del gemelo (incluyendo fix #calTurn -> turretSpeedRadPerSec)
    const applyCalibration = () => {
      const cal = this._motion.updateCalibration({
        linearSpeedMps: Number(this.$.calLinear.value),
        turretSpeedRadPerSec: Number(this.$.calTurn.value),
        armSpeedDegPerSec: Number(this.$.calArm.value),
        defaultPulseMs: Number(this.$.calPulse.value),
      });
      this.$.calLinearVal.textContent = cal.linearSpeedMps.toFixed(3);
      this.$.calTurnVal.textContent = cal.turretSpeedRadPerSec.toFixed(2);
      this.$.calArmVal.textContent = `${cal.armSpeedDegPerSec}°`;
      this.$.calPulseVal.textContent = String(cal.defaultPulseMs);
    };
    [this.$.calLinear, this.$.calTurn, this.$.calArm, this.$.calPulse].forEach((el) =>
      el?.addEventListener('input', applyCalibration),
    );
  }

  _shortWssStatus(state, detail = '') {
    if (state === 'open') return 'En línea';
    if (state === 'connecting') return 'Conectando';
    const text = String(detail || '');
    if (/soporte|vendida|4403/i.test(text)) return 'Soporte';
    if (/revocad|expirad|4401|4410/i.test(text)) return 'Cerrado';
    if (/espera|sesión/i.test(text)) return 'En espera';
    return 'Off';
  }

  _bindWsEvents() {
    wsService.on('statusChange', ({ state, detail }) => {
      const connected = state === 'open';
      this._sync.setConnectivity({ wsConnected: connected });
      const shortLabel = this._shortWssStatus(state, detail);
      const isStandby = !auth.isAuthenticated() || shortLabel === 'En espera' || shortLabel === 'Soporte';
      const pillTone = connected ? 'ok' : state === 'connecting' || isStandby ? 'warn' : 'err';
      this.$.pillWss.title = `WSS (${maskUrlToken(CONFIG.buildDisplayWssUrl(this._sync.vehicleId))}): ${detail || shortLabel}`;
      this._setPill(this.$.pillWss, this.$.pillWssText, pillTone, shortLabel);

      const showReconnect = auth.isAuthenticated() && !connected && state !== 'connecting' && shortLabel !== 'Soporte';
      this.$.btnReconnectWss?.classList.toggle('d-none', !showReconnect);

      if (state === 'closed' || state === 'error') {
        if (this._sync.mode === TWIN_MODES.REAL && this._sync.armed) {
          this._sync.handleSafetyDisconnect('WSS_DROPPED');
        }
      }
    });

    wsService.on('reconnected', () => {
      this._sync.handleWsReconnected(Date.now());
    });

    wsService.on('message', (payload) => {
      const res = this._sync.handleWsEvent(payload, Date.now());
      if (res.applied) {
        this._log('success', `WSS cód. ${res.code} (${res.evento})`);
      }
    });

    wsService.on('comandos_actualizados', (payload) => {
      if (Number(payload?.id_vehiculo) !== this._sync.vehicleId) return;
      if (Array.isArray(payload?.comandos)) {
        this._sync.setCatalog(payload.comandos);
        this._syncCommandPermissionsUi();
      } else {
        this._loadVehicleCatalog(this._sync.vehicleId);
      }
      this._log('info', 'Permisos de comandos actualizados');
    });

    wsService.on('authError', ({ code, reason }) => {
      this._log('error', `WSS (${code}): ${reason}`);
      const shortLabel = Number(code) === 4403 ? 'Soporte' : 'Cerrado';
      this.$.pillWss.title = `WSS (${code}): ${reason}`;
      this._setPill(this.$.pillWss, this.$.pillWssText, Number(code) === 4403 ? 'warn' : 'err', shortLabel);
      this.$.btnReconnectWss?.classList.add('d-none');
      if (auth.getRole() === 'INVITADO') {
        this._handleGuestSessionExpired(reason || 'Tu reserva de invitado finalizó o fue cancelada.');
        return;
      }
      this._sync.handleSafetyDisconnect('WSS_AUTH_REVOKED');
    });

    wsService.on('sesion_invitado', (payload) => {
      if (auth.getRole() !== 'INVITADO') return;
      const estado = String(payload?.estado || '').toUpperCase();
      if (estado === 'FINALIZADA' || estado === 'EXPIRADA' || estado === 'CANCELADA') {
        this._handleGuestSessionExpired(
          estado === 'CANCELADA'
            ? 'La tienda o el administrador finalizó tu prueba de exhibición.'
            : 'El tiempo de tu reserva de invitado expiró.',
        );
      }
    });
  }

  _stopGuestCountdown() {
    if (this._guestCountdownTimer !== null) {
      clearInterval(this._guestCountdownTimer);
      this._guestCountdownTimer = null;
    }
    if (this.$.guestSessionBanner) {
      this.$.guestSessionBanner.classList.add('d-none');
      this.$.guestSessionBanner.classList.remove('d-flex');
      this.$.guestSessionBanner.hidden = true;
    }
  }

  _startGuestCountdown(guestSession, unitLabel = '') {
    this._stopGuestCountdown();
    if (!guestSession) return;
    let remainingSec = computeGuestRemainingSeconds(guestSession, Date.now());
    if (remainingSec <= 0) {
      this._handleGuestSessionExpired('Tu sesión de prueba en exhibición ya expiró.');
      return;
    }

    if (this.$.guestSessionBanner) {
      this.$.guestSessionBanner.hidden = false;
      this.$.guestSessionBanner.classList.remove('d-none');
      this.$.guestSessionBanner.classList.add('d-flex');
    }
    if (this.$.guestBannerUnit && unitLabel) {
      this.$.guestBannerUnit.textContent = unitLabel;
    }
    this.$.pillGuestTimerText.textContent = formatCountdownMMSS(remainingSec);

    this._guestCountdownTimer = setInterval(() => {
      remainingSec = guestSession.fecha_expiracion
        ? computeGuestRemainingSeconds(guestSession, Date.now())
        : Math.max(0, remainingSec - 1);
      this.$.pillGuestTimerText.textContent = formatCountdownMMSS(remainingSec);
      if (remainingSec <= 0) {
        this._handleGuestSessionExpired('Tiempo de prueba de invitado agotado.');
      }
    }, 1000);
  }

  _handleGuestSessionExpired(message = 'Tu reserva de invitado concluyó.') {
    this._stopGuestCountdown();
    this._sync.setArmed(false);
    this._sync.setMode(TWIN_MODES.DEMO);
    this._motion.stopAll('GUEST_EXPIRED');
    wsService.disconnect('Sesión de invitado finalizada');
    auth.clearSession('guest_expired', { notify: false });
    this._clearStoredVehicleId();
    this._sync.setConnectivity({ authenticated: false, wsConnected: false });
    this._syncHeaderSessionUi(null);
    this._syncNavLinks(null);
    this.$.guestExpiredText.textContent = `${message} Se desarmó el modo REAL y el simulador volvió a DEMO.`;
    this.$.guestExpiredBanner.classList.remove('d-none');
    this._log('warn', `[Invitado] ${message}`);
    this._renderAllUi();
  }

  async _restoreAuthSession() {
    if (!auth.isAuthenticated()) {
      this._syncHeaderSessionUi(null);
      return;
    }
    const { valid } = await auth.verifySession();
    if (valid) {
      await this._onAuthenticated(auth.getUser());
    } else {
      this._syncHeaderSessionUi(null);
    }
  }

  async _onAuthenticated(user) {
    if (!user) return;
    const rol = String(user.rol || '').toUpperCase();
    this.$.guestExpiredBanner.classList.add('d-none');
    this._sync.setConnectivity({ authenticated: true });
    this._syncHeaderSessionUi(user);
    this._log('success', `Sesión ${rol} restaurada`);

    // Flujo dedicado para INVITADO (sessionStorage)
    if (rol === 'INVITADO') {
      let ses = auth.getGuestSession();
      if (ses?.id_sesion) {
        const sesActualRes = await api.obtenerSesionInvitadoActual();
        if (
          sesActualRes.ok &&
          sesActualRes.data?.estado === 'ACTIVA' &&
          Number(sesActualRes.data?.segundos_restantes || 0) > 0
        ) {
          ses = { ...ses, ...sesActualRes.data };
          auth.setSession({ ...auth.session, sesionInvitado: ses }, 'guest_session_sync');
        } else if (
          sesActualRes.status === 401 ||
          sesActualRes.status === 403 ||
          sesActualRes.status === 404 ||
          (sesActualRes.ok && sesActualRes.data?.estado !== 'ACTIVA')
        ) {
          this._handleGuestSessionExpired('Tu reserva anterior en exhibición expiró o fue liberada.');
          return;
        }
      }

      const targetId = resolveTargetVehicleId({
        search: window.location.search,
        storedVehicleId: this._readStoredVehicleId(),
        guestSession: ses,
        fallbackId: CONFIG.VEHICLE_ID,
      });

      const vehRes = await api.obtenerVehiculo(targetId);
      const vehName = vehRes.ok
        ? vehRes.data?.nombre || `Unidad #${targetId}`
        : ses?.vehiculo_nombre || `Exhibición #${targetId}`;

      this.$.vehicleSelect.replaceChildren();
      const opt = document.createElement('option');
      opt.value = String(targetId);
      opt.textContent = `ID #${targetId} · ${vehName} (EXHIBICIÓN)`;
      this.$.vehicleSelect.appendChild(opt);
      this.$.vehicleSelect.value = String(targetId);
      this.$.vehicleSelectWrap?.classList.add('d-none');
      this.$.vehicleSelectWrap?.classList.remove('d-flex');

      api.setVehicleId(targetId);
      this._sync.setVehicleId(targetId);
      this._saveStoredVehicleId(targetId);
      this._replaceUrlVehicle(targetId);
      this._syncNavLinks(targetId);
      this.$.headerVehicleLabel.textContent = `${vehName} (#${targetId})`;

      if (ses?.id_sesion) {
        this._startGuestCountdown(ses, `${vehName} (#${targetId})`);
      }

      await this._loadVehicleCatalog(targetId);
      wsService.connect(targetId);
      return;
    }

    // ADMIN / USUARIO (localStorage)
    this._stopGuestCountdown();
    const vRes = await api.obtenerVehiculos();
    const vehicles = vRes.ok && Array.isArray(vRes.data) ? vRes.data : [];

    if (vehicles.length > 0) {
      this.$.vehicleSelect.replaceChildren();
      for (const v of vehicles) {
        const opt = document.createElement('option');
        opt.value = String(v.id_vehiculo);
        opt.textContent = `#${v.id_vehiculo} · ${v.nombre || 'Grúa RC IoT'} (${v.codigo_modelo || 'MOD-GRUA-12F'})`;
        this.$.vehicleSelect.appendChild(opt);
      }
    }

    const showUnitSelect = rol === 'ADMIN' || vehicles.length > 1;
    this.$.vehicleSelectWrap?.classList.toggle('d-none', !showUnitSelect);
    this.$.vehicleSelectWrap?.classList.toggle('d-flex', showUnitSelect);

    const vid = resolveTargetVehicleId({
      search: window.location.search,
      storedVehicleId: this._readStoredVehicleId(),
      vehicles,
      fallbackId: CONFIG.VEHICLE_ID,
    });

    if (vehicles.some((v) => Number(v.id_vehiculo) === vid)) {
      this.$.vehicleSelect.value = String(vid);
    }
    api.setVehicleId(vid);
    this._sync.setVehicleId(vid);
    this._saveStoredVehicleId(vid);
    this._replaceUrlVehicle(vid);
    this._syncNavLinks(vid);

    const vehObj = vehicles.find((v) => Number(v.id_vehiculo) === vid);
    const vehName = vehObj?.nombre || 'MOD-GRUA-12F';
    this.$.headerVehicleLabel.textContent = `${vehName} (#${vid})`;

    await this._loadVehicleCatalog(vid);
    wsService.connect(vid);
  }

  async _loadVehicleCatalog(vid) {
    const res = await api.obtenerComandos(vid);
    if (res.ok && Array.isArray(res.data)) {
      this._sync.setCatalog(res.data);
      this._log('info', `Catálogo unidad #${vid} (${res.data.length} cmds)`);
    } else {
      this._sync.setCatalog(
        MOD_GRUA_12F_CATALOG.map((c) => ({ id_comando: c.code, codigo_fisico: c.code, nombre: c.name, activo: true })),
      );
    }
    this._syncCommandPermissionsUi();
  }

  _startHealthChecks() {
    const poll = async () => {
      const health = await api.comprobarSaludCompleta();
      this._sync.setConnectivity({ apiOnline: health.aws.ok });

      this.$.pillApi.title = health.aws.ok
        ? `API AWS En línea · ${health.aws.latencyMs} ms`
        : `API AWS sin conexión: ${health.aws.error || 'Error'}`;
      this._setPill(
        this.$.pillApi,
        this.$.pillApiText,
        health.aws.ok ? 'ok' : 'err',
        health.aws.ok ? `${health.aws.latencyMs}ms` : 'Off',
      );

      // Requisito estricto 5.4: si falta diagnóstico de RDS o falla, mostrar exactamente "Sin verificar"
      if (health.rds.ok) {
        this.$.pillRds.title = Number.isFinite(health.rds.latencyMs)
          ? `Amazon RDS En línea · ${health.rds.latencyMs} ms`
          : 'Amazon RDS En línea';
        this._setPill(
          this.$.pillRds,
          this.$.pillRdsText,
          'ok',
          Number.isFinite(health.rds.latencyMs) ? `${health.rds.latencyMs}ms` : 'OK',
        );
      } else {
        this.$.pillRds.title = 'Amazon RDS: Sin verificar';
        this._setPill(this.$.pillRds, this.$.pillRdsText, 'warn', 'Sin verificar');
      }

      const iaHealth = await this._voiceClient.checkHealth();
      this.$.pillIa.title = iaHealth.online
        ? `Servicio Voz IA En línea · ${iaHealth.latencyMs} ms`
        : 'Servicio Voz IA no disponible';
      this._setPill(
        this.$.pillIa,
        this.$.pillIaText,
        iaHealth.online ? 'ok' : 'warn',
        iaHealth.online ? `${iaHealth.latencyMs}ms` : 'No disp.',
      );
    };

    poll();
    this._healthTimer = setInterval(poll, CONFIG.TIMING.HEALTH_POLL_INTERVAL_MS);
  }

  // =========================================================================
  // Renderizado UI seguro (EXCLUSIVAMENTE textContent)
  // =========================================================================
  _setPill(pillEl, textEl, statusClass, text) {
    if (!pillEl || !textEl) return;
    pillEl.classList.remove('ok', 'warn', 'err');
    if (statusClass) pillEl.classList.add(statusClass);
    textEl.textContent = text;
  }

  _showInlineSafety(message) {
    if (!this.$.inlineSafetyAlert) return;
    if (!message) {
      this.$.inlineSafetyAlert.classList.add('d-none');
      this.$.inlineSafetyAlert.textContent = '';
      return;
    }
    this.$.inlineSafetyAlert.textContent = message;
    this.$.inlineSafetyAlert.classList.remove('d-none');
  }

  _syncCommandPermissionsUi() {
    const role = auth.getRole();
    document.querySelectorAll('#pane-joystick .ctrl-btn[data-cmd]').forEach((btn) => {
      const code = Number(btn.dataset.cmd);
      if (code === 12) {
        btn.disabled = false;
        btn.classList.remove('cmd-disabled-real');
        btn.removeAttribute('aria-disabled');
        return;
      }
      const perm = this._sync.isCommandAllowed(code, { role });
      btn.disabled = !perm.allowed;
      btn.classList.toggle('cmd-disabled-real', !perm.allowed);
      if (!perm.allowed) {
        btn.setAttribute('aria-disabled', 'true');
        btn.title = perm.message;
      } else {
        btn.removeAttribute('aria-disabled');
        if (
          btn.title === 'Movimiento deshabilitado por el administrador.' ||
          btn.title === 'Movimiento restringido en modo invitado.'
        ) {
          btn.removeAttribute('title');
        }
      }
    });
  }

  _renderAllUi() {
    this._renderSyncUi();
    this._renderModalityUi();
    this._syncSlidersFromMotion();
    this._syncCommandPermissionsUi();
  }

  _renderSyncUi() {
    const snap = this._sync.getSnapshot();
    const isDemo = snap.mode === TWIN_MODES.DEMO;

    this.$.btnModeDemo.classList.toggle('active', isDemo);
    this.$.btnModeDemo.setAttribute('aria-pressed', String(isDemo));
    this.$.btnModeReal.classList.toggle('active', !isDemo);
    this.$.btnModeReal.setAttribute('aria-pressed', String(!isDemo));

    this.$.btnArmToggle.classList.toggle('d-none', isDemo);
    this.$.btnArmToggle.classList.toggle('armed', snap.armed);
    this.$.btnArmToggle.setAttribute('aria-pressed', String(snap.armed));
    this.$.btnArmToggle.textContent = snap.armed ? 'ARMADO · Desarmar' : 'DESARMADO · Armar';

    this.$.realSafetyNotice?.classList.toggle('d-none', isDemo);

    this.$.badgePoseStatus.textContent = snap.poseStatusLabel;

    // Etapas de sincronización compactas en 1 fila
    const s = snap.syncStage;
    this.$.stageSolicitado.classList.toggle('active', s === SYNC_STAGES.SOLICITADO);
    this.$.stageAceptado.classList.toggle('active', s === SYNC_STAGES.ACEPTADO_HTTP);
    this.$.stageWss.classList.toggle('active', s === SYNC_STAGES.EVENTO_WSS_RECIBIDO);
    this.$.stagePose.classList.toggle('active', s === SYNC_STAGES.POSE_ESTIMADA || s === SYNC_STAGES.DEMO_LOCAL);
    this.$.stagePose.classList.toggle('warn', s === SYNC_STAGES.POSE_DESCONOCIDA);
    this.$.stagePose.textContent = s === SYNC_STAGES.POSE_DESCONOCIDA ? 'Desconocida' : 'Pose';

    // Probador de articulaciones habilitado SOLO en DEMO
    const jointInputs = this.$.manualJointsSection?.querySelectorAll('input[type="range"]') || [];
    jointInputs.forEach((inp) => {
      inp.disabled = !isDemo;
    });
    if (this.$.manualJointsBadge) {
      this.$.manualJointsBadge.textContent = isDemo ? 'Activo (DEMO)' : 'Bloqueado en REAL';
    }

    if (snap.lastSafetyNotice) {
      this._showInlineSafety(snap.lastSafetyNotice);
    }

    this._syncCommandPermissionsUi();
  }

  _renderModalityUi() {
    const snap = this._modality.getSnapshot();

    document.querySelectorAll('.modality-tab[data-modality]').forEach((tab) => {
      const active = tab.dataset.modality === snap.activeModality;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });

    Object.values(MODALITIES).forEach((m) => {
      const pane = document.getElementById(`pane-${m}`);
      if (pane) pane.classList.toggle('active', m === snap.activeModality);
    });

    // Tarjeta de confirmación explícita de Voz IA
    const prop = snap.pendingVoiceProposal;
    if (prop && prop.valido) {
      this.$.voiceProposalCard.classList.remove('d-none');
      this.$.voicePropTranscript.textContent = prop.transcripcion || '—';
      this.$.voicePropCommand.textContent = `${prop.nombre_comando} (código ${prop.codigo}${prop.duracion_ms ? ` · ${prop.duracion_ms} ms` : ''})`;
      this.$.voicePropMeta.textContent = `Proveedor: ${prop.proveedor} · Latencia IA: ${prop.latencia_ms} ms`;
    } else {
      this.$.voiceProposalCard.classList.add('d-none');
    }
  }

  _renderMotionHud(snapshot) {
    if (!snapshot) return;
    const { pose, tracks, activeCode, activeLabel } = snapshot;
    const headingDeg = Math.round((pose.headingRad * 180) / Math.PI);
    this.$.badgeMotionState.textContent = `Estado: ${activeLabel} (${activeCode}) · v=${tracks.v.toFixed(3)} m/s · ω=${tracks.omega.toFixed(2)} rad/s`;
    if (this.$.poseCoordsText) {
      this.$.poseCoordsText.textContent = `X: ${pose.x.toFixed(3)} m · Z: ${pose.z.toFixed(3)} m · Rumbo: ${headingDeg}°`;
    }
  }

  _syncSlidersFromMotion() {
    const snap = this._motion.getSnapshot();
    this.$.jointTurret.value = String(Math.round(snap.joints.turretDeg));
    this.$.jointTurretVal.textContent = `${Math.round(snap.joints.turretDeg)}°`;
    this.$.jointBoom.value = String(Math.round(snap.joints.boomDeg));
    this.$.jointBoomVal.textContent = `${Math.round(snap.joints.boomDeg)}°`;
    this.$.jointStick.value = String(Math.round(snap.joints.stickDeg));
    this.$.jointStickVal.textContent = `${Math.round(snap.joints.stickDeg)}°`;
    this.$.jointBucket.value = String(Math.round(snap.joints.bucketDeg));
    this.$.jointBucketVal.textContent = `${Math.round(snap.joints.bucketDeg)}°`;
    this.$.jointTrackL.value = snap.tracks.leftOffsetM.toFixed(3);
    this.$.jointTrackLVal.textContent = snap.tracks.leftOffsetM.toFixed(2);
    this.$.jointTrackR.value = snap.tracks.rightOffsetM.toFixed(3);
    this.$.jointTrackRVal.textContent = snap.tracks.rightOffsetM.toFixed(2);
  }

  _log(_level, message) {
    if (!this.$.lastEventStamp) return;
    const safeMsg = maskUrlToken(String(message || '')).trim();
    if (!safeMsg) return;
    const stamped = `[${formatShortTime()}] ${safeMsg}`;
    this.$.lastEventStamp.textContent = stamped;
    this.$.lastEventStamp.title = stamped;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new TwinApplication();
  app.init();
});
