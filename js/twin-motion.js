/**
 * twin-motion.js
 * Motor cinemático puro (SIN DOM ni red) del Gemelo Digital 3D para la Grúa RC IoT (MOD-GRUA-12F).
 *
 * Convenciones geométricas (metros, sistema derecho Three.js: +Y arriba, +Z frente, +X izquierda):
 * - Pose base sobre plano y = 0.
 * - Orugas izquierda/derecha separadas L = 0.034 m (entre centros):
 *     v = (vR + vL) / 2
 *     omega = (vR - vL) / L
 *   vR > vL => omega > 0 => giro antihorario visto desde +Y (izquierda, +heading).
 *   vL > vR => omega < 0 => giro horario visto desde +Y (derecha, -heading).
 * - Todo movimiento activo corre con duración autorizada acotada; si vence el plazo
 *   o se alcanza un límite mecánico, se detiene automáticamente sin depender de STOP.
 */

export const ENVELOPE_REF_M = Object.freeze({
  length: 0.170,
  width: 0.045,
  height: 0.080,
});

export const GEOMETRY_M = Object.freeze({
  trackLength: 0.068,
  trackWidth: 0.011,
  trackHeight: 0.018,
  trackSeparationL: 0.034,
  turretLength: 0.072,
  turretWidth: 0.042,
  turretHeight: 0.028,
  cabLength: 0.032,
  cabWidth: 0.020,
  cabHeight: 0.028,
  boomLength: 0.074,
  stickLength: 0.044,
  bucketLength: 0.026,
  bucketWidth: 0.022,
  bucketHeight: 0.020,
  boomPivotLocalY: 0.032,
  boomPivotLocalZ: 0.020,
  minGroundClearanceM: 0.002,
});

export const JOINT_LIMITS_DEG = Object.freeze({
  turret: Object.freeze({ min: -150, max: 150, neutral: 0 }),
  boom: Object.freeze({ min: 18, max: 68, neutral: 42 }),
  stick: Object.freeze({ min: -118, max: -52, neutral: -86 }),
  bucket: Object.freeze({ min: -75, max: 15, neutral: -32 }),
});

export const DEFAULT_CALIBRATION = Object.freeze({
  linearSpeedMps: 0.065,        // Velocidad lineal nominal en avance/retroceso (m/s)
  turnTrackSpeedMps: 0.024,     // Velocidad diferencial heredada para referencia
  turretSpeedRadPerSec: 1.35,   // Velocidad angular continua de torreta turret_pivot (3/4, rad/s)
  armCycleSpeedRadPerSec: 2.4,  // Velocidad angular de fase para ciclo continuo de brazo/pala (5/6, rad/s)
  diagonalRatio: 0.42,          // Relación de velocidad de la oruga interna en diagonal (7/8)
  armSpeedDegPerSec: 38,        // Velocidad base equivalente (°/s) para escalar el ciclo si se ajusta desde UI
  turretDemoSpeedDegPerSec: 55, // Velocidad de giro de torreta durante Demo / pruebas
  defaultPulseMs: 850,          // Duración autorizada por pulso continuo sin STOP (ms)
  maxPulseMs: 1200,             // Tope por pulso estándar en modo interactivo (ms)
  maxTimedCommandMs: 10000,     // Tope absoluto alineado con MAX_DURACION_SEGURA_MS del ESP8266
  workspaceRadiusM: 0.48,       // Radio de seguridad sobre la cuadrícula visual (m)
  maxDeltaSec: 0.05,            // Clamping de delta para evitar saltos tras pausa de pestaña
});

export const MOD_GRUA_12F_CATALOG = Object.freeze([
  Object.freeze({ code: 1, name: 'Avanzar', type: 'motion', defaultMs: 850 }),
  Object.freeze({ code: 2, name: 'Retroceder', type: 'motion', defaultMs: 850 }),
  Object.freeze({ code: 3, name: 'Girar izquierda', type: 'motion', defaultMs: 850 }),
  Object.freeze({ code: 4, name: 'Girar derecha', type: 'motion', defaultMs: 850 }),
  Object.freeze({ code: 5, name: 'Alzar pala', type: 'arm', defaultMs: 900 }),
  Object.freeze({ code: 6, name: 'Bajar pala', type: 'arm', defaultMs: 900 }),
  Object.freeze({ code: 7, name: 'Diagonal derecha', type: 'motion', defaultMs: 850 }),
  Object.freeze({ code: 8, name: 'Diagonal izquierda', type: 'motion', defaultMs: 850 }),
  Object.freeze({ code: 9, name: 'Luces', type: 'aux', defaultMs: 0 }),
  Object.freeze({ code: 10, name: 'Sonido', type: 'aux', defaultMs: 1100 }),
  Object.freeze({ code: 11, name: 'Demo fábrica', type: 'demo', defaultMs: 6400 }),
  Object.freeze({ code: 12, name: 'Detener', type: 'stop', defaultMs: 0 }),
  Object.freeze({ code: 13, name: 'Encender', type: 'power', defaultMs: 0 }),
  Object.freeze({ code: 14, name: 'Apagar', type: 'power', defaultMs: 0 }),
]);

const DEG2RAD = Math.PI / 180;
export const TWO_PI = Math.PI * 2;

function clamp(v, min, max) {
  return Math.min(Math.max(v, min), max);
}

function normalizeAngleDeg(deg) {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (Object.is(a, -0)) a = 0;
  return a;
}

/**
 * Envuelve un ángulo en radianes dentro de [-π, π] sin deriva numérica.
 */
export function normalizeAngleRad(rad) {
  const num = Number(rad);
  if (!Number.isFinite(num)) return 0;
  let wrapped = ((num + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
  if (Object.is(wrapped, -0)) wrapped = 0;
  return wrapped;
}

/**
 * Envuelve la fase del ciclo de brazo/pala dentro de [0, 2π).
 */
export function normalizePhaseRad(rad) {
  const num = Number(rad);
  if (!Number.isFinite(num)) return 0;
  let wrapped = ((num % TWO_PI) + TWO_PI) % TWO_PI;
  if (wrapped >= TWO_PI || Object.is(wrapped, -0)) wrapped = 0;
  return wrapped;
}

/**
 * Calcula ángulos suaves acoplados por fase [0, 2π) para el ciclo continuo de brazo y cucharón (5/6),
 * simulando el mecanismo de leva/biela real dentro de límites seguros sin colisionar con cabina/suelo.
 */
export function computeArmCycleAnglesDeg(phaseRad) {
  const p = normalizePhaseRad(phaseRad);
  const rawBoom = 44 + 22 * Math.sin(p);
  const rawStick = -84 - 24 * Math.sin(p - 0.55);
  const rawBucket = -34 - 30 * Math.sin(p - 1.15);

  const safe = clampJointsSafely({
    turretDeg: 0,
    boomDeg: rawBoom,
    stickDeg: rawStick,
    bucketDeg: rawBucket,
  });

  return {
    boomDeg: safe.boomDeg,
    stickDeg: safe.stickDeg,
    bucketDeg: safe.bucketDeg,
  };
}

/**
 * Calcula velocidad lineal v (m/s) y velocidad angular omega (rad/s) de cinemática diferencial.
 * @param {number} vL Velocidad oruga izquierda (m/s)
 * @param {number} vR Velocidad oruga derecha (m/s)
 * @param {number} [L] Separación entre centros de orugas (m)
 */
export function computeDifferentialKinematics(vL, vR, L = GEOMETRY_M.trackSeparationL) {
  const safeL = Math.max(Number(L) || GEOMETRY_M.trackSeparationL, 1e-4);
  const left = Number(vL) || 0;
  const right = Number(vR) || 0;
  const v = (right + left) / 2;
  const omega = (right - left) / safeL;
  return { v, omega, vL: left, vR: right, L: safeL };
}

/**
 * Cinemática directa simplificada del brazo para calcular altura mínima del cucharón sobre el suelo (y = 0).
 */
export function computeArmKeypointsM(joints) {
  const boomRad = Number(joints.boomDeg) * DEG2RAD;
  const stickAbsRad = (Number(joints.boomDeg) + Number(joints.stickDeg)) * DEG2RAD;
  const bucketAbsRad = (Number(joints.boomDeg) + Number(joints.stickDeg) + Number(joints.bucketDeg)) * DEG2RAD;

  const boomBaseY = GEOMETRY_M.boomPivotLocalY;
  const boomBaseZ = GEOMETRY_M.boomPivotLocalZ;

  const stickPinY = boomBaseY + GEOMETRY_M.boomLength * Math.sin(boomRad);
  const stickPinZ = boomBaseZ + GEOMETRY_M.boomLength * Math.cos(boomRad);

  const bucketPinY = stickPinY + GEOMETRY_M.stickLength * Math.sin(stickAbsRad);
  const bucketPinZ = stickPinZ + GEOMETRY_M.stickLength * Math.cos(stickAbsRad);

  // Extremo del cucharón y dientes
  const bucketTipY = bucketPinY + GEOMETRY_M.bucketLength * Math.sin(bucketAbsRad);
  const bucketTipZ = bucketPinZ + GEOMETRY_M.bucketLength * Math.cos(bucketAbsRad);

  // Radio inferior aproximado del perfil del cucharón (~0.008 m debajo del eje)
  const lowestY = Math.min(stickPinY, bucketPinY - 0.006, bucketTipY - 0.004);
  return {
    stickPin: { y: stickPinY, z: stickPinZ },
    bucketPin: { y: bucketPinY, z: bucketPinZ },
    bucketTip: { y: bucketTipY, z: bucketTipZ },
    lowestY,
  };
}

/**
 * Ajusta las articulaciones dentro de límites seguros y garantiza clearance >= minGroundClearanceM.
 */
export function clampJointsSafely(joints) {
  const turretDeg = clamp(Number(joints.turretDeg) || 0, JOINT_LIMITS_DEG.turret.min, JOINT_LIMITS_DEG.turret.max);
  let boomDeg = clamp(Number(joints.boomDeg) || JOINT_LIMITS_DEG.boom.neutral, JOINT_LIMITS_DEG.boom.min, JOINT_LIMITS_DEG.boom.max);
  let stickDeg = clamp(Number(joints.stickDeg) || JOINT_LIMITS_DEG.stick.neutral, JOINT_LIMITS_DEG.stick.min, JOINT_LIMITS_DEG.stick.max);
  let bucketDeg = clamp(Number(joints.bucketDeg) || JOINT_LIMITS_DEG.bucket.neutral, JOINT_LIMITS_DEG.bucket.min, JOINT_LIMITS_DEG.bucket.max);

  // Si la combinación manual baja demasiado el cucharón, elevar boom/stick ligeramente para evitar atravesar y = 0
  for (let i = 0; i < 12; i += 1) {
    const kp = computeArmKeypointsM({ boomDeg, stickDeg, bucketDeg });
    if (kp.lowestY >= GEOMETRY_M.minGroundClearanceM) break;
    if (boomDeg < JOINT_LIMITS_DEG.boom.max) {
      boomDeg = Math.min(JOINT_LIMITS_DEG.boom.max, boomDeg + 2.5);
    } else if (stickDeg < JOINT_LIMITS_DEG.stick.max) {
      stickDeg = Math.min(JOINT_LIMITS_DEG.stick.max, stickDeg + 3.0);
    } else {
      bucketDeg = Math.min(JOINT_LIMITS_DEG.bucket.max, bucketDeg + 4.0);
    }
  }

  return { turretDeg, boomDeg, stickDeg, bucketDeg };
}

/**
 * Secuencia segura y acotada para 11 · Demo fábrica (~6.4 s), interrumpible en cualquier instante por 12 · DETENER.
 */
const DEMO_SEQUENCE = Object.freeze([
  Object.freeze({ durationSec: 0.9, label: 'Demo · Alzar brazo', armDir: +1, turretDir: 0, vLScale: 0, vRScale: 0 }),
  Object.freeze({ durationSec: 1.0, label: 'Demo · Girar torreta derecha', armDir: 0, turretDir: -1, vLScale: 0, vRScale: 0 }),
  Object.freeze({ durationSec: 0.8, label: 'Demo · Bajar pala (excavar)', armDir: -1, turretDir: 0, vLScale: 0, vRScale: 0 }),
  Object.freeze({ durationSec: 0.9, label: 'Demo · Alzar carga', armDir: +1, turretDir: 0, vLScale: 0, vRScale: 0 }),
  Object.freeze({ durationSec: 1.0, label: 'Demo · Retornar torreta', armDir: 0, turretDir: +1, vLScale: 0, vRScale: 0 }),
  Object.freeze({ durationSec: 0.9, label: 'Demo · Avance corto', armDir: 0, turretDir: 0, vLScale: 0.7, vRScale: 0.7 }),
  Object.freeze({ durationSec: 0.9, label: 'Demo · Retroceso corto', armDir: 0, turretDir: 0, vLScale: -0.7, vRScale: -0.7 }),
]);

export class TwinMotionEngine {
  constructor(calibration = {}) {
    this._calibration = { ...DEFAULT_CALIBRATION, ...calibration };
    this._state = this._createInitialState();
    this._activeCommand = null; // { code, remainingSec, armDir, vL, vR, isDemo, demoStepIdx, demoStepElapsed }
    this._lastAutoStopReason = null;
  }

  _createInitialState() {
    const initialArm = computeArmCycleAnglesDeg(0);
    return {
      pose: {
        x: 0,
        z: 0,
        headingRad: 0,
      },
      tracks: {
        leftOffsetM: 0,
        rightOffsetM: 0,
        vL: 0,
        vR: 0,
        v: 0,
        omega: 0,
      },
      armCyclePhase: 0,
      joints: {
        turretRad: 0,
        turretDeg: JOINT_LIMITS_DEG.turret.neutral,
        boomDeg: initialArm.boomDeg,
        stickDeg: initialArm.stickDeg,
        bucketDeg: initialArm.bucketDeg,
      },
      aux: {
        lightsOn: false,
        poweredOn: true,
        soundPulseSec: 0,
        soundPulseProgress: 0,
      },
      activeCode: 12,
      activeLabel: 'Detener',
      remainingDurationMs: 0,
      demoRunning: false,
      lastAutoStopReason: null,
    };
  }

  getCalibration() {
    return { ...this._calibration };
  }

  updateCalibration(patch = {}) {
    const next = { ...this._calibration };
    if (Number.isFinite(Number(patch.linearSpeedMps))) {
      next.linearSpeedMps = clamp(Number(patch.linearSpeedMps), 0.015, 0.25);
    }
    if (Number.isFinite(Number(patch.turnTrackSpeedMps))) {
      next.turnTrackSpeedMps = clamp(Number(patch.turnTrackSpeedMps), 0.008, 0.12);
    }
    if (Number.isFinite(Number(patch.turretSpeedRadPerSec))) {
      next.turretSpeedRadPerSec = clamp(Number(patch.turretSpeedRadPerSec), 0.2, 4.5);
      if (!Number.isFinite(Number(patch.turnTrackSpeedMps))) {
        next.turnTrackSpeedMps = clamp((next.turretSpeedRadPerSec / 1.35) * 0.024, 0.008, 0.12);
      }
    }
    if (Number.isFinite(Number(patch.diagonalRatio))) {
      next.diagonalRatio = clamp(Number(patch.diagonalRatio), 0.1, 0.85);
    }
    if (Number.isFinite(Number(patch.armSpeedDegPerSec))) {
      next.armSpeedDegPerSec = clamp(Number(patch.armSpeedDegPerSec), 10, 90);
      if (!Number.isFinite(Number(patch.armCycleSpeedRadPerSec))) {
        next.armCycleSpeedRadPerSec = clamp((next.armSpeedDegPerSec / 38) * 2.4, 0.4, 6.0);
      }
    }
    if (Number.isFinite(Number(patch.armCycleSpeedRadPerSec))) {
      next.armCycleSpeedRadPerSec = clamp(Number(patch.armCycleSpeedRadPerSec), 0.4, 6.0);
    }
    if (Number.isFinite(Number(patch.defaultPulseMs))) {
      next.defaultPulseMs = clamp(Math.round(Number(patch.defaultPulseMs)), 250, 1200);
    }
    if (Number.isFinite(Number(patch.maxPulseMs))) {
      next.maxPulseMs = clamp(Math.round(Number(patch.maxPulseMs)), 500, 1200);
    }
    this._calibration = next;
    return this.getCalibration();
  }

  /**
   * Restablece únicamente la pose estimada visual a la pose neutra (no envía comandos de red).
   */
  resetVisualPose() {
    const lightsOn = this._state.aux.lightsOn;
    const poweredOn = this._state.aux.poweredOn;
    this._activeCommand = null;
    this._state = this._createInitialState();
    this._state.aux.lightsOn = lightsOn;
    this._state.aux.poweredOn = poweredOn;
    return this.getSnapshot();
  }

  /**
   * Detiene inmediatamente todo movimiento, orugas, brazo y rutina Demo.
   */
  stopAll(reason = 'STOP_COMMAND') {
    this._activeCommand = null;
    this._state.tracks.vL = 0;
    this._state.tracks.vR = 0;
    this._state.tracks.v = 0;
    this._state.tracks.omega = 0;
    this._state.activeCode = 12;
    this._state.activeLabel = 'Detener';
    this._state.remainingDurationMs = 0;
    this._state.demoRunning = false;
    this._state.lastAutoStopReason = reason;
    return this.getSnapshot();
  }

  /**
   * Aplica uno de los 14 códigos físicos reales de MOD-GRUA-12F.
   * @param {number} codigoFisico Código físico 1..14
   * @param {object} [opts]
   * @param {number} [opts.durationMs] Duración autorizada en ms (acotada)
   * @param {boolean} [opts.isTimedCommand] Si proviene de comando temporizado explícito (hasta 10000 ms)
   */
  applyCommand(codigoFisico, opts = {}) {
    const code = Number(codigoFisico);
    if (!Number.isInteger(code) || code < 1 || code > 14) {
      return { accepted: false, reason: 'UNKNOWN_CODE', snapshot: this.getSnapshot() };
    }

    if (code === 12) {
      this.stopAll('STOP_12');
      return { accepted: true, code: 12, snapshot: this.getSnapshot() };
    }

    if (code === 13) {
      this._state.aux.poweredOn = true;
      this._state.activeCode = 13;
      this._state.activeLabel = 'Encender';
      return { accepted: true, code: 13, snapshot: this.getSnapshot() };
    }

    if (code === 14) {
      this.stopAll('POWER_OFF_14');
      this._state.aux.poweredOn = false;
      this._state.aux.lightsOn = false;
      this._state.activeCode = 14;
      this._state.activeLabel = 'Apagar';
      return { accepted: true, code: 14, snapshot: this.getSnapshot() };
    }

    if (code === 9) {
      this._state.aux.lightsOn = !this._state.aux.lightsOn;
      return { accepted: true, code: 9, lightsOn: this._state.aux.lightsOn, snapshot: this.getSnapshot() };
    }

    if (code === 10) {
      this._state.aux.soundPulseSec = 1.1;
      this._state.aux.soundPulseProgress = 0;
      return { accepted: true, code: 10, snapshot: this.getSnapshot() };
    }

    // Si estaba apagado, cualquier comando de movimiento o demo energiza la representación visual
    this._state.aux.poweredOn = true;

    if (code === 11) {
      const totalDemoSec = DEMO_SEQUENCE.reduce((acc, s) => acc + s.durationSec, 0);
      this._activeCommand = {
        code: 11,
        isDemo: true,
        demoStepIdx: 0,
        demoStepElapsed: 0,
        remainingSec: totalDemoSec,
        vL: 0,
        vR: 0,
        armDir: 0,
        turretDir: 0,
      };
      this._state.activeCode = 11;
      this._state.activeLabel = DEMO_SEQUENCE[0].label;
      this._state.demoRunning = true;
      this._state.remainingDurationMs = Math.round(totalDemoSec * 1000);
      this._state.lastAutoStopReason = null;
      return { accepted: true, code: 11, snapshot: this.getSnapshot() };
    }

    // Códigos de movimiento 1..8 con duración autorizada estrictamente acotada
    const maxAllowedMs = opts.isTimedCommand
      ? this._calibration.maxTimedCommandMs
      : this._calibration.maxPulseMs;
    const rawDurationMs = Number(opts.durationMs);
    const effectiveMs = Number.isFinite(rawDurationMs) && rawDurationMs > 0
      ? clamp(Math.round(rawDurationMs), 100, maxAllowedMs)
      : this._calibration.defaultPulseMs;

    const vLin = this._calibration.linearSpeedMps;
    const diagInner = vLin * this._calibration.diagonalRatio;

    let vL = 0;
    let vR = 0;
    let armDir = 0;
    let turretDir = 0;
    const label = MOD_GRUA_12F_CATALOG.find((c) => c.code === code)?.name || `Comando ${code}`;

    switch (code) {
      case 1: // Avanzar (orugas adelante)
        vL = vLin;
        vR = vLin;
        break;
      case 2: // Retroceder (orugas atrás)
        vL = -vLin;
        vR = -vLin;
        break;
      case 3: // Girar izquierda (solo torreta turret_pivot antihorario +Y hacia +150°, chasis y orugas inmóviles)
        turretDir = +1;
        break;
      case 4: // Girar derecha (solo torreta turret_pivot horario -Y hacia -150°, chasis y orugas inmóviles)
        turretDir = -1;
        break;
      case 5: // Alzar pala (avance continuo en fase del ciclo acoplado)
        armDir = +1;
        break;
      case 6: // Bajar pala (retroceso continuo en fase del ciclo acoplado)
        armDir = -1;
        break;
      case 7: // Diagonal derecha (avance + giro suave derecha: vL > vR > 0)
        vL = vLin;
        vR = diagInner;
        break;
      case 8: // Diagonal izquierda (avance + giro suave izquierda: vR > vL > 0)
        vL = diagInner;
        vR = vLin;
        break;
      default:
        break;
    }

    this._activeCommand = {
      code,
      isDemo: false,
      remainingSec: effectiveMs / 1000,
      vL,
      vR,
      armDir,
      turretDir,
    };

    const kin = computeDifferentialKinematics(vL, vR, GEOMETRY_M.trackSeparationL);
    this._state.tracks.vL = kin.vL;
    this._state.tracks.vR = kin.vR;
    this._state.tracks.v = kin.v;
    this._state.tracks.omega = kin.omega;
    this._state.activeCode = code;
    this._state.activeLabel = label;
    this._state.demoRunning = false;
    this._state.remainingDurationMs = effectiveMs;
    this._state.lastAutoStopReason = null;

    return { accepted: true, code, durationMs: effectiveMs, snapshot: this.getSnapshot() };
  }

  /**
   * Ajuste manual de articulaciones individuales (exclusivo para modo DEMO).
   */
  setManualJoints(patch = {}, { allowManual = false } = {}) {
    if (!allowManual) {
      return { applied: false, reason: 'MANUAL_ONLY_IN_DEMO', snapshot: this.getSnapshot() };
    }
    this.stopAll('MANUAL_JOINT_TEST');

    const candidate = {
      turretDeg: patch.turretDeg !== undefined ? Number(patch.turretDeg) : this._state.joints.turretDeg,
      boomDeg: patch.boomDeg !== undefined ? Number(patch.boomDeg) : this._state.joints.boomDeg,
      stickDeg: patch.stickDeg !== undefined ? Number(patch.stickDeg) : this._state.joints.stickDeg,
      bucketDeg: patch.bucketDeg !== undefined ? Number(patch.bucketDeg) : this._state.joints.bucketDeg,
    };

    const clamped = clampJointsSafely(candidate);
    const turretRad = normalizeAngleRad(clamped.turretDeg * DEG2RAD);
    this._state.joints = {
      ...clamped,
      turretRad,
      turretDeg: clamped.turretDeg,
    };

    if (patch.trackLeftDeltaM !== undefined && Number.isFinite(Number(patch.trackLeftDeltaM))) {
      this._state.tracks.leftOffsetM = Number(patch.trackLeftDeltaM);
    }
    if (patch.trackRightDeltaM !== undefined && Number.isFinite(Number(patch.trackRightDeltaM))) {
      this._state.tracks.rightOffsetM = Number(patch.trackRightDeltaM);
    }

    return { applied: true, snapshot: this.getSnapshot() };
  }

  /**
   * Avanza la simulación un paso de tiempo dt (acotado a <= 0.05 s).
   * @param {number} rawDeltaSec Delta en segundos desde el frame anterior.
   */
  step(rawDeltaSec) {
    const dt = clamp(Number(rawDeltaSec) || 0, 0, this._calibration.maxDeltaSec);

    // Actualizar pulso visual de sonido (10) independientemente de la tracción
    if (this._state.aux.soundPulseSec > 0) {
      this._state.aux.soundPulseSec = Math.max(0, this._state.aux.soundPulseSec - dt);
      this._state.aux.soundPulseProgress = 1 - this._state.aux.soundPulseSec / 1.1;
    } else {
      this._state.aux.soundPulseProgress = 0;
    }

    if (!this._activeCommand || dt <= 0) {
      return this.getSnapshot();
    }

    const cmd = this._activeCommand;

    if (cmd.isDemo) {
      this._stepDemo(cmd, dt);
      return this.getSnapshot();
    }

    // Consumo de duración autorizada acotada
    const effectiveDt = Math.min(dt, cmd.remainingSec);
    cmd.remainingSec = Math.max(0, cmd.remainingSec - effectiveDt);
    this._state.remainingDurationMs = Math.round(cmd.remainingSec * 1000);

    // 1. Integración de cinemática diferencial de orugas (solo códigos 1, 2, 7, 8)
    if (cmd.vL !== 0 || cmd.vR !== 0) {
      this._integrateTracks(cmd.vL, cmd.vR, effectiveDt);
    }

    // 2. Rotación independiente de plataforma superior turret_pivot (códigos 3 y 4, tope mecánico ±150°)
    if (cmd.turretDir !== 0) {
      const hitTurretLimit = this._integrateTurret(cmd.turretDir, this._calibration.turretSpeedRadPerSec, effectiveDt);
      if (hitTurretLimit) {
        this.stopAll('TURRET_LIMIT_REACHED');
        return this.getSnapshot();
      }
    }

    // 3. Ciclo continuo acoplado por fase del brazo / pala (códigos 5 y 6)
    if (cmd.armDir !== 0) {
      this._integrateArm(cmd.armDir, effectiveDt);
    }

    // Auto-detención segura al agotar duración autorizada
    if (cmd.remainingSec <= 1e-6) {
      this.stopAll('DURATION_EXPIRED');
    }

    return this.getSnapshot();
  }

  _integrateTurret(turretDir, speedRadPerSec, dt) {
    const minRad = JOINT_LIMITS_DEG.turret.min * DEG2RAD;
    const maxRad = JOINT_LIMITS_DEG.turret.max * DEG2RAD;
    const nextRad = clamp(this._state.joints.turretRad + turretDir * speedRadPerSec * dt, minRad, maxRad);
    this._state.joints.turretRad = nextRad;
    this._state.joints.turretDeg = nextRad / DEG2RAD;
    return (
      (turretDir < 0 && nextRad <= minRad + 1e-6) ||
      (turretDir > 0 && nextRad >= maxRad - 1e-6)
    );
  }

  _integrateTracks(vL, vR, dt) {
    const kin = computeDifferentialKinematics(vL, vR, GEOMETRY_M.trackSeparationL);
    this._state.tracks.vL = kin.vL;
    this._state.tracks.vR = kin.vR;
    this._state.tracks.v = kin.v;
    this._state.tracks.omega = kin.omega;

    // Integración midpoint para mayor precisión angular en arcos/diagonales
    const midHeading = this._state.pose.headingRad + 0.5 * kin.omega * dt;
    let nextX = this._state.pose.x + Math.sin(midHeading) * kin.v * dt;
    let nextZ = this._state.pose.z + Math.cos(midHeading) * kin.v * dt;
    const nextHeading = normalizeAngleDeg((this._state.pose.headingRad + kin.omega * dt) / DEG2RAD) * DEG2RAD;

    // Mantener dentro del área útil de la cuadrícula visual
    const r = Math.hypot(nextX, nextZ);
    const maxR = this._calibration.workspaceRadiusM;
    if (r > maxR && r > 1e-6) {
      nextX = (nextX / r) * maxR;
      nextZ = (nextZ / r) * maxR;
    }

    this._state.pose.x = nextX;
    this._state.pose.z = nextZ;
    this._state.pose.headingRad = nextHeading;
    this._state.tracks.leftOffsetM += kin.vL * dt;
    this._state.tracks.rightOffsetM += kin.vR * dt;
  }

  _integrateArm(armDir, dt) {
    const nextPhase = normalizePhaseRad(
      this._state.armCyclePhase + armDir * this._calibration.armCycleSpeedRadPerSec * dt,
    );
    this._state.armCyclePhase = nextPhase;

    const cycleAngles = computeArmCycleAnglesDeg(nextPhase);
    this._state.joints = {
      turretRad: this._state.joints.turretRad,
      turretDeg: this._state.joints.turretDeg,
      boomDeg: cycleAngles.boomDeg,
      stickDeg: cycleAngles.stickDeg,
      bucketDeg: cycleAngles.bucketDeg,
    };
  }

  _stepDemo(cmd, dt) {
    const stepSpec = DEMO_SEQUENCE[cmd.demoStepIdx];
    if (!stepSpec) {
      this.stopAll('DEMO_FINISHED');
      return;
    }

    const stepRemaining = Math.max(0, stepSpec.durationSec - cmd.demoStepElapsed);
    const effectiveDt = Math.min(dt, stepRemaining);

    cmd.demoStepElapsed += effectiveDt;
    cmd.remainingSec = Math.max(0, cmd.remainingSec - effectiveDt);
    this._state.remainingDurationMs = Math.round(cmd.remainingSec * 1000);
    this._state.activeLabel = stepSpec.label;

    if (stepSpec.armDir !== 0) {
      this._integrateArm(stepSpec.armDir, effectiveDt);
    }

    if (stepSpec.turretDir !== 0) {
      this._integrateTurret(stepSpec.turretDir, this._calibration.turretDemoSpeedDegPerSec * DEG2RAD, effectiveDt);
    }

    if (stepSpec.vLScale !== 0 || stepSpec.vRScale !== 0) {
      const vLin = this._calibration.linearSpeedMps;
      this._integrateTracks(vLin * stepSpec.vLScale, vLin * stepSpec.vRScale, effectiveDt);
    } else {
      this._state.tracks.vL = 0;
      this._state.tracks.vR = 0;
      this._state.tracks.v = 0;
      this._state.tracks.omega = 0;
    }

    if (cmd.demoStepElapsed >= stepSpec.durationSec - 1e-6) {
      cmd.demoStepIdx += 1;
      cmd.demoStepElapsed = 0;
      if (cmd.demoStepIdx >= DEMO_SEQUENCE.length) {
        this.stopAll('DEMO_FINISHED');
      }
    }
  }

  getSnapshot() {
    const kp = computeArmKeypointsM(this._state.joints);
    return {
      pose: { ...this._state.pose },
      tracks: { ...this._state.tracks },
      armCyclePhase: this._state.armCyclePhase,
      joints: { ...this._state.joints },
      aux: { ...this._state.aux },
      activeCode: this._state.activeCode,
      activeLabel: this._state.activeLabel,
      remainingDurationMs: this._state.remainingDurationMs,
      demoRunning: this._state.demoRunning,
      lastAutoStopReason: this._state.lastAutoStopReason,
      groundClearanceM: Number(kp.lowestY.toFixed(4)),
    };
  }
}

export function createTwinMotionEngine(calibration = {}) {
  return new TwinMotionEngine(calibration);
}
