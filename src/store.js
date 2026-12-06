// src/store.js
import {
  BUNDLE_VERSION,
  MAX_CUSTOM_TEXTURES,
  validateSceneDocument,
  validatePatch,
  validateTextureAsset,
  validateAssetsBlock,
  validateProjectBundle
} from './schema.js';

const cloneJSON = (d) => JSON.parse(JSON.stringify(d));
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepMerge(t, s) {
  const out = cloneJSON(t);
  for (const k of Object.keys(s)) {
    out[k] = (isPlain(s[k]) && isPlain(out[k])) ? deepMerge(out[k], s[k]) : cloneJSON(s[k]);
  }
  return out;
}

function diffFlat(b, a, pre = '') {
  const d = [], keys = new Set([...Object.keys(b || {}), ...Object.keys(a || {})]);
  for (const k of keys) {
    const p = pre ? `${pre}.${k}` : k, pv = b?.[k], nv = a?.[k];
    if (isPlain(pv) && isPlain(nv)) d.push(...diffFlat(pv, nv, p));
    else if (JSON.stringify(pv) !== JSON.stringify(nv)) d.push({ path: p, before: pv, after: nv });
  }
  return d;
}

export function buildModificationReport(beforeDoc, afterDoc, { source = 'ai', summary = '' } = {}) {
  const bMap = new Map(beforeDoc.objects.map((o) => [o.id, o]));
  const aMap = new Map(afterDoc.objects.map((o) => [o.id, o]));
  const added = [], modified = [], removed = [], untouchedIds = [];

  for (const [id, n] of aMap.entries()) {
    if (!bMap.has(id)) added.push({ id, name: n.name, archetype: n.archetype });
    else {
      const cf = diffFlat(bMap.get(id), n);
      cf.length ? modified.push({ id, name: n.name, changedFields: cf }) : untouchedIds.push(id);
    }
  }
  for (const [id, p] of bMap.entries()) if (!aMap.has(id)) removed.push({ id, name: p.name, archetype: p.archetype });

  const lightingChanges = diffFlat(beforeDoc.lighting, afterDoc.lighting, 'lighting');
  const cameraChanges = diffFlat(beforeDoc.cameras, afterDoc.cameras, 'cameras');
  const renderProfileChanged = beforeDoc.renderProfile !== afterDoc.renderProfile
    ? { before: beforeDoc.renderProfile, after: afterDoc.renderProfile } : null;

  const lines = [`SOURCE: ${source.toUpperCase()}${summary ? ` — ${summary}` : ''}`];
  if (added.length) lines.push(`+ ADDED (${added.length}): ${added.map((a) => `${a.id} [${a.archetype}]`).join(', ')}`);
  if (modified.length) {
    lines.push(`~ MODIFIED (${modified.length}):`);
    modified.forEach((m) => lines.push(`  • ${m.id}: ${m.changedFields.map((f) => `${f.path}: ${JSON.stringify(f.before)} -> ${JSON.stringify(f.after)}`).join(' | ')}`));
  }
  if (removed.length) lines.push(`- REMOVED (${removed.length}): ${removed.map((r) => r.id).join(', ')}`);
  if (lightingChanges.length) lines.push(`* LIGHTING: ${lightingChanges.map((c) => `${c.path}: ${JSON.stringify(c.after)}`).join(', ')}`);
  if (cameraChanges.length) lines.push(`* CAMERAS: ${cameraChanges.map((c) => `${c.path}: ${JSON.stringify(c.after)}`).join(', ')}`);
  if (renderProfileChanged) lines.push(`* PROFILE: ${renderProfileChanged.before} -> ${renderProfileChanged.after}`);
  lines.push(`= UNTOUCHED (${untouchedIds.length}): ${untouchedIds.join(', ') || 'none'}`);

  return {
    timestamp: new Date().toISOString(), source, summary, added, modified, removed,
    lightingChanges, cameraChanges, renderProfileChanged, untouchedIds,
    untouchedCount: untouchedIds.length, humanReadable: lines.join('\n')
  };
}

export class SceneStore {
  constructor(doc, { maxHistory = 40, initialAssets = null } = {}) {
    const c = validateSceneDocument(doc);
    if (!c.valid) throw new Error(c.errors.join('; '));
    this._doc = cloneJSON(doc);
    this._maxHistory = maxHistory;
    this._undo = [];
    this._redo = [];
    this._snaps = [];
    this._assets = { textures: {} };
    if (initialAssets) {
      const ac = validateAssetsBlock(initialAssets);
      if (!ac.valid) throw new Error(ac.errors.join('; '));
      this._assets = { textures: cloneJSON(initialAssets.textures || {}) };
    }
    this._ls = new Map();
    this._lastReport = null;
  }

  getDoc() { return cloneJSON(this._doc); }
  getObject(id) { const f = this._doc.objects.find((o) => o.id === id); return f ? cloneJSON(f) : null; }
  getHistoryState() { return { canUndo: this._undo.length > 0, canRedo: this._redo.length > 0, undoCount: this._undo.length, redoCount: this._redo.length }; }
  on(ev, fn) { if (!this._ls.has(ev)) this._ls.set(ev, new Set()); this._ls.get(ev).add(fn); return () => this._ls.get(ev)?.delete(fn); }
  _emit(ev, p) { this._ls.get(ev)?.forEach((fn) => fn(p)); }

  _emitDiff(b, a, rep) {
    const bm = new Map(b.objects.map((o) => [o.id, o])), am = new Map(a.objects.map((o) => [o.id, o]));
    rep.removed.forEach((r) => this._emit('object:removed', { id: r.id, object: cloneJSON(bm.get(r.id)) }));
    rep.added.forEach((x) => this._emit('object:added', { id: x.id, object: cloneJSON(am.get(x.id)) }));
    rep.modified.forEach((m) => this._emit('object:updated', { id: m.id, object: cloneJSON(am.get(m.id)), changedFields: m.changedFields }));
    if (rep.lightingChanges.length) this._emit('lighting:changed', { lighting: cloneJSON(a.lighting) });
    if (rep.cameraChanges.length) this._emit('camera:changed', { cameras: cloneJSON(a.cameras) });
    if (rep.renderProfileChanged) this._emit('profile:changed', { renderProfile: a.renderProfile });
    this._emit('history:changed', this.getHistoryState());
    this._emit('report:created', { report: cloneJSON(rep) });
  }

  applyPatch(patch, { source = 'ai', summary = '' } = {}) {
    const pre = validatePatch(patch, this._doc);
    if (!pre.valid) return { ok: false, errors: pre.errors };
    const before = cloneJSON(this._doc), next = cloneJSON(this._doc);
    for (const op of patch.ops) {
      if (op.op === 'add') next.objects.push(cloneJSON(op.object));
      else if (op.op === 'update') { const i = next.objects.findIndex((o) => o.id === op.id); next.objects[i] = deepMerge(next.objects[i], op.changes); }
      else if (op.op === 'remove') next.objects = next.objects.filter((o) => o.id !== op.id);
      else if (op.op === 'setLighting') next.lighting = deepMerge(next.lighting, op.changes);
      else if (op.op === 'setCamera') { if (op.camera) next.cameras.presets[op.cameraId] = cloneJSON(op.camera); if (op.setActive || !op.camera) next.cameras.activeId = op.cameraId; }
      else if (op.op === 'setRenderProfile') next.renderProfile = op.profile;
    }
    next.meta.updatedAt = new Date().toISOString();
    const post = validateSceneDocument(next);
    if (!post.valid) return { ok: false, errors: post.errors };
    const report = buildModificationReport(before, next, { source, summary: summary || patch.summary || '' });
    this._undo.push(before);
    if (this._undo.length > this._maxHistory) this._undo.shift();
    this._redo = [];
    this._doc = next;
    this._lastReport = report;
    this._emitDiff(before, next, report);
    return { ok: true, report, doc: this.getDoc() };
  }

  nudgeObject(id, { posDelta, rotDelta, scaleDelta } = {}) {
    const cur = this.getObject(id);
    if (!cur) return { ok: false, errors: [`"${id}" not found.`] };
    const transform = {};
    if (posDelta) transform.pos = cur.transform.pos.map((v, i) => Number((v + posDelta[i]).toFixed(4)));
    if (rotDelta) transform.rot = cur.transform.rot.map((v, i) => Number((v + rotDelta[i]).toFixed(4)));
    if (scaleDelta) transform.scale = cur.transform.scale.map((v, i) => Number(Math.max(0.05, Math.min(25, v + scaleDelta[i])).toFixed(4)));
    return this.applyPatch({ ops: [{ op: 'update', id, changes: { transform } }] }, { source: 'ui', summary: `Nudge ${id}` });
  }

  undo() {
    if (!this._undo.length) return { ok: false };
    const before = cloneJSON(this._doc), prev = this._undo.pop();
    this._redo.push(before); this._doc = prev;
    const report = buildModificationReport(before, prev, { source: 'undo', summary: 'Undo' });
    this._lastReport = report; this._emitDiff(before, prev, report);
    return { ok: true, report };
  }

  redo() {
    if (!this._redo.length) return { ok: false };
    const before = cloneJSON(this._doc), next = this._redo.pop();
    this._undo.push(before); this._doc = next;
    const report = buildModificationReport(before, next, { source: 'redo', summary: 'Redo' });
    this._lastReport = report; this._emitDiff(before, next, report);
    return { ok: true, report };
  }

  saveSnapshot(name, note = '') {
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, errors: ['Name required.'] };
    const snap = { id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: clean, note, createdAt: new Date().toISOString(), scene: cloneJSON(this._doc) };
    this._snaps.unshift(snap);
    this._emit('snapshots:changed', this.listSnapshots());
    return { ok: true, snapshot: cloneJSON(snap) };
  }

  listSnapshots() { return this._snaps.map((s) => ({ id: s.id, name: s.name, createdAt: s.createdAt, objectCount: s.scene.objects.length })); }

  restoreSnapshot(id) {
    const snap = this._snaps.find((s) => s.id === id);
    if (!snap) return { ok: false, errors: ['Snapshot not found.'] };
    const before = cloneJSON(this._doc), restored = cloneJSON(snap.scene);
    const c = validateSceneDocument(restored);
    if (!c.valid) return { ok: false, errors: c.errors };
    this._undo.push(before); this._redo = []; this._doc = restored;
    const report = buildModificationReport(before, restored, { source: 'snapshot', summary: `Restored "${snap.name}"` });
    this._lastReport = report; this._emitDiff(before, restored, report);
    return { ok: true, report };
  }

  deleteSnapshot(id) {
    const len = this._snaps.length;
    this._snaps = this._snaps.filter((s) => s.id !== id);
    if (this._snaps.length === len) return { ok: false };
    this._emit('snapshots:changed', this.listSnapshots());
    return { ok: true };
  }

  // --- ASSET VAULT (Textures stored separately from undo/redo history) ---
  getAssets() {
    return { textures: cloneJSON(this._assets.textures) };
  }

  getTextureAsset(id) {
    const t = this._assets.textures[id];
    return t ? cloneJSON(t) : null;
  }

  listTextureAssets() {
    return Object.values(this._assets.textures).map((t) => ({
      id: t.id,
      name: t.name,
      width: t.width,
      height: t.height,
      hasAlpha: t.hasAlpha,
      mode: t.mode,
      maxSize: t.maxSize,
      dataUrl: t.dataUrl,
      bytesApprox: Math.round((t.dataUrl.length * 3) / 4),
      createdAt: t.createdAt
    }));
  }

  addTextureAsset(asset) {
    const errs = validateTextureAsset(asset, 'texture');
    if (errs.length) return { ok: false, errors: errs };
    const exists = Boolean(this._assets.textures[asset.id]);
    if (!exists && Object.keys(this._assets.textures).length >= MAX_CUSTOM_TEXTURES) {
      return { ok: false, errors: [`Max custom texture limit (${MAX_CUSTOM_TEXTURES}) reached. Delete unused textures first.`] };
    }
    this._assets.textures[asset.id] = cloneJSON(asset);
    this._emit('assets:changed', { textures: cloneJSON(this._assets.textures), addedId: asset.id });
    return { ok: true, asset: cloneJSON(asset) };
  }

  removeTextureAsset(id) {
    if (!this._assets.textures[id]) return { ok: false, errors: [`Texture "${id}" not found.`] };
    delete this._assets.textures[id];
    this._emit('assets:changed', { textures: cloneJSON(this._assets.textures), removedId: id });
    return { ok: true };
  }

  exportBundle() {
    return {
      bundleVersion: BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      activeScene: cloneJSON(this._doc),
      snapshots: cloneJSON(this._snaps),
      assets: cloneJSON(this._assets)
    };
  }

  loadBundle(b) {
    const c = validateProjectBundle(b);
    if (!c.valid) return { ok: false, errors: c.errors };
    this._doc = cloneJSON(b.activeScene);
    this._snaps = cloneJSON(b.snapshots);
    this._assets = { textures: cloneJSON(b.assets?.textures || {}) };
    this._undo = [];
    this._redo = [];
    this._lastReport = null;
    this._emit('assets:changed', { textures: cloneJSON(this._assets.textures) });
    this._emit('scene:loaded', { doc: this.getDoc() });
    this._emit('snapshots:changed', this.listSnapshots());
    this._emit('history:changed', this.getHistoryState());
    return { ok: true };
  }
}