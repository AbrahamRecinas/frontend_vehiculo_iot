import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clampJointsSafely,
  computeArmKeypointsM,
  computeDifferentialKinematics,
  createTwinMotionEngine,
  GEOMETRY_M,
  JOINT_LIMITS_DEG,
} from '../js/twin-motion.js';

test('Cinemática diferencial: v = (vR + vL)/2 y omega = (vR - vL)/L con signos consistentes', () => {
  const L = GEOMETRY_M.trackSeparationL; // 0.034 m

  // Avance recto
  const fwd = computeDifferentialKinematics(0.06, 0.06, L);
  assert.ok(Math.abs(fwd.v - 0.06) < 1e-9);
  assert.equal(fwd.omega, 0);

  // Giro izquierda (vR > vL => omega > 0, CCW desde +Y)
  const left = computeDifferentialKinematics(-0.024, 0.024, L);
  assert.equal(left.v, 0);
  assert.ok(left.omega > 0);
  assert.ok(Math.abs(left.omega - 0.048 / L) < 1e-9);

  // Giro derecha (vL > vR => omega < 0, CW desde +Y)
  const right = computeDifferentialKinematics(0.024, -0.024, L);
  assert.equal(right.v, 0);
  assert.ok(right.omega < 0);
  assert.ok(Math.abs(right.omega + 0.048 / L) < 1e-9);
});

test('Integración continua: delta acotado <= 0.05 s y dirección física correcta para códigos 1, 2, 3, 4, 7, 8', () => {
  const engine = createTwinMotionEngine({ linearSpeedMps: 0.06, defaultPulseMs: 800 });

  // Avanzar (+Z) incluso si llega un delta gigante de 5.0 s tras pausa de pestaña
  engine.applyCommand(1, { durationMs: 800 });
  const snap1 = engine.step(5.0);
  assert.ok(Math.abs(snap1.pose.z - 0.06 * 0.05) < 1e-6, 'Delta debe acotarse exactamente a 0.05 s');
  assert.ok(snap1.tracks.leftOffsetM > 0 && snap1.tracks.rightOffsetM > 0);

  // Retroceder (-Z)
  engine.resetVisualPose();
  engine.applyCommand(2, { durationMs: 800 });
  const snap2 = engine.step(0.05);
  assert.ok(snap2.pose.z < 0);

  // Girar derecha (3) -> heading negativo
  engine.resetVisualPose();
  engine.applyCommand(3, { durationMs: 800 });
  const snap3 = engine.step(0.05);
  assert.ok(snap3.pose.headingRad < 0);

  // Girar izquierda (4) -> heading positivo
  engine.resetVisualPose();
  engine.applyCommand(4, { durationMs: 800 });
  const snap4 = engine.step(0.05);
  assert.ok(snap4.pose.headingRad > 0);

  // Diagonal derecha (7): avanza (+z) y gira derecha (heading < 0)
  engine.resetVisualPose();
  engine.applyCommand(7, { durationMs: 800 });
  const snap7 = engine.step(0.05);
  assert.ok(snap7.pose.z > 0);
  assert.ok(snap7.pose.headingRad < 0);
  assert.ok(snap7.tracks.vL > snap7.tracks.vR);

  // Diagonal izquierda (8): avanza (+z) y gira izquierda (heading > 0)
  engine.resetVisualPose();
  engine.applyCommand(8, { durationMs: 800 });
  const snap8 = engine.step(0.05);
  assert.ok(snap8.pose.z > 0);
  assert.ok(snap8.pose.headingRad > 0);
  assert.ok(snap8.tracks.vR > snap8.tracks.vL);
});

test('Auto-detención obligatoria al vencer duración autorizada sin recibir STOP (12)', () => {
  const engine = createTwinMotionEngine({ defaultPulseMs: 600, maxPulseMs: 1200 });
  engine.applyCommand(1, { durationMs: 600 });

  // Simular 0.65 s en pasos de 0.05 s sin enviar STOP (12)
  let snap = engine.getSnapshot();
  for (let i = 0; i < 14; i += 1) {
    snap = engine.step(0.05);
  }

  assert.equal(snap.activeCode, 12);
  assert.equal(snap.tracks.v, 0);
  assert.equal(snap.tracks.omega, 0);
  assert.equal(snap.lastAutoStopReason, 'DURATION_EXPIRED');

  const zAfterStop = snap.pose.z;
  const snapLater = engine.step(0.05);
  assert.equal(snapLater.pose.z, zAfterStop, 'No debe prolongar movimiento tras vencer el plazo');
});

test('Límites angulares del brazo (5/6) y protección contra interpenetración del suelo y = 0', () => {
  const engine = createTwinMotionEngine({ armSpeedDegPerSec: 60, maxPulseMs: 1200 });

  // Subir pala (5) hasta límite superior
  engine.applyCommand(5, { durationMs: 1200 });
  let snap;
  for (let i = 0; i < 30; i += 1) {
    snap = engine.step(0.05);
  }
  assert.ok(snap.joints.boomDeg <= JOINT_LIMITS_DEG.boom.max);
  assert.equal(snap.activeCode, 12, 'Debe auto-detenerse al tocar límite mecánico o duración');

  // Bajar pala (6) hasta límite inferior sin atravesar suelo y = 0
  engine.applyCommand(6, { durationMs: 1200 });
  for (let i = 0; i < 40; i += 1) {
    snap = engine.step(0.05);
    assert.ok(snap.groundClearanceM >= GEOMETRY_M.minGroundClearanceM, 'Cucharón nunca debe atravesar y = 0');
  }
  assert.ok(snap.joints.boomDeg >= JOINT_LIMITS_DEG.boom.min);

  // Prueba extrema manual: intentar bajar todo al mínimo
  const safe = clampJointsSafely({ turretDeg: 999, boomDeg: -50, stickDeg: -180, bucketDeg: -150 });
  assert.equal(safe.turretDeg, JOINT_LIMITS_DEG.turret.max);
  assert.ok(computeArmKeypointsM(safe).lowestY >= GEOMETRY_M.minGroundClearanceM);
});

test('Auxiliares (9 Luces, 10 Sonido, 13/14 Energía) y Demo fábrica (11) interrumpible por DETENER (12)', () => {
  const engine = createTwinMotionEngine();

  // Luces (9) alternan
  assert.equal(engine.getSnapshot().aux.lightsOn, false);
  engine.applyCommand(9);
  assert.equal(engine.getSnapshot().aux.lightsOn, true);
  engine.applyCommand(9);
  assert.equal(engine.getSnapshot().aux.lightsOn, false);

  // Sonido (10) genera pulso visual temporal
  engine.applyCommand(10);
  assert.ok(engine.getSnapshot().aux.soundPulseSec > 0);
  for (let i = 0; i < 30; i += 1) engine.step(0.05);
  assert.equal(engine.getSnapshot().aux.soundPulseSec, 0);

  // Demo fábrica (11) corre e interrumpe al instante con DETENER (12)
  engine.applyCommand(11);
  let snap = engine.step(0.05);
  assert.equal(snap.demoRunning, true);
  engine.applyCommand(12);
  snap = engine.getSnapshot();
  assert.equal(snap.demoRunning, false);
  assert.equal(snap.activeCode, 12);

  // Apagar (14) y Encender (13)
  engine.applyCommand(14);
  assert.equal(engine.getSnapshot().aux.poweredOn, false);
  engine.applyCommand(13);
  assert.equal(engine.getSnapshot().aux.poweredOn, true);
});

test('Probador manual de articulaciones solo permitido en modo DEMO', () => {
  const engine = createTwinMotionEngine();
  const denied = engine.setManualJoints({ turretDeg: 45 }, { allowManual: false });
  assert.equal(denied.applied, false);
  assert.equal(engine.getSnapshot().joints.turretDeg, 0);

  const allowed = engine.setManualJoints({ turretDeg: 45 }, { allowManual: true });
  assert.equal(allowed.applied, true);
  assert.equal(engine.getSnapshot().joints.turretDeg, 45);
});
