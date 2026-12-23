// src/storage.js
import {
  ALLOWED_ARCHETYPES, ALLOWED_LIGHT_TYPES, ALLOWED_PATCH_OPS,
  ALLOWED_SFX_NAMES, ALLOWED_TRACK_TYPES, MAX_DYNAMIC_LIGHTS, validateProjectBundle
} from './schema.js';

const DB_NAME = 'ps1_scene_studio_db', DB_VER = 2;
const OS_NAME = 'project_bundles', BIN_STORE = 'binary_assets', DEF_KEY = 'active_project_v1';

export function getStorageDiagnostics() {
  const p = location.protocol, o = location.origin, sand = o === 'null' || p === 'content:' || p === 'file:';
  if (!window.indexedDB) return { status: 'unavailable', message: 'IndexedDB unavailable. Use Download .json backups.' };
  if (sand) return { status: 'warning', message: `Sandboxed (${p}). Host on GitHub Pages for persistent IndexedDB.` };
  return { status: 'ready', message: `IndexedDB + Binary Media Vault active (${o}).` };
}

function openDB() {
  return new Promise((res, rej) => {
    if (!window.indexedDB) return rej(new Error('IndexedDB unsupported.'));
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(OS_NAME)) db.createObjectStore(OS_NAME, { keyPath: 'storageKey' });
      if (!db.objectStoreNames.contains(BIN_STORE)) db.createObjectStore(BIN_STORE, { keyPath: 'assetId' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function saveBundleToIDB(bundle, key = DEF_KEY) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(OS_NAME, 'readwrite');
    tx.objectStore(OS_NAME).put({ storageKey: key, savedAt: new Date().toISOString(), bundle });
    tx.oncomplete = () => { db.close(); res({ ok: true, savedAt: new Date().toISOString() }); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}

export async function loadBundleFromIDB(key = DEF_KEY) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(OS_NAME, 'readonly'), req = tx.objectStore(OS_NAME).get(key);
    req.onsuccess = () => {
      const rec = req.result; db.close();
      if (!rec?.bundle) return res({ found: false });
      const c = validateProjectBundle(rec.bundle);
      if (!c.valid) return res({ found: false, corrupt: true, errors: c.errors });
      res({ found: true, bundle: rec.bundle, savedAt: rec.savedAt });
    };
    req.onerror = () => { db.close(); rej(req.error); };
  });
}

export async function clearIDBStorage(key = DEF_KEY) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(OS_NAME, 'readwrite');
    tx.objectStore(OS_NAME).delete(key);
    tx.oncomplete = () => { db.close(); res({ ok: true }); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}

// --- BINARY BLOB VAULT (Videos <= 20MB, Audio <= 8MB without JSON base64 bloat) ---
export async function saveBinaryBlobToIDB(assetId, blob, meta = {}) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(BIN_STORE, 'readwrite');
    tx.objectStore(BIN_STORE).put({ assetId, blob, ...meta, savedAt: new Date().toISOString() });
    tx.oncomplete = () => { db.close(); res({ ok: true }); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}

export async function loadBinaryBlobFromIDB(assetId) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(BIN_STORE, 'readonly'), req = tx.objectStore(BIN_STORE).get(assetId);
    req.onsuccess = () => { const rec = req.result || null; db.close(); res(rec); };
    req.onerror = () => { db.close(); rej(req.error); };
  });
}

export async function deleteBinaryBlobFromIDB(assetId) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(BIN_STORE, 'readwrite');
    tx.objectStore(BIN_STORE).delete(assetId);
    tx.oncomplete = () => { db.close(); res({ ok: true }); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}

export async function clearAllBinaryBlobsFromIDB() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(BIN_STORE, 'readwrite');
    tx.objectStore(BIN_STORE).clear();
    tx.oncomplete = () => { db.close(); res({ ok: true }); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  });
}

export function downloadBlobFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { filename, bytes: blob.size };
}

export function attachAutoSave(store, { storageKey = DEF_KEY, debounceMs = 250, onStatus } = {}) {
  let tid = null, dirty = false;
  const flush = async () => {
    if (tid) { clearTimeout(tid); tid = null; }
    if (!dirty) return { ok: true, skipped: true };
    try { const r = await saveBundleToIDB(store.exportBundle(), storageKey); dirty = false; onStatus?.({ state: 'saved', detail: r.savedAt }); return r; }
    catch (err) { onStatus?.({ state: 'error', detail: err.message }); return { ok: false, error: err.message }; }
  };
  const sched = () => { dirty = true; onStatus?.({ state: 'pending' }); if (tid) clearTimeout(tid); tid = setTimeout(flush, debounceMs); };
  const evs = ['object:added', 'object:updated', 'object:removed', 'lighting:changed', 'camera:changed', 'profile:changed', 'aspect:changed', 'timeline:changed', 'snapshots:changed', 'assets:changed', 'scene:loaded'];
  const unsubs = evs.map((e) => store.on(e, sched));
  const onVis = () => { if (document.visibilityState === 'hidden') flush(); };
  document.addEventListener('visibilitychange', onVis); window.addEventListener('pagehide', flush);
  return {
    flush, forceSaveNow: () => { dirty = true; return flush(); },
    detach() { unsubs.forEach((u) => u()); document.removeEventListener('visibilitychange', onVis); window.removeEventListener('pagehide', flush); }
  };
}

export function downloadProjectBackup(store) {
  const b = store.exportBundle(), fn = `${b.activeScene.meta.id}_backup_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  const txt = JSON.stringify(b, null, 2);
  return downloadBlobFile(new Blob([txt], { type: 'application/json' }), fn);
}

export async function restoreProjectBackupFile(file, store, key = DEF_KEY) {
  if (!file) return { ok: false, errors: ['No file selected.'] };
  let parsed; try { parsed = JSON.parse(await file.text()); } catch (e) { return { ok: false, errors: [`Invalid JSON: ${e.message}`] }; }
  const c = validateProjectBundle(parsed); if (!c.valid) return { ok: false, errors: c.errors };
  const res = store.loadBundle(parsed); if (!res.ok) return res;
  try { await saveBundleToIDB(store.exportBundle(), key); } catch (_) {}
  return {
    ok: true, objectCount: parsed.activeScene.objects.length, snapshotCount: parsed.snapshots.length,
    textureCount: Object.keys(parsed.assets?.textures || {}).length,
    modelCount: Object.keys(parsed.assets?.models || {}).length,
    audioCount: Object.keys(parsed.assets?.audio || {}).length,
    videoCount: Object.keys(parsed.assets?.videos || {}).length
  };
}

export function buildAIContext(doc, snaps = [], textureAssets = [], modelAssets = [], audioAssets = [], videoAssets = []) {
  const fmt = (a) => `[${a.map((n) => Number(n.toFixed(3))).join(', ')}]`;
  const lightCount = doc.objects.filter((o) => o.archetype === 'light_source').length;
  const lines = [
    `=== AI SCENE CONTEXT (Schema v${doc.schemaVersion}) ===`,
    `Project: ${doc.meta.id} ("${doc.meta.name}") | Aspect: ${doc.meta.aspect} | Profile: ${doc.renderProfile} | Dynamic Lights: ${lightCount}/${MAX_DYNAMIC_LIGHTS}`,
    `Lighting: ambient=${doc.lighting.ambientColor}(${doc.lighting.ambientIntensity}) | key=${doc.lighting.keyLight.color}(${doc.lighting.keyLight.intensity})@${fmt(doc.lighting.keyLight.pos)} | fog=${doc.lighting.fog.color}[${doc.lighting.fog.near}..${doc.lighting.fog.far}]`,
    `Cameras (active="${doc.cameras.activeId}"):`
  ];
  Object.values(doc.cameras.presets).forEach((c) => lines.push(`  - ${c.id} ("${c.label}"): pos=${fmt(c.pos)} target=${fmt(c.target)} fov=${c.fov}`));
  lines.push(`Objects (${doc.objects.length}):`);
  doc.objects.forEach((o) => {
    const tex = o.material.textureId ? ` tex=${o.material.textureId}` : '';
    const mdl = o.props?.modelId ? ` model=${o.props.modelId}` : '';
    const vid = o.props?.videoId ? ` video=${o.props.videoId}` : '';
    const lt = o.archetype === 'light_source' ? ` light=${o.props.lightType}(int=${o.props.intensity ?? 2})` : '';
    lines.push(`  - ${o.id}${o.visible === false ? ' [HIDDEN]' : ''} | "${o.name}" [${o.archetype}/${o.category}] | pos=${fmt(o.transform.pos)} rot=${fmt(o.transform.rot)} scale=${fmt(o.transform.scale)} | color=${o.material.color}${tex}${mdl}${vid}${lt}`);
  });
  if (doc.timeline) {
    const kfs = doc.timeline.cameraKeyframes || [], trs = doc.timeline.tracks || [];
    lines.push(`Timeline (duration=${doc.timeline.duration}s, cameraKeyframes=${kfs.length}, tracks=${trs.length}):`);
    kfs.forEach((k) => lines.push(`  * KF ${k.id} @${k.t}s [${k.mode || 'smooth'}] pos=${fmt(k.pos)} target=${fmt(k.target)}`));
    trs.forEach((tr) => lines.push(`  - ${tr.id} [${tr.type}] @ ${tr.t !== undefined ? tr.t : `${tr.t0}..${tr.t1}`}s`));
  }
  if (textureAssets.length) lines.push(`Custom Textures: ${textureAssets.map((t) => t.id).join(', ')}`);
  if (modelAssets.length) lines.push(`Custom GLBs: ${modelAssets.map((m) => m.id).join(', ')}`);
  if (audioAssets.length) lines.push(`Custom Audio: ${audioAssets.map((a) => `${a.id}("${a.name}")`).join(', ')}`);
  if (videoAssets.length) lines.push(`Custom Videos: ${videoAssets.map((v) => `${v.id}(${v.width}x${v.height})`).join(', ')}`);
  if (snaps.length) lines.push(`Snapshots (${snaps.length}): ${snaps.map((s) => `"${s.name}"`).join(', ')}`);
  lines.push(`Built-in SFX: ${ALLOWED_SFX_NAMES.join(', ')} | Track Types: ${ALLOWED_TRACK_TYPES.join(', ')}`);
  lines.push(`Allowed Ops: ${ALLOWED_PATCH_OPS.join(', ')} | Light Types: ${ALLOWED_LIGHT_TYPES.join(', ')} | Archetypes: ${ALLOWED_ARCHETYPES.join(', ')} | === END ===`);
  return lines.join('\n');
}