import test from 'node:test';
import assert from 'node:assert/strict';

import { createModalityController, MODALITIES } from '../js/modality-controller.js';

test('Selección exclusiva entre las 4 modalidades: detiene adaptador previo y emite 12 · DETENER en cada cambio', async () => {
  const dispatched = [];
  const stoppedAdapters = [];

  const controller = createModalityController({
    initialModality: MODALITIES.JOYSTICK,
    dispatchCommand: async (code, opts) => {
      dispatched.push({ code, opts });
      return { ok: true, code };
    },
    adapters: {
      joystick: { stop: () => stoppedAdapters.push('joystick') },
      vision: { stop: () => stoppedAdapters.push('vision') },
      sensors: { stop: () => stoppedAdapters.push('sensors') },
      voice: { stop: () => stoppedAdapters.push('voice') },
    },
  });

  // joystick -> vision
  await controller.selectModality(MODALITIES.VISION);
  assert.equal(controller.activeModality, MODALITIES.VISION);
  assert.deepEqual(stoppedAdapters, ['joystick']);
  assert.equal(dispatched[0].code, 12);

  // Bloqueo de modalidad inactiva (joystick ya no puede despachar)
  const blocked = await controller.dispatchFromModality(MODALITIES.JOYSTICK, 1);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'INACTIVE_MODALITY_BLOCKED');

  // vision -> sensors
  await controller.selectModality(MODALITIES.SENSORS);
  assert.equal(controller.activeModality, MODALITIES.SENSORS);
  assert.deepEqual(stoppedAdapters, ['joystick', 'vision']);
  assert.equal(dispatched[1].code, 12);

  // sensors -> voice
  await controller.selectModality(MODALITIES.VOICE);
  assert.equal(controller.activeModality, MODALITIES.VOICE);
  assert.deepEqual(stoppedAdapters, ['joystick', 'vision', 'sensors']);
  assert.equal(dispatched[2].code, 12);

  // voice -> joystick
  await controller.selectModality(MODALITIES.JOYSTICK);
  assert.equal(controller.activeModality, MODALITIES.JOYSTICK);
  assert.deepEqual(stoppedAdapters, ['joystick', 'vision', 'sensors', 'voice']);
  assert.equal(dispatched[3].code, 12);
});

test('Voz IA: confirmación explícita obligatoria (nunca ejecuta sin confirmVoiceProposal)', async () => {
  const dispatched = [];
  const controller = createModalityController({
    initialModality: MODALITIES.VOICE,
    dispatchCommand: async (code, opts) => {
      dispatched.push({ code, opts });
      return { ok: true, code };
    },
  });

  // Intento directo sin confirmación explícita -> rechazado
  const unconfirmed = await controller.dispatchFromModality(MODALITIES.VOICE, 5);
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.reason, 'VOICE_CONFIRMATION_REQUIRED');
  assert.equal(dispatched.length, 0);

  // Al recibir propuesta de /voice/interpret -> queda en espera, 0 envíos automáticos
  const staged = controller.stageVoiceProposal({
    valido: true,
    transcripcion: 'alza la pala',
    codigo: 5,
    nombre_comando: 'Alzar pala',
    duracion_ms: 900,
    proveedor: 'groq',
    latencia_ms: 210,
  });
  assert.equal(staged.ok, true);
  assert.equal(staged.reason, 'AWAITING_CONFIRMATION');
  assert.equal(dispatched.length, 0, 'stageVoiceProposal nunca debe ejecutar automáticamente');

  // Cancelación descarta sin ejecutar
  controller.cancelVoiceProposal();
  assert.equal(controller.pendingVoiceProposal, null);
  assert.equal(dispatched.length, 0);

  // Nueva propuesta y confirmación explícita -> ejecuta UNA sola vez
  controller.stageVoiceProposal({
    valido: true,
    transcripcion: 'avanza adelante',
    codigo: 1,
    nombre_comando: 'Avanzar',
    duracion_ms: 850,
    proveedor: 'gemini',
    latencia_ms: 195,
  });

  const confirmed = await controller.confirmVoiceProposal();
  assert.equal(confirmed.ok, true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].code, 1);
  assert.equal(dispatched[0].opts.durationMs, 850);

  // Segundo clic en confirmar no duplica envío
  const second = await controller.confirmVoiceProposal();
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'NO_PENDING_PROPOSAL');
  assert.equal(dispatched.length, 1);
});

test('Cambiar de modalidad desde Voz IA cancela propuesta pendiente y emite DETENER (12)', async () => {
  const dispatched = [];
  const controller = createModalityController({
    initialModality: MODALITIES.VOICE,
    dispatchCommand: async (code, opts) => {
      dispatched.push({ code, opts });
      return { ok: true, code };
    },
  });

  controller.stageVoiceProposal({
    valido: true,
    transcripcion: 'retrocede',
    codigo: 2,
    nombre_comando: 'Retroceder',
    duracion_ms: 800,
    proveedor: 'groq',
    latencia_ms: 150,
  });
  assert.ok(controller.pendingVoiceProposal);

  await controller.selectModality(MODALITIES.JOYSTICK);
  assert.equal(controller.pendingVoiceProposal, null);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].code, 12);
});
