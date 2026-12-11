import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clampJointsSafely,
  computeArmCycleAnglesDeg,
  computeArmKeypointsM,
  computeDifferentialKinematics,
  createTwinMotionEngine,
  GEOMETRY_M,
  JOINT_LIMITS_DEG,
  normalizeAngleRad,
  TWO_PI,
} from '../js/twin-motion.js';
import { getGestureLegend } from '../js/cv/gesture-engine.js';
import { createInitialOrientationState, evaluateOrientation } from '../js/sensors/orientation-engine.js';

test('Cinemática diferencial: v = (vR + vL)/2 y omega = (vR - vL)/L con signos consistentes', () => {
  const L = GEOMETRY_M.trackSeparationL; // 0.034 m

  const fwd = computeDifferentialKinematics(0.06, 0.06, L);
  assert.ok(Math.abs(fwd.v - 0.06) < 1e-9);
  assert.equal(fwd.omega, 0);

  const left = computeDifferentialKinematics(-0.024, 0.024, L);
  assert.equal(left.v, 0);
  assert.ok(left.omega > 0);
  assert.ok(Math.abs(left.omega - 0.048 / L) < 1e-9);

  const right = computeDifferentialKinematics(0.024, -0.024, L);
  assert.equal(right.v, 0);
  assert.ok(right.omega < 0);
  assert.ok(Math.abs(right.omega + 0.048 / L) < 1e-9);
});

test('Integración continua de orugas: delta acotado <= 0.05 s y dirección física para códigos 1, 2, 7 y 8', () => {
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

test('Giro independiente de torreta (3 · izquierda, 4 · derecha): chasis y orugas inmóviles con tope mecánico en ±150°', () => {
  const engine = createTwinMotionEngine({ turretSpeedRadPerSec: 2.0 });
  const maxRad = (150 * Math.PI) / 180;

  // Código 3: girar izquierda -> turretRad/turretDeg positivo (antihorario visto desde +Y), se detiene al llegar a +150°
  engine.applyCommand(3, { durationMs: 6000, isTimedCommand: true });
  let snap3 = engine.getSnapshot();
  for (let i = 0; i < 40; i += 1) {
    snap3 = engine.step(0.05); // intenta avanzar hasta +4.0 rad, pero debe frenar en +150° (~ +2.618 rad)
    assert.equal(snap3.pose.x, 0, 'Chasis X debe permanecer exactamente en 0 durante giro 3');
    assert.equal(snap3.pose.z, 0, 'Chasis Z debe permanecer exactamente en 0 durante giro 3');
    assert.equal(snap3.pose.headingRad, 0, 'Chasis yaw debe permanecer exactamente en 0 durante giro 3');
    assert.equal(snap3.tracks.vL, 0);
    assert.equal(snap3.tracks.vR, 0);
    assert.equal(snap3.tracks.leftOffsetM, 0);
    assert.equal(snap3.tracks.rightOffsetM, 0);
    assert.ok(snap3.joints.turretDeg >= -150 - 1e-6 && snap3.joints.turretDeg <= 150 + 1e-6);
  }
  assert.ok(Math.abs(snap3.joints.turretDeg - 150) < 1e-6, 'Debe detenerse exactamente en +150°');
  assert.ok(Math.abs(snap3.joints.turretRad - maxRad) < 1e-6);
  assert.equal(snap3.activeCode, 12);
  assert.equal(snap3.lastAutoStopReason, 'TURRET_LIMIT_REACHED');

  // Insistir con 3 estando en el tope +150° -> permanece detenida en +150° sin dar la vuelta
  engine.applyCommand(3, { durationMs: 800 });
  const stillAtMax = engine.step(0.05);
  assert.ok(Math.abs(stillAtMax.joints.turretDeg - 150) < 1e-6);
  assert.equal(stillAtMax.activeCode, 12);
  assert.equal(stillAtMax.lastAutoStopReason, 'TURRET_LIMIT_REACHED');

  // Girar en sentido contrario (4 · derecha) desde +150° -> regresa suavemente hasta detenerse en -150°
  engine.applyCommand(4, { durationMs: 8000, isTimedCommand: true });
  const revStep = engine.step(0.05);
  assert.ok(revStep.joints.turretDeg < 150, 'Al enviar giro contrario (4) debe despegar del tope +150°');

  let snap4 = revStep;
  for (let i = 0; i < 80; i += 1) {
    snap4 = engine.step(0.05);
    assert.ok(snap4.joints.turretDeg >= -150 - 1e-6 && snap4.joints.turretDeg <= 150 + 1e-6);
    assert.equal(snap4.pose.headingRad, 0);
    assert.equal(snap4.tracks.rightOffsetM, 0);
  }
  assert.ok(Math.abs(snap4.joints.turretDeg + 150) < 1e-6, 'Debe detenerse exactamente en -150°');
  assert.ok(Math.abs(snap4.joints.turretRad + maxRad) < 1e-6);
  assert.equal(snap4.activeCode, 12);
  assert.equal(snap4.lastAutoStopReason, 'TURRET_LIMIT_REACHED');

  // Insistir con 4 estando en -150° -> permanece detenida en -150° hasta recibir 3
  engine.applyCommand(4, { durationMs: 800 });
  const stillAtMin = engine.step(0.05);
  assert.ok(Math.abs(stillAtMin.joints.turretDeg + 150) < 1e-6);
  assert.equal(stillAtMin.activeCode, 12);

  engine.applyCommand(3, { durationMs: 800 });
  const backFromMin = engine.step(0.05);
  assert.ok(backFromMin.joints.turretDeg > -150, 'Al enviar 3 desde -150° debe girar en sentido contrario');
});

test('Auto-detención obligatoria al vencer duración autorizada sin recibir STOP (12)', () => {
  const engine = createTwinMotionEngine({ defaultPulseMs: 600, maxPulseMs: 1200 });
  engine.applyCommand(1, { durationMs: 600 });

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

test('Ciclo continuo acoplado de brazo/pala (5/6): recorre [0, 2π) completo, en sentidos opuestos, sin colisión y con paro exacto', () => {
  // 1. Verificar seguridad geométrica en todo el recorrido [0, 2π)
  for (let i = 0; i < 120; i += 1) {
    const phase = (i / 120) * TWO_PI;
    const angles = computeArmCycleAnglesDeg(phase);
    assert.ok(angles.boomDeg >= JOINT_LIMITS_DEG.boom.min && angles.boomDeg <= JOINT_LIMITS_DEG.boom.max);
    assert.ok(angles.stickDeg >= JOINT_LIMITS_DEG.stick.min && angles.stickDeg <= JOINT_LIMITS_DEG.stick.max);
    assert.ok(angles.bucketDeg >= JOINT_LIMITS_DEG.bucket.min && angles.bucketDeg <= JOINT_LIMITS_DEG.bucket.max);
    assert.ok(
      computeArmKeypointsM(angles).lowestY >= GEOMETRY_M.minGroundClearanceM,
      `Clearance violado en phase=${phase.toFixed(2)}`,
    );
  }

  // 2. Código 5 (Alzar pala): avanza más de un ciclo completo (> 2π) sin quedarse pegado en un tope
  const engine = createTwinMotionEngine({ armCycleSpeedRadPerSec: 3.0 });
  engine.applyCommand(5, { durationMs: 5000, isTimedCommand: true });

  const boomSamplesUp = [];
  for (let i = 0; i < 70; i += 1) {
    const s = engine.step(0.05); // 3.5 s * 3.0 rad/s = 10.5 rad (> 1.67 ciclos)
    boomSamplesUp.push(s.joints.boomDeg);
    assert.ok(s.groundClearanceM >= GEOMETRY_M.minGroundClearanceM);
  }
  const minUp = Math.min(...boomSamplesUp);
  const maxUp = Math.max(...boomSamplesUp);
  assert.ok(maxUp - minUp > 30, 'El brazo debe oscilar cíclicamente más allá de un tope');
  // Sigue variando hacia el final del tramo (> 2π)
  const tailRange = Math.max(...boomSamplesUp.slice(-10)) - Math.min(...boomSamplesUp.slice(-10));
  assert.ok(tailRange > 1.0, 'El brazo no debe congelarse en un tope al superar un ciclo');

  // 3. Paro inmediato con 12 · DETENER: queda en la pose alcanzada sin regresar de golpe ni seguir ciclando
  const poseBeforeStop = { ...engine.getSnapshot().joints };
  engine.applyCommand(12);
  const snapAfterStop = engine.step(0.05);
  assert.equal(snapAfterStop.activeCode, 12);
  assert.equal(snapAfterStop.joints.boomDeg, poseBeforeStop.boomDeg);
  assert.equal(snapAfterStop.joints.stickDeg, poseBeforeStop.stickDeg);
  assert.equal(snapAfterStop.joints.bucketDeg, poseBeforeStop.bucketDeg);

  // 4. Código 6 (Bajar pala): recorre la fase en sentido inverso
  engine.resetVisualPose();
  engine.applyCommand(6, { durationMs: 1200, isTimedCommand: false });
  const down1 = engine.step(0.05);
  assert.ok(down1.armCyclePhase > Math.PI, 'Con 6 desde fase 0 debe retroceder hacia < 2π');
  assert.ok(down1.joints.boomDeg < computeArmCycleAnglesDeg(0).boomDeg);

  // Dejar expirar duración autorizada de 1200 ms sin STOP -> auto-detención en la pose alcanzada
  let snapExp = down1;
  for (let i = 0; i < 30; i += 1) {
    snapExp = engine.step(0.05);
  }
  assert.equal(snapExp.activeCode, 12);
  assert.equal(snapExp.lastAutoStopReason, 'DURATION_EXPIRED');
  const frozenPhase = snapExp.armCyclePhase;
  assert.equal(engine.step(0.05).armCyclePhase, frozenPhase);

  // Prueba extrema manual: clampJointsSafely sigue protegiendo y = 0
  const safe = clampJointsSafely({ turretDeg: 999, boomDeg: -50, stickDeg: -180, bucketDeg: -150 });
  assert.equal(safe.turretDeg, JOINT_LIMITS_DEG.turret.max);
  assert.ok(computeArmKeypointsM(safe).lowestY >= GEOMETRY_M.minGroundClearanceM);
});

test('Auxiliares (9 Luces, 10 Sonido, 13/14 Energía) y Demo fábrica (11) interrumpible por DETENER (12)', () => {
  const engine = createTwinMotionEngine();

  assert.equal(engine.getSnapshot().aux.lightsOn, false);
  engine.applyCommand(9);
  assert.equal(engine.getSnapshot().aux.lightsOn, true);
  engine.applyCommand(9);
  assert.equal(engine.getSnapshot().aux.lightsOn, false);

  engine.applyCommand(10);
  assert.ok(engine.getSnapshot().aux.soundPulseSec > 0);
  for (let i = 0; i < 30; i += 1) engine.step(0.05);
  assert.equal(engine.getSnapshot().aux.soundPulseSec, 0);

  engine.applyCommand(11);
  let snap = engine.step(0.05);
  assert.equal(snap.demoRunning, true);
  engine.applyCommand(12);
  snap = engine.getSnapshot();
  assert.equal(snap.demoRunning, false);
  assert.equal(snap.activeCode, 12);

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
  assert.equal(allowed.snapshot.joints.turretDeg, 45);
  assert.ok(Math.abs(allowed.snapshot.joints.turretRad - (45 * Math.PI) / 180) < 1e-6);
});

test('U2: updateCalibration({ turretSpeedRadPerSec }) ajusta la velocidad angular de turret_pivot en 3/4 sin mover chasis ni orugas', () => {
  const slowEngine = createTwinMotionEngine();
  slowEngine.updateCalibration({ turretSpeedRadPerSec: 0.8 });
  slowEngine.applyCommand(3, { durationMs: 800 });
  const slowSnap = slowEngine.step(0.05);

  const fastEngine = createTwinMotionEngine();
  fastEngine.updateCalibration({ turretSpeedRadPerSec: 2.4 });
  fastEngine.applyCommand(3, { durationMs: 800 });
  const fastSnap = fastEngine.step(0.05);

  assert.ok(Math.abs(slowSnap.joints.turretRad - 0.04) < 1e-6);
  assert.ok(Math.abs(fastSnap.joints.turretRad - 0.12) < 1e-6);
  assert.ok(Math.abs(fastSnap.joints.turretRad) > Math.abs(slowSnap.joints.turretRad) * 2.5);
  assert.equal(fastSnap.pose.x, 0);
  assert.equal(fastSnap.pose.z, 0);
  assert.equal(fastSnap.pose.headingRad, 0);
  assert.equal(fastSnap.tracks.leftOffsetM, 0);
  assert.equal(fastSnap.tracks.rightOffsetM, 0);

  fastEngine.resetVisualPose();
  fastEngine.applyCommand(4, { durationMs: 800 });
  const rightSnap = fastEngine.step(0.05);
  assert.ok(Math.abs(rightSnap.joints.turretRad + 0.12) < 1e-6);
});

test('Alineación hardware 3/4 en Sensores (orientation-engine) y Visión (gesture-engine)', () => {
  const cal = { alpha0: 0, beta0: 0, gamma0: 0, screenAngle: 0 };
  const leftYaw = evaluateOrientation(
    { alpha: 35, beta: 0, gamma: 0, screenAngle: 0 },
    cal,
    createInitialOrientationState(),
  );
  assert.equal(leftYaw.candidate.physicalCode, 3);
  assert.equal(leftYaw.candidate.action, 'cabinLeft');

  const rightYaw = evaluateOrientation(
    { alpha: -35, beta: 0, gamma: 0, screenAngle: 0 },
    cal,
    createInitialOrientationState(),
  );
  assert.equal(rightYaw.candidate.physicalCode, 4);
  assert.equal(rightYaw.candidate.action, 'cabinRight');

  const twoHands = getGestureLegend('two_hands');
  const oneHand = getGestureLegend('one_hand');
  assert.equal(twoHands.find((g) => g.gesture.includes('Índice izquierda'))?.physicalCode, 3);
  assert.equal(twoHands.find((g) => g.gesture.includes('Índice derecha'))?.physicalCode, 4);
  assert.equal(twoHands.find((g) => g.gesture.includes('4 dedos'))?.physicalCode, 3);
  assert.equal(twoHands.find((g) => g.gesture.includes('3 dedos'))?.physicalCode, 4);
  assert.equal(oneHand.find((g) => g.gesture.includes('Índice izquierda'))?.physicalCode, 3);
  assert.equal(oneHand.find((g) => g.gesture.includes('Índice derecha'))?.physicalCode, 4);
  assert.equal(oneHand.find((g) => g.gesture.includes('5 dedos'))?.physicalCode, 3);
  assert.equal(oneHand.find((g) => g.gesture.includes('4 dedos'))?.physicalCode, 4);
});
