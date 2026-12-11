/**
 * session-nav.js
 * Utilidades puras compartidas para navegación multipágina (./index.html <-> ./gemelo.html),
 * resolución de vehículo activo y formato seguro de estado de sesión.
 */

export const SELECTED_VEHICLE_STORAGE_KEY = 'iot_selected_vehicle_id';

export const ALLOWED_PLATFORM_VIEWS = Object.freeze({
  ANON: Object.freeze(['auth', 'guest']),
  ADMIN: Object.freeze(['admin', 'control', 'monitor']),
  USUARIO: Object.freeze(['user-vehicles', 'control', 'monitor']),
  INVITADO: Object.freeze(['guest', 'control']),
});

const ALL_VALID_PLATFORM_VIEWS = new Set(['auth', 'guest', 'user-vehicles', 'control', 'monitor', 'admin']);

/**
 * Valida con lista blanca estricta por rol el parámetro ?view= al navegar hacia ./index.html.
 * Normaliza 'mando' -> 'control' y rechaza valores externos o no autorizados para el rol.
 */
export function parsePlatformViewTarget(search = '', role = null) {
  try {
    const query = String(search || '').replace(/^\?/, '');
    if (!query) return null;
    const params = new URLSearchParams(query);
    let raw = String(params.get('view') || '').trim().toLowerCase();
    if (!raw) return null;
    if (raw === 'mando') raw = 'control';
    const roleKey = String(role || 'ANON').trim().toUpperCase();
    const allowed = ALLOWED_PLATFORM_VIEWS[roleKey] || ALLOWED_PLATFORM_VIEWS.ANON;
    return allowed.includes(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Construye una URL relativa segura hacia una vista de ./index.html (compatible con GitHub Pages).
 */
export function buildPlatformViewUrl({ view = null, vehicleId = null } = {}) {
  let normalizedView = String(view || '').trim().toLowerCase();
  if (normalizedView === 'mando') normalizedView = 'control';
  const safeView = ALL_VALID_PLATFORM_VIEWS.has(normalizedView) ? normalizedView : null;
  const validId = parsePositiveIntId(vehicleId);
  const params = new URLSearchParams();
  if (safeView) params.set('view', safeView);
  if (validId) params.set('vehiculo', String(validId));
  const qs = params.toString();
  return qs ? `./index.html?${qs}` : './index.html';
}

/**
 * Valida y convierte un identificador crudo en entero positivo, o null si no es válido.
 */
export function parsePositiveIntId(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/**
 * Construye siempre una URL relativa válida hacia ./gemelo.html (compatible con GitHub Pages en subruta).
 */
export function buildGemeloUrl(vehicleId = null) {
  const validId = parsePositiveIntId(vehicleId);
  return validId ? `./gemelo.html?vehiculo=${encodeURIComponent(String(validId))}` : './gemelo.html';
}

/**
 * Valida con lista blanca estricta el parámetro ?returnTo= para prevenir open redirects.
 * Solo acepta 'gemelo'.
 */
export function parseReturnToTarget(search = '') {
  try {
    const query = String(search || '').replace(/^\?/, '');
    if (!query) return null;
    const params = new URLSearchParams(query);
    const val = String(params.get('returnTo') || '').trim().toLowerCase();
    return val === 'gemelo' ? 'gemelo' : null;
  } catch {
    return null;
  }
}

/**
 * Construye URL relativa segura hacia el login único de la plataforma (./index.html?returnTo=gemelo...).
 */
export function buildPlatformLoginUrl({ returnTo = 'gemelo', vehicleId = null } = {}) {
  const safeTarget = String(returnTo || '').trim().toLowerCase() === 'gemelo' ? 'gemelo' : null;
  const validId = parsePositiveIntId(vehicleId);
  const params = new URLSearchParams();
  if (safeTarget) params.set('returnTo', safeTarget);
  if (validId) params.set('vehiculo', String(validId));
  const qs = params.toString();
  return qs ? `./index.html?${qs}` : './index.html';
}

/**
 * Devuelve la URL relativa a la que debe volver tras iniciar sesión en ./index.html, o null si no aplica.
 */
export function buildPostLoginRedirectUrl({ search = '', vehicleId = null } = {}) {
  if (parseReturnToTarget(search) !== 'gemelo') {
    return null;
  }
  return buildGemeloUrl(vehicleId);
}

/**
 * Resuelve el ID de vehículo objetivo según orden estricto de prioridad:
 *   1. Parámetro de URL ?vehiculo=<id>
 *   2. sessionStorage['iot_selected_vehicle_id'] (storedVehicleId)
 *   3. guestSession.id_vehiculo (INVITADO con reserva activa)
 *   4. Primera unidad operable en vehicles (preferencia activo !== false)
 *   5. fallbackId (1 por defecto)
 */
export function resolveTargetVehicleId({
  search = '',
  storedVehicleId = null,
  guestSession = null,
  vehicles = [],
  fallbackId = 1,
} = {}) {
  try {
    const query = String(search || '').replace(/^\?/, '');
    if (query) {
      const params = new URLSearchParams(query);
      const fromQuery = parsePositiveIntId(params.get('vehiculo'));
      if (fromQuery) return fromQuery;
    }
  } catch {
    // URLSearchParams no disponible o query malformada
  }

  const fromStorage = parsePositiveIntId(storedVehicleId);
  if (fromStorage) return fromStorage;

  const fromGuest = parsePositiveIntId(guestSession?.id_vehiculo);
  if (fromGuest) return fromGuest;

  if (Array.isArray(vehicles) && vehicles.length > 0) {
    const activeFirst = vehicles.find(
      (v) => v && v.activo !== false && v.activo !== 0 && parsePositiveIntId(v.id_vehiculo),
    );
    if (activeFirst) return parsePositiveIntId(activeFirst.id_vehiculo);

    const anyValid = vehicles.find((v) => v && parsePositiveIntId(v.id_vehiculo));
    if (anyValid) return parsePositiveIntId(anyValid.id_vehiculo);
  }

  return parsePositiveIntId(fallbackId) || 1;
}

/**
 * Calcula los segundos restantes de una sesión de invitado (0 si expiró o no existe).
 */
export function computeGuestRemainingSeconds(guestSession, nowMs = Date.now()) {
  if (!guestSession || typeof guestSession !== 'object') return 0;

  if (typeof guestSession.fecha_expiracion === 'string' && guestSession.fecha_expiracion.trim()) {
    const expMs = Date.parse(guestSession.fecha_expiracion);
    if (Number.isFinite(expMs)) {
      return Math.max(0, Math.ceil((expMs - nowMs) / 1000));
    }
  }

  const rawSec = Number(guestSession.segundos_restantes ?? guestSession.duracion_limite_seg ?? 0);
  if (!Number.isFinite(rawSec)) return 0;
  return Math.max(0, Math.floor(rawSec));
}

/**
 * Formatea segundos en mm:ss de forma determinista.
 */
export function formatCountdownMMSS(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/**
 * Formatea la etiqueta segura para la pastilla de sesión compartida (exclusivamente texto plano).
 */
export function formatSessionPillLabel(user) {
  if (!user || !user.rol) {
    return 'Visitante (DEMO)';
  }
  const rol = String(user.rol).trim().toUpperCase();
  const rawName = String(user.nombre || '').trim();
  const mailPrefix = String(user.correo || '').split('@')[0].trim();
  const baseName = rawName || mailPrefix || rol;
  const shortName = baseName.length > 18 ? `${baseName.slice(0, 17)}…` : baseName;
  return `${shortName} · ${rol}`;
}
