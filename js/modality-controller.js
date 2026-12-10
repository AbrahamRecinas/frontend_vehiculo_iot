/**
 * modality-controller.js
 * Controlador unificado y exclusivo de las 4 modalidades de entrada (SIN dependencias de DOM):
 *  1. joystick (4.1 — Joystick / Botonera táctil)
 *  2. vision   (5.1 — Visión por Computadora MediaPipe)
 *  3. sensors  (5.2 — Sensores Inerciales / Giroscopio)
 *  4. voice    (5.3 — Voz IA con confirmación explícita obligatoria)
 *
 * Garantías:
 * - Solo UNA modalidad puede estar activa a la vez.
 * - Al cambiar de modalidad: detiene limpiamente recursos previos (cámara/sensores/micrófono),
 *   descarta propuestas pendientes y emite 12 · DETENER.
 * - Centraliza todas las escrituras a través de un único adaptador (twinSync.requestCommand).
 * - En Voz IA, NUNCA ejecuta automáticamente una propuesta: exige confirmVoiceProposal() explícito.
 */

export const MODALITIES = Object.freeze({
  JOYSTICK: 'joystick',
  VISION: 'vision',
  SENSORS: 'sensors',
  VOICE: 'voice',
});

const VALID_MODALITIES = new Set(Object.values(MODALITIES));
const STOP_CODE = 12;

export class ModalityController {
  /**
   * @param {object} deps
   * @param {function} deps.dispatchCommand async (codigoFisico, opts) => object
   * @param {object} [deps.adapters] Mapa opcional { joystick, vision, sensors, voice } con { start?, stop }
   * @param {function} [deps.onStateChange] (snapshot) => void
   * @param {function} [deps.onLog] (level, message) => void
   * @param {function} [deps.now] () => number
   */
  constructor({
    dispatchCommand,
    adapters = {},
    initialModality = MODALITIES.JOYSTICK,
    onStateChange = () => {},
    onLog = () => {},
    now = () => Date.now(),
  } = {}) {
    if (typeof dispatchCommand !== 'function') {
      throw new Error('ModalityController requiere dispatchCommand(codigoFisico, opts).');
    }

    this._dispatchCommand = dispatchCommand;
    this._adapters = new Map();
    for (const [key, adapter] of Object.entries(adapters)) {
      if (VALID_MODALITIES.has(key) && adapter) {
        this._adapters.set(key, adapter);
      }
    }

    this._activeModality = VALID_MODALITIES.has(initialModality) ? initialModality : MODALITIES.JOYSTICK;
    this._onStateChange = onStateChange;
    this._onLog = onLog;
    this._now = now;

    this._pendingVoiceProposal = null;
    this._switchCount = 0;
  }

  get activeModality() {
    return this._activeModality;
  }

  get pendingVoiceProposal() {
    return this._pendingVoiceProposal ? { ...this._pendingVoiceProposal } : null;
  }

  registerAdapter(modality, adapter) {
    if (!VALID_MODALITIES.has(modality)) {
      throw new Error(`Modalidad no soportada: ${modality}`);
    }
    this._adapters.set(modality, adapter);
  }

  /**
   * Cambia de modalidad de manera exclusiva:
   * 1) Detiene limpiamente el adaptador de la modalidad anterior (cámara/sensores/micrófono).
   * 2) Cancela cualquier propuesta pendiente de Voz IA.
   * 3) Emite 12 · DETENER por el adaptador unificado.
   * 4) Activa la nueva modalidad.
   */
  async selectModality(nextModality) {
    if (!VALID_MODALITIES.has(nextModality)) {
      return { ok: false, reason: 'INVALID_MODALITY', activeModality: this._activeModality };
    }

    if (nextModality === this._activeModality) {
      return { ok: true, changed: false, activeModality: this._activeModality };
    }

    const previous = this._activeModality;
    const prevAdapter = this._adapters.get(previous);
    if (prevAdapter && typeof prevAdapter.stop === 'function') {
      try {
        await prevAdapter.stop();
      } catch (err) {
        this._onLog('warn', `Error deteniendo modalidad previa (${previous}): ${err?.message || err}`);
      }
    }

    // Limpiar propuesta de voz pendiente si existía
    this._pendingVoiceProposal = null;

    // Emitir 12 · DETENER obligatorio al cambiar de modalidad
    let stopResult = null;
    try {
      stopResult = await this._dispatchCommand(STOP_CODE, {
        source: `modality_switch:${previous}->${nextModality}`,
        esEmergencia: false,
      });
    } catch (err) {
      this._onLog('warn', `Error emitiendo DETENER (12) al cambiar modalidad: ${err?.message || err}`);
    }

    this._activeModality = nextModality;
    this._switchCount += 1;
    this._onLog('info', `Modalidad cambiada: ${previous} → ${nextModality} (DETENER 12 emitido).`);
    this._emit();

    return {
      ok: true,
      changed: true,
      previousModality: previous,
      activeModality: nextModality,
      stopResult,
    };
  }

  /**
   * Despacha un comando proveniente de una modalidad.
   * - Rechaza si la modalidad emisora NO es la modalidad activa (excepto emergencia global).
   * - En Voz IA, rechaza cualquier envío directo sin confirmación explícita.
   */
  async dispatchFromModality(modality, codigoFisico, opts = {}) {
    const code = Number(codigoFisico);
    if (modality !== this._activeModality) {
      return {
        ok: false,
        reason: 'INACTIVE_MODALITY_BLOCKED',
        activeModality: this._activeModality,
        attemptedModality: modality,
      };
    }

    if (modality === MODALITIES.VOICE && opts.voiceConfirmed !== true && code !== STOP_CODE) {
      return {
        ok: false,
        reason: 'VOICE_CONFIRMATION_REQUIRED',
        message: 'La modalidad Voz IA exige confirmación explícita del usuario antes de ejecutar.',
      };
    }

    return this._dispatchCommand(code, {
      ...opts,
      source: modality,
    });
  }

  /**
   * Registra una propuesta devuelta por POST /voice/interpret sin ejecutarla automáticamente.
   */
  stageVoiceProposal(rawProposal) {
    if (this._activeModality !== MODALITIES.VOICE) {
      return { ok: false, reason: 'VOICE_NOT_ACTIVE', proposal: null };
    }

    if (!rawProposal || typeof rawProposal !== 'object') {
      this._pendingVoiceProposal = null;
      this._emit();
      return { ok: false, reason: 'INVALID_PROPOSAL', proposal: null };
    }

    const codigo = Number(rawProposal.codigo);
    const valido = Boolean(rawProposal.valido) && Number.isInteger(codigo) && codigo >= 1 && codigo <= 14;

    const staged = {
      valido,
      codigo: valido ? codigo : null,
      nombre_comando: String(rawProposal.nombre_comando || (valido ? `Comando ${codigo}` : 'Rechazado')),
      transcripcion: String(rawProposal.transcripcion || ''),
      duracion_ms: Math.max(0, Number(rawProposal.duracion_ms) || 0),
      motivo_rechazo: rawProposal.motivo_rechazo ? String(rawProposal.motivo_rechazo) : null,
      proveedor: String(rawProposal.proveedor || 'ia'),
      latencia_ms: Math.max(0, Number(rawProposal.latencia_ms) || 0),
      stagedAtMs: this._now(),
      confirmed: false,
    };

    this._pendingVoiceProposal = valido ? staged : null;
    this._emit();

    return {
      ok: valido,
      reason: valido ? 'AWAITING_CONFIRMATION' : (staged.motivo_rechazo || 'PROPOSAL_REJECTED'),
      proposal: staged,
    };
  }

  /**
   * Única vía autorizada para ejecutar la propuesta pendiente de Voz IA tras clic explícito de confirmación.
   */
  async confirmVoiceProposal() {
    if (this._activeModality !== MODALITIES.VOICE) {
      return { ok: false, reason: 'VOICE_NOT_ACTIVE' };
    }
    if (!this._pendingVoiceProposal || !this._pendingVoiceProposal.valido) {
      return { ok: false, reason: 'NO_PENDING_PROPOSAL', message: 'No hay propuesta de voz válida pendiente.' };
    }

    const proposal = { ...this._pendingVoiceProposal, confirmed: true };
    this._pendingVoiceProposal = null;
    this._emit();

    const dispatchRes = await this.dispatchFromModality(MODALITIES.VOICE, proposal.codigo, {
      voiceConfirmed: true,
      durationMs: proposal.duracion_ms > 0 ? proposal.duracion_ms : undefined,
      isTimedCommand: proposal.duracion_ms > 0,
      esEmergencia: proposal.codigo === STOP_CODE,
    });

    return {
      ok: Boolean(dispatchRes?.ok),
      proposal,
      dispatchResult: dispatchRes,
    };
  }

  cancelVoiceProposal() {
    const had = Boolean(this._pendingVoiceProposal);
    this._pendingVoiceProposal = null;
    if (had) {
      this._onLog('info', 'Propuesta de Voz IA cancelada manualmente.');
    }
    this._emit();
    return { cancelled: had };
  }

  /**
   * Paro global prioritario (12 · DETENER) disponible desde cualquier modalidad.
   */
  async emergencyStop(reason = 'EMERGENCY_BUTTON') {
    this._pendingVoiceProposal = null;
    const res = await this._dispatchCommand(STOP_CODE, {
      source: reason,
      esEmergencia: true,
    });
    this._emit();
    return res;
  }

  /**
   * Detiene todos los adaptadores de hardware (cámara, sensores, micrófono) al salir o perder foco.
   */
  async stopAllModalities() {
    this._pendingVoiceProposal = null;
    for (const [name, adapter] of this._adapters.entries()) {
      if (adapter && typeof adapter.stop === 'function') {
        try {
          await adapter.stop();
        } catch (err) {
          this._onLog('warn', `Error deteniendo ${name}: ${err?.message || err}`);
        }
      }
    }
    this._emit();
  }

  _emit() {
    this._onStateChange(this.getSnapshot());
  }

  getSnapshot() {
    return {
      activeModality: this._activeModality,
      pendingVoiceProposal: this.pendingVoiceProposal,
      switchCount: this._switchCount,
    };
  }
}

export function createModalityController(deps) {
  return new ModalityController(deps);
}
