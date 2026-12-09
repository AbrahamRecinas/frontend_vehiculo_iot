/**
 * Gestor de captura de micrófono y visualización de onda en tiempo real (portado de Práctica 5.3).
 * - Solo solicita getUserMedia({ audio: true }) desde clic explícito del usuario.
 * - Corte automático a 8 s, validación de tamaño <= 2 MB y liberación total de tracks/AudioContext.
 */

export const VOICE_AUDIO_LIMITS = Object.freeze({
  MAX_RECORDING_SECONDS: 8,
  MAX_AUDIO_BYTES: 2 * 1024 * 1024,
});

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/mp4',
  'audio/wav',
];

export function selectSupportedAudioMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const mime of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export class AudioCaptureManager {
  constructor({
    maxSeconds = VOICE_AUDIO_LIMITS.MAX_RECORDING_SECONDS,
    maxBytes = VOICE_AUDIO_LIMITS.MAX_AUDIO_BYTES,
    onWaveform = () => {},
    onProgress = () => {},
    onAutoStop = () => {},
  } = {}) {
    this._maxSeconds = maxSeconds;
    this._maxBytes = maxBytes;
    this._onWaveform = onWaveform;
    this._onProgress = onProgress;
    this._onAutoStop = onAutoStop;

    this._stream = null;
    this._recorder = null;
    this._audioContext = null;
    this._analyser = null;
    this._sourceNode = null;
    this._chunks = [];
    this._mimeType = '';
    this._startedAt = 0;
    this._rafId = null;
    this._autoStopTimer = null;
    this._cancelled = false;
    this._stopPromiseResolve = null;
    this._stopPromiseReject = null;
    this._recording = false;
  }

  get isRecording() {
    return this._recording;
  }

  static checkSupport() {
    const hasSecureContext = typeof window !== 'undefined' ? window.isSecureContext : false;
    const hasGetUserMedia = Boolean(
      typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function',
    );
    const hasMediaRecorder = typeof MediaRecorder !== 'undefined';
    const preferredMime = selectSupportedAudioMime();

    return {
      supported: hasGetUserMedia && hasMediaRecorder,
      hasSecureContext,
      hasGetUserMedia,
      hasMediaRecorder,
      preferredMime,
    };
  }

  async start() {
    if (this._recording) {
      throw new Error('Ya hay una grabación en curso.');
    }

    const support = AudioCaptureManager.checkSupport();
    if (!support.supported) {
      const err = new Error('Este navegador o contexto no soporta captura de audio (MediaRecorder / getUserMedia).');
      err.code = 'MIC_UNSUPPORTED';
      throw err;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      const denied = error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError';
      const noDevice = error?.name === 'NotFoundError' || error?.name === 'DevicesNotFoundError';
      const wrapped = new Error(
        denied
          ? 'Permiso de micrófono denegado. Habilítalo o usa el texto de prueba.'
          : noDevice
            ? 'No se detectó micrófono. Usa el texto de prueba.'
            : `No se pudo acceder al micrófono (${error?.name || 'Error'}).`,
      );
      wrapped.code = denied ? 'MIC_PERMISSION_DENIED' : noDevice ? 'MIC_NOT_FOUND' : 'MIC_ERROR';
      throw wrapped;
    }

    this._stream = stream;
    this._chunks = [];
    this._cancelled = false;
    this._mimeType = selectSupportedAudioMime();

    try {
      const recorderOptions = this._mimeType ? { mimeType: this._mimeType } : undefined;
      this._recorder = new MediaRecorder(stream, recorderOptions);
      if (!this._mimeType && this._recorder.mimeType) {
        this._mimeType = this._recorder.mimeType;
      }
    } catch (error) {
      this.cleanup();
      throw new Error(`Error inicializando MediaRecorder: ${error?.message || error}`);
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this._audioContext = new AudioCtx();
        this._analyser = this._audioContext.createAnalyser();
        this._analyser.fftSize = 2048;
        this._analyser.smoothingTimeConstant = 0.78;
        this._sourceNode = this._audioContext.createMediaStreamSource(stream);
        this._sourceNode.connect(this._analyser);
      }
    } catch {
      // Continuar grabación incluso si AnalyserNode no está disponible
    }

    this._recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this._chunks.push(event.data);
      }
    };

    this._recorder.onerror = (event) => {
      const err = new Error(event?.error?.message || 'Error durante la grabación de audio.');
      const reject = this._stopPromiseReject;
      this.cleanup();
      if (reject) reject(err);
    };

    this._recorder.onstop = () => {
      const elapsedSec = Math.min(this._maxSeconds, (performance.now() - this._startedAt) / 1000);
      const wasCancelled = this._cancelled;
      const mimeType = this._mimeType || 'audio/webm';
      const chunks = this._chunks.slice();
      const resolve = this._stopPromiseResolve;
      const reject = this._stopPromiseReject;

      this.cleanup();

      if (wasCancelled) {
        if (resolve) {
          resolve({ cancelled: true, blob: null, mimeType, durationSeconds: elapsedSec, sizeBytes: 0 });
        }
        return;
      }

      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size === 0) {
        const err = new Error('La grabación quedó vacía. Intenta hablar más cerca del micrófono.');
        err.code = 'AUDIO_EMPTY';
        if (reject) reject(err);
        return;
      }

      if (blob.size > this._maxBytes) {
        const err = new Error(
          `El audio grabado (${(blob.size / (1024 * 1024)).toFixed(2)} MB) excede el máximo permitido de 2 MB.`,
        );
        err.code = 'AUDIO_TOO_LARGE';
        if (reject) reject(err);
        return;
      }

      if (resolve) {
        resolve({
          cancelled: false,
          blob,
          mimeType: blob.type || mimeType,
          durationSeconds: Number(Math.max(0.1, elapsedSec).toFixed(2)),
          sizeBytes: blob.size,
        });
      }
    };

    this._startedAt = performance.now();
    this._recording = true;
    this._recorder.start(200);
    this._startWaveformLoop();

    this._autoStopTimer = setTimeout(() => {
      if (this._recording) {
        this.stop()
          .then((result) => {
            if (!result.cancelled) this._onAutoStop(result);
          })
          .catch((error) => {
            this._onAutoStop({ error });
          });
      }
    }, this._maxSeconds * 1000);

    return { mimeType: this._mimeType || 'audio/webm' };
  }

  stop() {
    if (!this._recording || !this._recorder) {
      return Promise.resolve({ cancelled: true, blob: null, mimeType: '', durationSeconds: 0, sizeBytes: 0 });
    }

    return new Promise((resolve, reject) => {
      this._stopPromiseResolve = resolve;
      this._stopPromiseReject = reject;
      this._recording = false;

      if (this._autoStopTimer) {
        clearTimeout(this._autoStopTimer);
        this._autoStopTimer = null;
      }

      if (this._recorder.state !== 'inactive') {
        this._recorder.stop();
      } else {
        this.cleanup();
        resolve({ cancelled: true, blob: null, mimeType: '', durationSeconds: 0, sizeBytes: 0 });
      }
    });
  }

  cancel() {
    this._cancelled = true;
    if (!this._recording || !this._recorder) {
      this.cleanup();
      return Promise.resolve({ cancelled: true });
    }
    return this.stop();
  }

  cleanup() {
    this._recording = false;

    if (this._autoStopTimer) {
      clearTimeout(this._autoStopTimer);
      this._autoStopTimer = null;
    }

    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    if (this._sourceNode) {
      try { this._sourceNode.disconnect(); } catch { /* noop */ }
      this._sourceNode = null;
    }

    if (this._analyser) {
      try { this._analyser.disconnect(); } catch { /* noop */ }
      this._analyser = null;
    }

    if (this._audioContext) {
      const ctx = this._audioContext;
      this._audioContext = null;
      if (ctx.state !== 'closed') {
        ctx.close().catch(() => {});
      }
    }

    if (this._stream) {
      for (const track of this._stream.getTracks()) {
        try { track.stop(); } catch { /* noop */ }
      }
      this._stream = null;
    }

    this._recorder = null;
    this._chunks = [];
    this._stopPromiseResolve = null;
    this._stopPromiseReject = null;
    this._onWaveform(null, 0);
  }

  _startWaveformLoop() {
    const bufferLength = this._analyser ? this._analyser.fftSize : 0;
    const dataArray = bufferLength ? new Uint8Array(bufferLength) : null;

    const tick = () => {
      if (!this._recording) return;
      const elapsedSec = Math.min(this._maxSeconds, (performance.now() - this._startedAt) / 1000);
      this._onProgress(elapsedSec, this._maxSeconds);

      if (this._analyser && dataArray) {
        this._analyser.getByteTimeDomainData(dataArray);
        let sumSq = 0;
        for (let i = 0; i < dataArray.length; i += 1) {
          const normalized = (dataArray[i] - 128) / 128;
          sumSq += normalized * normalized;
        }
        const rms = Math.sqrt(sumSq / dataArray.length);
        this._onWaveform(dataArray, rms);
      }

      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);
  }
}
