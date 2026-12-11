/**
 * twin-sync.js
 * Máquina de estados de sincronización y seguridad del Gemelo Digital 3D (SIN dependencias DOM directas).
 *
 * Principios clave:
 * - Modo DEMO (predeterminado): 100 % local al simulador, CERO peticiones REST de movimiento.
 * - Modo REAL (desarmado por defecto): requiere habilitación explícita, sesión JWT válida, API y WSS en línea.
 *   Al enviar un comando REST, NO anima el gemelo 3D al hacer clic ni al recibir HTTP 200;
 *   el gemelo se mueve únicamente al recibir un evento WSS válido del vehículo seleccionado.
 * - Filtra estrictamente por vehicle_id y tipo de evento; deduplica; descarta eventos obsoletos;
 *   mide latencia WSS -> render (ms).
 * - Al reconectar WSS: consulta estado disponible, marca "Pose estimada / Desconocida" y nunca reproduce órdenes antiguas.
 * - Ante caída de WSS o cambio de pestaña (visibilitychange): desarma, detiene animaciones locales,
 *   solicita 12 · DETENER por REST solo si hay conectividad y exige rearme manual.
 */

export const TWIN_MODES = Object.freeze({
  DEMO: 'DEMO',
  REAL: 'REAL',
});

export const SYNC_STAGES = Object.freeze({
  IDLE: 'INACTIVO',
  DEMO_LOCAL: 'DEMO_LOCAL',
  SOLICITADO: 'SOLICITADO',
  ACEPTADO_HTTP: 'ACEPTADO_HTTP',
  EVENTO_WSS_RECIBIDO: 'EVENTO_WSS_RECIBIDO',
  POSE_ESTIMADA: 'POSE_ESTIMADA',
  POSE_DESCONOCIDA: 'POSE_DESCONOCIDA',
  RECHAZADO: 'RECHAZADO',
});

const ALLOWED_MOTION_EVENTS = new Set([
  'MOVIMIENTO_INDIVIDUAL',
  'MOVIMIENTO_DEMO',
  'DEMO_MOVIMIENTO',
  'FIN_DEMO',
  'DEMO_FIN',
  'DEMO_CANCELADA',
  'DEMO_INTERRUMPIDA',
  'INICIO_DEMO',
]);

const STOP_CODE = 12;

export function maskUrlToken(url) {
  return String(url || '').replace(/([?&]token=)[^&\s]+/gi, '$1***');
}

function parseTimestampMs(rawTs, fallbackMs) {
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    // Segundos Unix (~1.7e9) -> convertir a milisegundos; conservar epoch ms (>= 1e12) y relojes relativos (< 1e9)
    return rawTs >= 1e9 && rawTs < 1e12 ? rawTs * 1000 : rawTs;
  }
  if (typeof rawTs === 'string' && rawTs.trim()) {
    const num = Number(rawTs);
    if (Number.isFinite(num)) {
      return num >= 1e9 && num < 1e12 ? num * 1000 : num;
    }
    const parsed = Date.parse(rawTs);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallbackMs;
}

export class TwinSyncController {
  /**
   * @param {object} deps
   * @param {import('./twin-motion.js').TwinMotionEngine} deps.motionEngine
   * @param {function} [deps.sendRestMovement] async ({ vehicleId, idComando, codigoFisico, esEmergencia, keepalive }) => { ok, status, data, error }
   * @param {function} [deps.fetchVehicleState] async (vehicleId) => { ok, data }
   * @param {function} [deps.isOnline] () => boolean
   * @param {function} [deps.now] () => number
   * @param {function} [deps.onStateChange] (snapshot) => void
   * @param {function} [deps.onLog] (level, message) => void
   */
  constructor({
    motionEngine,
    sendRestMovement = null,
    fetchVehicleState = null,
    isOnline = () => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true),
    now = () => Date.now(),
    onStateChange = () => {},
    onLog = () => {},
    vehicleId = 1,
    maxSeenCache = 256,
  } = {}) {
    if (!motionEngine) {
      throw new Error('TwinSyncController requiere una instancia de TwinMotionEngine.');
    }

    this._motion = motionEngine;
    this._sendRestMovement = sendRestMovement;
    this._fetchVehicleState = fetchVehicleState;
    this._isOnline = isOnline;
    this._now = now;
    this._onStateChange = onStateChange;
    this._onLog = onLog;
    this._maxSeenCache = maxSeenCache;

    this._mode = TWIN_MODES.DEMO;
    this._armed = false;
    this._vehicleId = Number(vehicleId) || 1;
    this._authenticated = false;
    this._apiOnline = false;
    this._wsConnected = false;

    this._syncStage = SYNC_STAGES.DEMO_LOCAL;
    this._poseStatusLabel = 'Pose estimada (sin sensores físicos)';
    this._lastCommandCorrelation = null;
    this._lastWsLatencyMs = null;
    this._lastWsEventReceivedMs = null;
    this._pendingRenderTimestampMs = null;
    this._lastSafetyNotice = null;

    this._seenEventKeys = new Set();
    this._seenOrder = [];
    this._lastAcceptedEventTsMs = 0;
    this._reconnectBarrierTsMs = 0;
    this._lastAcceptedHistoryId = 0;

    this._catalogMap = new Map();
    this._stats = {
      restSent: 0,
      wsAccepted: 0,
      wsDuplicateIgnored: 0,
      wsStaleIgnored: 0,
      wsVehicleMismatchIgnored: 0,
      wsTypeIgnored: 0,
    };
  }

  get mode() { return this._mode; }
  get armed() { return this._armed; }
  get vehicleId() { return this._vehicleId; }

  setCatalog(items = []) {
    this._catalogMap.clear();
    for (const item of items || []) {
      const code = Number(item.codigo_fisico ?? item.codigo ?? item.id_comando);
      if (!Number.isInteger(code) || code < 1) continue;
      const dur = item.duracion_ms ? Number(item.duracion_ms) : null;
      const esBase = dur === null || dur === 0;
      const existing = this._catalogMap.get(code);
      if (existing && existing.esBase && !esBase) {
        continue;
      }
      const activo =
        code === STOP_CODE
          ? true
          : item.activo !== false &&
            item.activo !== 0 &&
            item.activo !== '0' &&
            item.capacidad_activa !== false &&
            item.capacidad_activa !== 0 &&
            item.base_activa !== false &&
            item.base_activa !== 0;
      const permitidoInvitado =
        code === STOP_CODE
          ? true
          : item.permitido_invitado === undefined
            ? true
            : item.permitido_invitado === 1 ||
              item.permitido_invitado === true ||
              item.permitido_invitado === '1';

      this._catalogMap.set(code, {
        id_comando: Number(item.id_comando ?? code),
        codigo_fisico: code,
        nombre: String(item.nombre || `Comando ${code}`),
        activo,
        permitido_invitado: permitidoInvitado,
        duracion_ms: dur,
        esBase,
      });
    }
  }

  isCommandAllowed(codigoFisico, { role = null } = {}) {
    const code = Number(codigoFisico);
    if (code === STOP_CODE || this._mode === TWIN_MODES.DEMO) {
      return { allowed: true, reason: null, message: null };
    }
    const entry = this._catalogMap.get(code);
    if (entry && !entry.activo) {
      return {
        allowed: false,
        reason: 'COMANDO_INACTIVO',
        message: 'Movimiento deshabilitado por el administrador.',
      };
    }
    if (String(role || '').trim().toUpperCase() === 'INVITADO' && entry && !entry.permitido_invitado) {
      return {
        allowed: false,
        reason: 'GUEST_RESTRICTED',
        message: 'Movimiento restringido en modo invitado.',
      };
    }
    return { allowed: true, reason: null, message: null };
  }

  resolveCommandId(codigoFisico, explicitIdComando = null) {
    if (Number.isInteger(Number(explicitIdComando)) && Number(explicitIdComando) > 0) {
      return Number(explicitIdComando);
    }
    const entry = this._catalogMap.get(Number(codigoFisico));
    return entry ? entry.id_comando : Number(codigoFisico);
  }

  setVehicleId(vehicleId) {
    const next = Number(vehicleId);
    if (!Number.isInteger(next) || next <= 0 || next === this._vehicleId) return this.getSnapshot();
    this._vehicleId = next;
    this._armed = false;
    this._motion.stopAll('VEHICLE_CHANGED');
    this._seenEventKeys.clear();
    this._seenOrder = [];
    this._lastAcceptedEventTsMs = 0;
    this._lastAcceptedHistoryId = 0;
    this._reconnectBarrierTsMs = this._now();
    this._poseStatusLabel = 'Pose estimada / Desconocida (cambio de unidad)';
    this._syncStage = this._mode === TWIN_MODES.REAL ? SYNC_STAGES.POSE_DESCONOCIDA : SYNC_STAGES.DEMO_LOCAL;
    this._emit();
    return this.getSnapshot();
  }

  setConnectivity({ authenticated, apiOnline, wsConnected } = {}) {
    if (typeof authenticated === 'boolean') this._authenticated = authenticated;
    if (typeof apiOnline === 'boolean') this._apiOnline = apiOnline;
    if (typeof wsConnected === 'boolean') this._wsConnected = wsConnected;

    if (this._mode === TWIN_MODES.REAL && (!this._authenticated || !this._apiOnline || !this._wsConnected)) {
      if (this._armed) {
        this._armed = false;
        this._motion.stopAll('CONNECTIVITY_PRECONDITION_LOST');
      }
    }
    this._emit();
  }

  canArmReal() {
    return Boolean(this._authenticated && this._apiOnline && this._wsConnected);
  }

  setMode(nextMode) {
    const normalized = nextMode === TWIN_MODES.REAL ? TWIN_MODES.REAL : TWIN_MODES.DEMO;
    if (normalized === this._mode) return { ok: true, snapshot: this.getSnapshot() };

    this._motion.stopAll('MODE_SWITCH');
    this._armed = false; // Siempre inicia DESARMADO al cambiar a REAL
    this._mode = normalized;
    this._lastSafetyNotice = null;

    if (normalized === TWIN_MODES.DEMO) {
      this._syncStage = SYNC_STAGES.DEMO_LOCAL;
      this._poseStatusLabel = 'Pose estimada (sin sensores físicos)';
      this._onLog('info', 'Modo DEMO activado: simulación 100 % local (0 peticiones REST de movimiento).');
    } else {
      this._syncStage = SYNC_STAGES.IDLE;
      this._poseStatusLabel = 'Pose estimada (sin sensores físicos) · DESARMADO';
      this._onLog('warn', 'Modo REAL seleccionado en estado DESARMADO. Arma manualmente tras verificar API, WSS y seguridad física.');
    }

    this._emit();
    return { ok: true, snapshot: this.getSnapshot() };
  }

  setArmed(wantArmed) {
    const target = Boolean(wantArmed);
    if (!target) {
      this._armed = false;
      this._motion.stopAll('MANUAL_DISARM');
      this._onLog('info', 'Modo REAL desarmado manualmente.');
      this._emit();
      return { ok: true, armed: false, snapshot: this.getSnapshot() };
    }

    if (this._mode !== TWIN_MODES.REAL) {
      return { ok: false, reason: 'NOT_IN_REAL_MODE', message: 'Cambia primero a modo REAL para armar.', snapshot: this.getSnapshot() };
    }

    if (!this._authenticated) {
      return { ok: false, reason: 'AUTH_REQUIRED', message: 'Inicia sesión JWT antes de armar el modo REAL.', snapshot: this.getSnapshot() };
    }

    if (!this._apiOnline) {
      return { ok: false, reason: 'API_OFFLINE', message: 'API AWS fuera de línea; no se puede armar.', snapshot: this.getSnapshot() };
    }

    if (!this._wsConnected) {
      return { ok: false, reason: 'WSS_OFFLINE', message: 'Canal WSS desconectado; conecta el WebSocket antes de armar.', snapshot: this.getSnapshot() };
    }

    this._armed = true;
    this._lastSafetyNotice = null;
    this._poseStatusLabel = 'Pose estimada (sin sensores físicos)';
    this._onLog('warn', `Modo REAL ARMADO sobre unidad #${this._vehicleId}. El gemelo 3D se moverá únicamente con confirmación WSS.`);
    this._emit();
    return { ok: true, armed: true, snapshot: this.getSnapshot() };
  }

  /**
   * Punto único de solicitud de comandos para las 4 modalidades.
   * - En DEMO: aplica localmente al TwinMotionEngine con 0 llamadas REST.
   * - En REAL: envía POST REST; NO mueve el gemelo 3D hasta recibir el evento WSS correspondiente.
   */
  async requestCommand(codigoFisico, opts = {}) {
    const code = Number(codigoFisico);
    const source = String(opts.source || 'manual');
    const esEmergencia = Boolean(opts.esEmergencia ?? (code === STOP_CODE));

    if (!Number.isInteger(code) || code < 1 || code > 14) {
      return { ok: false, reason: 'INVALID_CODE', message: 'Código de comando fuera del catálogo 1–14.' };
    }

    // --- MODO DEMO: aislamiento estricto (0 peticiones REST) ---
    if (this._mode === TWIN_MODES.DEMO) {
      const res = this._motion.applyCommand(code, {
        durationMs: opts.durationMs,
        isTimedCommand: Boolean(opts.isTimedCommand),
      });
      this._syncStage = SYNC_STAGES.DEMO_LOCAL;
      this._poseStatusLabel = 'Pose estimada (sin sensores físicos)';
      this._lastCommandCorrelation = {
        codigoFisico: code,
        source,
        requestedAtMs: this._now(),
        mode: TWIN_MODES.DEMO,
      };
      this._emit();
      return { ok: res.accepted, mode: TWIN_MODES.DEMO, restCalled: false, snapshot: this.getSnapshot() };
    }

    // --- MODO REAL ---
    const isEmergencyStop = code === STOP_CODE;
    if (!isEmergencyStop && !this._armed) {
      this._syncStage = SYNC_STAGES.RECHAZADO;
      this._emit();
      return {
        ok: false,
        reason: 'DISARMED',
        message: 'Modo REAL está DESARMADO. Activa el armado manual para enviar comandos.',
        restCalled: false,
      };
    }

    if (!this._authenticated) {
      this._syncStage = SYNC_STAGES.RECHAZADO;
      this._emit();
      return { ok: false, reason: 'AUTH_REQUIRED', message: 'Sesión JWT requerida en modo REAL.', restCalled: false };
    }

    if (!isEmergencyStop && (!this._apiOnline || !this._wsConnected)) {
      this._syncStage = SYNC_STAGES.RECHAZADO;
      this._emit();
      return {
        ok: false,
        reason: 'CHANNEL_OFFLINE',
        message: 'Requiere API AWS y WSS en línea para despachar comandos en modo REAL.',
        restCalled: false,
      };
    }

    if (!isEmergencyStop) {
      const perm = this.isCommandAllowed(code, { role: opts.role });
      if (!perm.allowed) {
        this._syncStage = SYNC_STAGES.RECHAZADO;
        this._emit();
        return {
          ok: false,
          reason: perm.reason,
          message: perm.message,
          restCalled: false,
        };
      }
    }

    if (typeof this._sendRestMovement !== 'function') {
      return { ok: false, reason: 'NO_REST_ADAPTER', message: 'Adaptador REST no configurado.', restCalled: false };
    }

    if (!this._isOnline()) {
      const msg = isEmergencyStop
        ? 'Sin conectividad: no se pudo solicitar DETENER (12) al servidor ni confirmar paro físico.'
        : 'Sin conectividad de red.';
      this._lastSafetyNotice = msg;
      this._syncStage = SYNC_STAGES.RECHAZADO;
      this._emit();
      return { ok: false, reason: 'OFFLINE', message: msg, restCalled: false };
    }

    const idComando = this.resolveCommandId(code, opts.idComando);
    const requestedAtMs = this._now();
    this._syncStage = SYNC_STAGES.SOLICITADO;
    this._lastCommandCorrelation = {
      vehicleId: this._vehicleId,
      idComando,
      codigoFisico: code,
      source,
      requestedAtMs,
      idHistorial: null,
      mode: TWIN_MODES.REAL,
    };
    this._emit();

    // IMPORTANTE: En modo REAL NO se llama a this._motion.applyCommand() aquí ni en HTTP 200.
    // Excepción de seguridad local: si el usuario pulsa DETENER (12), frena la animación visual inmediatamente
    // además de enviar el POST 12 al backend.
    if (isEmergencyStop) {
      this._motion.stopAll('REAL_EMERGENCY_STOP_REQUESTED');
    }

    this._stats.restSent += 1;
    let res;
    try {
      res = await this._sendRestMovement({
        vehicleId: this._vehicleId,
        idComando,
        codigoFisico: code,
        esEmergencia,
        keepalive: Boolean(opts.keepalive),
      });
    } catch (err) {
      res = { ok: false, status: 0, error: err?.message || 'Error de red' };
    }

    if (!res?.ok) {
      this._syncStage = SYNC_STAGES.RECHAZADO;
      this._onLog('error', `REST rechazó comando ${code}: ${res?.error || `HTTP ${res?.status ?? 0}`}`);
      this._emit();
      return {
        ok: false,
        reason: res?.code || 'REST_ERROR',
        status: res?.status ?? 0,
        message: res?.error || 'Error HTTP al enviar movimiento.',
        restCalled: true,
      };
    }

    this._syncStage = SYNC_STAGES.ACEPTADO_HTTP;
    if (this._lastCommandCorrelation) {
      this._lastCommandCorrelation.idHistorial = res.data?.id_historial ?? null;
      this._lastCommandCorrelation.acceptedHttpAtMs = this._now();
    }
    this._onLog(
      'info',
      `HTTP ${res.status ?? 201} aceptado (cmd ${code}, hist #${res.data?.id_historial ?? '—'}). Esperando evento WSS...`,
    );
    this._emit();

    return {
      ok: true,
      mode: TWIN_MODES.REAL,
      restCalled: true,
      stage: SYNC_STAGES.ACEPTADO_HTTP,
      data: res.data,
      snapshot: this.getSnapshot(),
    };
  }

  /**
   * Procesa un evento entrante del canal WSS del vehículo.
   * ÚNICA fuente autorizada para animar el gemelo 3D en modo REAL.
   */
  handleWsEvent(payload, receivedAtMs = this._now()) {
    if (!payload || typeof payload !== 'object') {
      return { applied: false, reason: 'INVALID_PAYLOAD' };
    }

    const evento = String(
      payload.evento || payload.tipo || payload.event || payload.type || '',
    ).toUpperCase();

    if (!ALLOWED_MOTION_EVENTS.has(evento)) {
      this._stats.wsTypeIgnored += 1;
      return { applied: false, reason: 'IGNORED_EVENT_TYPE', evento };
    }

    // 1. Filtrado estricto por vehicle_id
    const payloadVehicleId = Number(payload.id_vehiculo ?? payload.vehicle_id ?? payload.vehiculo_id);
    if (!Number.isInteger(payloadVehicleId) || payloadVehicleId !== this._vehicleId) {
      this._stats.wsVehicleMismatchIgnored += 1;
      return {
        applied: false,
        reason: 'VEHICLE_ID_MISMATCH',
        expectedVehicleId: this._vehicleId,
        receivedVehicleId: payloadVehicleId,
      };
    }

    // 2. Deduplicación por id_historial / evento_id / firma temporal
    const historyId = payload.id_historial ?? payload.evento_id ?? payload.event_id ?? null;
    const rawCode = payload.codigo_fisico ?? payload.codigo ?? payload.id_comando;
    const code = evento === 'FIN_DEMO' || evento === 'DEMO_FIN' || evento === 'DEMO_CANCELADA' || evento === 'DEMO_INTERRUMPIDA'
      ? STOP_CODE
      : Number(rawCode);

    const eventTsMs = parseTimestampMs(payload.timestamp ?? payload.ts ?? payload.fecha, receivedAtMs);
    const dedupKey = historyId !== null && historyId !== undefined
      ? `${this._vehicleId}:${evento}:id:${historyId}`
      : `${this._vehicleId}:${evento}:code:${code}:ts:${eventTsMs}`;

    if (this._seenEventKeys.has(dedupKey)) {
      this._stats.wsDuplicateIgnored += 1;
      return { applied: false, reason: 'DUPLICATE_EVENT', dedupKey };
    }

    // 3. Rechazo de eventos obsoletos (anteriores a reconexión o más antiguos que el último aceptado)
    if (this._reconnectBarrierTsMs > 0 && eventTsMs < this._reconnectBarrierTsMs) {
      this._stats.wsStaleIgnored += 1;
      return { applied: false, reason: 'STALE_BEFORE_RECONNECT', eventTsMs, barrierMs: this._reconnectBarrierTsMs };
    }

    if (eventTsMs < this._lastAcceptedEventTsMs) {
      this._stats.wsStaleIgnored += 1;
      return { applied: false, reason: 'STALE_OUT_OF_ORDER', eventTsMs, lastAcceptedTsMs: this._lastAcceptedEventTsMs };
    }

    const numericHistoryId = Number(historyId);
    if (
      Number.isInteger(numericHistoryId) &&
      numericHistoryId > 0 &&
      this._lastAcceptedHistoryId > 0 &&
      numericHistoryId < this._lastAcceptedHistoryId
    ) {
      this._stats.wsStaleIgnored += 1;
      return { applied: false, reason: 'STALE_HISTORY_ID', historyId: numericHistoryId };
    }

    // Registrar clave vista en caché acotada
    this._recordSeenKey(dedupKey);
    this._lastAcceptedEventTsMs = eventTsMs;
    if (Number.isInteger(numericHistoryId) && numericHistoryId > 0) {
      this._lastAcceptedHistoryId = numericHistoryId;
    }

    // En modo DEMO, no mezclar eventos remotos WSS sobre la simulación local
    if (this._mode !== TWIN_MODES.REAL) {
      return { applied: false, reason: 'IGNORED_IN_DEMO_MODE' };
    }

    if (evento === 'INICIO_DEMO') {
      this._syncStage = SYNC_STAGES.EVENTO_WSS_RECIBIDO;
      this._emit();
      return { applied: false, reason: 'DEMO_START_ACK' };
    }

    if (!Number.isInteger(code) || code < 1 || code > 14) {
      return { applied: false, reason: 'INVALID_EVENT_CODE', code };
    }

    const durationMs = Number(payload.duracion_ms);
    const isTimed = Number.isFinite(durationMs) && durationMs > 0;

    this._syncStage = SYNC_STAGES.EVENTO_WSS_RECIBIDO;
    this._lastWsEventReceivedMs = receivedAtMs;
    this._pendingRenderTimestampMs = receivedAtMs;
    this._stats.wsAccepted += 1;

    this._motion.applyCommand(code, {
      durationMs: isTimed ? durationMs : undefined,
      isTimedCommand: isTimed,
    });

    this._syncStage = SYNC_STAGES.POSE_ESTIMADA;
    this._poseStatusLabel = 'Pose estimada (sin sensores físicos)';
    this._emit();

    return {
      applied: true,
      code,
      evento,
      historyId: historyId ?? null,
      receivedAtMs,
      snapshot: this.getSnapshot(),
    };
  }

  /**
   * Notifica que el frame Three.js renderizó el último evento WSS recibido, midiendo latencia WSS -> render (ms).
   */
  markFrameRendered(renderNowMs = this._now()) {
    if (this._pendingRenderTimestampMs === null) return null;
    const latency = Math.max(0, Math.round(renderNowMs - this._pendingRenderTimestampMs));
    this._lastWsLatencyMs = latency;
    this._pendingRenderTimestampMs = null;
    return latency;
  }

  /**
   * Al reconectar WSS: consulta estado disponible, marca pose como "Pose estimada / Desconocida"
   * y fija barrera temporal para NO reproducir órdenes antiguas.
   */
  async handleWsReconnected(nowMs = this._now()) {
    this._wsConnected = true;
    this._reconnectBarrierTsMs = nowMs;
    this._motion.stopAll('WSS_RECONNECTED');
    this._poseStatusLabel = 'Pose estimada / Desconocida (reconectado)';
    if (this._mode === TWIN_MODES.REAL) {
      this._syncStage = SYNC_STAGES.POSE_DESCONOCIDA;
    }

    this._onLog('warn', 'WSS reconectado: pose marcada como «Pose estimada / Desconocida». No se reproducen órdenes antiguas.');

    let remoteState = null;
    if (typeof this._fetchVehicleState === 'function' && this._authenticated) {
      try {
        const res = await this._fetchVehicleState(this._vehicleId);
        if (res?.ok) {
          remoteState = res.data;
        }
      } catch {
        // Sin estado remoto disponible; mantener pose desconocida
      }
    }

    this._emit();
    return { remoteState, barrierMs: this._reconnectBarrierTsMs, snapshot: this.getSnapshot() };
  }

  /**
   * Ante caída de WSS o pérdida de visibilidad (visibilitychange):
   * - Desarma modo REAL.
   * - Detiene animaciones locales.
   * - Solicita 12 · DETENER por REST SOLO si hay conectividad (sin afirmar paro físico si no hay red).
   * - Exige rearme manual.
   */
  async handleSafetyDisconnect(reason = 'WSS_DROPPED') {
    const wasReal = this._mode === TWIN_MODES.REAL;
    const wasArmed = this._armed;

    if (reason === 'WSS_DROPPED') {
      this._wsConnected = false;
    }

    this._armed = false;
    this._motion.stopAll(reason);
    this._poseStatusLabel = 'Pose estimada / Desconocida (desarmado por seguridad)';
    if (wasReal) {
      this._syncStage = SYNC_STAGES.POSE_DESCONOCIDA;
    }

    let stopRequested = false;
    let stopConfirmedHttp = false;

    if (wasReal && (wasArmed || reason === 'VISIBILITY_HIDDEN')) {
      if (this._isOnline() && this._authenticated && typeof this._sendRestMovement === 'function') {
        stopRequested = true;
        try {
          this._stats.restSent += 1;
          const res = await this._sendRestMovement({
            vehicleId: this._vehicleId,
            idComando: this.resolveCommandId(STOP_CODE),
            codigoFisico: STOP_CODE,
            esEmergencia: true,
            keepalive: true,
          });
          stopConfirmedHttp = Boolean(res?.ok);
        } catch {
          stopConfirmedHttp = false;
        }
        this._lastSafetyNotice = stopConfirmedHttp
          ? `Desarmado (${reason}): se solicitó DETENER (12) por REST. Requiere rearme manual.`
          : `Desarmado (${reason}): falló la solicitud HTTP de DETENER (12); no se afirma paro físico. Verifica el vehículo.`;
      } else {
        this._lastSafetyNotice = `Desarmado (${reason}): sin conectividad para solicitar DETENER (12); NO se afirma paro físico remoto. Requiere rearme manual.`;
      }
      this._onLog('warn', this._lastSafetyNotice);
    }

    this._emit();
    return {
      disarmed: true,
      stopRequested,
      stopConfirmedHttp,
      notice: this._lastSafetyNotice,
      snapshot: this.getSnapshot(),
    };
  }

  _recordSeenKey(key) {
    this._seenEventKeys.add(key);
    this._seenOrder.push(key);
    while (this._seenOrder.length > this._maxSeenCache) {
      const oldest = this._seenOrder.shift();
      this._seenEventKeys.delete(oldest);
    }
  }

  _emit() {
    this._onStateChange(this.getSnapshot());
  }

  getSnapshot() {
    return {
      mode: this._mode,
      armed: this._armed,
      canArmReal: this.canArmReal(),
      vehicleId: this._vehicleId,
      authenticated: this._authenticated,
      apiOnline: this._apiOnline,
      wsConnected: this._wsConnected,
      syncStage: this._syncStage,
      poseStatusLabel: this._poseStatusLabel,
      lastWsLatencyMs: this._lastWsLatencyMs,
      lastCommandCorrelation: this._lastCommandCorrelation ? { ...this._lastCommandCorrelation } : null,
      lastSafetyNotice: this._lastSafetyNotice,
      stats: { ...this._stats },
      motion: this._motion.getSnapshot(),
    };
  }
}

export function createTwinSync(deps) {
  return new TwinSyncController(deps);
}
