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
  'terrain_ground', 'structure_block', 'street_lamp', 'well_prop', 'entity_figure', 'particles_field',
  'glb_model', 'light_source'
];
export const ALLOWED_LIGHT_TYPES = ['point', 'spot', 'directional'];
export const ALLOWED_PATCH_OPS = ['add', 'update', 'remove', 'setLighting', 'setCamera', 'setRenderProfile', 'setAspect'];
export const ALLOWED_TEXTURE_SIZES = [64, 128, 256];
export const ALLOWED_TEXTURE_MODES = ['tile', 'fit'];
export const MAX_CUSTOM_TEXTURES = 24;
export const MAX_CUSTOM_MODELS = 8;
export const MAX_DYNAMIC_LIGHTS = 5; // Counts ALL placed light_source objects (enabled and disabled)

export const GLB_LIMITS = {
  maxFileBytes: 3 * 1024 * 1024,
  maxTriangles: 25000,
  maxNodes: 150,
  maxMaterials: 16,
  maxImages: 8,
  maxImageDim: 1024,
  maxDataUrlChars: 4200000
};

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
  if (mat.emissiveIntensity !== undefined && !isFiniteNum(mat.emissiveIntensity, 0, 5)) {
    e.push(`${lbl}.emissiveIntensity must be 0..5.`);
  }
  if (mat.roughness !== undefined && !isFiniteNum(mat.roughness, 0, 1)) {
    e.push(`${lbl}.roughness must be 0..1.`);
  }
  if (mat.textureId !== undefined && mat.textureId !== null && (typeof mat.textureId !== 'string' || !ID_REGEX.test(mat.textureId))) {
    e.push(`${lbl}.textureId invalid.`);
  }
  if (mat.secondaryTextureId !== undefined && mat.secondaryTextureId !== null && (typeof mat.secondaryTextureId !== 'string' || !ID_REGEX.test(mat.secondaryTextureId))) {
    e.push(`${lbl}.secondaryTextureId invalid.`);
  }
  if (mat.textureRepeat !== undefined && !isVec2(mat.textureRepeat, 0.1, 32)) {
    e.push(`${lbl}.textureRepeat must be [rx, ry] within 0.1..32.`);
  }
  if (mat.alphaCutout !== undefined && typeof mat.alphaCutout !== 'boolean') {
    e.push(`${lbl}.alphaCutout boolean expected.`);
  }
  return e;
}

export function validateLightSourceProps(p, lbl = 'props', { partial = false } = {}) {
  const e = [];
  if (!isPlain(p)) return [`${lbl}: must be an object.`];
  if (!partial || p.lightType !== undefined) {
    if (!ALLOWED_LIGHT_TYPES.includes(p.lightType)) {
      e.push(`${lbl}.lightType must be ${ALLOWED_LIGHT_TYPES.join(', ')}.`);
    }
  }
  if (p.intensity !== undefined && !isFiniteNum(p.intensity, 0, 12)) e.push(`${lbl}.intensity must be 0..12.`);
  if (p.distance !== undefined && !isFiniteNum(p.distance, 0, 100)) e.push(`${lbl}.distance must be 0..100.`);
  if (p.decay !== undefined && !isFiniteNum(p.decay, 0, 3)) e.push(`${lbl}.decay must be 0..3.`);
  if (p.angle !== undefined && !isFiniteNum(p.angle, 0.05, 1.57)) e.push(`${lbl}.angle must be 0.05..1.57 radians.`);
  if (p.penumbra !== undefined && !isFiniteNum(p.penumbra, 0, 1)) e.push(`${lbl}.penumbra must be 0..1.`);
  if (p.enabled !== undefined && typeof p.enabled !== 'boolean') e.push(`${lbl}.enabled boolean expected.`);
  if (p.showGizmo !== undefined && typeof p.showGizmo !== 'boolean') e.push(`${lbl}.showGizmo boolean expected.`);
  return e;
}

export function validateSceneObject(o, lbl = 'object') {
  const e = [];
  if (!isPlain(o)) return [`${lbl}: object required.`];
  if (!ID_REGEX.test(o.id || '')) e.push(`${lbl}.id invalid.`);
  if (!o.name?.trim()) e.push(`${lbl}.name required.`);
  if (!ALLOWED_CATEGORIES.includes(o.category)) e.push(`${lbl}.category invalid.`);
  if (!ALLOWED_ARCHETYPES.includes(o.archetype)) e.push(`${lbl}.archetype invalid.`);
  if (!isPlain(o.transform) || !isVec3(o.transform.pos, -100, 100) || !isVec3(o.transform.rot, -Math.PI * 4, Math.PI * 4) || !isVec3(o.transform.scale, 0.05, 25)) {
    e.push(`${lbl}.transform invalid.`);
  }
  if (!isPlain(o.material) || !isHex(o.material.color)) {
    e.push(`${lbl}.material.color invalid.`);
  } else {
    e.push(...validateMaterialFields(o.material, `${lbl}.material`));
  }
  if (o.visible !== undefined && typeof o.visible !== 'boolean') e.push(`${lbl}.visible boolean expected.`);
  if (o.contactShadow !== undefined && typeof o.contactShadow !== 'boolean') e.push(`${lbl}.contactShadow boolean expected.`);
  if (o.props !== undefined && !isPlain(o.props)) e.push(`${lbl}.props object expected.`);
  if (o.archetype === 'light_source') {
    e.push(...validateLightSourceProps(o.props, `${lbl}.props`, { partial: false }));
  }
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
    const seen = new Set();
    let dynamicLightCount = 0;
    doc.objects.forEach((o, i) => {
      e.push(...validateSceneObject(o, `objects[${i}]`));
      if (o?.archetype === 'light_source') dynamicLightCount++;
      if (o?.id) {
        if (seen.has(o.id)) e.push(`Duplicate ID "${o.id}".`);
        seen.add(o.id);
      }
    });
    if (dynamicLightCount > MAX_DYNAMIC_LIGHTS) {
      e.push(`Dynamic light count (${dynamicLightCount}) exceeds MAX_DYNAMIC_LIGHTS (${MAX_DYNAMIC_LIGHTS}).`);
    }
  }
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
        if (op.object.archetype === 'light_source') {
          lightCount++;
          if (lightCount > MAX_DYNAMIC_LIGHTS) e.push(`${p}: Dynamic light limit (${MAX_DYNAMIC_LIGHTS}) reached (counts enabled and disabled lights).`);
        }
        objMap.set(op.object.id, op.object);
      }
    } else if (op.op === 'update') {
      const target = objMap.get(op.id);
      if (!target) e.push(`${p}: "${op.id}" not found.`);
      if (!isPlain(op.changes)) e.push(`${p}.changes required.`);
      else {
        if ('id' in op.changes || 'archetype' in op.changes) e.push(`${p}: immutable id/archetype.`);
        if (op.changes.material) {
          if (op.changes.material.color !== undefined && !isHex(op.changes.material.color)) e.push(`${p}.changes.material.color invalid.`);
          e.push(...validateMaterialFields(op.changes.material, `${p}.changes.material`));
        }
        if (target?.archetype === 'light_source' && op.changes.props !== undefined) {
          e.push(...validateLightSourceProps(op.changes.props, `${p}.changes.props`, { partial: true }));
        }
      }
    } else if (op.op === 'remove') {
      const target = objMap.get(op.id);
      if (!target) e.push(`${p}: "${op.id}" not found.`);
      else if (op.id === 'room_shell_01') e.push(`${p}: "room_shell_01" is protected.`);
      else {
        if (target.archetype === 'light_source') lightCount--;
        objMap.delete(op.id);
      }
    } else if (op.op === 'setLighting' && !isPlain(op.changes)) e.push(`${p}.changes required.`);
    else if (op.op === 'setCamera') {
      if (!ID_REGEX.test(op.cameraId || '')) e.push(`${p}.cameraId invalid.`);
      if (op.camera !== undefined) e.push(...validateCameraPreset(op.camera, `${p}.camera`));
    } else if (op.op === 'setRenderProfile' && !ALLOWED_PROFILES.includes(op.profile)) e.push(`${p}.profile invalid.`);
    else if (op.op === 'setAspect' && !ALLOWED_ASPECTS.includes(op.aspect)) e.push(`${p}.aspect invalid.`);
  });
  return { valid: e.length === 0, errors: e };
}

export function validateTextureAsset(asset, lbl = 'texture') {
  const e = [];
  if (!isPlain(asset)) return [`${lbl}: object required.`];
  if (typeof asset.id !== 'string' || !ID_REGEX.test(asset.id)) e.push(`${lbl}.id invalid.`);
  if (typeof asset.name !== 'string' || !asset.name.trim()) e.push(`${lbl}.name required.`);
  if (!isFiniteNum(asset.width, 1, 256)) e.push(`${lbl}.width must be 1..256.`);
  if (!isFiniteNum(asset.height, 1, 256)) e.push(`${lbl}.height must be 1..256.`);
  if (typeof asset.hasAlpha !== 'boolean') e.push(`${lbl}.hasAlpha boolean expected.`);
  if (!ALLOWED_TEXTURE_MODES.includes(asset.mode)) e.push(`${lbl}.mode must be tile or fit.`);
  if (!ALLOWED_TEXTURE_SIZES.includes(asset.maxSize)) e.push(`${lbl}.maxSize must be 64, 128, or 256.`);
  if (typeof asset.dataUrl !== 'string' || !/^data:image\/(png|webp|jpeg);base64,/.test(asset.dataUrl)) {
    e.push(`${lbl}.dataUrl must be a base64 image data URL.`);
  } else if (asset.dataUrl.length > 360000) {
    e.push(`${lbl}.dataUrl exceeds 360 KB limit.`);
  }
  return e;
}

export function validateModelAsset(asset, lbl = 'model') {
  const e = [];
  if (!isPlain(asset)) return [`${lbl}: object required.`];
  if (typeof asset.id !== 'string' || !ID_REGEX.test(asset.id)) e.push(`${lbl}.id invalid.`);
  if (typeof asset.name !== 'string' || !asset.name.trim()) e.push(`${lbl}.name required.`);
  if (!isFiniteNum(asset.triangles, 1, GLB_LIMITS.maxTriangles)) e.push(`${lbl}.triangles must be 1..${GLB_LIMITS.maxTriangles}.`);
  if (!isFiniteNum(asset.nodes, 1, GLB_LIMITS.maxNodes)) e.push(`${lbl}.nodes must be 1..${GLB_LIMITS.maxNodes}.`);
  if (!isFiniteNum(asset.materials, 0, GLB_LIMITS.maxMaterials)) e.push(`${lbl}.materials must be 0..${GLB_LIMITS.maxMaterials}.`);
  if (typeof asset.dataUrl !== 'string' || !/^data:(model\/gltf-binary|application\/octet-stream);base64,/.test(asset.dataUrl)) {
    e.push(`${lbl}.dataUrl must be a base64 GLB data URL.`);
  } else if (asset.dataUrl.length > GLB_LIMITS.maxDataUrlChars) {
    e.push(`${lbl}.dataUrl exceeds size limit.`);
  }
  return e;
}

export function validateAssetsBlock(assets) {
  const e = [];
  if (!isPlain(assets)) return ['assets must be an object.'];
  if (assets.textures !== undefined) {
    if (!isPlain(assets.textures)) e.push('assets.textures must be a map object.');
    else {
      const keys = Object.keys(assets.textures);
      if (keys.length > MAX_CUSTOM_TEXTURES) e.push(`assets.textures exceeds max count (${MAX_CUSTOM_TEXTURES}).`);
      keys.forEach((k) => {
        const item = assets.textures[k];
        e.push(...validateTextureAsset(item, `assets.textures.${k}`));
        if (item && item.id !== k) e.push(`assets.textures.${k}.id must match key "${k}".`);
      });
    }
  }
  if (assets.models !== undefined) {
    if (!isPlain(assets.models)) e.push('assets.models must be a map object.');
    else {
      const keys = Object.keys(assets.models);
      if (keys.length > MAX_CUSTOM_MODELS) e.push(`assets.models exceeds max count (${MAX_CUSTOM_MODELS}).`);
      keys.forEach((k) => {
        const item = assets.models[k];
        e.push(...validateModelAsset(item, `assets.models.${k}`));
        if (item && item.id !== k) e.push(`assets.models.${k}.id must match key "${k}".`);
      });
    }
  }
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