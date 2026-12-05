// src/schema.js
export const SCHEMA_VERSION = 1;
export const BUNDLE_VERSION = 1;
export const ALLOWED_PROFILES = ['performance', 'balanced'];
export const ALLOWED_ASPECTS = ['4:3', '9:16'];
export const ALLOWED_CATEGORIES = ['architecture', 'furniture', 'electronics', 'decor', 'clutter', 'lighting_prop'];
export const ALLOWED_ARCHETYPES = [
  'room_shell', 'door', 'window_blinds', 'wardrobe', 'bed', 'nightstand', 'desk', 'desk_chair',
  'rug', 'crt_monitor', 'pc_tower', 'keyboard', 'mouse', 'boombox', 'lava_lamp', 'desk_lamp',
  'coffee_mug', 'corkboard', 'wall_shelf', 'ceiling_fan', 'poster', 'floor_papers'
];
export const ALLOWED_PATCH_OPS = ['add', 'update', 'remove', 'setLighting', 'setCamera', 'setRenderProfile'];
export const ID_REGEX = /^[a-zA-Z0-9_-]{2,48}$/;

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isVec3 = (v, min = -500, max = 500) =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max);
const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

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
  if (!isPlain(o.material) || !isHex(o.material.color)) e.push(`${lbl}.material.color invalid.`);
  if (o.material?.secondaryColor !== undefined && !isHex(o.material.secondaryColor)) e.push(`${lbl}.secondaryColor invalid.`);
  if (o.material?.emissive !== undefined && !isHex(o.material.emissive)) e.push(`${lbl}.emissive invalid.`);
  if (o.material?.roughness !== undefined && (typeof o.material.roughness !== 'number' || o.material.roughness < 0 || o.material.roughness > 1)) {
    e.push(`${lbl}.roughness must be 0..1.`);
  }
  if (o.visible !== undefined && typeof o.visible !== 'boolean') e.push(`${lbl}.visible boolean expected.`);
  if (o.contactShadow !== undefined && typeof o.contactShadow !== 'boolean') e.push(`${lbl}.contactShadow boolean expected.`);
  if (o.props !== undefined && !isPlain(o.props)) e.push(`${lbl}.props object expected.`);
  return e;
}

export function validateLighting(l) {
  const e = [];
  if (!isPlain(l)) return ['lighting required.'];
  if (!isHex(l.ambientColor) || typeof l.ambientIntensity !== 'number' || l.ambientIntensity < 0 || l.ambientIntensity > 5) e.push('lighting.ambient invalid.');
  if (!isPlain(l.keyLight) || !isVec3(l.keyLight.pos, -50, 50) || !isHex(l.keyLight.color) || typeof l.keyLight.intensity !== 'number' || l.keyLight.intensity < 0 || l.keyLight.intensity > 10) e.push('lighting.keyLight invalid.');
  if (!isPlain(l.accentLight) || !isVec3(l.accentLight.pos, -50, 50) || !isHex(l.accentLight.color) || typeof l.accentLight.intensity !== 'number' || typeof l.accentLight.enabled !== 'boolean') e.push('lighting.accentLight invalid.');
  if (!isPlain(l.fog) || !isHex(l.fog.color) || typeof l.fog.near !== 'number' || l.fog.near < 0 || typeof l.fog.far !== 'number' || l.fog.far <= l.fog.near) e.push('lighting.fog invalid.');
  return e;
}

export function validateCameraPreset(c, k = 'camera') {
  const e = [];
  if (!isPlain(c)) return [`${k}: object required.`];
  if (!ID_REGEX.test(c.id || '') || !c.label?.trim() || !isVec3(c.pos, -100, 100) || !isVec3(c.target, -100, 100) || typeof c.fov !== 'number' || c.fov < 20 || c.fov > 100) e.push(`${k} invalid.`);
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
    doc.objects.forEach((o, i) => {
      e.push(...validateSceneObject(o, `objects[${i}]`));
      if (o?.id) {
        if (seen.has(o.id)) e.push(`Duplicate ID "${o.id}".`);
        seen.add(o.id);
      }
    });
  }
  return { valid: e.length === 0, errors: e };
}

export function validatePatch(patch, doc) {
  const e = [];
  if (!isPlain(patch) || !Array.isArray(patch.ops) || !patch.ops.length) return { valid: false, errors: ['Patch requires ops array.'] };
  const ids = new Set((doc?.objects || []).map((o) => o.id));
  patch.ops.forEach((op, i) => {
    const p = `ops[${i}]`;
    if (!isPlain(op) || !ALLOWED_PATCH_OPS.includes(op.op)) { e.push(`${p}.op invalid.`); return; }
    if (op.op === 'add') {
      e.push(...validateSceneObject(op.object, `${p}.object`));
      if (op.object && ids.has(op.object.id)) e.push(`${p}: duplicate ID "${op.object.id}".`);
      else if (op.object?.id) ids.add(op.object.id);
    } else if (op.op === 'update') {
      if (!ids.has(op.id)) e.push(`${p}: "${op.id}" not found.`);
      if (!isPlain(op.changes)) e.push(`${p}.changes required.`);
      else if ('id' in op.changes || 'archetype' in op.changes) e.push(`${p}: immutable id/archetype.`);
    } else if (op.op === 'remove') {
      if (!ids.has(op.id)) e.push(`${p}: "${op.id}" not found.`);
      else if (op.id === 'room_shell_01') e.push(`${p}: "room_shell_01" is protected.`);
      else ids.delete(op.id);
    } else if (op.op === 'setLighting' && !isPlain(op.changes)) e.push(`${p}.changes required.`);
    else if (op.op === 'setCamera') {
      if (!ID_REGEX.test(op.cameraId || '')) e.push(`${p}.cameraId invalid.`);
      if (op.camera !== undefined) e.push(...validateCameraPreset(op.camera, `${p}.camera`));
    } else if (op.op === 'setRenderProfile' && !ALLOWED_PROFILES.includes(op.profile)) e.push(`${p}.profile invalid.`);
  });
  return { valid: e.length === 0, errors: e };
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
  return { valid: e.length === 0, errors: e };
}