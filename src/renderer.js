// src/renderer.js
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RetroTextureLibrary } from './textures.js';
import { RetroModelLibrary } from './models.js';
import { RetroVideoLibrary } from './videos.js';

export const ASPECT_FACTORS = { '4:3': 4 / 3, '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1 };

export const RENDER_PROFILES = {
  performance: {
    id: 'performance', label: 'Perf', fpsCap: 24,
    res: { '4:3': [240, 180], '9:16': [216, 384], '16:9': [320, 180], '1:1': [224, 224] },
    colorLevels: 18.0, ditherStrength: 0.85, scanlineIntensity: 0.0, vignetteStrength: 0.15
  },
  balanced: {
    id: 'balanced', label: 'Bal', fpsCap: 30,
    res: { '4:3': [320, 240], '9:16': [270, 480], '16:9': [426, 240], '1:1': [300, 300] },
    colorLevels: 26.0, ditherStrength: 1.0, scanlineIntensity: 0.16, vignetteStrength: 0.28
  }
};

const RETRO_VERT = `precision highp float; varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const RETRO_FRAG = `
  precision highp float;
  uniform sampler2D tDiffuse; uniform vec2 uResolution;
  uniform float uColorLevels, uDitherStrength, uScanline, uVignette;
  varying vec2 vUv;
  float bayer4x4(vec2 p) {
    int x = int(mod(p.x, 4.0)), y = int(mod(p.y, 4.0)), i = y * 4 + x;
    if (i==0) return 0.0/16.0; if (i==1) return 8.0/16.0; if (i==2) return 2.0/16.0; if (i==3) return 10.0/16.0;
    if (i==4) return 12.0/16.0; if (i==5) return 4.0/16.0; if (i==6) return 14.0/16.0; if (i==7) return 6.0/16.0;
    if (i==8) return 3.0/16.0; if (i==9) return 11.0/16.0; if (i==10) return 1.0/16.0; if (i==11) return 9.0/16.0;
    if (i==12) return 15.0/16.0; if (i==13) return 7.0/16.0; if (i==14) return 13.0/16.0; return 5.0/16.0;
  }
  void main() {
    vec2 pc = floor(vUv * uResolution), uv = (pc + 0.5) / uResolution;
    vec3 col = pow(clamp(texture2D(tDiffuse, uv).rgb, 0.0, 1.0), vec3(1.0 / 2.2));
    float th = (bayer4x4(pc) - 0.5) * (uDitherStrength / uColorLevels);
    col = clamp(floor((col + th) * uColorLevels + 0.5) / uColorLevels, 0.0, 1.0);
    if (uScanline > 0.001) col *= 1.0 - uScanline * (0.5 - 0.5 * sin(pc.y * 3.14159265));
    vec2 d = vUv - 0.5; col *= 1.0 - dot(d, d) * uVignette;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const EMITTER_NAME_RE = /(bulb|tube|neon|filament|led|emissive|emit)/i;

export class RetroSceneRenderer {
  constructor({ container, store, onSelectObject, onContextLost, onError, onFirstFrame }) {
    this.container = container; this.store = store;
    this.onSelectObject = onSelectObject || (() => {});
    this.onContextLost = onContextLost || (() => {});
    this.onError = onError || (() => {});
    this.onFirstFrame = onFirstFrame || (() => {});

    this.textures = new RetroTextureLibrary();
    this.models = new RetroModelLibrary();
    this.videos = new RetroVideoLibrary();
    this.meshRegistry = new Map(); this._particleSystems = new Map(); this._lightGizmos = new Map();
    this._videoObjectMap = new Map(); this._overriddenIds = new Set();
    this._gizmosVisible = true; this._timelineCameraActive = false; this.selectedId = null;

    this._disposed = false; this._rafId = null; this._resizeRaf = null; this._firstFrameDone = false;
    this._lastFrameMs = 0; this._fpsFrames = 0; this._fpsStart = performance.now();
    this._measuredFps = 0; this._rebuildCount = 0; this._singleUpdateCount = 0;
    this._lastW = 0; this._lastH = 0; this._lastAspect = ''; this._baseCamFov = 50;

    try {
      this._initThree(); this._initPostProcess(); this._bindStoreEvents(); this._bindTouchInteraction();
      this._syncVaultAssets(this.store.getAssets?.() || {});
      this.loadFullScene(this.store.getDoc()); this.start();
    } catch (err) { this.onError(err); throw err; }
  }

  getCanvasElement() { return this.renderer?.domElement || null; }

  _initThree() {
    this.scene = new THREE.Scene(); this.worldGroup = new THREE.Group(); this.scene.add(this.worldGroup);
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: false });
    if (!this.renderer.getContext()) throw new Error('WebGL context unavailable.');
    this.renderer.setPixelRatio(1); this.renderer.shadowMap.enabled = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(50, 4 / 3, 0.08, 65);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.09;
    this.controls.minDistance = 0.4; this.controls.maxDistance = 18.0; this.controls.maxPolarAngle = Math.PI * 0.92;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

    this.ambientLight = new THREE.AmbientLight('#293545', 0.72);
    this.keyLight = new THREE.PointLight('#ffe2b0', 1.65, 22, 1.2);
    this.accentLight = new THREE.PointLight('#ffaa55', 1.15, 12, 1.4);
    this.scene.add(this.ambientLight, this.keyLight, this.accentLight);

    this._selBox = new THREE.Box3();
    this._selHelper = new THREE.Box3Helper(this._selBox, 0x79c0ff);
    this._selHelper.visible = false; this.scene.add(this._selHelper);
    this.raycaster = new THREE.Raycaster();

    this.renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.onContextLost(true); });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this._initPostProcess(); this._syncVaultAssets(this.store.getAssets?.() || {});
      this.loadFullScene(this.store.getDoc()); this.onContextLost(false);
    });

    this._onWinResize = () => this._scheduleResize();
    window.addEventListener('resize', this._onWinResize);
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this._scheduleResize());
      this._ro.observe(this.container.parentElement || this.container);
    }
    this._handleResize();
  }

  _scheduleResize() {
    if (this._disposed) return;
    if (this._resizeRaf) cancelAnimationFrame(this._resizeRaf);
    this._resizeRaf = requestAnimationFrame(() => { this._resizeRaf = null; this._handleResize(); });
  }

  _computeAdaptedFov(baseFov, aspectKey) {
    const ar = ASPECT_FACTORS[aspectKey] || (4 / 3);
    if (ar >= 4 / 3) return baseFov;
    const tanH = Math.tan(THREE.MathUtils.degToRad(baseFov) * 0.5) * (4 / 3);
    const vLockDeg = THREE.MathUtils.radToDeg(2 * Math.atan(tanH / ar));
    return Number(Math.min(88, baseFov + 0.65 * (vLockDeg - baseFov)).toFixed(2));
  }

  _initPostProcess() {
    const doc = this.store.getDoc(), prof = RENDER_PROFILES[doc.renderProfile] || RENDER_PROFILES.balanced;
    const aspectKey = ASPECT_FACTORS[doc.meta.aspect] ? doc.meta.aspect : '4:3';
    const [rw, rh] = prof.res[aspectKey] || prof.res['4:3'];
    if (this.renderTarget) this.renderTarget.dispose();
    this.renderTarget = new THREE.WebGLRenderTarget(rw, rh, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, type: THREE.UnsignedByteType, depthBuffer: true
    });
    if (!this.postScene) {
      this.postScene = new THREE.Scene(); this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.postMat = new THREE.ShaderMaterial({
        vertexShader: RETRO_VERT, fragmentShader: RETRO_FRAG, depthWrite: false, depthTest: false,
        uniforms: {
          tDiffuse: { value: this.renderTarget.texture }, uResolution: { value: new THREE.Vector2(rw, rh) },
          uColorLevels: { value: prof.colorLevels }, uDitherStrength: { value: prof.ditherStrength },
          uScanline: { value: prof.scanlineIntensity }, uVignette: { value: prof.vignetteStrength }
        }
      });
      this.postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.postMat); this.postScene.add(this.postQuad);
    } else {
      this.postMat.uniforms.tDiffuse.value = this.renderTarget.texture;
      this.postMat.uniforms.uResolution.value.set(rw, rh);
      this.postMat.uniforms.uColorLevels.value = prof.colorLevels; this.postMat.uniforms.uDitherStrength.value = prof.ditherStrength;
      this.postMat.uniforms.uScanline.value = prof.scanlineIntensity; this.postMat.uniforms.uVignette.value = prof.vignetteStrength;
    }
    this._activeProfile = prof;
  }

  _handleResize() {
    const tag = document.activeElement?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    const doc = this.store.getDoc(), aspectKey = ASPECT_FACTORS[doc.meta.aspect] ? doc.meta.aspect : '4:3', ar = ASPECT_FACTORS[aspectKey];
    const parent = this.container.parentElement;
    const availW = Math.max(120, (parent ? parent.clientWidth - 12 : this.container.clientWidth));
    const availH = Math.max(120, (parent ? parent.clientHeight - 12 : this.container.clientHeight));
    let w, h;
    if (availW / availH > ar) { h = availH; w = Math.max(120, Math.round(h * ar)); }
    else { w = availW; h = Math.max(120, Math.round(w / ar)); }
    if (w === this._lastW && h === this._lastH && aspectKey === this._lastAspect) return;
    this._lastW = w; this._lastH = h; this._lastAspect = aspectKey;

    this.container.style.width = `${w}px`; this.container.style.height = `${h}px`;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`; this.renderer.domElement.style.height = `${h}px`;
    this.camera.aspect = ar; this.camera.fov = this._computeAdaptedFov(this._baseCamFov, aspectKey);
    this.camera.updateProjectionMatrix();
  }

  focusOnObject(id) {
    const g = id ? this.meshRegistry.get(id) : null;
    if (!g) return false;
    const box = new THREE.Box3().setFromObject(g), center = new THREE.Vector3(), size = new THREE.Vector3();
    box.getCenter(center); box.getSize(size);
    const offset = this.camera.position.clone().sub(this.controls.target);
    const minDist = Math.max(1.2, Math.max(size.x, size.y, size.z) * 1.45);
    if (offset.length() < 0.2) offset.set(0, 0.8, minDist);
    else if (offset.length() > minDist * 3.5) offset.setLength(minDist * 1.8);
    this.controls.target.copy(center);
    this.camera.position.copy(center).add(offset);
    this.controls.update();
    return true;
  }

  setEditorGizmosVisible(visible) {
    this._gizmosVisible = Boolean(visible);
    for (const [id, gizmo] of this._lightGizmos.entries()) {
      const obj = this.store.getObject(id);
      gizmo.visible = this._gizmosVisible && (obj ? (obj.visible !== false && obj.props?.showGizmo !== false) : true);
    }
  }

  getModelMaterialSummary(id) { return this.meshRegistry.get(id)?.userData?.glbLightingInfo || null; }

  applyTimelineFrame(frameState) {
    if (!frameState) return;
    this._selHelper.visible = false;
    const doc = this.store.getDoc(), aspectKey = ASPECT_FACTORS[doc.meta.aspect] ? doc.meta.aspect : '4:3';

    if (frameState.camera) {
      this._timelineCameraActive = true;
      this.camera.fov = this._computeAdaptedFov(frameState.camera.fov, aspectKey);
      this.camera.position.set(...frameState.camera.pos);
      this.camera.lookAt(...frameState.camera.target);
      this.camera.updateProjectionMatrix();
    } else {
      this._timelineCameraActive = false; // Keep Free-Cam unlocked when no camera keyframes!
    }
    if (frameState.lighting) this._applyLighting(frameState.lighting);

    for (const id of [...this._overriddenIds]) {
      if (!frameState.objectOverrides.has(id)) {
        const base = this.store.getObject(id), g = this.meshRegistry.get(id);
        if (base && g) {
          g.position.set(...base.transform.pos); g.rotation.set(...base.transform.rot); g.scale.set(...base.transform.scale);
          if (g.userData.archetype === 'light_source') this._syncLightInPlace(g, base); else g.visible = base.visible !== false;
        }
        this._overriddenIds.delete(id);
      }
    }
    for (const [id, ov] of frameState.objectOverrides.entries()) {
      const g = this.meshRegistry.get(id); if (!g) continue;
      g.position.set(...ov.pos); g.rotation.set(...ov.rot); g.scale.set(...ov.scale);
      if (g.userData.archetype === 'light_source' && g.userData.lightRef) {
        const base = this.store.getObject(id);
        if (base) this._syncLightInPlace(g, { ...base, visible: ov.visible, material: { ...base.material, color: ov.color || base.material.color }, props: ov.lightProps || base.props });
      } else g.visible = ov.visible;
      this._overriddenIds.add(id);
    }
    if (frameState.videoStates) this.videos.syncPlaybackStates(frameState.videoStates, this._videoObjectMap);
  }

  clearTimelinePreview() {
    this._timelineCameraActive = false;
    this.videos.pauseAllAndReset();
    const doc = this.store.getDoc();
    for (const id of [...this._overriddenIds]) {
      const base = this.store.getObject(id), g = this.meshRegistry.get(id);
      if (base && g) {
        g.position.set(...base.transform.pos); g.rotation.set(...base.transform.rot); g.scale.set(...base.transform.scale);
        if (g.userData.archetype === 'light_source') this._syncLightInPlace(g, base); else g.visible = base.visible !== false;
      }
    }
    this._overriddenIds.clear();
    this._applyLighting(doc.lighting);
    this.applyCameraPreset(doc.cameras.activeId, doc.cameras);
    if (this.selectedId && this.meshRegistry.has(this.selectedId)) { this._selBox.setFromObject(this.meshRegistry.get(this.selectedId)); this._selHelper.visible = true; }
  }

  _syncVaultAssets({ textures = {}, models = {}, videos = {}, removedId = null, removedModelId = null, removedVideoId = null } = {}) {
    this.textures.syncCustomTextures(textures, (id) => this._refreshObjectsUsingTexture(id));
    this.models.syncModels(models, (id) => this._refreshObjectsUsingModel(id));
    this.videos.syncVideos(videos, (id) => this._refreshObjectsUsingVideo(id));
    if (removedId) this._refreshObjectsUsingTexture(removedId);
    if (removedModelId) this._refreshObjectsUsingModel(removedModelId);
    if (removedVideoId) this._refreshObjectsUsingVideo(removedVideoId);
  }

  _refreshObjectsUsingTexture(texId) {
    if (!texId || this._disposed) return;
    for (const o of this.store.getDoc().objects) if (o.material?.textureId === texId || o.material?.secondaryTextureId === texId) this._rebuildSingleObject(o);
  }
  _refreshObjectsUsingModel(modelId) {
    if (!modelId || this._disposed) return;
    for (const o of this.store.getDoc().objects) if (o.archetype === 'glb_model' && o.props?.modelId === modelId) this._rebuildSingleObject(o);
  }
  _refreshObjectsUsingVideo(vidId) {
    if (!vidId || this._disposed) return;
    for (const o of this.store.getDoc().objects) if (o.archetype === 'video_plane' && o.props?.videoId === vidId) this._rebuildSingleObject(o);
  }

  _rebuildSingleObject(obj) {
    this._removeObjectMesh(obj.id); this._addObjectMesh(obj);
    if (this.selectedId === obj.id) { this._selBox.setFromObject(this.meshRegistry.get(obj.id)); this._selHelper.visible = true; }
    this._singleUpdateCount++;
  }

  _bindStoreEvents() {
    this._unsubs = [
      this.store.on('object:added', ({ object }) => { this._addObjectMesh(object); this._singleUpdateCount++; }),
      this.store.on('object:updated', ({ id, object, changedFields }) => { this._updateObjectInPlace(id, object, changedFields); this._singleUpdateCount++; }),
      this.store.on('object:removed', ({ id }) => { this._removeObjectMesh(id); if (this.selectedId === id) this.selectObject(null, { notify: true }); this._singleUpdateCount++; }),
      this.store.on('assets:changed', (p) => this._syncVaultAssets(p)),
      this.store.on('lighting:changed', ({ lighting }) => this._applyLighting(lighting)),
      this.store.on('camera:changed', ({ cameras }) => this.applyCameraPreset(cameras.activeId, cameras)),
      this.store.on('aspect:changed', () => { this._initPostProcess(); this._lastAspect = ''; this._handleResize(); }),
      this.store.on('profile:changed', () => {
        this._initPostProcess();
        for (const id of [...this._particleSystems.keys()]) { const o = this.store.getObject(id); if (o) this._rebuildSingleObject(o); }
      }),
      this.store.on('scene:loaded', ({ doc }) => this.loadFullScene(doc))
    ];
  }

  _bindTouchInteraction() {
    const dom = this.renderer.domElement; let dx = 0, dy = 0, dt = 0;
    dom.addEventListener('pointerdown', (e) => { dx = e.clientX; dy = e.clientY; dt = performance.now(); });
    dom.addEventListener('pointerup', (e) => { if (!this._timelineCameraActive && Math.hypot(e.clientX - dx, e.clientY - dy) < 8 && performance.now() - dt < 320) this._raycastAt(e.clientX, e.clientY); });
  }

  _raycastAt(cx, cy) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets = [];
    for (const [id, grp] of this.meshRegistry.entries()) {
      const hiddenLight = grp.userData.archetype === 'light_source' && (!this._gizmosVisible || !this._lightGizmos.get(id)?.visible);
      if (id !== 'room_shell_01' && grp.visible && !hiddenLight && !this._particleSystems.has(id) && grp.userData.archetype !== 'terrain_ground') targets.push(grp);
    }
    const hits = this.raycaster.intersectObjects(targets, true);
    if (hits.length) { let n = hits[0].object; while (n && !n.userData?.objectId) n = n.parent; this.selectObject(n?.userData?.objectId || null, { notify: true }); }
    else this.selectObject(null, { notify: true });
  }

  selectObject(id, { notify = false } = {}) {
    this.selectedId = id; const grp = id ? this.meshRegistry.get(id) : null;
    if (grp) { this._selBox.setFromObject(grp); this._selHelper.visible = true; } else this._selHelper.visible = false;
    if (notify) this.onSelectObject(id);
  }

  loadFullScene(doc) {
    this._rebuildCount++; this._timelineCameraActive = false; this._overriddenIds.clear();
    for (const id of [...this.meshRegistry.keys()]) this._removeObjectMesh(id);
    this._particleSystems.clear(); this._lightGizmos.clear(); this._videoObjectMap.clear();
    doc.objects.forEach((o) => this._addObjectMesh(o));
    this._applyLighting(doc.lighting); this.applyCameraPreset(doc.cameras.activeId, doc.cameras);
    this._initPostProcess(); this._lastAspect = ''; this._handleResize();
    this.selectObject(this.selectedId && this.meshRegistry.has(this.selectedId) ? this.selectedId : null);
  }

  _applyLighting(l) {
    this.ambientLight.color.set(l.ambientColor); this.ambientLight.intensity = l.ambientIntensity;
    this.keyLight.position.set(...l.keyLight.pos); this.keyLight.color.set(l.keyLight.color); this.keyLight.intensity = l.keyLight.intensity;
    this.accentLight.position.set(...l.accentLight.pos); this.accentLight.color.set(l.accentLight.color);
    this.accentLight.intensity = l.accentLight.enabled ? l.accentLight.intensity : 0;
    this.scene.fog = new THREE.Fog(l.fog.color, l.fog.near, l.fog.far); this.scene.background = new THREE.Color(l.fog.color);
  }

  applyCameraPreset(camId, cams = null) {
    const doc = this.store.getDoc(), p = (cams || doc.cameras).presets[camId];
    if (!p) return;
    this._baseCamFov = p.fov; this.camera.fov = this._computeAdaptedFov(p.fov, doc.meta.aspect);
    this.camera.position.set(...p.pos); this.controls.target.set(...p.target);
    this.camera.updateProjectionMatrix(); this.controls.update();
  }

  getCurrentCameraSnapshot() {
    const f = (n) => Number(n.toFixed(3));
    return {
      pos: [f(this.camera.position.x), f(this.camera.position.y), f(this.camera.position.z)],
      target: [f(this.controls.target.x), f(this.controls.target.y), f(this.controls.target.z)],
      fov: Math.min(100, Math.max(20, Math.round(this._baseCamFov || this.camera.fov)))
    };
  }

  _addObjectMesh(obj) {
    const g = this._buildArchetypeGroup(obj);
    g.userData.objectId = obj.id; g.userData.archetype = obj.archetype;
    g.visible = obj.archetype === 'light_source' ? true : (obj.visible !== false);
    g.position.set(...obj.transform.pos); g.rotation.set(...obj.transform.rot); g.scale.set(...obj.transform.scale);
    this.worldGroup.add(g); this.meshRegistry.set(obj.id, g);
  }

  _syncLightInPlace(g, obj) {
    const l = g.userData.lightRef, p = obj.props || {}, col = obj.material?.color || '#ffffff';
    const active = (obj.visible !== false) && (p.enabled !== false);
    l.color.set(col); l.intensity = active ? (p.intensity ?? 2.0) : 0;
    if ('distance' in l) l.distance = p.distance ?? 10;
    if ('decay' in l) l.decay = p.decay ?? 1.3;
    if ('angle' in l) l.angle = p.angle ?? 0.55;
    if ('penumbra' in l) l.penumbra = p.penumbra ?? 0.45;
    const gizmo = this._lightGizmos.get(obj.id);
    if (gizmo) {
      gizmo.visible = this._gizmosVisible && (obj.visible !== false) && (p.showGizmo !== false);
      gizmo.traverse((c) => { if (c.material) { c.material.color.set(active ? col : '#4a5260'); c.material.wireframe = !active || c.userData.wire; } });
    }
  }

  _updateObjectInPlace(id, obj, changed = []) {
    const ex = this.meshRegistry.get(id); if (!ex) { this._addObjectMesh(obj); return; }
    if (obj.archetype === 'light_source' && ex.userData.lightRef && !changed.some((f) => f.path === 'props.lightType')) {
      ex.position.set(...obj.transform.pos); ex.rotation.set(...obj.transform.rot); ex.scale.set(...obj.transform.scale);
      this._syncLightInPlace(ex, obj);
    } else {
      const fast = changed.length > 0 && changed.every((f) => f.path.startsWith('transform.') || f.path === 'visible' || f.path === 'name');
      if (fast && obj.archetype !== 'light_source') {
        ex.visible = obj.visible !== false; ex.position.set(...obj.transform.pos); ex.rotation.set(...obj.transform.rot); ex.scale.set(...obj.transform.scale);
      } else { this._removeObjectMesh(id); this._addObjectMesh(obj); }
    }
    if (this.selectedId === id) { this._selBox.setFromObject(this.meshRegistry.get(id)); this._selHelper.visible = true; }
  }

  _removeObjectMesh(id) {
    this._particleSystems.delete(id); this._lightGizmos.delete(id); this._videoObjectMap.delete(id); this._overriddenIds.delete(id);
    const g = this.meshRegistry.get(id); if (!g) return;
    this.worldGroup.remove(g);
    if (g.userData.clonedMaterials) g.userData.clonedMaterials.forEach((m) => m.dispose());
    if (!g.userData.isModelClone) {
      g.traverse((c) => {
        if (c.geometry) c.geometry.dispose();
        if (c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => m.dispose());
      });
    }
    this.meshRegistry.delete(id);
  }

  _addCS(g, w, d) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.18, d * 1.18), new THREE.MeshBasicMaterial({ map: this.textures.getContactShadowTexture(), transparent: true, depthWrite: false, opacity: 0.85 }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.004; g.add(m);
  }

  _applyChromaKeyShader(mat, ck) {
    const keyCol = new THREE.Color(ck.color || '#ffffff');
    const srgbCol = new THREE.Color(keyCol.r, keyCol.g, keyCol.b); // compare in sRGB space
    const keyVec = new THREE.Vector3(Math.pow(srgbCol.r, 1 / 2.2), Math.pow(srgbCol.g, 1 / 2.2), Math.pow(srgbCol.b, 1 / 2.2));
    const thresh = ck.threshold ?? 0.25, soft = ck.softness ?? 0.06;
    if (soft > 0.01) mat.transparent = true;
    mat.customProgramCacheKey = () => 'chroma_key_v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uCkColor = { value: keyVec };
      shader.uniforms.uCkThresh = { value: thresh };
      shader.uniforms.uCkSoft = { value: soft };
      shader.fragmentShader = `uniform vec3 uCkColor; uniform float uCkThresh, uCkSoft;\n` +
        shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
          vec3 ckSrgb = pow(clamp(diffuseColor.rgb, 0.0, 1.0), vec3(1.0 / 2.2));
          float ckDist = distance(ckSrgb, uCkColor);
          if (ckDist < uCkThresh) discard;
          diffuseColor.a *= smoothstep(uCkThresh, uCkThresh + max(0.001, uCkSoft), ckDist);`);
    };
  }

  _applyGLBSelectiveEmissive(inst, g, m, p) {
    const matNames = new Map();
    inst.traverse((c) => {
      if (c.isMesh && c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach((mat) => {
        if (!matNames.has(mat)) matNames.set(mat, new Set());
        if (c.name) matNames.get(mat).add(c.name); if (mat.name) matNames.get(mat).add(mat.name);
      });
    });
    const uniqueCount = matNames.size, origSet = new Set(), namedSet = new Set();
    for (const [mat, names] of matNames.entries()) {
      const hasOrig = 'emissive' in mat && ((mat.emissive && (mat.emissive.r + mat.emissive.g + mat.emissive.b > 0.02)) || Boolean(mat.emissiveMap));
      if (hasOrig) origSet.add(mat); else if (uniqueCount > 1 && [...names].some((nm) => EMITTER_NAME_RE.test(nm))) namedSet.add(mat);
    }
    if (namedSet.size >= uniqueCount) namedSet.clear();
    const hasOrigEmissive = origSet.size > 0, isSingleCombined = uniqueCount <= 1 && !hasOrigEmissive;
    const autoSet = hasOrigEmissive ? origSet : namedSet, mode = p.emissiveMode || 'auto', glbEmInt = m.emissiveIntensity ?? 0;

    let targets = new Set();
    if (mode !== 'off' && m.emissive && glbEmInt > 0 && !isSingleCombined) {
      if (mode === 'all') { for (const mat of matNames.keys()) if ('emissive' in mat) targets.add(mat); } else targets = autoSet;
    }
    if (targets.size > 0) {
      const clonedMap = new Map();
      inst.traverse((c) => {
        if (c.isMesh && c.material) {
          const arr = Array.isArray(c.material) ? c.material : [c.material];
          const next = arr.map((mat) => {
            if (!targets.has(mat)) return mat;
            if (!clonedMap.has(mat)) { const cm = mat.clone(); cm.emissive = new THREE.Color(m.emissive); cm.emissiveIntensity = glbEmInt; clonedMap.set(mat, cm); }
            return clonedMap.get(mat);
          });
          c.material = Array.isArray(c.material) ? next : next[0];
        }
      });
      g.userData.clonedMaterials = [...clonedMap.values()];
    }
    g.userData.glbLightingInfo = { uniqueMaterials: uniqueCount, hasOrigEmissive, autoTargets: autoSet.size, isSingleCombined, mode, appliedCount: targets.size };
  }

  _buildArchetypeGroup(obj) {
    const g = new THREE.Group(), m = obj.material || {}, p = obj.props || {};
    const col = m.color || '#888888', sec = m.secondaryColor || '#333333', rough = m.roughness ?? 0.8, rep = m.textureRepeat || [1, 1];
    const emInt = m.emissiveIntensity ?? (m.emissive ? 1.0 : 0);
    const emOpts = (m.emissive && emInt > 0) ? { emissive: m.emissive, emissiveIntensity: emInt } : {};
    const customTex = m.textureId ? this.textures.getCustomTexture(m.textureId, rep) : null;
    const customTex2 = m.secondaryTextureId ? this.textures.getCustomTexture(m.secondaryTextureId, rep) : null;
    const customMeta = m.textureId ? this.textures.getCustomMeta?.(m.textureId) : null;
    const wantCutout = m.alphaCutout === true || (m.alphaCutout !== false && Boolean(customMeta?.hasAlpha));

    const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: o.roughness ?? rough, metalness: o.metalness ?? 0.05, ...o });
    const applyTexOpts = (fallbackMap, extra = {}) => customTex
      ? std('#ffffff', { map: customTex, transparent: wantCutout, alphaTest: wantCutout ? 0.35 : 0, side: wantCutout ? THREE.DoubleSide : THREE.FrontSide, ...emOpts, ...extra })
      : (fallbackMap ? std('#ffffff', { map: fallbackMap, ...emOpts, ...extra }) : std(col, { ...emOpts, ...extra }));

    const box = (w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => { const k = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); k.position.set(x, y, z); k.rotation.set(rx, ry, rz); g.add(k); return k; };
    const cyl = (rt, rb, h, seg, mat, x = 0, y = 0, z = 0, rx = 0) => { const k = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat); k.position.set(x, y, z); k.rotation.x = rx; g.add(k); return k; };
    const pln = (w, h, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0) => { const k = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat); k.position.set(x, y, z); k.rotation.set(rx, ry, 0); g.add(k); return k; };

    switch (obj.archetype) {
      case 'video_plane': {
        if (p.videoId) this._videoObjectMap.set(obj.id, p.videoId);
        const ve = p.videoId ? this.videos.getVideoEntry(p.videoId) : null;
        const W = p.width || 1.2, H = p.height || (ve ? Number((W * (ve.height / ve.width)).toFixed(3)) : 1.6);
        if (obj.contactShadow) this._addCS(g, W, 0.35);
        const mat = ve ? std('#ffffff', { map: ve.texture, side: THREE.DoubleSide, roughness: 0.88, ...emOpts }) : std(col, { side: THREE.DoubleSide, wireframe: true });
        if (ve && m.chromaKey?.enabled) this._applyChromaKeyShader(mat, m.chromaKey);
        pln(W, H, mat, 0, H / 2, 0); break;
      }
      case 'light_source': {
        const lt = p.lightType || 'point', active = (obj.visible !== false) && (p.enabled !== false);
        const intensity = active ? (p.intensity ?? 2.0) : 0, dist = p.distance ?? 10, decay = p.decay ?? 1.3;
        let l;
        if (lt === 'spot') { l = new THREE.SpotLight(col, intensity, dist, p.angle ?? 0.55, p.penumbra ?? 0.45, decay); l.position.set(0, 0, 0); l.target.position.set(0, -1, 0); g.add(l, l.target); }
        else if (lt === 'directional') { l = new THREE.DirectionalLight(col, intensity); l.position.set(0, 0, 0); l.target.position.set(0, -1, 0); g.add(l, l.target); }
        else { l = new THREE.PointLight(col, intensity, dist, decay); g.add(l); }
        g.userData.lightRef = l;
        const gizmo = new THREE.Group();
        gizmo.add(new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), new THREE.MeshBasicMaterial({ color: active ? col : '#4a5260', wireframe: !active })));
        if (lt === 'spot' || lt === 'directional') {
          const cone = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.26, 8), new THREE.MeshBasicMaterial({ color: active ? col : '#4a5260', wireframe: true }));
          cone.userData.wire = true; cone.position.y = -0.2; gizmo.add(cone);
        }
        gizmo.visible = this._gizmosVisible && (obj.visible !== false) && (p.showGizmo !== false);
        g.add(gizmo); this._lightGizmos.set(obj.id, gizmo); break;
      }
      case 'room_shell': {
        const W = p.width || 5.2, H = p.height || 2.8, D = p.depth || 4.6;
        const wm = std('#ffffff', { map: customTex || this.textures.getPlasterWall(col, [3, 2]), roughness: 0.95 });
        pln(W, D, std('#ffffff', { map: customTex2 || this.textures.getWoodPlanks(sec, [4, 4]), roughness: 0.88 }), 0, 0, 0, -Math.PI / 2, 0);
        pln(W, D, std(p.ceilingColor || '#222b2e', { roughness: 0.95 }), 0, H, 0, Math.PI / 2, 0);
        [[W, H, 0, H / 2, -D / 2, 0], [W, H, 0, H / 2, D / 2, Math.PI], [D, H, -W / 2, H / 2, 0, Math.PI / 2], [D, H, W / 2, H / 2, 0, -Math.PI / 2]].forEach(([pw, ph, x, y, z, ry]) => pln(pw, ph, wm, x, y, z, 0, ry));
        const tm = std(p.baseboardColor || '#1b1410');
        box(W, 0.1, 0.04, tm, 0, 0.05, -D / 2 + 0.02); box(W, 0.1, 0.04, tm, 0, 0.05, D / 2 - 0.02);
        box(0.04, 0.1, D, tm, -W / 2 + 0.02, 0.05, 0); box(0.04, 0.1, D, tm, W / 2 - 0.02, 0.05, 0); break;
      }
      case 'terrain_ground': pln(p.width || 18, p.depth || 18, applyTexOpts(null, { roughness: 0.94 }), 0, 0, 0, -Math.PI / 2, 0); break;
      case 'structure_block': { const W = p.width || 1, H = p.height || 1, D = p.depth || 1; if (obj.contactShadow) this._addCS(g, W, D); box(W, H, D, applyTexOpts(null), 0, H / 2, 0); break; }
      case 'street_lamp': { const H = p.height || 4.0, hw = p.headWidth || 0.42, pm = std(col, { metalness: 0.3 }); if (obj.contactShadow) this._addCS(g, 0.45, 0.45); cyl(0.06, 0.09, H, 8, pm, 0, H / 2, 0); box(0.08, 0.08, hw * 1.4, pm, 0, H - 0.04, hw * 0.55); box(hw, 0.08, hw * 0.65, emInt > 0 ? new THREE.MeshBasicMaterial({ color: m.emissive || '#ffaa4a' }) : std('#333333'), 0, H - 0.1, hw * 1.05); break; }
      case 'well_prop': { if (obj.contactShadow) this._addCS(g, 1.5, 1.5); const rm = std(sec); cyl(0.68, 0.72, 0.78, 12, applyTexOpts(null), 0, 0.39, 0); cyl(0.54, 0.54, 0.04, 12, p.roofGlow ? new THREE.MeshBasicMaterial({ color: m.emissive || '#ff3b1f' }) : std('#090b0f'), 0, 0.77, 0); box(0.09, 1.1, 0.09, rm, -0.58, 1.25, 0); box(0.09, 1.1, 0.09, rm, 0.58, 1.25, 0); box(1.5, 0.07, 0.92, rm, 0, 1.98, 0.36, 0.62, 0, 0); box(1.5, 0.07, 0.92, rm, 0, 1.98, -0.36, -0.62, 0, 0); if (p.roofGlow) box(0.45, 0.45, 0.03, new THREE.MeshBasicMaterial({ color: m.emissive || '#ff2a1a' }), 0, 2.02, 0.52, 0.62, 0, 0.78); break; }
      case 'entity_figure': { const L = p.limbScale || 1.0, pose = p.pose || 'idle', bm = applyTexOpts(null), sm = std(sec); if (obj.contactShadow) this._addCS(g, 0.65, 0.65); box(0.15, 0.9 * L, 0.15, sm, -0.11, 0.45 * L, 0); box(0.15, 0.9 * L, 0.15, sm, 0.11, 0.45 * L, 0); box(0.42, 0.68 * L, 0.24, bm, 0, 1.22 * L, 0); box(0.24, 0.28, 0.24, bm, 0, 1.72 * L, 0); if (pose === 'reaching') { box(0.12, 0.12, 0.72 * L, bm, -0.28, 1.44 * L, 0.34 * L); box(0.12, 0.12, 0.72 * L, bm, 0.28, 1.44 * L, 0.34 * L); } else { const ah = pose === 'watcher' ? 0.76 * L : 0.88 * L; box(0.11, ah, 0.11, bm, -0.29, 1.2 * L, 0, 0, 0, -0.06); box(0.11, ah, 0.11, bm, 0.29, 1.2 * L, 0, 0, 0, 0.06); } if (p.glowingEyes) { const em = new THREE.MeshBasicMaterial({ color: m.emissive || '#e6f0ff' }); box(0.045, 0.035, 0.03, em, -0.055, 1.74 * L, 0.125); box(0.045, 0.035, 0.03, em, 0.055, 1.74 * L, 0.125); } break; }
      case 'particles_field': {
        const cap = this._activeProfile?.id === 'performance' ? 150 : 280, count = Math.min(cap, Math.max(10, p.count || 140)), W = p.width || 6, H = p.height || 4, D = p.depth || 6, kind = p.kind || 'dust';
        const posArr = new Float32Array(count * 3), velArr = new Float32Array(count);
        for (let i = 0; i < count; i++) { posArr[i * 3] = (Math.random() - 0.5) * W; posArr[i * 3 + 1] = (Math.random() - 0.5) * H; posArr[i * 3 + 2] = (Math.random() - 0.5) * D; velArr[i] = kind === 'rain' ? -(3.2 + Math.random() * 2.0) : kind === 'embers' ? (0.35 + Math.random() * 0.55) : -(0.22 + Math.random() * 0.35); }
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
        const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: col, size: kind === 'rain' ? 0.05 : 0.07, transparent: true, opacity: 0.78, depthWrite: false }));
        g.add(pts); this._particleSystems.set(obj.id, { points: pts, velocities: velArr, kind, W, H, D, count }); break;
      }
      case 'glb_model': { const inst = p.modelId ? this.models.instantiateModel(p.modelId) : null; if (inst) { g.userData.isModelClone = true; this._applyGLBSelectiveEmissive(inst, g, m, p); g.add(inst); if (obj.contactShadow) this._addCS(g, 0.9, 0.9); } else box(0.6, 0.8, 0.6, new THREE.MeshBasicMaterial({ color: col, wireframe: true }), 0, 0.4, 0); break; }
      case 'image_plane': { const W = p.width || 1.0, H = p.height || (customMeta ? Number((W * (customMeta.height / customMeta.width)).toFixed(3)) : 1.0); if (obj.contactShadow) this._addCS(g, W, 0.35); pln(W, H, applyTexOpts(null, { side: THREE.DoubleSide, roughness: 0.9 }), 0, H / 2, 0); break; }
      case 'door': { const W = p.width || 0.92, H = p.height || 2.08; box(W + 0.1, H + 0.05, 0.07, std(col), 0, (H + 0.05) / 2, 0); box(W - 0.04, H - 0.02, 0.09, applyTexOpts(this.textures.getWoodGrain(col)), 0, H / 2, 0.01); box(0.06, 0.06, 0.08, std(sec, { metalness: 0.4 }), W * 0.36, 0.96, 0.06); break; }
      case 'window_blinds': { const W = p.width || 1.35, H = p.height || 1.15, sl = p.slatCount || 10, sm = std('#2b3038'); box(W + 0.1, H + 0.1, 0.06, std(col), 0, H / 2, 0); pln(W, H, customTex ? new THREE.MeshBasicMaterial({ map: customTex }) : new THREE.MeshBasicMaterial({ color: m.emissive || '#1e324a' }), 0, H / 2, 0.035); for (let i = 0; i < sl; i++) box(W - 0.04, 0.022, 0.045, sm, 0, 0.1 + (i / sl) * (H - 0.14), 0.055, 0.42); break; }
      case 'wardrobe': { const W = p.width || 1.1, H = p.height || 2.05, D = p.depth || 0.7, hm = std('#9c8656'); if (obj.contactShadow) this._addCS(g, W, D); box(W, H - 0.06, D, applyTexOpts(this.textures.getWoodGrain(col)), 0, (H - 0.06) / 2, 0); box(W + 0.06, 0.06, D + 0.05, std(sec), 0, H - 0.03, 0); box(0.02, H - 0.14, 0.02, std(sec), 0, (H - 0.06) / 2, D / 2 + 0.005); box(0.03, 0.14, 0.04, hm, -0.07, 1.05, D / 2 + 0.02); box(0.03, 0.14, 0.04, hm, 0.07, 1.05, D / 2 + 0.02); break; }
      case 'bed': { const W = p.width || 1.15, D = p.depth || 2.0, fm = std(sec); if (obj.contactShadow) this._addCS(g, W, D); box(W, 0.2, D, fm, 0, 0.16, 0); box(W, 0.85, 0.08, fm, 0, 0.425, -D / 2 + 0.04); box(W - 0.06, 0.22, D - 0.1, std('#9ea39b'), 0, 0.36, 0.02); box(W - 0.02, 0.18, D * 0.7, applyTexOpts(null), 0, 0.4, 0.22); box(0.62, 0.12, 0.34, std(p.pillowColor || '#b7b9ad'), 0, 0.51, -D / 2 + 0.32, 0.14); break; }
      case 'nightstand': { const W = p.width || 0.52, H = p.height || 0.56, D = p.depth || 0.46, dm = std(sec); if (obj.contactShadow) this._addCS(g, W, D); box(W, H, D, applyTexOpts(this.textures.getWoodGrain(col)), 0, H / 2, 0); box(W - 0.06, H * 0.36, 0.02, dm, 0, H * 0.72, D / 2 + 0.008); box(W - 0.06, H * 0.36, 0.02, dm, 0, H * 0.28, D / 2 + 0.008); break; }
      case 'desk': { const W = p.width || 1.6, H = p.height || 0.76, D = p.depth || 0.85, wm = applyTexOpts(this.textures.getWoodGrain(col)), sm = std(sec); if (obj.contactShadow) this._addCS(g, W, D); box(W, 0.05, D, wm, 0, H - 0.025, 0); box(0.06, H - 0.05, D - 0.06, sm, -W / 2 + 0.05, (H - 0.05) / 2, 0); box(0.46, H - 0.05, D - 0.06, wm, W / 2 - 0.25, (H - 0.05) / 2, 0); box(W - 0.1, H * 0.45, 0.04, sm, 0, H * 0.55, -D / 2 + 0.04); break; }
      case 'desk_chair': { if (obj.contactShadow) this._addCS(g, 0.58, 0.58); const mm = std(sec, { metalness: 0.3 }), fm = applyTexOpts(null); cyl(0.24, 0.28, 0.06, 6, mm, 0, 0.03, 0); cyl(0.035, 0.035, 0.38, 8, mm, 0, 0.25, 0); box(0.48, 0.08, 0.46, fm, 0, 0.46, 0); box(0.06, 0.36, 0.05, mm, 0, 0.65, -0.23); box(0.44, 0.34, 0.07, fm, 0, 0.78, -0.22); break; }
      case 'rug': box(p.width || 2.1, 0.016, p.depth || 1.7, applyTexOpts(this.textures.getRugTexture(col, sec), { roughness: 0.96 }), 0, 0.008, 0); break;
      case 'wall_shelf': { const W = p.width || 0.95, D = p.depth || 0.24, n = p.mediaCount || 6, tc = ['#1b1d24', '#5c2222', '#263f59', '#3d3927']; box(W, 0.04, D, applyTexOpts(null), 0, 0.02, D / 2); for (let i = 0; i < n; i++) box(0.045, 0.16, 0.12, std(tc[i % tc.length]), -W / 2 + 0.1 + i * 0.065, 0.12, D / 2); break; }
      case 'crt_monitor': { if (obj.contactShadow) this._addCS(g, 0.46, 0.44); const pm = std(col), st = customTex || this.textures.getCRTScreen(m.emissive || '#2fa84f', p.screenText || 'C:\\> SCANNING...'); box(0.28, 0.05, 0.26, pm, 0, 0.025, 0); box(0.44, 0.38, 0.24, pm, 0, 0.24, 0.04); box(0.3, 0.28, 0.22, pm, 0, 0.24, -0.15); pln(0.35, 0.27, p.screenOn !== false && emInt > 0 ? new THREE.MeshBasicMaterial({ map: st }) : std('#0b0e0c', { roughness: 0.2 }), 0, 0.25, 0.163); break; }
      case 'pc_tower': { const W = p.width || 0.22, H = p.height || 0.44, D = p.depth || 0.44; if (obj.contactShadow) this._addCS(g, W, D); box(W, H, D, applyTexOpts(null), 0, H / 2, 0); box(W - 0.04, 0.045, 0.02, std(sec), 0, H - 0.08, D / 2 + 0.004); box(0.02, 0.02, 0.02, p.powerLed !== false ? new THREE.MeshBasicMaterial({ color: m.emissive || '#47d15a' }) : std('#222222'), -0.05, H * 0.45, D / 2 + 0.008); break; }
      case 'keyboard': box(0.44, 0.025, 0.16, std(col), 0, 0.0125, 0); box(0.4, 0.016, 0.12, std(sec), 0, 0.026, 0); break;
      case 'mouse': box(0.22, 0.008, 0.2, std(sec), 0, 0.004, 0); box(0.06, 0.028, 0.1, std(col), 0, 0.02, 0.01); break;
      case 'boombox': { if (obj.contactShadow) this._addCS(g, 0.38, 0.18); const sm = std(sec); box(0.36, 0.17, 0.14, applyTexOpts(null), 0, 0.085, 0); cyl(0.052, 0.052, 0.02, 10, sm, -0.11, 0.085, 0.068, Math.PI / 2); cyl(0.052, 0.052, 0.02, 10, sm, 0.11, 0.085, 0.068, Math.PI / 2); box(0.2, 0.02, 0.03, sm, 0, 0.19, 0); break; }
      case 'lava_lamp': { const sm = std(sec); cyl(0.04, 0.055, 0.08, 8, sm, 0, 0.04, 0); cyl(0.022, 0.048, 0.21, 8, emInt > 0 ? new THREE.MeshBasicMaterial({ color: m.emissive || '#ff5c26' }) : std(col), 0, 0.185, 0); cyl(0.018, 0.024, 0.04, 8, sm, 0, 0.31, 0); break; }
      case 'desk_lamp': { if (obj.contactShadow) this._addCS(g, 0.2, 0.2); const mm = std(col, { metalness: 0.35 }); cyl(0.08, 0.09, 0.03, 10, mm, 0, 0.015, 0); box(0.025, 0.34, 0.025, mm, 0, 0.18, -0.02, 0.22); const sh = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.12, 10), mm); sh.position.set(0, 0.34, 0.06); sh.rotation.x = 0.55; g.add(sh); const bl = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), p.isOn !== false && emInt > 0 ? new THREE.MeshBasicMaterial({ color: m.emissive || '#ffca6b' }) : std('#444444')); bl.position.set(0, 0.31, 0.07); g.add(bl); break; }
      case 'ceiling_fan': { const mm = std(col), r = p.bladeRadius || 0.68, n = p.bladeCount || 4; cyl(0.03, 0.03, 0.24, 8, mm, 0, -0.12, 0); cyl(0.11, 0.11, 0.08, 10, mm, 0, -0.26, 0); const dm = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), p.lightOn !== false && emInt > 0 ? new THREE.MeshBasicMaterial({ color: m.emissive || '#ffd285' }) : std('#555555')); dm.position.y = -0.32; g.add(dm); for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; box(r, 0.015, 0.14, std('#3d2c20'), Math.cos(a) * (r * 0.52), -0.25, Math.sin(a) * (r * 0.52), 0, -a, 0); } break; }
      case 'corkboard': { const W = p.width || 0.78, H = p.height || 0.52; box(W + 0.05, H + 0.05, 0.03, std(sec)); pln(W, H, applyTexOpts(this.textures.getCorkboard(col)), 0, 0, 0.017); break; }
      case 'poster': pln(p.width || 0.56, p.height || 0.76, applyTexOpts(this.textures.getPosterTexture(p.title || obj.id, col, sec), { roughness: 0.85 })); break;
      case 'coffee_mug': { const r = p.radius || 0.045, h = p.height || 0.1; cyl(r, r * 0.9, h, 10, applyTexOpts(null), 0, h / 2, 0); cyl(r * 0.82, r * 0.82, 0.01, 10, std(sec), 0, h - 0.008, 0); box(0.018, h * 0.55, 0.035, std(col), r + 0.01, h * 0.52, 0); break; }
      case 'floor_papers': { const n = p.sheetCount || 4, sm = applyTexOpts(null); for (let i = 0; i < n; i++) box(0.21, 0.004, 0.28, sm, (i - 1.5) * 0.08, i * 0.004 + 0.002, ((i % 2) - 0.5) * 0.09, 0, i * 0.55, 0); break; }
      default: box(0.4, 0.4, 0.4, applyTexOpts(null), 0, 0.2, 0);
    }
    return g;
  }

  _stepParticles(dt) {
    for (const sys of this._particleSystems.values()) {
      const attr = sys.points.geometry.getAttribute('position'), arr = attr.array, halfH = sys.H * 0.5;
      for (let i = 0; i < sys.count; i++) {
        let y = arr[i * 3 + 1] + sys.velocities[i] * dt;
        if (y < -halfH) y = halfH; if (y > halfH) y = -halfH;
        arr[i * 3 + 1] = y;
      }
      attr.needsUpdate = true;
    }
  }

  getStats() {
    const doc = this.store.getDoc(), aspectKey = ASPECT_FACTORS[doc.meta.aspect] ? doc.meta.aspect : '4:3';
    const [rw, rh] = this._activeProfile.res[aspectKey] || this._activeProfile.res['4:3'];
    return {
      fps: this._measuredFps, profile: this._activeProfile.label, res: `${rw}x${rh}`,
      calls: this.renderer.info.render.calls, geo: this.renderer.info.memory.geometries,
      tex: this.renderer.info.memory.textures, reb: this._rebuildCount, gran: this._singleUpdateCount
    };
  }

  start() {
    if (this._rafId !== null) return;
    const loop = (now) => {
      if (this._disposed) return;
      this._rafId = requestAnimationFrame(loop);
      const elapsedMs = now - this._lastFrameMs;
      if (elapsedMs < (1000 / this._activeProfile.fpsCap) - 1) return;
      const dt = Math.min(0.1, Math.max(0.016, elapsedMs / 1000)); this._lastFrameMs = now;
      try {
        if (this._particleSystems.size > 0) this._stepParticles(dt);
        if (!this._timelineCameraActive) this.controls.update();
        this.renderer.setRenderTarget(this.renderTarget); this.renderer.clear(); this.renderer.render(this.scene, this.camera);
        this.renderer.setRenderTarget(null); this.renderer.render(this.postScene, this.postCamera);
        if (!this._firstFrameDone) {
          const gl = this.renderer.getContext(), err = gl.getError(); this._firstFrameDone = true;
          if (err !== gl.NO_ERROR) this.onError(new Error(`WebGL error: 0x${err.toString(16)}`)); else this.onFirstFrame();
        }
      } catch (err) { this._disposed = true; cancelAnimationFrame(this._rafId); this.onError(err); return; }
      this._fpsFrames++;
      if (now - this._fpsStart >= 1000) { this._measuredFps = Math.round((this._fpsFrames * 1000) / (now - this._fpsStart)); this._fpsFrames = 0; this._fpsStart = now; }
    };
    this._rafId = requestAnimationFrame(loop);
  }

  dispose() {
    this._disposed = true; cancelAnimationFrame(this._rafId);
    if (this._resizeRaf) cancelAnimationFrame(this._resizeRaf);
    this._ro?.disconnect(); window.removeEventListener('resize', this._onWinResize);
    this._unsubs?.forEach((u) => u());
    for (const id of [...this.meshRegistry.keys()]) this._removeObjectMesh(id);
    this._particleSystems.clear(); this._lightGizmos.clear(); this._videoObjectMap.clear(); this._overriddenIds.clear();
    this.textures.disposeAll(); this.models.disposeAll(); this.videos.disposeAll();
    this.renderTarget?.dispose(); this.postQuad?.geometry.dispose(); this.postMat?.dispose(); this.controls?.dispose(); this.renderer?.dispose();
  }
}