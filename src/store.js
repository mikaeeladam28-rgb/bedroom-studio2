// src/store.js
import {
  BUNDLE_VERSION, MAX_CUSTOM_TEXTURES, MAX_CUSTOM_MODELS, MAX_CUSTOM_AUDIO, MAX_CUSTOM_VIDEOS, MAX_DYNAMIC_LIGHTS,
  validateSceneDocument, validatePatch, validateTextureAsset,
  validateModelAsset, validateAudioAsset, validateVideoAsset, validateAssetsBlock, validateProjectBundle
} from './schema.js';
import { createTemplateScene, getMoodLighting, MOOD_PRESETS } from './templates.js';
import { deleteBinaryBlobFromIDB } from './storage.js';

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
  const bMap = new Map(beforeDoc.objects.map((o) => [o.id, o])), aMap = new Map(afterDoc.objects.map((o) => [o.id, o]));
  const added = [], modified = [], removed = [], untouchedIds = [];
  for (const [id, n] of aMap.entries()) {
    if (!bMap.has(id)) added.push({ id, name: n.name, archetype: n.archetype });
    else { const cf = diffFlat(bMap.get(id), n); cf.length ? modified.push({ id, name: n.name, changedFields: cf }) : untouchedIds.push(id); }
  }
  for (const [id, p] of bMap.entries()) if (!aMap.has(id)) removed.push({ id, name: p.name, archetype: p.archetype });
  const lightingChanges = diffFlat(beforeDoc.lighting, afterDoc.lighting, 'lighting');
  const cameraChanges = diffFlat(beforeDoc.cameras, afterDoc.cameras, 'cameras');
  const renderProfileChanged = beforeDoc.renderProfile !== afterDoc.renderProfile ? { before: beforeDoc.renderProfile, after: afterDoc.renderProfile } : null;
  const aspectChanged = beforeDoc.meta.aspect !== afterDoc.meta.aspect ? { before: beforeDoc.meta.aspect, after: afterDoc.meta.aspect } : null;
  const timelineChanged = JSON.stringify(beforeDoc.timeline || null) !== JSON.stringify(afterDoc.timeline || null);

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
  if (aspectChanged) lines.push(`* ASPECT: ${aspectChanged.before} -> ${aspectChanged.after}`);
  if (timelineChanged) lines.push(`* TIMELINE: ${afterDoc.timeline?.cameraKeyframes?.length || 0} camKFs, ${afterDoc.timeline?.tracks?.length || 0} tracks (${afterDoc.timeline?.duration || 15}s)`);
  lines.push(`= UNTOUCHED (${untouchedIds.length}): ${untouchedIds.join(', ') || 'none'}`);

  return {
    timestamp: new Date().toISOString(), source, summary, added, modified, removed,
    lightingChanges, cameraChanges, renderProfileChanged, aspectChanged, timelineChanged,
    untouchedIds, untouchedCount: untouchedIds.length, humanReadable: lines.join('\n')
  };
}

export class SceneStore {
  constructor(doc, { maxHistory = 40, initialAssets = null } = {}) {
    const c = validateSceneDocument(doc);
    if (!c.valid) throw new Error(c.errors.join('; '));
    this._doc = cloneJSON(doc); this._maxHistory = maxHistory;
    this._undo = []; this._redo = []; this._snaps = [];
    this._assets = { textures: {}, models: {}, audio: {}, videos: {} };
    if (initialAssets) {
      const ac = validateAssetsBlock(initialAssets);
      if (!ac.valid) throw new Error(ac.errors.join('; '));
      this._assets = {
        textures: cloneJSON(initialAssets.textures || {}),
        models: cloneJSON(initialAssets.models || {}),
        audio: cloneJSON(initialAssets.audio || {}),
        videos: cloneJSON(initialAssets.videos || {})
      };
    }
    this._savedCustomLighting = null; this._ls = new Map(); this._lastReport = null;
  }

  getDoc() { return cloneJSON(this._doc); }
  getObject(id) { const f = this._doc.objects.find((o) => o.id === id); return f ? cloneJSON(f) : null; }
  getDynamicLightCount() { return this._doc.objects.filter((o) => o.archetype === 'light_source').length; }
  getDynamicLightLimit() { return MAX_DYNAMIC_LIGHTS; }
  getTimeline() {
    const tl = this._doc.timeline || { duration: 15, loop: false, tracks: [], cameraKeyframes: [] };
    return cloneJSON({ duration: tl.duration || 15, loop: Boolean(tl.loop), tracks: tl.tracks || [], cameraKeyframes: tl.cameraKeyframes || [] });
  }
  getHistoryState() { return { canUndo: this._undo.length > 0, canRedo: this._redo.length > 0, undoCount: this._undo.length, redoCount: this._redo.length }; }
  hasSavedCustomLighting() { return this._savedCustomLighting !== null; }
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
    if (rep.aspectChanged) this._emit('aspect:changed', { aspect: a.meta.aspect });
    if (rep.timelineChanged) this._emit('timeline:changed', { timeline: this.getTimeline() });
    this._emit('history:changed', this.getHistoryState());
    this._emit('report:created', { report: cloneJSON(rep) });
  }

  applyPatch(patch, { source = 'ai', summary = '', _isMoodAction = false } = {}) {
    const pre = validatePatch(patch, this._doc);
    if (!pre.valid) return { ok: false, errors: pre.errors };
    const before = cloneJSON(this._doc), next = cloneJSON(this._doc);
    let touchedLighting = false;
    for (const op of patch.ops) {
      if (op.op === 'add') next.objects.push(cloneJSON(op.object));
      else if (op.op === 'update') { const i = next.objects.findIndex((o) => o.id === op.id); next.objects[i] = deepMerge(next.objects[i], op.changes); }
      else if (op.op === 'remove') {
        next.objects = next.objects.filter((o) => o.id !== op.id);
        if (next.timeline?.tracks?.length) next.timeline.tracks = next.timeline.tracks.filter((tr) => tr.objectId !== op.id && tr.idTarget !== op.id);
      } else if (op.op === 'setLighting') { next.lighting = deepMerge(next.lighting, op.changes); touchedLighting = true; }
      else if (op.op === 'setCamera') { if (op.camera) next.cameras.presets[op.cameraId] = cloneJSON(op.camera); if (op.setActive || !op.camera) next.cameras.activeId = op.cameraId; }
      else if (op.op === 'setRenderProfile') next.renderProfile = op.profile;
      else if (op.op === 'setAspect') next.meta.aspect = op.aspect;
      else if (op.op === 'setTimeline') { if (op.timeline === null) delete next.timeline; else next.timeline = cloneJSON(op.timeline); }
    }
    next.meta.updatedAt = new Date().toISOString();
    const post = validateSceneDocument(next);
    if (!post.valid) return { ok: false, errors: post.errors };
    if (touchedLighting && !_isMoodAction) this._savedCustomLighting = null;
    const report = buildModificationReport(before, next, { source, summary: summary || patch.summary || '' });
    this._undo.push(before); if (this._undo.length > this._maxHistory) this._undo.shift();
    this._redo = []; this._doc = next; this._lastReport = report;
    this._emitDiff(before, next, report);
    return { ok: true, report, doc: this.getDoc() };
  }

  setTimeline(timeline, summary = 'Update timeline') { return this.applyPatch({ ops: [{ op: 'setTimeline', timeline }] }, { source: 'ui', summary }); }

  addTimelineTrack(track) {
    const tl = this.getTimeline(); tl.tracks.push(cloneJSON(track));
    return this.setTimeline(tl, `Add track ${track.id}`);
  }

  removeTimelineTrack(trackId) {
    const tl = this.getTimeline(); tl.tracks = tl.tracks.filter((tr) => tr.id !== trackId);
    return this.setTimeline(tl, `Remove track ${trackId}`);
  }

  addCameraKeyframe(kf) {
    const tl = this.getTimeline();
    tl.cameraKeyframes.push(cloneJSON(kf));
    tl.cameraKeyframes.sort((a, b) => a.t - b.t);
    return this.setTimeline(tl, `Add camera keyframe @${kf.t}s`);
  }

  updateCameraKeyframe(kfId, changes) {
    const tl = this.getTimeline();
    const idx = tl.cameraKeyframes.findIndex((k) => k.id === kfId);
    if (idx < 0) return { ok: false, errors: ['Keyframe not found.'] };
    tl.cameraKeyframes[idx] = { ...tl.cameraKeyframes[idx], ...changes };
    tl.cameraKeyframes.sort((a, b) => a.t - b.t);
    return this.setTimeline(tl, `Update keyframe ${kfId}`);
  }

  removeCameraKeyframe(kfId) {
    const tl = this.getTimeline();
    tl.cameraKeyframes = tl.cameraKeyframes.filter((k) => k.id !== kfId);
    return this.setTimeline(tl, `Remove keyframe ${kfId}`);
  }

  applyMoodPreset(moodId) {
    const lighting = getMoodLighting(moodId);
    if (!lighting) return { ok: false, errors: [`Unknown mood "${moodId}".`] };
    if (this._savedCustomLighting === null) this._savedCustomLighting = cloneJSON(this._doc.lighting);
    const label = MOOD_PRESETS[moodId]?.label || moodId;
    return this.applyPatch({ ops: [{ op: 'setLighting', changes: lighting }] }, { source: 'ui', summary: `Mood preset: ${label}`, _isMoodAction: true });
  }

  restorePreviousLighting() {
    if (this._savedCustomLighting === null) return { ok: false, errors: ['No previous custom lighting saved.'] };
    const prev = cloneJSON(this._savedCustomLighting); this._savedCustomLighting = null;
    return this.applyPatch({ ops: [{ op: 'setLighting', changes: prev }] }, { source: 'ui', summary: 'Restored custom lighting', _isMoodAction: true });
  }

  loadTemplateScene(templateId) {
    const nextDoc = createTemplateScene(templateId);
    if (!nextDoc) return { ok: false, errors: [`Template "${templateId}" not found.`] };
    const check = validateSceneDocument(nextDoc);
    if (!check.valid) return { ok: false, errors: check.errors };
    this.saveSnapshot(`Auto: Before ${nextDoc.meta.name}`, 'Automatic backup before template switch');
    const before = cloneJSON(this._doc);
    this._undo.push(before); if (this._undo.length > this._maxHistory) this._undo.shift();
    this._redo = []; this._savedCustomLighting = null; this._doc = nextDoc;
    const report = buildModificationReport(before, nextDoc, { source: 'template', summary: `Loaded "${nextDoc.meta.name}"` });
    this._lastReport = report;
    this._emit('scene:loaded', { doc: this.getDoc() }); this._emit('timeline:changed', { timeline: this.getTimeline() });
    this._emit('history:changed', this.getHistoryState()); this._emit('report:created', { report: cloneJSON(report) });
    return { ok: true, doc: this.getDoc(), report };
  }

  nudgeObject(id, { posDelta, rotDelta, scaleDelta } = {}) {
    const cur = this.getObject(id); if (!cur) return { ok: false, errors: [`"${id}" not found.`] };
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
    this._lastReport = report;
    if (before.objects.length !== prev.objects.length || before.meta.id !== prev.meta.id) {
      this._emit('scene:loaded', { doc: this.getDoc() }); this._emit('timeline:changed', { timeline: this.getTimeline() });
      this._emit('history:changed', this.getHistoryState()); this._emit('report:created', { report: cloneJSON(report) });
    } else this._emitDiff(before, prev, report);
    return { ok: true };
  }

  redo() {
    if (!this._redo.length) return { ok: false };
    const before = cloneJSON(this._doc), next = this._redo.pop();
    this._undo.push(before); this._doc = next;
    const report = buildModificationReport(before, next, { source: 'redo', summary: 'Redo' });
    this._lastReport = report;
    if (before.objects.length !== next.objects.length || before.meta.id !== next.meta.id) {
      this._emit('scene:loaded', { doc: this.getDoc() }); this._emit('timeline:changed', { timeline: this.getTimeline() });
      this._emit('history:changed', this.getHistoryState()); this._emit('report:created', { report: cloneJSON(report) });
    } else this._emitDiff(before, next, report);
    return { ok: true };
  }

  saveSnapshot(name, note = '') {
    const clean = String(name || '').trim(); if (!clean) return { ok: false, errors: ['Name required.'] };
    const snap = { id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, name: clean, note, createdAt: new Date().toISOString(), scene: cloneJSON(this._doc) };
    this._snaps.unshift(snap); this._emit('snapshots:changed', this.listSnapshots());
    return { ok: true, snapshot: cloneJSON(snap) };
  }

  listSnapshots() { return this._snaps.map((s) => ({ id: s.id, name: s.name, createdAt: s.createdAt, objectCount: s.scene.objects.length })); }

  restoreSnapshot(id) {
    const snap = this._snaps.find((s) => s.id === id); if (!snap) return { ok: false, errors: ['Snapshot not found.'] };
    const before = cloneJSON(this._doc), restored = cloneJSON(snap.scene);
    const c = validateSceneDocument(restored); if (!c.valid) return { ok: false, errors: c.errors };
    this._undo.push(before); this._redo = []; this._doc = restored; this._savedCustomLighting = null;
    const report = buildModificationReport(before, restored, { source: 'snapshot', summary: `Restored "${snap.name}"` });
    this._lastReport = report;
    this._emit('scene:loaded', { doc: this.getDoc() }); this._emit('timeline:changed', { timeline: this.getTimeline() });
    this._emit('history:changed', this.getHistoryState()); this._emit('report:created', { report: cloneJSON(report) });
    return { ok: true, report };
  }

  deleteSnapshot(id) {
    const len = this._snaps.length; this._snaps = this._snaps.filter((s) => s.id !== id);
    if (this._snaps.length === len) return { ok: false };
    this._emit('snapshots:changed', this.listSnapshots()); return { ok: true };
  }

  getAssets() { return { textures: cloneJSON(this._assets.textures), models: cloneJSON(this._assets.models), audio: cloneJSON(this._assets.audio), videos: cloneJSON(this._assets.videos) }; }
  getTextureAsset(id) { const t = this._assets.textures[id]; return t ? cloneJSON(t) : null; }
  getModelAsset(id) { const m = this._assets.models[id]; return m ? cloneJSON(m) : null; }
  getAudioAsset(id) { const a = this._assets.audio[id]; return a ? cloneJSON(a) : null; }
  getVideoAsset(id) { const v = this._assets.videos[id]; return v ? cloneJSON(v) : null; }
  listTextureAssets() { return Object.values(this._assets.textures).map((t) => ({ ...t, bytesApprox: Math.round((t.dataUrl.length * 3) / 4) })); }
  listModelAssets() { return Object.values(this._assets.models).map((m) => ({ ...m, bytesApprox: Math.round((m.dataUrl.length * 3) / 4) })); }
  listAudioAssets() { return Object.values(this._assets.audio).map((a) => ({ ...a, bytesApprox: a.bytes || Math.round(((a.dataUrl || '').length * 3) / 4) })); }
  listVideoAssets() { return Object.values(this._assets.videos).map((v) => ({ ...v, bytesApprox: v.bytes || 0 })); }

  addTextureAsset(asset) {
    const errs = validateTextureAsset(asset, 'texture'); if (errs.length) return { ok: false, errors: errs };
    if (!this._assets.textures[asset.id] && Object.keys(this._assets.textures).length >= MAX_CUSTOM_TEXTURES) return { ok: false, errors: [`Max texture limit (${MAX_CUSTOM_TEXTURES}) reached.`] };
    this._assets.textures[asset.id] = cloneJSON(asset); this._emit('assets:changed', { ...this.getAssets(), addedId: asset.id });
    return { ok: true, asset: cloneJSON(asset) };
  }

  removeTextureAsset(id) {
    if (!this._assets.textures[id]) return { ok: false, errors: [`Texture "${id}" not found.`] };
    delete this._assets.textures[id]; this._emit('assets:changed', { ...this.getAssets(), removedId: id });
    return { ok: true };
  }

  addModelAsset(asset) {
    const errs = validateModelAsset(asset, 'model'); if (errs.length) return { ok: false, errors: errs };
    if (!this._assets.models[asset.id] && Object.keys(this._assets.models).length >= MAX_CUSTOM_MODELS) return { ok: false, errors: [`Max model limit (${MAX_CUSTOM_MODELS}) reached.`] };
    this._assets.models[asset.id] = cloneJSON(asset); this._emit('assets:changed', { ...this.getAssets(), addedModelId: asset.id });
    return { ok: true, asset: cloneJSON(asset) };
  }

  removeModelAsset(id) {
    if (!this._assets.models[id]) return { ok: false, errors: [`Model "${id}" not found.`] };
    delete this._assets.models[id]; this._emit('assets:changed', { ...this.getAssets(), removedModelId: id });
    return { ok: true };
  }

  addAudioAsset(asset) {
    const errs = validateAudioAsset(asset, 'audio'); if (errs.length) return { ok: false, errors: errs };
    if (!this._assets.audio[asset.id] && Object.keys(this._assets.audio).length >= MAX_CUSTOM_AUDIO) return { ok: false, errors: [`Max audio limit (${MAX_CUSTOM_AUDIO}) reached.`] };
    this._assets.audio[asset.id] = cloneJSON(asset); this._emit('assets:changed', { ...this.getAssets(), addedAudioId: asset.id });
    return { ok: true, asset: cloneJSON(asset) };
  }

  removeAudioAsset(id) {
    if (!this._assets.audio[id]) return { ok: false, errors: [`Audio "${id}" not found.`] };
    const wasBlob = this._assets.audio[id].storage === 'idb_blob';
    delete this._assets.audio[id];
    if (wasBlob) deleteBinaryBlobFromIDB(id).catch(() => {});
    this._emit('assets:changed', { ...this.getAssets(), removedAudioId: id });
    return { ok: true };
  }

  addVideoAsset(asset) {
    const errs = validateVideoAsset(asset, 'video'); if (errs.length) return { ok: false, errors: errs };
    if (!this._assets.videos[asset.id] && Object.keys(this._assets.videos).length >= MAX_CUSTOM_VIDEOS) return { ok: false, errors: [`Max video limit (${MAX_CUSTOM_VIDEOS}) reached.`] };
    this._assets.videos[asset.id] = cloneJSON(asset); this._emit('assets:changed', { ...this.getAssets(), addedVideoId: asset.id });
    return { ok: true, asset: cloneJSON(asset) };
  }

  removeVideoAsset(id) {
    if (!this._assets.videos[id]) return { ok: false, errors: [`Video "${id}" not found.`] };
    delete this._assets.videos[id];
    deleteBinaryBlobFromIDB(id).catch(() => {});
    this._emit('assets:changed', { ...this.getAssets(), removedVideoId: id });
    return { ok: true };
  }

  exportBundle() { return { bundleVersion: BUNDLE_VERSION, exportedAt: new Date().toISOString(), activeScene: cloneJSON(this._doc), snapshots: cloneJSON(this._snaps), assets: cloneJSON(this._assets) }; }

  loadBundle(b) {
    const c = validateProjectBundle(b); if (!c.valid) return { ok: false, errors: c.errors };
    this._doc = cloneJSON(b.activeScene); this._snaps = cloneJSON(b.snapshots);
    this._assets = {
      textures: cloneJSON(b.assets?.textures || {}), models: cloneJSON(b.assets?.models || {}),
      audio: cloneJSON(b.assets?.audio || {}), videos: cloneJSON(b.assets?.videos || {})
    };
    this._undo = []; this._redo = []; this._lastReport = null; this._savedCustomLighting = null;
    this._emit('assets:changed', this.getAssets()); this._emit('scene:loaded', { doc: this.getDoc() });
    this._emit('timeline:changed', { timeline: this.getTimeline() });
    this._emit('snapshots:changed', this.listSnapshots()); this._emit('history:changed', this.getHistoryState());
    return { ok: true };
  }
}