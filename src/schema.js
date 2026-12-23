// src/schema.js
export const SCHEMA_VERSION = 1;
export const BUNDLE_VERSION = 1;
export const ALLOWED_PROFILES = ['performance', 'balanced'];
export const ALLOWED_ASPECTS = ['4:3', '9:16', '16:9', '1:1'];
export const ALLOWED_CATEGORIES = ['architecture', 'furniture', 'electronics', 'decor', 'clutter', 'lighting_prop'];
export const ALLOWED_ARCHETYPES = [
  'room_shell', 'door', 'window_blinds', 'wardrobe', 'bed', 'nightstand', 'desk', 'desk_chair',
  'rug', 'crt_monitor', 'pc_tower', 'keyboard', 'mouse', 'boombox', 'lava_lamp', 'desk_lamp',
  'coffee_mug', 'corkboard', 'wall_shelf', 'ceiling_fan', 'poster', 'floor_papers', 'image_plane',
  'video_plane', 'terrain_ground', 'structure_block', 'street_lamp', 'well_prop', 'entity_figure',
  'particles_field', 'glb_model', 'light_source'
];
export const ALLOWED_LIGHT_TYPES = ['point', 'spot', 'directional'];
export const ALLOWED_PATCH_OPS = ['add', 'update', 'remove', 'setLighting', 'setCamera', 'setRenderProfile', 'setAspect', 'setTimeline'];
export const ALLOWED_TEXTURE_SIZES = [64, 128, 256];
export const ALLOWED_TEXTURE_MODES = ['tile', 'fit'];
export const ALLOWED_TRACK_TYPES = ['cameraCut', 'cameraTween', 'objectTransform', 'objectVisibility', 'lightControl', 'moodSwitch', 'subtitle', 'hudPopup', 'audioCue', 'videoControl'];
export const ALLOWED_EASINGS = ['linear', 'easeInOut', 'easeOut', 'easeIn'];
export const ALLOWED_KEYFRAME_MODES = ['smooth', 'cut'];
export const ALLOWED_HUD_STYLES = ['system', 'clock', 'warning'];
export const ALLOWED_SFX_NAMES = ['chair_creak', 'light_switch', 'horror_sting', 'footstep', 'hud_beep', 'wind_drone'];

export const MAX_CUSTOM_TEXTURES = 24;
export const MAX_CUSTOM_MODELS = 8;
export const MAX_CUSTOM_AUDIO = 6;
export const MAX_CUSTOM_VIDEOS = 2;
export const MAX_DYNAMIC_LIGHTS = 5;
export const MAX_TIMELINE_DURATION = 120;
export const MAX_TIMELINE_TRACKS = 64;
export const MAX_CAMERA_KEYFRAMES = 32;

export const GLB_LIMITS = {
  maxFileBytes: 3 * 1024 * 1024, maxTriangles: 25000, maxNodes: 150,
  maxMaterials: 16, maxImages: 8, maxImageDim: 1024, maxDataUrlChars: 4200000
};
export const AUDIO_LIMITS = { maxFileBytes: 8 * 1024 * 1024, maxDataUrlChars: 2100000 };
export const VIDEO_LIMITS = { maxFileBytes: 20 * 1024 * 1024, maxDim: 1280 };
export const ID_REGEX = /^[a-zA-Z0-9_-]{2,48}$/;

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isVec2 = (v, min = 0.1, max = 32) => Array.isArray(v) && v.length === 2 && v.every((n) => isFiniteNum(n, min, max));
const isVec3 = (v, min = -500, max = 500) => Array.isArray(v) && v.length === 3 && v.every((n) => isFiniteNum(n, min, max));
const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

function validateMaterialFields(mat, lbl) {
  const e = [];
  if (mat.secondaryColor !== undefined && !isHex(mat.secondaryColor)) e.push(`${lbl}.secondaryColor invalid.`);
  if (mat.emissive !== undefined && !isHex(mat.emissive)) e.push(`${lbl}.emissive invalid.`);
  if (mat.emissiveIntensity !== undefined && !isFiniteNum(mat.emissiveIntensity, 0, 5)) e.push(`${lbl}.emissiveIntensity 0..5.`);
  if (mat.roughness !== undefined && !isFiniteNum(mat.roughness, 0, 1)) e.push(`${lbl}.roughness 0..1.`);
  if (mat.textureId !== undefined && mat.textureId !== null && (typeof mat.textureId !== 'string' || !ID_REGEX.test(mat.textureId))) e.push(`${lbl}.textureId invalid.`);
  if (mat.secondaryTextureId !== undefined && mat.secondaryTextureId !== null && (typeof mat.secondaryTextureId !== 'string' || !ID_REGEX.test(mat.secondaryTextureId))) e.push(`${lbl}.secondaryTextureId invalid.`);
  if (mat.textureRepeat !== undefined && !isVec2(mat.textureRepeat, 0.1, 32)) e.push(`${lbl}.textureRepeat invalid.`);
  if (mat.alphaCutout !== undefined && typeof mat.alphaCutout !== 'boolean') e.push(`${lbl}.alphaCutout boolean expected.`);
  if (mat.chromaKey !== undefined) {
    const ck = mat.chromaKey;
    if (!isPlain(ck)) e.push(`${lbl}.chromaKey must be object.`);
    else {
      if (ck.enabled !== undefined && typeof ck.enabled !== 'boolean') e.push(`${lbl}.chromaKey.enabled bool.`);
      if (ck.color !== undefined && !isHex(ck.color)) e.push(`${lbl}.chromaKey.color hex.`);
      if (ck.threshold !== undefined && !isFiniteNum(ck.threshold, 0, 1)) e.push(`${lbl}.chromaKey.threshold 0..1.`);
      if (ck.softness !== undefined && !isFiniteNum(ck.softness, 0, 0.5)) e.push(`${lbl}.chromaKey.softness 0..0.5.`);
    }
  }
  return e;
}

export function validateLightSourceProps(p, lbl = 'props', { partial = false } = {}) {
  const e = [];
  if (!isPlain(p)) return [`${lbl}: object required.`];
  if ((!partial || p.lightType !== undefined) && !ALLOWED_LIGHT_TYPES.includes(p.lightType)) e.push(`${lbl}.lightType invalid.`);
  if (p.intensity !== undefined && !isFiniteNum(p.intensity, 0, 12)) e.push(`${lbl}.intensity 0..12.`);
  if (p.distance !== undefined && !isFiniteNum(p.distance, 0, 100)) e.push(`${lbl}.distance 0..100.`);
  if (p.decay !== undefined && !isFiniteNum(p.decay, 0, 3)) e.push(`${lbl}.decay 0..3.`);
  if (p.angle !== undefined && !isFiniteNum(p.angle, 0.05, 1.57)) e.push(`${lbl}.angle 0.05..1.57.`);
  if (p.penumbra !== undefined && !isFiniteNum(p.penumbra, 0, 1)) e.push(`${lbl}.penumbra 0..1.`);
  if (p.enabled !== undefined && typeof p.enabled !== 'boolean') e.push(`${lbl}.enabled bool.`);
  if (p.showGizmo !== undefined && typeof p.showGizmo !== 'boolean') e.push(`${lbl}.showGizmo bool.`);
  return e;
}

export function validateSceneObject(o, lbl = 'object') {
  const e = [];
  if (!isPlain(o)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(o.id || '')) e.push(`${lbl}.id invalid.`);
  if (!o.name?.trim()) e.push(`${lbl}.name required.`);
  if (!ALLOWED_CATEGORIES.includes(o.category)) e.push(`${lbl}.category invalid.`);
  if (!ALLOWED_ARCHETYPES.includes(o.archetype)) e.push(`${lbl}.archetype invalid.`);
  if (!isPlain(o.transform) || !isVec3(o.transform.pos, -100, 100) || !isVec3(o.transform.rot, -Math.PI * 4, Math.PI * 4) || !isVec3(o.transform.scale, 0.05, 25)) e.push(`${lbl}.transform invalid.`);
  if (!isPlain(o.material) || !isHex(o.material.color)) e.push(`${lbl}.material.color invalid.`);
  else e.push(...validateMaterialFields(o.material, `${lbl}.material`));
  if (o.visible !== undefined && typeof o.visible !== 'boolean') e.push(`${lbl}.visible bool.`);
  if (o.contactShadow !== undefined && typeof o.contactShadow !== 'boolean') e.push(`${lbl}.contactShadow bool.`);
  if (o.props !== undefined && !isPlain(o.props)) e.push(`${lbl}.props object expected.`);
  if (o.archetype === 'light_source') e.push(...validateLightSourceProps(o.props, `${lbl}.props`, { partial: false }));
  return e;
}

export function validateLighting(l) {
  const e = [];
  if (!isPlain(l)) return ['lighting required.'];
  if (!isHex(l.ambientColor) || !isFiniteNum(l.ambientIntensity, 0, 5)) e.push('lighting.ambient invalid.');
  if (!isPlain(l.keyLight) || !isVec3(l.keyLight.pos, -50, 50) || !isHex(l.keyLight.color) || !isFiniteNum(l.keyLight.intensity, 0, 10)) e.push('lighting.keyLight invalid.');
  if (!isPlain(l.accentLight) || !isVec3(l.accentLight.pos, -50, 50) || !isHex(l.accentLight.color) || !isFiniteNum(l.accentLight.intensity, 0, 10) || typeof l.accentLight.enabled !== 'boolean') e.push('lighting.accentLight invalid.');
  if (!isPlain(l.fog) || !isHex(l.fog.color) || typeof l.fog.near !== 'number' || l.fog.near < 0 || typeof l.fog.far !== 'number' || l.fog.far <= l.fog.near) e.push('lighting.fog invalid.');
  return e;
}

export function validateCameraPreset(c, k = 'camera') {
  const e = [];
  if (!isPlain(c)) return [`${k}: object required.`];
  if (!ID_REGEX.test(c.id || '') || !c.label?.trim() || !isVec3(c.pos, -100, 100) || !isVec3(c.target, -100, 100) || !isFiniteNum(c.fov, 20, 100)) e.push(`${k} invalid.`);
  return e;
}

export function validateCameraKeyframe(kf, lbl = 'kf', duration = MAX_TIMELINE_DURATION) {
  const e = [];
  if (!isPlain(kf)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(kf.id || '')) e.push(`${lbl}.id invalid.`);
  if (!isFiniteNum(kf.t, 0, duration)) e.push(`${lbl}.t must be 0..${duration}.`);
  if (!isVec3(kf.pos, -100, 100) || !isVec3(kf.target, -100, 100) || !isFiniteNum(kf.fov, 20, 100)) e.push(`${lbl}: pos/target/fov invalid.`);
  if (kf.mode !== undefined && !ALLOWED_KEYFRAME_MODES.includes(kf.mode)) e.push(`${lbl}.mode must be smooth or cut.`);
  if (kf.easing !== undefined && !ALLOWED_EASINGS.includes(kf.easing)) e.push(`${lbl}.easing invalid.`);
  return e;
}

export function validateTimelineTrack(tr, lbl = 'track', doc = null, duration = MAX_TIMELINE_DURATION) {
  const e = [];
  if (!isPlain(tr)) return [`${lbl}: must be object.`];
  if (!ID_REGEX.test(tr.id || '')) e.push(`${lbl}.id invalid.`);
  if (!ALLOWED_TRACK_TYPES.includes(tr.type)) { e.push(`${lbl}.type invalid.`); return e; }
  if (tr.easing !== undefined && !ALLOWED_EASINGS.includes(tr.easing)) e.push(`${lbl}.easing invalid.`);
  const camPresets = doc?.cameras?.presets || null, objIds = doc ? new Set(doc.objects.map((o) => o.id)) : null;

  if (['cameraCut', 'objectVisibility', 'lightControl', 'moodSwitch', 'audioCue'].includes(tr.type)) {
    if (!isFiniteNum(tr.t, 0, duration)) e.push(`${lbl}.t must be 0..${duration}.`);
    if (tr.t1 !== undefined && (!isFiniteNum(tr.t1, 0, duration) || tr.t1 < tr.t)) e.push(`${lbl}.t1 invalid.`);
  } else {
    if (!isFiniteNum(tr.t0, 0, duration) || !isFiniteNum(tr.t1, 0, duration) || tr.t1 < tr.t0) e.push(`${lbl}.t0/t1 invalid.`);
  }

  if (tr.type === 'cameraCut') {
    if (!ID_REGEX.test(tr.cameraId || '') || (camPresets && !camPresets[tr.cameraId])) e.push(`${lbl}.cameraId invalid.`);
  } else if (tr.type === 'cameraTween') {
    if (!ID_REGEX.test(tr.fromCameraId || '') || (camPresets && !camPresets[tr.fromCameraId])) e.push(`${lbl}.fromCameraId invalid.`);
    if (!ID_REGEX.test(tr.toCameraId || '') || (camPresets && !camPresets[tr.toCameraId])) e.push(`${lbl}.toCameraId invalid.`);
  } else if (tr.type === 'objectTransform' || tr.type === 'videoControl') {
    const target = tr.objectId || tr.idTarget;
    if (!ID_REGEX.test(target || '') || (objIds && !objIds.has(target))) e.push(`${lbl}.objectId invalid.`);
    if (tr.type === 'objectTransform') {
      if (tr.toPos !== undefined && !isVec3(tr.toPos, -100, 100)) e.push(`${lbl}.toPos invalid.`);
      if (tr.toRot !== undefined && !isVec3(tr.toRot, -Math.PI * 4, Math.PI * 4)) e.push(`${lbl}.toRot invalid.`);
      if (tr.toScale !== undefined && !isVec3(tr.toScale, 0.05, 25)) e.push(`${lbl}.toScale invalid.`);
    }
  } else if (tr.type === 'objectVisibility') {
    if (!ID_REGEX.test(tr.objectId || '') || (objIds && !objIds.has(tr.objectId))) e.push(`${lbl}.objectId invalid.`);
    if (typeof tr.visible !== 'boolean') e.push(`${lbl}.visible bool.`);
  } else if (tr.type === 'lightControl') {
    if (tr.objectId !== '__env__' && (!ID_REGEX.test(tr.objectId || '') || (objIds && !objIds.has(tr.objectId)))) e.push(`${lbl}.objectId invalid.`);
    if (tr.intensity !== undefined && !isFiniteNum(tr.intensity, 0, 12)) e.push(`${lbl}.intensity invalid.`);
    if (tr.color !== undefined && !isHex(tr.color)) e.push(`${lbl}.color invalid.`);
  } else if (tr.type === 'moodSwitch') {
    if (typeof tr.moodId !== 'string' || !tr.moodId.trim()) e.push(`${lbl}.moodId required.`);
  } else if (tr.type === 'subtitle') {
    if (typeof tr.text !== 'string' || tr.text.length > 220) e.push(`${lbl}.text <= 220 chars.`);
  } else if (tr.type === 'hudPopup') {
    if (typeof tr.title !== 'string' || !tr.title.trim()) e.push(`${lbl}.title required.`);
    if (tr.style !== undefined && !ALLOWED_HUD_STYLES.includes(tr.style)) e.push(`${lbl}.style invalid.`);
  } else if (tr.type === 'audioCue') {
    if (typeof tr.sound !== 'string' || (!ALLOWED_SFX_NAMES.includes(tr.sound) && !ID_REGEX.test(tr.sound))) e.push(`${lbl}.sound invalid.`);
    if (tr.volume !== undefined && !isFiniteNum(tr.volume, 0, 1)) e.push(`${lbl}.volume 0..1.`);
  }
  return e;
}

export function validateTimeline(tl, doc = null) {
  const e = [];
  if (!isPlain(tl)) return ['timeline must be object.'];
  if (!isFiniteNum(tl.duration, 1, MAX_TIMELINE_DURATION)) e.push(`timeline.duration must be 1..${MAX_TIMELINE_DURATION}.`);
  if (tl.loop !== undefined && typeof tl.loop !== 'boolean') e.push('timeline.loop bool.');
  if (!Array.isArray(tl.tracks)) e.push('timeline.tracks array.');
  else {
    if (tl.tracks.length > MAX_TIMELINE_TRACKS) e.push(`timeline.tracks max ${MAX_TIMELINE_TRACKS}.`);
    const seen = new Set();
    tl.tracks.forEach((tr, i) => {
      e.push(...validateTimelineTrack(tr, `tracks[${i}]`, doc, tl.duration || MAX_TIMELINE_DURATION));
      if (tr?.id) { if (seen.has(tr.id)) e.push(`Duplicate track ID "${tr.id}".`); seen.add(tr.id); }
    });
  }
  if (tl.cameraKeyframes !== undefined) {
    if (!Array.isArray(tl.cameraKeyframes)) e.push('timeline.cameraKeyframes array.');
    else {
      if (tl.cameraKeyframes.length > MAX_CAMERA_KEYFRAMES) e.push(`cameraKeyframes max ${MAX_CAMERA_KEYFRAMES}.`);
      const seenK = new Set();
      tl.cameraKeyframes.forEach((kf, i) => {
        e.push(...validateCameraKeyframe(kf, `cameraKeyframes[${i}]`, tl.duration || MAX_TIMELINE_DURATION));
        if (kf?.id) { if (seenK.has(kf.id)) e.push(`Duplicate kf ID "${kf.id}".`); seenK.add(kf.id); }
      });
    }
  }
  return e;
}

export function validateSceneDocument(doc) {
  const e = [];
  if (!isPlain(doc)) return { valid: false, errors: ['SceneDocument must be object.'] };
  if (doc.schemaVersion !== SCHEMA_VERSION) e.push('schemaVersion invalid.');
  if (!isPlain(doc.meta) || !ID_REGEX.test(doc.meta.id || '') || !doc.meta.name?.trim() || !ALLOWED_ASPECTS.includes(doc.meta.aspect)) e.push('meta invalid.');
  if (!ALLOWED_PROFILES.includes(doc.renderProfile)) e.push('renderProfile invalid.');
  e.push(...validateLighting(doc.lighting));
  if (!isPlain(doc.cameras) || !isPlain(doc.cameras.presets)) e.push('cameras invalid.');
  else {
    Object.keys(doc.cameras.presets).forEach((k) => e.push(...validateCameraPreset(doc.cameras.presets[k], `cameras.${k}`)));
    if (!doc.cameras.presets[doc.cameras.activeId]) e.push('cameras.activeId missing.');
  }
  if (!Array.isArray(doc.objects) || !doc.objects.length) e.push('objects empty.');
  else {
    const seen = new Set(); let lightCount = 0;
    doc.objects.forEach((o, i) => {
      e.push(...validateSceneObject(o, `objects[${i}]`));
      if (o?.archetype === 'light_source') lightCount++;
      if (o?.id) { if (seen.has(o.id)) e.push(`Duplicate ID "${o.id}".`); seen.add(o.id); }
    });
    if (lightCount > MAX_DYNAMIC_LIGHTS) e.push(`Dynamic light count exceeds ${MAX_DYNAMIC_LIGHTS}.`);
  }
  if (doc.timeline !== undefined && doc.timeline !== null) e.push(...validateTimeline(doc.timeline, doc));
  return { valid: e.length === 0, errors: e };
}

export function validatePatch(patch, doc) {
  const e = [];
  if (!isPlain(patch) || !Array.isArray(patch.ops) || !patch.ops.length) return { valid: false, errors: ['Patch requires ops array.'] };
  const objMap = new Map((doc?.objects || []).map((o) => [o.id, o]));
  let lightCount = (doc?.objects || []).filter((o) => o.archetype === 'light_source').length;

  patch.ops.forEach((op, i) => {
    const p = `ops[${i}]`;
    if (!isPlain(op) || !ALLOWED_PATCH_OPS.includes(op.op)) { e.push(`${p}.op invalid.`); return; }
    if (op.op === 'add') {
      e.push(...validateSceneObject(op.object, `${p}.object`));
      if (op.object && objMap.has(op.object.id)) e.push(`${p}: duplicate ID "${op.object.id}".`);
      else if (op.object?.id) {
        if (op.object.archetype === 'light_source' && ++lightCount > MAX_DYNAMIC_LIGHTS) e.push(`${p}: Dynamic light limit (${MAX_DYNAMIC_LIGHTS}) reached.`);
        objMap.set(op.object.id, op.object);
      }
    } else if (op.op === 'update') {
      const target = objMap.get(op.id);
      if (!target) e.push(`${p}: "${op.id}" not found.`);
      if (!isPlain(op.changes)) e.push(`${p}.changes required.`);
      else {
        if ('id' in op.changes || 'archetype' in op.changes) e.push(`${p}: immutable id/archetype.`);
        if (op.changes.material) {
          if (op.changes.material.color !== undefined && !isHex(op.changes.material.color)) e.push(`${p}.material.color invalid.`);
          e.push(...validateMaterialFields(op.changes.material, `${p}.material`));
        }
        if (target?.archetype === 'light_source' && op.changes.props !== undefined) e.push(...validateLightSourceProps(op.changes.props, `${p}.props`, { partial: true }));
      }
    } else if (op.op === 'remove') {
      const target = objMap.get(op.id);
      if (!target) e.push(`${p}: "${op.id}" not found.`);
      else if (op.id === 'room_shell_01') e.push(`${p}: "room_shell_01" is protected.`);
      else { if (target.archetype === 'light_source') lightCount--; objMap.delete(op.id); }
    } else if (op.op === 'setLighting' && !isPlain(op.changes)) e.push(`${p}.changes required.`);
    else if (op.op === 'setCamera') {
      if (!ID_REGEX.test(op.cameraId || '')) e.push(`${p}.cameraId invalid.`);
      if (op.camera !== undefined) e.push(...validateCameraPreset(op.camera, `${p}.camera`));
    } else if (op.op === 'setRenderProfile' && !ALLOWED_PROFILES.includes(op.profile)) e.push(`${p}.profile invalid.`);
    else if (op.op === 'setAspect' && !ALLOWED_ASPECTS.includes(op.aspect)) e.push(`${p}.aspect invalid.`);
    else if (op.op === 'setTimeline') {
      if (op.timeline !== null) e.push(...validateTimeline(op.timeline, { ...doc, objects: [...objMap.values()] }));
    }
  });
  return { valid: e.length === 0, errors: e };
}

export function validateTextureAsset(a, lbl = 'texture') {
  const e = [];
  if (!isPlain(a)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(a.id || '') || !a.name?.trim()) e.push(`${lbl}: id/name invalid.`);
  if (!isFiniteNum(a.width, 1, 256) || !isFiniteNum(a.height, 1, 256) || typeof a.hasAlpha !== 'boolean') e.push(`${lbl}: dims/alpha invalid.`);
  if (!ALLOWED_TEXTURE_MODES.includes(a.mode) || !ALLOWED_TEXTURE_SIZES.includes(a.maxSize)) e.push(`${lbl}: mode/maxSize invalid.`);
  if (typeof a.dataUrl !== 'string' || !/^data:image\/(png|webp|jpeg);base64,/.test(a.dataUrl) || a.dataUrl.length > 360000) e.push(`${lbl}.dataUrl invalid.`);
  return e;
}

export function validateModelAsset(a, lbl = 'model') {
  const e = [];
  if (!isPlain(a)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(a.id || '') || !a.name?.trim()) e.push(`${lbl}: id/name invalid.`);
  if (!isFiniteNum(a.triangles, 1, GLB_LIMITS.maxTriangles) || !isFiniteNum(a.nodes, 1, GLB_LIMITS.maxNodes) || !isFiniteNum(a.materials, 0, GLB_LIMITS.maxMaterials)) e.push(`${lbl}: counts exceed limits.`);
  if (typeof a.dataUrl !== 'string' || !/^data:(model\/gltf-binary|application\/octet-stream);base64,/.test(a.dataUrl) || a.dataUrl.length > GLB_LIMITS.maxDataUrlChars) e.push(`${lbl}.dataUrl invalid.`);
  return e;
}

export function validateAudioAsset(a, lbl = 'audio') {
  const e = [];
  if (!isPlain(a)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(a.id || '') || !a.name?.trim()) e.push(`${lbl}: id/name invalid.`);
  if (a.storage === 'idb_blob') {
    if (!isFiniteNum(a.bytes, 1, AUDIO_LIMITS.maxFileBytes)) e.push(`${lbl}.bytes exceeds 8 MB.`);
  } else if (typeof a.dataUrl !== 'string' || !/^data:audio\/(mpeg|mp3|wav|wave|ogg|webm|mp4|aac);base64,/.test(a.dataUrl) || a.dataUrl.length > AUDIO_LIMITS.maxDataUrlChars) {
    e.push(`${lbl}.dataUrl invalid.`);
  }
  return e;
}

export function validateVideoAsset(a, lbl = 'video') {
  const e = [];
  if (!isPlain(a)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(a.id || '') || !a.name?.trim()) e.push(`${lbl}: id/name invalid.`);
  if (a.storage !== 'idb_blob' || !isFiniteNum(a.bytes, 1, VIDEO_LIMITS.maxFileBytes)) e.push(`${lbl}: must be binary blob <= 20 MB.`);
  if (!isFiniteNum(a.width, 1, VIDEO_LIMITS.maxDim) || !isFiniteNum(a.height, 1, VIDEO_LIMITS.maxDim)) e.push(`${lbl}: resolution exceeds ${VIDEO_LIMITS.maxDim}px.`);
  return e;
}

export function validateAssetsBlock(assets) {
  const e = [];
  if (!isPlain(assets)) return ['assets must be object.'];
  const chkMap = (map, max, fn, name) => {
    if (map === undefined) return;
    if (!isPlain(map)) { e.push(`assets.${name} must be map.`); return; }
    const keys = Object.keys(map);
    if (keys.length > max) e.push(`assets.${name} exceeds max (${max}).`);
    keys.forEach((k) => { e.push(...fn(map[k], `assets.${name}.${k}`)); if (map[k] && map[k].id !== k) e.push(`assets.${name}.${k}.id mismatch.`); });
  };
  chkMap(assets.textures, MAX_CUSTOM_TEXTURES, validateTextureAsset, 'textures');
  chkMap(assets.models, MAX_CUSTOM_MODELS, validateModelAsset, 'models');
  chkMap(assets.audio, MAX_CUSTOM_AUDIO, validateAudioAsset, 'audio');
  chkMap(assets.videos, MAX_CUSTOM_VIDEOS, validateVideoAsset, 'videos');
  return e;
}

export function validateProjectBundle(b) {
  const e = [];
  if (!isPlain(b) || b.bundleVersion !== BUNDLE_VERSION) e.push('Invalid bundleVersion.');
  const a = validateSceneDocument(b?.activeScene);
  if (!a.valid) e.push(...a.errors.map((x) => `activeScene.${x}`));
  if (!Array.isArray(b?.snapshots)) e.push('snapshots array required.');
  else b.snapshots.forEach((s, i) => {
    if (!isPlain(s) || !s.name?.trim()) e.push(`snapshots[${i}] missing name.`);
    else { const r = validateSceneDocument(s.scene); if (!r.valid) e.push(...r.errors.map((x) => `snapshots[${i}].${x}`)); }
  });
  if (b?.assets !== undefined) e.push(...validateAssetsBlock(b.assets));
  return { valid: e.length === 0, errors: e };
}