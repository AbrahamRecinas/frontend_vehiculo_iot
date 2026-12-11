import test from 'node:test';
import assert from 'node:assert/strict';

import { createTwinMotionEngine } from '../js/twin-motion.js';
import { createTwinSync, maskUrlToken, SYNC_STAGES, TWIN_MODES } from '../js/twin-sync.js';

test('Aislamiento estricto en DEMO: cero peticiones REST de movimiento y simulación local inmediata', async () => {
  const motion = createTwinMotionEngine();
  const restCalls = [];

  const sync = createTwinSync({
    motionEngine: motion,
    sendRestMovement: async (payload) => {
      restCalls.push(payload);
      return { ok: true, status: 201, data: { id_historial: 10 } };
    },
  });

  assert.equal(sync.mode, TWIN_MODES.DEMO);
  assert.equal(sync.armed, false);

  const r1 = await sync.requestCommand(1);
  assert.equal(r1.ok, true);
  assert.equal(r1.restCalled, false);
  assert.equal(restCalls.length, 0, 'DEMO jamás debe invocar REST de movimiento');
  assert.equal(motion.getSnapshot().activeCode, 1);

  const r2 = await sync.requestCommand(9);
  assert.equal(r2.ok, true);
  assert.equal(restCalls.length, 0);
  assert.equal(motion.getSnapshot().aux.lightsOn, true);
});

test('Modo REAL: inicia DESARMADO y exige evento WSS válido para mover el gemelo 3D (NO mueve en click ni HTTP 200)', async () => {
  let clock = 10000;
  const motion = createTwinMotionEngine();
  const restCalls = [];

  const sync = createTwinSync({
    motionEngine: motion,
    now: () => clock,
    sendRestMovement: async (payload) => {
      restCalls.push(payload);
      return { ok: true, status: 201, data: { id_historial: 501, id_comando: payload.idComando } };
    },
  });

  sync.setMode(TWIN_MODES.REAL);
  assert.equal(sync.armed, false, 'REAL debe iniciar DESARMADO por defecto');

  // Intento estando desarmado -> rechazado sin REST
  const blocked = await sync.requestCommand(1);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'DISARMED');
  assert.equal(restCalls.length, 0);

  // Armar sin conectividad -> bloqueado
  assert.equal(sync.setArmed(true).ok, false);

  // Habilitar JWT + API + WSS y armar explícitamente
  sync.setConnectivity({ authenticated: true, apiOnline: true, wsConnected: true });
  assert.equal(sync.setArmed(true).ok, true);

  // Enviar comando 1 por REST -> HTTP 201 aceptado, pero el gemelo NO debe moverse aún
  const res = await sync.requestCommand(1);
  assert.equal(res.ok, true);
  assert.equal(res.restCalled, true);
  assert.equal(restCalls.length, 1);
  assert.equal(sync.getSnapshot().syncStage, SYNC_STAGES.ACEPTADO_HTTP);
  assert.equal(motion.getSnapshot().activeCode, 12, 'El gemelo NO debe moverse al clic ni al HTTP 201');
  assert.equal(motion.getSnapshot().tracks.v, 0);

  // Llega evento WSS válido para vehículo #1 -> ahora SÍ anima el gemelo 3D y mide latencia
  clock = 10050;
  const wsRes = sync.handleWsEvent(
    {
      evento: 'MOVIMIENTO_INDIVIDUAL',
      id_vehiculo: 1,
      id_historial: 501,
      codigo_fisico: 1,
      duracion_ms: 850,
      timestamp: 10045,
    },
    clock,
  );
  assert.equal(wsRes.applied, true);
  assert.equal(motion.getSnapshot().activeCode, 1);
  assert.ok(motion.getSnapshot().tracks.v > 0);
  assert.equal(sync.getSnapshot().syncStage, SYNC_STAGES.POSE_ESTIMADA);

  clock = 10068;
  const latency = sync.markFrameRendered(clock);
  assert.equal(latency, 18);
});

test('WSS: filtrado por vehicle_id, deduplicación, rechazo de obsoletos y reconexión sin replay', async () => {
  let clock = 20000;
  let stateFetched = 0;
  const motion = createTwinMotionEngine();
  const sync = createTwinSync({
    motionEngine: motion,
    vehicleId: 1,
    now: () => clock,
    fetchVehicleState: async () => {
      stateFetched += 1;
      return { ok: true, data: { ultimo_comando: 12 } };
    },
  });

  sync.setConnectivity({ authenticated: true, apiOnline: true, wsConnected: true });
  sync.setMode(TWIN_MODES.REAL);
  sync.setArmed(true);

  // 1. Filtrado estricto por vehicle_id (ignorar unidad #2)
  const wrongVeh = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 2,
    id_historial: 900,
    codigo_fisico: 1,
    timestamp: 20001,
  });
  assert.equal(wrongVeh.applied, false);
  assert.equal(wrongVeh.reason, 'VEHICLE_ID_MISMATCH');
  assert.equal(motion.getSnapshot().activeCode, 12);

  // 2. Evento válido unidad #1
  const valid = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 1,
    id_historial: 901,
    codigo_fisico: 3,
    timestamp: 20010,
  });
  assert.equal(valid.applied, true);
  assert.equal(motion.getSnapshot().activeCode, 3);

  // 3. Deduplicación del mismo id_historial
  const dup = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 1,
    id_historial: 901,
    codigo_fisico: 3,
    timestamp: 20010,
  });
  assert.equal(dup.applied, false);
  assert.equal(dup.reason, 'DUPLICATE_EVENT');

  // 4. Evento obsoleto (timestamp anterior al último aceptado)
  const stale = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 1,
    id_historial: 902,
    codigo_fisico: 2,
    timestamp: 19950,
  });
  assert.equal(stale.applied, false);
  assert.equal(stale.reason, 'STALE_OUT_OF_ORDER');

  // 5. Reconexión WSS: consulta estado, marca Pose desconocida y bloquea replay de órdenes antiguas
  clock = 25000;
  await sync.handleWsReconnected(clock);
  assert.equal(stateFetched, 1);
  assert.equal(sync.getSnapshot().syncStage, SYNC_STAGES.POSE_DESCONOCIDA);
  assert.equal(motion.getSnapshot().activeCode, 12);

  const oldAfterReconnect = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 1,
    id_historial: 905,
    codigo_fisico: 1,
    timestamp: 24500,
  });
  assert.equal(oldAfterReconnect.applied, false);
  assert.equal(oldAfterReconnect.reason, 'STALE_BEFORE_RECONNECT');

  // Evento nuevo posterior a reconexión SÍ entra
  const freshAfterReconnect = sync.handleWsEvent({
    evento: 'MOVIMIENTO_INDIVIDUAL',
    id_vehiculo: 1,
    id_historial: 906,
    codigo_fisico: 5,
    timestamp: 25100,
  });
  assert.equal(freshAfterReconnect.applied, true);
  assert.equal(motion.getSnapshot().activeCode, 5);
});

test('Caída de WSS / visibilitychange: desarma, detiene local y envía DETENER (12) solo si hay red', async () => {
  let online = true;
  const restCalls = [];
  const motion = createTwinMotionEngine();

  const sync = createTwinSync({
    motionEngine: motion,
    isOnline: () => online,
    sendRestMovement: async (payload) => {
      restCalls.push(payload);
      return { ok: true, status: 201, data: { id_historial: 700 } };
    },
  });

  sync.setConnectivity({ authenticated: true, apiOnline: true, wsConnected: true });
  sync.setMode(TWIN_MODES.REAL);
  sync.setArmed(true);

  // Caso 1: con red -> desarma y solicita 12 por REST
  const discOnline = await sync.handleSafetyDisconnect('VISIBILITY_HIDDEN');
  assert.equal(sync.armed, false);
  assert.equal(discOnline.stopRequested, true);
  assert.equal(restCalls.length, 1);
  assert.equal(restCalls[0].codigoFisico, 12);

  // Caso 2: sin conectividad -> desarma, NO llama REST y NO afirma paro físico
  sync.setConnectivity({ authenticated: true, apiOnline: true, wsConnected: true });
  sync.setArmed(true);
  online = false;
  const discOffline = await sync.handleSafetyDisconnect('WSS_DROPPED');
  assert.equal(sync.armed, false);
  assert.equal(discOffline.stopRequested, false);
  assert.equal(restCalls.length, 1, 'Sin conectividad no debe enviar petición ni afirmar paro físico');
  assert.match(discOffline.notice, /NO se afirma paro físico/i);
});

test('Enmascaramiento estricto de ?token=*** en URLs WSS', () => {
  const raw = 'wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=eyJhbGciOiJIUzI1NiJ9.secret&foo=1';
  const masked = maskUrlToken(raw);
  assert.equal(masked, 'wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=***&foo=1');
  assert.ok(!masked.includes('secret'));
});

test('U4: comandos inactivos o restringidos para INVITADO se bloquean en REAL, nunca en DEMO y nunca DETENER (12)', async () => {
  const motion = createTwinMotionEngine();
  const restCalls = [];
  const sync = createTwinSync({
    motionEngine: motion,
    sendRestMovement: async (payload) => {
      restCalls.push(payload);
      return { ok: true, status: 201, data: { id_historial: 801 } };
    },
  });

  sync.setCatalog([
    { id_comando: 1, codigo_fisico: 1, nombre: 'AVANZAR', activo: 0, permitido_invitado: 1 },
    { id_comando: 5, codigo_fisico: 5, nombre: 'ALZAR_PALA', activo: 1, permitido_invitado: 0 },
    { id_comando: 12, codigo_fisico: 12, nombre: 'DETENER', activo: 0, permitido_invitado: 0 },
  ]);

  // En DEMO todos los comandos permanecen siempre libres (0 REST)
  assert.equal(sync.isCommandAllowed(1, { role: 'USUARIO' }).allowed, true);
  assert.equal(sync.isCommandAllowed(5, { role: 'INVITADO' }).allowed, true);
  const demoRes = await sync.requestCommand(1, { role: 'USUARIO' });
  assert.equal(demoRes.ok, true);
  assert.equal(demoRes.restCalled, false);
  assert.equal(restCalls.length, 0);

  // En REAL armado: comando inactivo bloqueado localmente (0 REST)
  sync.setConnectivity({ authenticated: true, apiOnline: true, wsConnected: true });
  sync.setMode(TWIN_MODES.REAL);
  sync.setArmed(true);

  const blockedAdmin = await sync.requestCommand(1, { role: 'USUARIO' });
  assert.equal(blockedAdmin.ok, false);
  assert.equal(blockedAdmin.reason, 'COMANDO_INACTIVO');
  assert.equal(blockedAdmin.restCalled, false);
  assert.equal(restCalls.length, 0);

  // En REAL armado como INVITADO: comando con permitido_invitado=0 bloqueado localmente
  const blockedGuest = await sync.requestCommand(5, { role: 'INVITADO' });
  assert.equal(blockedGuest.ok, false);
  assert.equal(blockedGuest.reason, 'GUEST_RESTRICTED');
  assert.equal(blockedGuest.restCalled, false);
  assert.equal(restCalls.length, 0);

  // DETENER (12) JAMÁS se bloquea aunque el catálogo viniera con activo: 0
  assert.equal(sync.isCommandAllowed(12, { role: 'INVITADO' }).allowed, true);
  const stopRes = await sync.requestCommand(12, { role: 'INVITADO' });
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.restCalled, true);
  assert.equal(restCalls.length, 1);
  assert.equal(restCalls[0].codigoFisico, 12);
});
