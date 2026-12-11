import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildGemeloUrl,
  buildPlatformLoginUrl,
  buildPlatformViewUrl,
  buildPostLoginRedirectUrl,
  computeGuestRemainingSeconds,
  formatCountdownMMSS,
  formatSessionPillLabel,
  parsePlatformViewTarget,
  parsePositiveIntId,
  parseReturnToTarget,
  resolveTargetVehicleId,
} from '../js/session-nav.js';
import { createTwinMotionEngine } from '../js/twin-motion.js';
import { createTwinSync, SYNC_STAGES, TWIN_MODES } from '../js/twin-sync.js';

test('parsePositiveIntId valida enteros positivos y rechaza basura/negativos', () => {
  assert.equal(parsePositiveIntId('7'), 7);
  assert.equal(parsePositiveIntId(12), 12);
  assert.equal(parsePositiveIntId('0'), null);
  assert.equal(parsePositiveIntId('-3'), null);
  assert.equal(parsePositiveIntId('1.5'), null);
  assert.equal(parsePositiveIntId('abc'), null);
  assert.equal(parsePositiveIntId(null), null);
  assert.equal(parsePositiveIntId(true), null);
});

test('buildGemeloUrl genera exclusivamente rutas relativas para GitHub Pages', () => {
  assert.equal(buildGemeloUrl(), './gemelo.html');
  assert.equal(buildGemeloUrl(null), './gemelo.html');
  assert.equal(buildGemeloUrl('0'), './gemelo.html');
  assert.equal(buildGemeloUrl(4), './gemelo.html?vehiculo=4');
  assert.ok(!buildGemeloUrl(4).startsWith('/'), 'Nunca debe usar ruta absoluta a raíz');
});

test('resolveTargetVehicleId respeta prioridad: ?vehiculo= > sessionStorage > sesionInvitado > operable > fallback 1', () => {
  const vehicles = [
    { id_vehiculo: 3, activo: false },
    { id_vehiculo: 5, activo: true },
  ];

  // 1. ?vehiculo= gana sobre todo
  assert.equal(
    resolveTargetVehicleId({
      search: '?vehiculo=9',
      storedVehicleId: '4',
      guestSession: { id_vehiculo: 2 },
      vehicles,
      fallbackId: 1,
    }),
    9,
  );

  // 2. Query inválido -> cae a storedVehicleId
  assert.equal(
    resolveTargetVehicleId({
      search: '?vehiculo=-2',
      storedVehicleId: '4',
      guestSession: { id_vehiculo: 2 },
      vehicles,
      fallbackId: 1,
    }),
    4,
  );

  // 3. Sin storage válido -> cae a guestSession.id_vehiculo
  assert.equal(
    resolveTargetVehicleId({
      search: '?vehiculo=abc',
      storedVehicleId: '0',
      guestSession: { id_vehiculo: 2 },
      vehicles,
      fallbackId: 1,
    }),
    2,
  );

  // 4. Sin query, storage ni guest -> primera unidad activa (5, saltando la 3 inactiva)
  assert.equal(
    resolveTargetVehicleId({
      search: '',
      storedVehicleId: null,
      guestSession: null,
      vehicles,
      fallbackId: 1,
    }),
    5,
  );

  // 5. Lista vacía -> fallback 1
  assert.equal(
    resolveTargetVehicleId({ search: '', storedVehicleId: null, guestSession: null, vehicles: [], fallbackId: 1 }),
    1,
  );
});

test('computeGuestRemainingSeconds y formatCountdownMMSS calculan expiración correctamente', () => {
  const nowMs = Date.parse('2026-12-09T12:00:00.000Z');
  assert.equal(
    computeGuestRemainingSeconds({ fecha_expiracion: '2026-12-09T12:02:05.000Z', segundos_restantes: 50 }, nowMs),
    125,
  );
  assert.equal(formatCountdownMMSS(125), '02:05');

  // Expirada -> 0
  assert.equal(
    computeGuestRemainingSeconds({ fecha_expiracion: '2026-12-09T11:59:50.000Z', segundos_restantes: 99 }, nowMs),
    0,
  );

  // Respaldo por segundos_restantes cuando falta fecha_expiracion
  assert.equal(computeGuestRemainingSeconds({ segundos_restantes: 42 }, nowMs), 42);
  assert.equal(computeGuestRemainingSeconds(null, nowMs), 0);
});

test('formatSessionPillLabel formatea ANON, ADMIN, USUARIO e INVITADO de forma segura', () => {
  assert.equal(formatSessionPillLabel(null), 'Visitante (DEMO)');
  assert.equal(formatSessionPillLabel({ rol: 'ADMIN', nombre: 'Abraham' }), 'Abraham · ADMIN');
  assert.equal(formatSessionPillLabel({ rol: 'USUARIO', correo: 'tienda@test.local' }), 'tienda · USUARIO');
  assert.equal(formatSessionPillLabel({ rol: 'INVITADO', nombre: 'Invitado' }), 'Invitado · INVITADO');
});

test('Expiración y cambio de vehículo en TwinSyncController desarman REAL y bloquean replay previo', async () => {
  let clock = 50000;
  const motion = createTwinMotionEngine();
  const sync = createTwinSync({
    motionEngine: motion,
    vehicleId: 1,
    now: () => clock,
  });

  sync.setConnectivity({ authenticated: true, apiOnline: true, wsConnected: true });
  sync.setMode(TWIN_MODES.REAL);
  sync.setArmed(true);

  // Evento válido en unidad 1
  const ok1 = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 1,
    id_historial: 100,
    codigo_fisico: 1,
    timestamp: 50010,
  });
  assert.equal(ok1.applied, true);

  // Cambio a unidad 5 -> desarma y pone pose desconocida con barrera temporal
  clock = 60000;
  sync.setVehicleId(5);
  assert.equal(sync.armed, false);
  assert.equal(sync.getSnapshot().syncStage, SYNC_STAGES.POSE_DESCONOCIDA);

  // Evento obsoleto anterior a la barrera en unidad 5 -> rechazado
  const stale = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 5,
    id_historial: 101,
    codigo_fisico: 2,
    timestamp: 55000,
  });
  assert.equal(stale.applied, false);
  assert.equal(stale.reason, 'STALE_BEFORE_RECONNECT');
});

test('P1: parseReturnToTarget aplica lista blanca estricta (previene open redirect)', () => {
  assert.equal(parseReturnToTarget('?returnTo=gemelo'), 'gemelo');
  assert.equal(parseReturnToTarget('?returnTo=GEMELO&vehiculo=2'), 'gemelo');
  assert.equal(parseReturnToTarget('?returnTo=https://evil.com'), null);
  assert.equal(parseReturnToTarget('?returnTo=//evil.com'), null);
  assert.equal(parseReturnToTarget('?returnTo=admin'), null);
  assert.equal(parseReturnToTarget(''), null);
});

test('P1: buildPlatformLoginUrl y buildPostLoginRedirectUrl construyen rutas relativas seguras', () => {
  assert.equal(buildPlatformLoginUrl({ returnTo: 'gemelo' }), './index.html?returnTo=gemelo');
  assert.equal(
    buildPlatformLoginUrl({ returnTo: 'gemelo', vehicleId: 3 }),
    './index.html?returnTo=gemelo&vehiculo=3',
  );
  assert.ok(!buildPlatformLoginUrl({ returnTo: 'gemelo' }).startsWith('/'));

  assert.equal(buildPostLoginRedirectUrl({ search: '?returnTo=gemelo', vehicleId: 3 }), './gemelo.html?vehiculo=3');
  assert.equal(buildPostLoginRedirectUrl({ search: '?returnTo=gemelo' }), './gemelo.html');
  assert.equal(buildPostLoginRedirectUrl({ search: '?vehiculo=3' }), null);
});

test('U1: parsePlatformViewTarget aplica lista blanca estricta por rol y normaliza mando -> control', () => {
  assert.equal(parsePlatformViewTarget('?view=guest', null), 'guest');
  assert.equal(parsePlatformViewTarget('?view=auth', 'ANON'), 'auth');
  assert.equal(parsePlatformViewTarget('?view=admin', 'ANON'), null);
  assert.equal(parsePlatformViewTarget('?view=monitor', 'ANON'), null);

  assert.equal(parsePlatformViewTarget('?view=admin', 'ADMIN'), 'admin');
  assert.equal(parsePlatformViewTarget('?view=monitor', 'ADMIN'), 'monitor');
  assert.equal(parsePlatformViewTarget('?view=mando', 'ADMIN'), 'control');
  assert.equal(parsePlatformViewTarget('?view=user-vehicles', 'ADMIN'), null);

  assert.equal(parsePlatformViewTarget('?view=user-vehicles', 'USUARIO'), 'user-vehicles');
  assert.equal(parsePlatformViewTarget('?view=control', 'USUARIO'), 'control');
  assert.equal(parsePlatformViewTarget('?view=monitor', 'USUARIO'), 'monitor');
  assert.equal(parsePlatformViewTarget('?view=admin', 'USUARIO'), null);

  assert.equal(parsePlatformViewTarget('?view=guest', 'INVITADO'), 'guest');
  assert.equal(parsePlatformViewTarget('?view=control', 'INVITADO'), 'control');
  assert.equal(parsePlatformViewTarget('?view=monitor', 'INVITADO'), null);

  assert.equal(parsePlatformViewTarget('?view=https://evil.com', 'ADMIN'), null);
  assert.equal(parsePlatformViewTarget('?view=../secret', 'USUARIO'), null);
});

test('U1: buildPlatformViewUrl genera exclusivamente rutas relativas seguras', () => {
  assert.equal(buildPlatformViewUrl({ view: 'monitor', vehicleId: 1 }), './index.html?view=monitor&vehiculo=1');
  assert.equal(buildPlatformViewUrl({ view: 'mando', vehicleId: 2 }), './index.html?view=control&vehiculo=2');
  assert.equal(buildPlatformViewUrl({ view: 'guest' }), './index.html?view=guest');
  assert.equal(buildPlatformViewUrl({ view: 'invalida' }), './index.html');
  assert.ok(!buildPlatformViewUrl({ view: 'monitor', vehicleId: 1 }).startsWith('/'));
});
