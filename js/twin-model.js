/**
 * twin-model.js
 * Escena Three.js PBR y modelo 3D articulado de la excavadora RC escala 1:64 (MOD-GRUA-12F).
 *
 * Envolvente real declarada (metros, y = 0 sobre suelo, frente hacia +Z):
 * - Largo total pose de trabajo: 0.170 m (17.0 cm)
 * - Ancho total (borde a borde de orugas): 0.045 m (4.5 cm)
 * - Altura total (punto alto del brazo en pose neutra): 0.080 m (8.0 cm)
 *
 * Jerarquía cinemática estricta (pivotes en centros reales de pasadores mecánicos):
 * excavator_root -> chassis -> (track_left, track_right, turret_pivot)
 *   turret_pivot -> (cab, boom_pivot)
 *   boom_pivot -> stick_pivot -> bucket_pivot
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GEOMETRY_M } from './twin-motion.js';

const DEG2RAD = Math.PI / 180;

export const CAMERA_PRESETS = Object.freeze({
  iso45: Object.freeze({ label: '45°', offset: [0.19, 0.135, 0.21] }),
  front: Object.freeze({ label: 'Frente', offset: [0.0, 0.072, 0.255] }),
  back: Object.freeze({ label: 'Atrás', offset: [0.0, 0.075, -0.255] }),
  left: Object.freeze({ label: 'Izquierda', offset: [0.255, 0.075, 0.025] }),
  right: Object.freeze({ label: 'Derecha', offset: [-0.255, 0.075, 0.025] }),
  top: Object.freeze({ label: 'Superior', offset: [0.001, 0.29, 0.015] }),
});

function createTrackTreadTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1b1e24';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Eslabones y garras metálicas repetibles horizontalmente
  const links = 16;
  const step = canvas.width / links;
  for (let i = 0; i < links; i += 1) {
    const x = i * step;
    ctx.fillStyle = '#2b303a';
    ctx.fillRect(x + 2, 4, step - 4, canvas.height - 8);

    ctx.fillStyle = '#3b4250';
    ctx.fillRect(x + 4, 8, 3, canvas.height - 16);

    ctx.fillStyle = '#111318';
    ctx.fillRect(x, 0, 2, canvas.height);

    // Pernos laterales del eslabón
    ctx.fillStyle = '#525b6d';
    ctx.fillRect(x + step * 0.45, 6, 3, 6);
    ctx.fillRect(x + step * 0.45, canvas.height - 12, 3, 6);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3.2, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Calcomanía lateral "970" con etiqueta TOP y triángulo amarillo de advertencia.
 */
function createDecal970Texture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Fondo amarillo industrial
  ctx.fillStyle = '#e5a11c';
  ctx.fillRect(0, 0, 512, 256);

  // Franja oscura inferior estilo maquinaria
  ctx.fillStyle = '#1f2329';
  ctx.fillRect(0, 198, 512, 34);
  ctx.fillStyle = '#d97706';
  ctx.fillRect(0, 192, 512, 6);

  // Rejilla lateral trasera negra (a la izquierda en el costado trasero)
  ctx.fillStyle = '#191d23';
  ctx.fillRect(24, 34, 138, 140);
  ctx.fillStyle = '#313742';
  for (let y = 44; y < 166; y += 14) {
    ctx.fillRect(34, y, 118, 6);
  }

  // Etiqueta TOP
  ctx.fillStyle = '#111827';
  ctx.fillRect(192, 28, 86, 34);
  ctx.fillStyle = '#f8fafc';
  ctx.font = '900 24px system-ui, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TOP', 235, 46);

  // Número 970 grande y nítido
  ctx.fillStyle = '#14171d';
  ctx.font = '900 96px system-ui, Arial Black, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('970', 186, 132);

  // Triángulo amarillo de advertencia con borde negro y signo !
  const tx = 442;
  const ty = 58;
  ctx.beginPath();
  ctx.moveTo(tx, ty - 28);
  ctx.lineTo(tx + 30, ty + 24);
  ctx.lineTo(tx - 30, ty + 24);
  ctx.closePath();
  ctx.fillStyle = '#facc15';
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#111827';
  ctx.stroke();

  ctx.fillStyle = '#111827';
  ctx.font = '900 28px system-ui, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('!', tx, ty + 8);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Calcomanía "TRUCK" (negro con detalle rojo) para los laterales del brazo principal.
 */
function createDecalTruckTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#e5a11c';
  ctx.fillRect(0, 0, 512, 128);

  // Detalle rojo dinámico lateral
  ctx.fillStyle = '#dc2626';
  ctx.beginPath();
  ctx.moveTo(26, 22);
  ctx.lineTo(106, 22);
  ctx.lineTo(86, 106);
  ctx.lineTo(14, 106);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(40, 54, 42, 16);

  // Texto TRUCK en negro sólido con acento rojo inferior
  ctx.fillStyle = '#111318';
  ctx.font = 'italic 900 72px system-ui, Arial Black, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('TRUCK', 122, 62);

  ctx.fillStyle = '#dc2626';
  ctx.fillRect(122, 98, 344, 10);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Crea un cilindro hidráulico articulado (barril negro + vástago cromado) con 2 anclajes reales.
 */
function createHydraulicPiston(barrelRadius, rodRadius, barrelRatio = 0.56) {
  const group = new THREE.Group();
  group.name = 'hydraulic_piston';

  const barrelMat = new THREE.MeshStandardMaterial({
    color: 0x171a20,
    metalness: 0.45,
    roughness: 0.42,
  });
  const rodMat = new THREE.MeshStandardMaterial({
    color: 0xdbe2ea,
    metalness: 0.9,
    roughness: 0.16,
  });
  const collarMat = new THREE.MeshStandardMaterial({
    color: 0x374151,
    metalness: 0.65,
    roughness: 0.3,
  });

  // Geometrías unitarias alineadas sobre +Z para escalar limpiamente con lookAt()
  const barrelGeo = new THREE.CylinderGeometry(barrelRadius, barrelRadius, 1, 12);
  barrelGeo.rotateX(Math.PI / 2);
  barrelGeo.translate(0, 0, 0.5);

  const rodGeo = new THREE.CylinderGeometry(rodRadius, rodRadius, 1, 10);
  rodGeo.rotateX(Math.PI / 2);
  rodGeo.translate(0, 0, 0.5);

  const collarGeo = new THREE.CylinderGeometry(barrelRadius * 1.18, barrelRadius * 1.18, 0.0024, 12);
  collarGeo.rotateX(Math.PI / 2);

  const barrelMesh = new THREE.Mesh(barrelGeo, barrelMat);
  const rodMesh = new THREE.Mesh(rodGeo, rodMat);
  const collarMesh = new THREE.Mesh(collarGeo, collarMat);

  barrelMesh.castShadow = true;
  rodMesh.castShadow = true;

  group.add(barrelMesh, rodMesh, collarMesh);

  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();

  function update(anchorA, anchorB) {
    anchorA.getWorldPosition(pA);
    anchorB.getWorldPosition(pB);
    const dist = Math.max(pA.distanceTo(pB), 0.004);
    group.position.copy(pA);
    group.lookAt(pB);

    const barrelLen = dist * barrelRatio;
    barrelMesh.scale.set(1, 1, barrelLen);
    collarMesh.position.set(0, 0, barrelLen);
    rodMesh.position.set(0, 0, barrelLen * 0.45);
    rodMesh.scale.set(1, 1, Math.max(0.002, dist - barrelLen * 0.45));
  }

  return { group, update };
}

function createTrackAssembly(name, treadTexture) {
  const trackGroup = new THREE.Group();
  trackGroup.name = name;

  const L = GEOMETRY_M.trackLength; // 0.068
  const W = GEOMETRY_M.trackWidth;  // 0.011
  const H = GEOMETRY_M.trackHeight; // 0.018
  const R = H * 0.48;               // Radio extremos de oruga (~0.00864)
  const coreL = L - 2 * R;          // Tramo recto (~0.0507)

  const rubberMat = new THREE.MeshStandardMaterial({
    color: 0x262b33,
    map: treadTexture,
    roughness: 0.84,
    metalness: 0.14,
  });

  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x16191f,
    roughness: 0.62,
    metalness: 0.42,
  });

  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0x4b5563,
    roughness: 0.4,
    metalness: 0.72,
  });

  // Banda superior e inferior y extremos redondeados
  const beltCenter = new THREE.Mesh(new THREE.BoxGeometry(W, H, coreL), rubberMat);
  beltCenter.castShadow = true;
  beltCenter.receiveShadow = true;
  trackGroup.add(beltCenter);

  const endWheelGeo = new THREE.CylinderGeometry(R, R, W, 16);
  endWheelGeo.rotateZ(Math.PI / 2);

  const frontWheel = new THREE.Mesh(endWheelGeo, rubberMat);
  frontWheel.position.set(0, 0, coreL / 2);
  frontWheel.castShadow = true;
  trackGroup.add(frontWheel);

  const rearWheel = new THREE.Mesh(endWheelGeo, rubberMat);
  rearWheel.position.set(0, 0, -coreL / 2);
  rearWheel.castShadow = true;
  trackGroup.add(rearWheel);

  // Bastidor metálico interno sobresaliendo sutilmente a los costados
  const sideBeam = new THREE.Mesh(new THREE.BoxGeometry(W + 0.0012, H * 0.56, coreL * 0.92), frameMat);
  trackGroup.add(sideBeam);

  // Rueda motriz trasera y rueda guía delantera
  const hubGeo = new THREE.CylinderGeometry(R * 0.64, R * 0.64, W + 0.0022, 12);
  hubGeo.rotateZ(Math.PI / 2);

  const frontHub = new THREE.Mesh(hubGeo, wheelMat);
  frontHub.position.set(0, 0, coreL / 2);
  trackGroup.add(frontHub);

  const rearHub = new THREE.Mesh(hubGeo, wheelMat);
  rearHub.position.set(0, 0, -coreL / 2);
  trackGroup.add(rearHub);

  // 4 rodillos inferiores + 2 superiores
  const rollerGeo = new THREE.CylinderGeometry(0.0024, 0.0024, W + 0.002, 10);
  rollerGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 4; i += 1) {
    const z = -coreL * 0.34 + (i * (coreL * 0.68)) / 3;
    const roller = new THREE.Mesh(rollerGeo, wheelMat);
    roller.position.set(0, -H * 0.22, z);
    trackGroup.add(roller);
  }
  for (let i = 0; i < 2; i += 1) {
    const z = -coreL * 0.2 + i * (coreL * 0.4);
    const roller = new THREE.Mesh(rollerGeo, wheelMat);
    roller.position.set(0, H * 0.22, z);
    trackGroup.add(roller);
  }

  return trackGroup;
}

export class ExcavatorDigitalTwinViewer {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.container
   * @param {function} opts.getMotionSnapshot () => snapshot de TwinMotionEngine
   * @param {function} [opts.stepMotion] (deltaSec) => snapshot
   * @param {function} [opts.onFrameRendered] ({ fps, nowMs }) => void
   * @param {function} [opts.onError] (err) => void
   */
  constructor({
    container,
    getMotionSnapshot,
    stepMotion = null,
    onFrameRendered = () => {},
    onError = () => {},
  }) {
    this._container = container;
    this._getMotionSnapshot = getMotionSnapshot;
    this._stepMotion = stepMotion;
    this._onFrameRendered = onFrameRendered;
    this._onError = onError;

    this._renderer = null;
    this._scene = null;
    this._camera = null;
    this._controls = null;
    this._resizeObserver = null;
    this._rafId = null;
    this._running = false;
    this._disposed = false;

    this._lastFrameTs = 0;
    this._fpsSmoothed = 60;
    this._fpsEmitCounter = 0;

    // Transición suave de cámara
    this._cameraAnim = null;

    // Referencias cinemáticas y visuales
    this._nodes = {};
    this._textures = {};
    this._pistons = [];
    this._materials = {};

    this._init();
  }

  _init() {
    try {
      const width = Math.max(this._container.clientWidth || 640, 260);
      const height = Math.max(this._container.clientHeight || 420, 220);

      this._scene = new THREE.Scene();
      this._scene.background = new THREE.Color(0x0b1120);
      this._scene.fog = new THREE.Fog(0x0b1120, 0.85, 2.2);

      this._camera = new THREE.PerspectiveCamera(40, width / height, 0.005, 10);
      this._camera.position.set(...CAMERA_PRESETS.iso45.offset);

      this._renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
      });
      this._renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this._renderer.setSize(width, height, false);
      this._renderer.shadowMap.enabled = true;
      this._renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this._renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this._renderer.toneMappingExposure = 1.12;
      this._renderer.outputColorSpace = THREE.SRGBColorSpace;

      this._renderer.domElement.className = 'twin-canvas';
      this._renderer.domElement.setAttribute('aria-label', 'Gemelo Digital 3D interactivo Grúa RC IoT');
      this._container.appendChild(this._renderer.domElement);

      this._controls = new OrbitControls(this._camera, this._renderer.domElement);
      this._controls.enableDamping = true;
      this._controls.dampingFactor = 0.08;
      this._controls.minDistance = 0.11;
      this._controls.maxDistance = 0.95;
      this._controls.maxPolarAngle = Math.PI / 2 - 0.02;
      this._controls.target.set(0, 0.036, 0.02);
      this._controls.update();

      this._setupLights();
      this._setupEnvironment();
      this._buildExcavator();

      // Sincronizar pose inicial inmediatamente
      this.applySnapshot(this._getMotionSnapshot());

      if (typeof ResizeObserver !== 'undefined') {
        this._resizeObserver = new ResizeObserver(() => {
          if (this._resizeRafId) cancelAnimationFrame(this._resizeRafId);
          this._resizeRafId = requestAnimationFrame(() => {
            this._resizeRafId = null;
            this._handleResize();
          });
        });
        this._resizeObserver.observe(this._container);
      }
      this._onWindowResize = () => this._handleResize();
      window.addEventListener('resize', this._onWindowResize);

      this.start();
    } catch (err) {
      this._onError(err);
    }
  }

  _setupLights() {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95);
    hemi.position.set(0, 0.8, 0);
    this._scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff7ed, 2.0);
    key.position.set(0.32, 0.55, 0.36);
    key.castShadow = true;
    key.shadow.mapSize.width = 1024;
    key.shadow.mapSize.height = 1024;
    key.shadow.camera.near = 0.05;
    key.shadow.camera.far = 1.8;
    const d = 0.45;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    key.shadow.bias = -0.0004;
    this._scene.add(key);

    const rim = new THREE.DirectionalLight(0x60a5fa, 0.72);
    rim.position.set(-0.35, 0.28, -0.35);
    this._scene.add(rim);
  }

  _setupEnvironment() {
    // Plano suelo y = 0 receptor de sombras
    const groundGeo = new THREE.PlaneGeometry(2.4, 2.4);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.92,
      metalness: 0.05,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    ground.receiveShadow = true;
    this._scene.add(ground);

    // Cuadrícula métrica fina: 0.01 m (1 cm) sobre 1.0 m x 1.0 m (100 divisiones)
    const minorGrid = new THREE.GridHelper(1.0, 100, 0x1e293b, 0x162033);
    minorGrid.position.y = 0.0002;
    this._scene.add(minorGrid);

    // Cuadrícula métrica principal: 0.10 m (10 cm) sobre 1.0 m x 1.0 m (10 divisiones)
    const majorGrid = new THREE.GridHelper(1.0, 10, 0x38bdf8, 0x26354d);
    majorGrid.position.y = 0.0004;
    this._scene.add(majorGrid);

    // Indicador discreto de origen / frente (+Z) sobre el suelo
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42 });
    const arrowCone = new THREE.Mesh(new THREE.ConeGeometry(0.006, 0.016, 4), arrowMat);
    arrowCone.rotation.x = Math.PI / 2;
    arrowCone.position.set(0, 0.001, 0.155);
    this._scene.add(arrowCone);
  }

  _buildExcavator() {
    // Materiales PBR industriales
    const yellowMat = new THREE.MeshStandardMaterial({
      color: 0xe5a11c,
      roughness: 0.34,
      metalness: 0.26,
    });
    const graphiteMat = new THREE.MeshStandardMaterial({
      color: 0x2c3036,
      roughness: 0.72,
      metalness: 0.25,
    });
    const blackMatteMat = new THREE.MeshStandardMaterial({
      color: 0x181b21,
      roughness: 0.78,
      metalness: 0.22,
    });
    const cabWhiteMat = new THREE.MeshStandardMaterial({
      color: 0xe8eaed,
      roughness: 0.38,
      metalness: 0.12,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.12,
      metalness: 0.65,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x6b7280,
      metalness: 0.72,
      roughness: 0.35,
    });
    const pinMat = new THREE.MeshStandardMaterial({
      color: 0x9ca3af,
      metalness: 0.85,
      roughness: 0.25,
    });
    const cabLedMat = new THREE.MeshStandardMaterial({
      color: 0xfffbeb,
      emissive: 0xfef08a,
      emissiveIntensity: 0.08,
      roughness: 0.2,
      metalness: 0.1,
    });
    const powerLedMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 1.4,
      roughness: 0.25,
    });

    this._materials.cabLed = cabLedMat;
    this._materials.powerLed = powerLedMat;

    // Texturas procedurales CanvasTexture
    const treadLeftTex = createTrackTreadTexture();
    const treadRightTex = createTrackTreadTexture();
    const decal970Tex = createDecal970Texture();
    const decalTruckTex = createDecalTruckTexture();
    this._textures = { treadLeftTex, treadRightTex, decal970Tex, decalTruckTex };

    const decal970Mat = new THREE.MeshStandardMaterial({
      map: decal970Tex,
      roughness: 0.36,
      metalness: 0.22,
    });
    const decalTruckMat = new THREE.MeshStandardMaterial({
      map: decalTruckTex,
      roughness: 0.36,
      metalness: 0.22,
    });

    // === 1. excavator_root ===
    const root = new THREE.Group();
    root.name = 'excavator_root';
    this._scene.add(root);

    // === 2. chassis ===
    const chassis = new THREE.Group();
    chassis.name = 'chassis';
    root.add(chassis);

    const halfL = GEOMETRY_M.trackSeparationL / 2; // 0.017 m
    const trackY = GEOMETRY_M.trackHeight / 2;     // 0.009 m (apoyadas exactamente en y = 0)

    // Orugas izquierda (+X) y derecha (-X) mirando hacia +Z
    const trackLeft = createTrackAssembly('track_left', treadLeftTex);
    trackLeft.position.set(halfL, trackY, 0);
    chassis.add(trackLeft);

    const trackRight = createTrackAssembly('track_right', treadRightTex);
    trackRight.position.set(-halfL, trackY, 0);
    chassis.add(trackRight);

    // Puente central negro mate conectando ambas orugas
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.007, 0.044), blackMatteMat);
    bridge.position.set(0, 0.0115, 0);
    bridge.castShadow = true;
    bridge.receiveShadow = true;
    chassis.add(bridge);

    // Travesaños de eje
    const axleGeo = new THREE.BoxGeometry(0.032, 0.0045, 0.008);
    const frontAxle = new THREE.Mesh(axleGeo, blackMatteMat);
    frontAxle.position.set(0, 0.009, 0.016);
    const rearAxle = new THREE.Mesh(axleGeo, blackMatteMat);
    rearAxle.position.set(0, 0.009, -0.016);
    chassis.add(frontAxle, rearAxle);

    // Anillo de giro superior (slew ring)
    const slewRing = new THREE.Mesh(new THREE.CylinderGeometry(0.0135, 0.0145, 0.006, 24), graphiteMat);
    slewRing.position.set(0, 0.0175, 0);
    slewRing.castShadow = true;
    chassis.add(slewRing);

    // Indicador LED de energía en chasis (13 Encender / 14 Apagar)
    const powerLed = new THREE.Mesh(new THREE.SphereGeometry(0.0018, 10, 10), powerLedMat);
    powerLed.position.set(0, 0.012, 0.023);
    chassis.add(powerLed);

    // === 3. turret_pivot (centro real del anillo de giro en y = 0.020) ===
    const turretPivot = new THREE.Group();
    turretPivot.name = 'turret_pivot';
    turretPivot.position.set(0, 0.020, 0);
    chassis.add(turretPivot);

    // Plataforma base amarilla (0.072 × 0.042 × 0.006)
    const deck = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.006, 0.072), yellowMat);
    deck.position.set(0, 0.003, -0.008);
    deck.castShadow = true;
    deck.receiveShadow = true;
    turretPivot.add(deck);

    // Carrocería trasera amarilla/ocre (con calcomanías 970 + TOP + triángulo a ambos costados)
    const bodySideMaterials = [
      decal970Mat, // +X (izquierda)
      decal970Mat, // -X (derecha)
      graphiteMat, // +Y (techo)
      blackMatteMat, // -Y
      yellowMat,   // +Z (frente)
      yellowMat,   // -Z (trasera)
    ];
    const rearBody = new THREE.Mesh(new THREE.BoxGeometry(0.041, 0.020, 0.044), bodySideMaterials);
    rearBody.position.set(0, 0.0155, -0.020);
    rearBody.castShadow = true;
    rearBody.receiveShadow = true;
    turretPivot.add(rearBody);

    // Contrapeso trasero curvo/biselado gris grafito
    const counterweight = new THREE.Mesh(new THREE.BoxGeometry(0.040, 0.016, 0.008), graphiteMat);
    counterweight.position.set(0, 0.013, -0.043);
    counterweight.castShadow = true;
    turretPivot.add(counterweight);

    // Cubierta superior motor gris grafito mate (#2c3036) con ventilación en relieve
    const hood = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.0045, 0.036), graphiteMat);
    hood.position.set(0, 0.0272, -0.022);
    hood.castShadow = true;
    turretPivot.add(hood);

    for (let i = 0; i < 4; i += 1) {
      const louver = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.0014, 0.0024), blackMatteMat);
      louver.position.set(0, 0.0298, -0.011 - i * 0.0065);
      turretPivot.add(louver);
    }

    // Tubo de escape trasero
    const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.0016, 0.0018, 0.012, 8), blackMatteMat);
    exhaust.position.set(-0.012, 0.032, -0.031);
    turretPivot.add(exhaust);

    // Consola frontal derecha donde se apoya el brazo (lado -X)
    const frontRightDeck = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.012, 0.024), yellowMat);
    frontRightDeck.position.set(-0.010, 0.011, 0.012);
    frontRightDeck.castShadow = true;
    turretPivot.add(frontRightDeck);

    // Soportes / orejas del pasador del brazo principal
    const earGeo = new THREE.BoxGeometry(0.0022, 0.012, 0.012);
    const earL = new THREE.Mesh(earGeo, yellowMat);
    earL.position.set(0.0015, 0.012, 0.020);
    const earR = new THREE.Mesh(earGeo, yellowMat);
    earR.position.set(-0.0095, 0.012, 0.020);
    turretPivot.add(earL, earR);

    // === 4. cab (hija de turret_pivot, frente-izquierda +X) ===
    const cab = new THREE.Group();
    cab.name = 'cab';
    cab.position.set(0.0105, 0.006, 0.009);
    turretPivot.add(cab);

    const cabBase = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.011, 0.031), cabWhiteMat);
    cabBase.position.set(0, 0.0055, 0);
    cabBase.castShadow = true;
    cab.add(cabBase);

    const cabUpper = new THREE.Mesh(new THREE.BoxGeometry(0.0195, 0.0155, 0.029), glassMat);
    cabUpper.position.set(0, 0.0185, -0.0005);
    cabUpper.castShadow = true;
    cab.add(cabUpper);

    // Pilares y techo blanco/gris claro de cabina
    const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(0.0205, 0.0032, 0.031), cabWhiteMat);
    cabRoof.position.set(0, 0.0272, 0);
    cabRoof.castShadow = true;
    cab.add(cabRoof);

    const pillarGeo = new THREE.BoxGeometry(0.0022, 0.016, 0.0022);
    const pillarPositions = [
      [0.0092, 0.0185, 0.0135],
      [-0.0092, 0.0185, 0.0135],
      [0.0092, 0.0185, -0.0135],
      [-0.0092, 0.0185, -0.0135],
    ];
    for (const [px, py, pz] of pillarPositions) {
      const p = new THREE.Mesh(pillarGeo, cabWhiteMat);
      p.position.set(px, py, pz);
      cab.add(p);
    }

    // Rejilla protectora frontal negra sobre parabrisas
    for (let i = 0; i < 4; i += 1) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.0185, 0.001, 0.0012), blackMatteMat);
      bar.position.set(0, 0.0125 + i * 0.0038, 0.0152);
      cab.add(bar);
    }
    const guardSideL = new THREE.Mesh(new THREE.BoxGeometry(0.0012, 0.014, 0.0014), blackMatteMat);
    guardSideL.position.set(0.009, 0.018, 0.0152);
    const guardSideR = new THREE.Mesh(new THREE.BoxGeometry(0.0012, 0.014, 0.0014), blackMatteMat);
    guardSideR.position.set(-0.009, 0.018, 0.0152);
    cab.add(guardSideL, guardSideR);

    // LED superior emisivo funcional en el techo de cabina (9 · Luces)
    const ledHousing = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.0028, 0.0045), blackMatteMat);
    ledHousing.position.set(0, 0.0298, 0.011);
    const ledLens = new THREE.Mesh(new THREE.BoxGeometry(0.0046, 0.002, 0.0012), cabLedMat);
    ledLens.position.set(0, 0.0298, 0.0135);
    cab.add(ledHousing, ledLens);

    // Haz sutil y luz puntual vinculada al código 9 · Luces
    const headLight = new THREE.PointLight(0xfef08a, 0, 0.24, 1.8);
    headLight.position.set(0, 0.032, 0.022);
    cab.add(headLight);

    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beamCone = new THREE.Mesh(new THREE.ConeGeometry(0.020, 0.068, 16, 1, true), beamMat);
    beamCone.rotation.x = -Math.PI / 2 + 0.16;
    beamCone.position.set(0, 0.025, 0.048);
    cab.add(beamCone);

    // Onda concéntrica temporal sobre cabina (10 · Sonido)
    const soundRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const soundRing = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.0095, 28), soundRingMat);
    soundRing.rotation.x = -Math.PI / 2;
    soundRing.position.set(0, 0.038, 0);
    soundRing.visible = false;
    cab.add(soundRing);

    // Anclajes de los pistones del brazo principal en la plataforma
    const turretBoomCylAnchorL = new THREE.Object3D();
    turretBoomCylAnchorL.position.set(0.0015, 0.007, 0.024);
    const turretBoomCylAnchorR = new THREE.Object3D();
    turretBoomCylAnchorR.position.set(-0.0095, 0.007, 0.024);
    turretPivot.add(turretBoomCylAnchorL, turretBoomCylAnchorR);

    // === 5. boom_pivot (pasador real en el frente de la plataforma) ===
    const boomPivot = new THREE.Group();
    boomPivot.name = 'boom_pivot';
    boomPivot.position.set(-0.004, 0.012, 0.020);
    turretPivot.add(boomPivot);

    // Pasador metálico en origen de boom_pivot
    const mainPinGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 0.0135, 12);
    mainPinGeo.rotateZ(Math.PI / 2);
    const boomBasePin = new THREE.Mesh(mainPinGeo, pinMat);
    boomPivot.add(boomBasePin);

    // Perfil del brazo principal (0.074 m entre pasadores, con ligero codo superior y calcomanía TRUCK)
    const boomLen = GEOMETRY_M.boomLength; // 0.074
    const boomSideMaterials = [
      decalTruckMat, // +X
      decalTruckMat, // -X
      yellowMat,
      yellowMat,
      yellowMat,
      yellowMat,
    ];
    const boomLowerSeg = new THREE.Mesh(new THREE.BoxGeometry(0.0085, 0.0105, boomLen * 0.56), boomSideMaterials);
    boomLowerSeg.position.set(0, 0.0038, boomLen * 0.27);
    boomLowerSeg.rotation.x = -0.14;
    boomLowerSeg.castShadow = true;
    boomPivot.add(boomLowerSeg);

    const boomUpperSeg = new THREE.Mesh(new THREE.BoxGeometry(0.0078, 0.0088, boomLen * 0.52), yellowMat);
    boomUpperSeg.position.set(0, 0.0036, boomLen * 0.74);
    boomUpperSeg.rotation.x = 0.14;
    boomUpperSeg.castShadow = true;
    boomPivot.add(boomUpperSeg);

    // Nervadura superior de refuerzo del brazo
    const boomRib = new THREE.Mesh(new THREE.BoxGeometry(0.0098, 0.0022, boomLen * 0.44), graphiteMat);
    boomRib.position.set(0, 0.0086, boomLen * 0.44);
    boomPivot.add(boomRib);

    // Anclajes en el brazo principal para pistones (elevación + brazo secundario)
    const boomLiftAnchorL = new THREE.Object3D();
    boomLiftAnchorL.position.set(0.0052, 0.001, boomLen * 0.42);
    const boomLiftAnchorR = new THREE.Object3D();
    boomLiftAnchorR.position.set(-0.0052, 0.001, boomLen * 0.42);
    const boomStickCylAnchor = new THREE.Object3D();
    boomStickCylAnchor.position.set(0, 0.0105, boomLen * 0.46);
    boomPivot.add(boomLiftAnchorL, boomLiftAnchorR, boomStickCylAnchor);

    // === 6. stick_pivot (pasador real en el extremo del brazo principal) ===
    const stickPivot = new THREE.Group();
    stickPivot.name = 'stick_pivot';
    stickPivot.position.set(0, 0, boomLen);
    boomPivot.add(stickPivot);

    const stickBasePin = new THREE.Mesh(mainPinGeo, pinMat);
    stickPivot.add(stickBasePin);

    const stickLen = GEOMETRY_M.stickLength; // 0.044
    const stickMain = new THREE.Mesh(new THREE.BoxGeometry(0.0068, 0.0076, stickLen), yellowMat);
    stickMain.position.set(0, 0, stickLen * 0.5);
    stickMain.castShadow = true;
    stickPivot.add(stickMain);

    // Brazo superior de anclaje detrás del pasador del stick (para pistón del stick)
    const stickTail = new THREE.Mesh(new THREE.BoxGeometry(0.0064, 0.0065, 0.011), yellowMat);
    stickTail.position.set(0, 0.0045, -0.004);
    stickTail.castShadow = true;
    stickPivot.add(stickTail);

    const stickCylTarget = new THREE.Object3D();
    stickCylTarget.position.set(0, 0.0075, -0.0075);
    const stickBucketCylAnchor = new THREE.Object3D();
    stickBucketCylAnchor.position.set(0, 0.0065, stickLen * 0.18);
    stickPivot.add(stickCylTarget, stickBucketCylAnchor);

    // === 7. bucket_pivot (pasador real en el extremo del brazo secundario) ===
    const bucketPivot = new THREE.Group();
    bucketPivot.name = 'bucket_pivot';
    bucketPivot.position.set(0, 0, stickLen);
    stickPivot.add(bucketPivot);

    const bucketPinGeo = new THREE.CylinderGeometry(0.0019, 0.0019, 0.012, 12);
    bucketPinGeo.rotateZ(Math.PI / 2);
    const bucketPin = new THREE.Mesh(bucketPinGeo, pinMat);
    bucketPivot.add(bucketPin);

    // Cucharón de acero gris metálico (0.026 × 0.022 × 0.020 m) con 5 dientes diferenciados
    const bW = GEOMETRY_M.bucketWidth;  // 0.022
    const bL = GEOMETRY_M.bucketLength; // 0.026
    const bH = GEOMETRY_M.bucketHeight; // 0.020
    const wallT = 0.0022;

    const bucketBody = new THREE.Group();
    bucketBody.name = 'bucket_mesh_group';
    bucketPivot.add(bucketBody);

    // Orejas de montaje
    const bEarL = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.008, 0.009), steelMat);
    bEarL.position.set(0.0045, 0.001, 0.003);
    const bEarR = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.008, 0.009), steelMat);
    bEarR.position.set(-0.0045, 0.001, 0.003);
    bucketBody.add(bEarL, bEarR);

    // Placa trasera y fondo curvo facetado
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(bW, wallT, bL * 0.68), steelMat);
    backWall.position.set(0, -0.003, bL * 0.34);
    backWall.castShadow = true;
    bucketBody.add(backWall);

    const curvedBend = new THREE.Mesh(new THREE.BoxGeometry(bW, wallT, bH * 0.52), steelMat);
    curvedBend.position.set(0, -0.009, bL * 0.68);
    curvedBend.rotation.x = 0.62;
    curvedBend.castShadow = true;
    bucketBody.add(curvedBend);

    const scoopLip = new THREE.Mesh(new THREE.BoxGeometry(bW, wallT, bL * 0.62), steelMat);
    scoopLip.position.set(0, -bH * 0.72, bL * 0.45);
    scoopLip.rotation.x = 0.08;
    scoopLip.castShadow = true;
    bucketBody.add(scoopLip);

    // Costados izquierdo y derecho del cucharón
    const cheekGeo = new THREE.BoxGeometry(wallT, bH * 0.72, bL * 0.72);
    const cheekL = new THREE.Mesh(cheekGeo, steelMat);
    cheekL.position.set(bW / 2 - wallT / 2, -bH * 0.42, bL * 0.42);
    cheekL.castShadow = true;
    const cheekR = new THREE.Mesh(cheekGeo, steelMat);
    cheekR.position.set(-bW / 2 + wallT / 2, -bH * 0.42, bL * 0.42);
    cheekR.castShadow = true;
    bucketBody.add(cheekL, cheekR);

    // 5 dientes diferenciados de excavación en el borde cortante
    const toothGeo = new THREE.ConeGeometry(0.0015, 0.0058, 4);
    toothGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 5; i += 1) {
      const tx = -bW * 0.40 + (i * (bW * 0.80)) / 4;
      const tooth = new THREE.Mesh(toothGeo, pinMat);
      tooth.position.set(tx, -bH * 0.75, bL * 0.12);
      tooth.castShadow = true;
      bucketBody.add(tooth);
    }

    const bucketCylTarget = new THREE.Object3D();
    bucketCylTarget.position.set(0, 0.006, 0.005);
    bucketPivot.add(bucketCylTarget);

    // === 8. Pistones hidráulicos dinámicos (en escena global para lookAt directo en coordenadas mundo) ===
    const pistonBoomL = createHydraulicPiston(0.0021, 0.0012, 0.56);
    const pistonBoomR = createHydraulicPiston(0.0021, 0.0012, 0.56);
    const pistonStick = createHydraulicPiston(0.0022, 0.0013, 0.54);
    const pistonBucket = createHydraulicPiston(0.0019, 0.0011, 0.55);

    this._scene.add(pistonBoomL.group, pistonBoomR.group, pistonStick.group, pistonBucket.group);
    this._pistons = [
      { piston: pistonBoomL, from: turretBoomCylAnchorL, to: boomLiftAnchorL },
      { piston: pistonBoomR, from: turretBoomCylAnchorR, to: boomLiftAnchorR },
      { piston: pistonStick, from: boomStickCylAnchor, to: stickCylTarget },
      { piston: pistonBucket, from: stickBucketCylAnchor, to: bucketCylTarget },
    ];

    this._nodes = {
      root,
      chassis,
      trackLeft,
      trackRight,
      turretPivot,
      cab,
      boomPivot,
      stickPivot,
      bucketPivot,
      headLight,
      beamCone,
      soundRing,
      soundRingMat,
    };
  }

  /**
   * Aplica un snapshot del TwinMotionEngine a todos los pivotes, orugas, pistones, luces y onda de sonido.
   */
  applySnapshot(snapshot) {
    if (!snapshot || !this._nodes.root) return;

    const { pose, tracks, joints, aux } = snapshot;

    // 1. Pose de chasis sobre suelo y = 0
    this._nodes.root.position.set(pose.x, 0, pose.z);
    this._nodes.root.rotation.y = pose.headingRad;

    // 2. Desplazamiento animado de eslabones de orugas
    const treadScale = 14.5;
    this._textures.treadLeftTex.offset.x = -(tracks.leftOffsetM * treadScale) % 1;
    this._textures.treadRightTex.offset.x = -(tracks.rightOffsetM * treadScale) % 1;

    // 3. Articulaciones jerárquicas:
    // - turret_pivot: en eje Y vertical (3 derecha < 0 horario desde +Y; 4 izquierda > 0 antihorario desde +Y)
    // - boom/stick/bucket: rotación X negativa eleva +Z hacia +Y
    this._nodes.turretPivot.rotation.y = Number.isFinite(joints.turretRad)
      ? joints.turretRad
      : joints.turretDeg * DEG2RAD;
    this._nodes.boomPivot.rotation.x = -joints.boomDeg * DEG2RAD;
    this._nodes.stickPivot.rotation.x = -joints.stickDeg * DEG2RAD;
    this._nodes.bucketPivot.rotation.x = -joints.bucketDeg * DEG2RAD;

    // 4. Actualizar matrices mundo antes de orientar pistones hidráulicos
    this._nodes.root.updateMatrixWorld(true);
    for (const item of this._pistons) {
      item.piston.update(item.from, item.to);
    }

    // 5. LED emisivo superior de cabina (9 · Luces)
    const lightsOn = Boolean(aux.lightsOn && aux.poweredOn);
    this._materials.cabLed.emissiveIntensity = lightsOn ? 3.2 : 0.08;
    this._nodes.headLight.intensity = lightsOn ? 0.55 : 0;
    this._nodes.beamCone.material.opacity = lightsOn ? 0.18 : 0;

    // 6. Indicador de energía (13 Encender / 14 Apagar)
    if (aux.poweredOn) {
      this._materials.powerLed.color.setHex(0x22c55e);
      this._materials.powerLed.emissive.setHex(0x22c55e);
      this._materials.powerLed.emissiveIntensity = 1.5;
    } else {
      this._materials.powerLed.color.setHex(0x64748b);
      this._materials.powerLed.emissive.setHex(0x334155);
      this._materials.powerLed.emissiveIntensity = 0.25;
    }

    // 7. Pulso concéntrico visual de sonido (10 · Sonido)
    if (aux.soundPulseSec > 0) {
      const p = aux.soundPulseProgress;
      this._nodes.soundRing.visible = true;
      const scale = 1 + p * 4.5;
      this._nodes.soundRing.scale.set(scale, scale, 1);
      this._nodes.soundRing.position.y = 0.036 + p * 0.026;
      this._nodes.soundRingMat.opacity = Math.max(0, (1 - p) * 0.85);
    } else {
      this._nodes.soundRing.visible = false;
      this._nodes.soundRingMat.opacity = 0;
    }
  }

  /**
   * Cambia a una de las 6 vistas de cámara predefinidas (solo afecta cámara, nunca al vehículo).
   */
  setCameraPreset(presetKey = 'iso45') {
    const preset = CAMERA_PRESETS[presetKey] || CAMERA_PRESETS.iso45;
    if (!this._camera || !this._controls || !this._nodes.root) return;

    const rootPos = this._nodes.root.position;
    const targetEnd = new THREE.Vector3(rootPos.x, 0.036, rootPos.z + 0.015);
    const posEnd = new THREE.Vector3(
      rootPos.x + preset.offset[0],
      preset.offset[1],
      rootPos.z + preset.offset[2],
    );

    this._cameraAnim = {
      startMs: performance.now(),
      durationMs: 360,
      posStart: this._camera.position.clone(),
      posEnd,
      targetStart: this._controls.target.clone(),
      targetEnd,
    };
  }

  /**
   * Restablece únicamente la cámara a 45° (Reset visual — no afecta al vehículo físico).
   */
  resetCameraView() {
    this.setCameraPreset('iso45');
  }

  /**
   * Devuelve la lista de nodos jerárquicos nombrados para verificación e inspección.
   */
  getHierarchySummary() {
    return Object.keys(this._nodes);
  }

  _handleResize() {
    if (this._disposed || !this._renderer || !this._camera || !this._container) return;
    const width = Math.max(this._container.clientWidth || 300, 200);
    const height = Math.max(this._container.clientHeight || 240, 180);
    this._camera.aspect = width / height;
    this._camera.updateProjectionMatrix();
    this._renderer.setSize(width, height, false);
  }

  start() {
    if (this._running || this._disposed) return;
    this._running = true;
    this._lastFrameTs = performance.now();
    this._rafId = requestAnimationFrame((ts) => this._tick(ts));
  }

  stop() {
    this._running = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _tick(nowMs) {
    if (!this._running || this._disposed) return;
    this._rafId = requestAnimationFrame((ts) => this._tick(ts));

    const rawDeltaSec = (nowMs - this._lastFrameTs) / 1000;
    this._lastFrameTs = nowMs;

    if (rawDeltaSec > 0 && rawDeltaSec < 0.5) {
      const instantFps = 1 / rawDeltaSec;
      this._fpsSmoothed = this._fpsSmoothed * 0.88 + instantFps * 0.12;
    }

    // Avanzar cinemática pura (con delta acotado internamente <= 0.05 s)
    const snapshot = typeof this._stepMotion === 'function'
      ? this._stepMotion(rawDeltaSec)
      : this._getMotionSnapshot();

    this.applySnapshot(snapshot);

    // Interpolar cámara si hay transición activa
    if (this._cameraAnim) {
      const t = Math.min(1, (nowMs - this._cameraAnim.startMs) / this._cameraAnim.durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      this._camera.position.lerpVectors(this._cameraAnim.posStart, this._cameraAnim.posEnd, ease);
      this._controls.target.lerpVectors(this._cameraAnim.targetStart, this._cameraAnim.targetEnd, ease);
      if (t >= 1) {
        this._cameraAnim = null;
      }
    }

    this._controls.update();
    this._renderer.render(this._scene, this._camera);

    this._fpsEmitCounter += 1;
    this._onFrameRendered({
      fps: Math.round(this._fpsSmoothed),
      nowMs: Date.now(),
      shouldUpdateHud: this._fpsEmitCounter % 12 === 0,
      snapshot,
    });
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this.stop();

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._onWindowResize) {
      window.removeEventListener('resize', this._onWindowResize);
    }

    if (this._controls) {
      this._controls.dispose();
    }

    if (this._scene) {
      this._scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else if (obj.material) {
          obj.material.dispose();
        }
      });
    }

    Object.values(this._textures).forEach((tex) => tex?.dispose?.());

    if (this._renderer) {
      this._renderer.dispose();
      if (this._renderer.domElement && this._renderer.domElement.parentNode) {
        this._renderer.domElement.parentNode.removeChild(this._renderer.domElement);
      }
    }
  }
}

export function createTwinViewer(opts) {
  return new ExcavatorDigitalTwinViewer(opts);
}
