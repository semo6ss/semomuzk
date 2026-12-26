import * as THREE from 'three';
import * as xb from 'xrblocks';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { t } from '../i18n.ts';
import type { Lang } from '../types.ts';

type CoreMode = 'idle' | 'searching' | 'speaking';

const NODE_COUNT = 28;
const TICK_COUNT = 24;

// Pre-allocated scratch math helpers (zero GC in render loop)
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

interface NodeOrbit {
  radius: number;
  speed: number;
  elevation: number;
  phase: number;
  baseScale: number;
  activeBoost: number;
}

const THEME_PALETTES = [
  {
    name: 'cyanGold',
    core: 0x38bdf8,
    ringA: 0xd4a853,
    ringB: 0x94a3b8,
    nodeA: 0x38bdf8,
    nodeB: 0xf0c975,
    bg: 0x070b14,
  },
  {
    name: 'emeraldBrass',
    core: 0x34d399,
    ringA: 0xc59b49,
    ringB: 0x64748b,
    nodeA: 0x34d399,
    nodeB: 0xfcd34d,
    bg: 0x061012,
  },
  {
    name: 'amberObsidian',
    core: 0xf59e0b,
    ringA: 0xe2e8f0,
    ringB: 0xb45309,
    nodeA: 0xfbbf24,
    nodeB: 0x60a5fa,
    bg: 0x0c0a09,
  },
] as const;

export class SpatialCoreScene extends xb.Script {
  private assembly!: THREE.Group;
  private outerRing!: THREE.Mesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
  private innerRing!: THREE.Mesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
  private meridianRing!: THREE.Mesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
  private glassShell!: THREE.Mesh<THREE.IcosahedronGeometry, THREE.MeshPhysicalMaterial>;
  private coreMesh!: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshStandardMaterial>;
  private coreLight!: THREE.PointLight;
  private nodesMesh!: THREE.InstancedMesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private ticksMesh!: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  private contactShadow!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private pedestal!: THREE.Mesh<THREE.LatheGeometry, THREE.MeshStandardMaterial>;
  private collar!: THREE.Mesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
  private haloPlane!: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;

  private card!: xb.UICard;
  private cardTitle!: xb.UIText;
  private cardStatus!: xb.UIText;
  private cardNodes!: xb.UIText;
  private cardThemeBtn!: xb.UIButton;
  private cardResetBtn!: xb.UIButton;

  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.Material[] = [];
  private ownedTextures: THREE.Texture[] = [];

  private nodeOrbits: NodeOrbit[] = [];
  private mode: CoreMode = 'idle';
  private lang: Lang = 'ar';
  private themeIdx = 0;
  private noteCount = 0;
  private targetAudioAmp = 0;
  private smoothAudioAmp = 0;
  private energyPulse = 0;
  private elapsed = 0;
  private userYawOffset = 0;
  private targetYawOffset = 0;
  private isDragging = false;
  private lastPointerX = 0;
  private audioCtx: AudioContext | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  private boundPointerDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement)?.closest('#hud-root, #login-overlay, button, input, textarea, select')) {
      return;
    }
    this.isDragging = true;
    this.lastPointerX = e.clientX;
  };
  private boundPointerMove = (e: PointerEvent) => {
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    this.lastPointerX = e.clientX;
    this.targetYawOffset += dx * 0.008;
  };
  private boundPointerUp = () => {
    this.isDragging = false;
  };

  init(): void {
    // 1. Studio lighting & atmospheric horizon blend
    const scene = xb.core.scene;
    const renderer = xb.core.renderer;

    scene.fog = new THREE.FogExp2(THEME_PALETTES[0].bg, 0.22);

    if (renderer instanceof THREE.WebGLRenderer) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      this.envRenderTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = this.envRenderTarget.texture;
      pmrem.dispose();
    }

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.35);
    this.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 2.2);
    keyLight.position.set(1.8, 2.8, 2.2);
    this.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.2);
    rimLight.position.set(-2.2, 1.6, -1.8);
    this.add(rimLight);

    // 2. Hero composite assembly positioned comfortably in front of viewer
    this.assembly = new THREE.Group();
    this.assembly.name = 'Ufuq Spatial Core';
    this.assembly.position.set(0, xb.user.height - 0.34, -Math.max(1.15, xb.user.objectDistance * 0.85));
    this.add(this.assembly);

    this.buildPedestalAndShadow();
    this.buildAstrolabeRings();
    this.buildOpticalCore();
    this.buildKnowledgeNodes();
    this.buildSpatialCard();

    // Pointer drag parity for desktop inspection
    window.addEventListener('pointerdown', this.boundPointerDown);
    window.addEventListener('pointermove', this.boundPointerMove);
    window.addEventListener('pointerup', this.boundPointerUp);

    this.applyTheme(0);
    this.updateCardText();
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.ownedGeometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.ownedMaterials.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.ownedTextures.push(tex);
    return tex;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.08,
      size / 2,
      size / 2,
      size * 0.48,
    );
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
    grad.addColorStop(0.55, 'rgba(12, 20, 38, 0.35)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this.trackTex(tex);
  }

  private createDialRingTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);
    const cx = size / 2;
    const cy = size / 2;

    ctx.strokeStyle = 'rgba(240, 201, 117, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.39, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 48; i++) {
      const angle = (i / 48) * Math.PI * 2;
      const major = i % 4 === 0;
      const r0 = size * (major ? 0.39 : 0.415);
      const r1 = size * 0.44;
      ctx.strokeStyle = major
        ? 'rgba(248, 224, 160, 0.85)'
        : 'rgba(148, 163, 184, 0.4)';
      ctx.lineWidth = major ? 2.5 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
      ctx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const renderer = xb.core.renderer;
    if (renderer instanceof THREE.WebGLRenderer) {
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }
    return this.trackTex(tex);
  }

  private buildPedestalAndShadow(): void {
    // Grounding soft contact shadow beneath floating core
    const shadowGeo = this.trackGeo(new THREE.PlaneGeometry(0.95, 0.95));
    const shadowMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: this.createContactShadowTexture(),
        transparent: true,
        depthWrite: false,
        opacity: 0.78,
      }),
    );
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.rotation.x = -Math.PI / 2;
    this.contactShadow.position.y = -0.37;
    this.assembly.add(this.contactShadow);

    // Sculpted stepped pedestal disc via LatheGeometry
    const points = [
      new THREE.Vector2(0.001, 0),
      new THREE.Vector2(0.24, 0),
      new THREE.Vector2(0.23, 0.022),
      new THREE.Vector2(0.18, 0.032),
      new THREE.Vector2(0.16, 0.056),
      new THREE.Vector2(0.11, 0.062),
      new THREE.Vector2(0.001, 0.062),
    ];
    const pedGeo = this.trackGeo(new THREE.LatheGeometry(points, 48));
    const pedMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        metalness: 0.35,
        roughness: 0.62,
      }),
    );
    this.pedestal = new THREE.Mesh(pedGeo, pedMat);
    this.pedestal.position.y = -0.365;
    this.assembly.add(this.pedestal);

    // Brushed gold collar on pedestal
    const collarGeo = this.trackGeo(new THREE.TorusGeometry(0.175, 0.007, 16, 64));
    const collarMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd4a853,
        metalness: 0.92,
        roughness: 0.22,
      }),
    );
    this.collar = new THREE.Mesh(collarGeo, collarMat);
    this.collar.rotation.x = Math.PI / 2;
    this.collar.position.y = -0.33;
    this.assembly.add(this.collar);

    // Fine engraved compass halo disc above pedestal
    const haloGeo = this.trackGeo(new THREE.RingGeometry(0.21, 0.36, 64));
    const haloMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: this.createDialRingTexture(),
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        opacity: 0.85,
      }),
    );
    this.haloPlane = new THREE.Mesh(haloGeo, haloMat);
    this.haloPlane.rotation.x = -Math.PI / 2;
    this.haloPlane.position.y = -0.295;
    this.assembly.add(this.haloPlane);
  }

  private buildAstrolabeRings(): void {
    const outerGeo = this.trackGeo(new THREE.TorusGeometry(0.275, 0.008, 16, 96));
    const outerMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        metalness: 0.88,
        roughness: 0.28,
      }),
    );
    this.outerRing = new THREE.Mesh(outerGeo, outerMat);
    this.assembly.add(this.outerRing);

    // Instanced tick markers on outer ring
    const tickGeo = this.trackGeo(new THREE.BoxGeometry(0.006, 0.018, 0.006));
    const tickMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd4a853,
        metalness: 0.95,
        roughness: 0.18,
      }),
    );
    this.ticksMesh = new THREE.InstancedMesh(tickGeo, tickMat, TICK_COUNT);
    for (let i = 0; i < TICK_COUNT; i++) {
      const ang = (i / TICK_COUNT) * Math.PI * 2;
      _dummy.position.set(Math.cos(ang) * 0.29, Math.sin(ang) * 0.29, 0);
      _dummy.rotation.set(0, 0, ang - Math.PI / 2);
      const isMajor = i % 6 === 0;
      _dummy.scale.set(isMajor ? 1.4 : 0.85, isMajor ? 1.65 : 0.85, isMajor ? 1.4 : 0.85);
      _dummy.updateMatrix();
      this.ticksMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.ticksMesh.instanceMatrix.needsUpdate = true;
    this.ticksMesh.computeBoundingSphere();
    this.outerRing.add(this.ticksMesh);

    // Inner brushed gold equatorial ring
    const innerGeo = this.trackGeo(new THREE.TorusGeometry(0.215, 0.009, 16, 80));
    const innerMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd4a853,
        metalness: 0.94,
        roughness: 0.2,
      }),
    );
    this.innerRing = new THREE.Mesh(innerGeo, innerMat);
    this.innerRing.rotation.x = Math.PI * 0.35;
    this.assembly.add(this.innerRing);

    // Tilted meridian ring
    const merGeo = this.trackGeo(new THREE.TorusGeometry(0.165, 0.0055, 16, 64));
    const merMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x64748b,
        metalness: 0.86,
        roughness: 0.32,
      }),
    );
    this.meridianRing = new THREE.Mesh(merGeo, merMat);
    this.meridianRing.rotation.y = Math.PI * 0.25;
    this.assembly.add(this.meridianRing);
  }

  private buildOpticalCore(): void {
    // Faceted glowing neural crystal
    const coreGeo = this.trackGeo(new THREE.OctahedronGeometry(0.072, 1));
    const coreMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.25,
        metalness: 0.15,
        roughness: 0.18,
      }),
    );
    this.coreMesh = new THREE.Mesh(coreGeo, coreMat);
    this.assembly.add(this.coreMesh);

    // Translucent sapphire outer shell (depthWrite: false for clean sorting)
    const glassGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.115, 2));
    const glassMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xe0f2fe,
        metalness: 0.08,
        roughness: 0.08,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        iridescence: 0.85,
        iridescenceIOR: 1.35,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      }),
    );
    this.glassShell = new THREE.Mesh(glassGeo, glassMat);
    this.glassShell.renderOrder = 2;
    this.assembly.add(this.glassShell);

    this.coreLight = new THREE.PointLight(0x38bdf8, 1.4, 2.2);
    this.assembly.add(this.coreLight);
  }

  private buildKnowledgeNodes(): void {
    const sphereGeo = this.trackGeo(new THREE.SphereGeometry(0.014, 14, 14));
    const nodeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.55,
        roughness: 0.22,
        metalness: 0.45,
      }),
    );
    this.nodesMesh = new THREE.InstancedMesh(sphereGeo, nodeMat, NODE_COUNT);
    this.nodesMesh.frustumCulled = false;

    for (let i = 0; i < NODE_COUNT; i++) {
      const golden = i * 2.399963229728653;
      this.nodeOrbits.push({
        radius: 0.23 + (i % 4) * 0.055,
        speed: 0.22 + (i % 5) * 0.075,
        elevation: Math.sin(i * 1.3) * 0.14,
        phase: golden,
        baseScale: 0.65 + (i % 3) * 0.26,
        activeBoost: 0,
      });
      _color.setHex(i % 3 === 0 ? 0xf0c975 : 0x38bdf8);
      this.nodesMesh.setColorAt(i, _color);
    }
    if (this.nodesMesh.instanceColor) {
      this.nodesMesh.instanceColor.needsUpdate = true;
    }
    this.assembly.add(this.nodesMesh);
  }

  private buildSpatialCard(): void {
    xb.ui.theme = 'highContrast';

    this.cardTitle = new xb.UIText({
      text: t(this.lang, 'spatialTitle'),
      style: { fontSize: 22, fontWeight: 'bold', color: '#f8fafc' },
    });
    this.cardStatus = new xb.UIText({
      text: t(this.lang, 'spatialReady'),
      style: { fontSize: 16, color: '#38bdf8' },
    });
    this.cardNodes = new xb.UIText({
      text: `${t(this.lang, 'spatialNodes')}: ${this.noteCount}`,
      style: { fontSize: 15, color: '#cbd5e1' },
    });

    this.cardThemeBtn = new xb.UIButton({
      label: t(this.lang, 'spatialCycleTheme'),
      onClick: () => {
        this.applyTheme((this.themeIdx + 1) % THEME_PALETTES.length);
        this.triggerPulse(0.8);
      },
    });
    this.cardResetBtn = new xb.UIButton({
      label: t(this.lang, 'spatialReset'),
      onClick: () => {
        this.targetYawOffset = 0;
        this.triggerPulse(1.0);
        this.playChime(523.25);
      },
    });

    const row = new xb.UIPanel({
      style: { flexDirection: 'row', gap: 10 },
      children: [this.cardThemeBtn, this.cardResetBtn],
    });

    this.card = new xb.UICard({
      size: { width: 0.44, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 18,
        borderRadius: 20,
        backgroundColor: 'rgba(11, 16, 28, 0.88)',
      },
      children: [this.cardTitle, this.cardStatus, this.cardNodes, row],
    });
    this.card.position.set(0.56, 0.04, 0.08);
    this.card.rotation.y = -0.26;
    this.assembly.add(this.card);
  }

  private applyTheme(index: number): void {
    this.themeIdx = index;
    const p = THEME_PALETTES[index] ?? THEME_PALETTES[0];
    this.coreMesh.material.color.setHex(p.core);
    this.coreMesh.material.emissive.setHex(p.core);
    this.coreLight.color.setHex(p.core);
    this.innerRing.material.color.setHex(p.ringA);
    this.collar.material.color.setHex(p.ringA);
    this.outerRing.material.color.setHex(p.ringB);
    this.nodesMesh.material.emissive.setHex(p.nodeA);

    if (xb.core.scene.fog instanceof THREE.FogExp2) {
      xb.core.scene.fog.color.setHex(p.bg);
    }
    for (let i = 0; i < NODE_COUNT; i++) {
      _color.setHex(i % 3 === 0 ? p.nodeB : p.nodeA);
      this.nodesMesh.setColorAt(i, _color);
    }
    if (this.nodesMesh.instanceColor) {
      this.nodesMesh.instanceColor.needsUpdate = true;
    }
  }

  private playChime(freq: number): void {
    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioContext();
      }
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, this.audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.45, this.audioCtx.currentTime + 0.16);
      gain.gain.setValueAtTime(0.001, this.audioCtx.currentTime);
      gain.gain.linearRampToValueAtTime(0.06, this.audioCtx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.28);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start();
      osc.stop(this.audioCtx.currentTime + 0.3);
    } catch {
      // audio optional
    }
  }

  // Public API called by OverlayHUD & XR events
  public setLanguage(lang: Lang): void {
    this.lang = lang;
    this.updateCardText();
  }

  public setMode(mode: CoreMode): void {
    this.mode = mode;
    this.updateCardText();
  }

  public setAudioAmplitude(amp: number): void {
    this.targetAudioAmp = Math.max(0, Math.min(1, amp));
  }

  public setNoteCount(count: number): void {
    this.noteCount = count;
    this.updateCardText();
  }

  public triggerPulse(strength = 1.0): void {
    this.energyPulse = Math.min(1.5, Math.max(this.energyPulse, strength));
    for (let i = 0; i < this.nodeOrbits.length; i++) {
      this.nodeOrbits[i].activeBoost = strength;
    }
  }

  private updateCardText(): void {
    if (!this.cardTitle) return;
    this.cardTitle.text = t(this.lang, 'spatialTitle');
    const statusKey =
      this.mode === 'speaking'
        ? 'spatialSpeaking'
        : this.mode === 'searching'
          ? 'spatialSearching'
          : 'spatialReady';
    this.cardStatus.text = t(this.lang, statusKey);
    this.cardStatus.style.color =
      this.mode === 'speaking'
        ? '#34d399'
        : this.mode === 'searching'
          ? '#fbbf24'
          : '#38bdf8';
    this.cardNodes.text = `${t(this.lang, 'spatialNodes')}: ${this.noteCount}`;
    this.cardThemeBtn.label = t(this.lang, 'spatialCycleTheme');
    this.cardResetBtn.label = t(this.lang, 'spatialReset');
  }

  onSelectEnd(): void {
    this.triggerPulse(0.95);
    this.playChime(440);
  }

  update(): void {
    const dt = Math.min(0.05, xb.getDeltaTime());
    this.elapsed += dt;

    // Exponential damping for audio amplitude, pulse, and user orbit yaw
    this.smoothAudioAmp = THREE.MathUtils.damp(
      this.smoothAudioAmp,
      this.targetAudioAmp,
      10,
      dt,
    );
    this.energyPulse = THREE.MathUtils.damp(this.energyPulse, 0, 2.2, dt);
    this.userYawOffset = THREE.MathUtils.damp(
      this.userYawOffset,
      this.targetYawOffset,
      6,
      dt,
    );

    const speedMul =
      this.mode === 'searching' ? 2.6 : this.mode === 'speaking' ? 1.7 : 1.0;

    this.assembly.rotation.y = this.userYawOffset + Math.sin(this.elapsed * 0.25) * 0.08;

    this.outerRing.rotation.z += dt * 0.16 * speedMul;
    this.outerRing.rotation.x = Math.sin(this.elapsed * 0.35) * 0.18;

    this.innerRing.rotation.y -= dt * 0.28 * speedMul;
    this.innerRing.rotation.z += dt * 0.08 * speedMul;

    this.meridianRing.rotation.x += dt * 0.36 * speedMul;
    this.meridianRing.rotation.y += dt * 0.19 * speedMul;

    const coreScale =
      1 +
      Math.sin(this.elapsed * 2.1) * 0.045 +
      this.smoothAudioAmp * 0.36 +
      this.energyPulse * 0.22;
    this.coreMesh.scale.setScalar(coreScale);
    this.coreMesh.rotation.y += dt * (0.65 + this.smoothAudioAmp * 2.0);
    this.coreMesh.rotation.x += dt * 0.38;

    this.glassShell.rotation.y -= dt * 0.22;
    this.glassShell.scale.setScalar(1 + this.smoothAudioAmp * 0.18 + this.energyPulse * 0.1);

    this.coreMesh.material.emissiveIntensity =
      1.15 + this.smoothAudioAmp * 2.4 + this.energyPulse * 1.4;
    this.coreLight.intensity =
      1.2 + this.smoothAudioAmp * 2.5 + this.energyPulse * 1.5;

    this.haloPlane.rotation.z -= dt * 0.08 * speedMul;

    // Update orbiting knowledge nodes with zero GC
    const activeCount = Math.max(6, Math.min(NODE_COUNT, this.noteCount + 6));
    for (let i = 0; i < NODE_COUNT; i++) {
      const n = this.nodeOrbits[i];
      n.activeBoost = THREE.MathUtils.damp(n.activeBoost, 0, 2.5, dt);
      const angle = n.phase + this.elapsed * n.speed * speedMul;
      const rad = n.radius + n.activeBoost * 0.08 + this.smoothAudioAmp * 0.04;
      const y =
        n.elevation + Math.sin(this.elapsed * 1.4 + n.phase) * 0.035;
      _dummy.position.set(Math.cos(angle) * rad, y, Math.sin(angle) * rad);
      const isLit = i < activeCount;
      const sc =
        (isLit ? n.baseScale : n.baseScale * 0.55) *
        (1 + n.activeBoost * 0.65 + this.smoothAudioAmp * 0.3);
      _dummy.scale.setScalar(sc);
      _dummy.rotation.set(0, 0, 0);
      _dummy.updateMatrix();
      this.nodesMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.nodesMesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    window.removeEventListener('pointerdown', this.boundPointerDown);
    window.removeEventListener('pointermove', this.boundPointerMove);
    window.removeEventListener('pointerup', this.boundPointerUp);

    this.ownedGeometries.forEach((g) => g.dispose());
    this.ownedMaterials.forEach((m) => m.dispose());
    this.ownedTextures.forEach((tex) => tex.dispose());
    this.envRenderTarget?.dispose();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
