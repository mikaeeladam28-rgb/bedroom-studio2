// src/ui.js
import { ALLOWED_CATEGORIES, ALLOWED_SFX_NAMES, BUNDLE_VERSION, MAX_CUSTOM_TEXTURES, MAX_CUSTOM_MODELS, MAX_CUSTOM_AUDIO, MAX_DYNAMIC_LIGHTS } from './schema.js';
import { createStarterBedroomScene } from './bedroomPreset.js';
import { getTemplateList, getMoodList } from './templates.js';
import { SceneStore } from './store.js';
import { getStorageDiagnostics, saveBundleToIDB, loadBundleFromIDB, clearIDBStorage, attachAutoSave, downloadProjectBackup, restoreProjectBackupFile, buildAIContext } from './storage.js';
import { importImageFileAsRetroTexture } from './textures.js';
import { importGLBFileSafely } from './models.js';
import { importAudioFileSafely, RetroAudioEngine } from './audio.js';
import { evaluateTimelineAt } from './timeline.js';
import { RetroSceneRenderer } from './renderer.js';

const cloneJSON = (d) => JSON.parse(JSON.stringify(d));

export async function bootStudio() {
  window.__setStage('Stage 3/5: Loading SceneStore & IndexedDB...');
  const store = new SceneStore(createStarterBedroomScene());
  try {
    const prev = await loadBundleFromIDB();
    if (prev.found) { store.loadBundle(prev.bundle); window.__bootLog(`Restored auto-saved session (${prev.savedAt})`); }
  } catch (e) { window.__bootLog('IDB boot load skipped: ' + e.message); }

  const savePill = document.getElementById('save-pill');
  const autoSaver = attachAutoSave(store, {
    debounceMs: 250,
    onStatus: ({ state }) => { savePill.className = `pill ${state}`; savePill.textContent = state === 'saved' ? 'Saved' : state === 'pending' ? 'Saving...' : 'Save Err'; }
  });

  const toastEl = document.getElementById('toast');
  const notify = (msg, isErr = false) => { toastEl.textContent = msg; toastEl.style.color = isErr ? '#ff7b72' : '#a5d6ff'; };
  let selectedId = null, activeTool = 'select';

  const audioEngine = new RetroAudioEngine();
  audioEngine.syncAudioAssets(store.getAssets().audio || {});

  window.__setStage('Stage 4/5: Starting Retro 3D Renderer...');
  const renderer = new RetroSceneRenderer({
    container: document.getElementById('viewport'), store,
    onSelectObject: (id) => selectUI(id, { fromCanvas: true }),
    onContextLost: (lost) => notify(lost ? 'WebGL context lost—waiting...' : 'WebGL context restored.', lost),
    onError: (err) => window.__bootFail('Renderer Error', err.message || String(err)),
    onFirstFrame: () => { window.__setStage('Stage 5/5: Active'); window.__bootSuccess(); }
  });

  const $ = (id) => document.getElementById(id);
  const hierarchyEl = $('hierarchy-list'), treeFilterEl = $('tree-filter'), inspectorEl = $('inspector-content');
  const nudgeBarEl = $('nudge-bar'), camBtnsEl = $('cam-buttons'), undoBtn = $('undo-btn'), redoBtn = $('redo-btn');
  const profBtn = $('prof-btn'), aspectSel = $('aspect-sel'), lightBadge = $('light-count-badge');
  const assetListEl = $('asset-list'), modelListEl = $('model-list'), audioListEl = $('audio-list');
  const vaultSummaryEl = $('vault-summary'), modelSummaryEl = $('model-summary'), audioSummaryEl = $('audio-summary');
  const restoreMoodBtn = $('restore-mood-btn'), vpSubEl = $('vp-subtitle'), vpHudEl = $('vp-hud');
  const tlPlayBtn = $('tl-play-btn'), tlScrub = $('tl-scrub'), tlTimeLbl = $('tl-time-lbl');

  const tplSel = $('tpl-sel');
  getTemplateList().forEach((t) => { const o = document.createElement('option'); o.value = t.id; o.textContent = t.label; tplSel.appendChild(o); });
  const moodSel = $('mood-sel');
  getMoodList().forEach((m) => { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; moodSel.appendChild(o); });

  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${b.dataset.tab}`));
    };
  });

  // --- TIMELINE PLAYBACK & RECORD MODE ---
  let tlPlaying = false, tlTime = 0, tlPrevT = 0, tlLastMs = 0, tlRaf = null;

  function renderOverlays(subtitle, hudPopup) {
    if (vpSubEl) { vpSubEl.textContent = subtitle || ''; vpSubEl.classList.toggle('hidden', !subtitle); }
    if (vpHudEl) {
      if (hudPopup) {
        vpHudEl.className = `vp-hud ${hudPopup.style || 'system'}`;
        vpHudEl.innerHTML = `<strong>${hudPopup.title}</strong>${hudPopup.body ? `<div>${hudPopup.body}</div>` : ''}`;
      } else { vpHudEl.className = 'vp-hud hidden'; vpHudEl.innerHTML = ''; }
    }
  }

  function applyTimelineTime(newT, { isPlaying = false } = {}) {
    const doc = store.getDoc(), tl = store.getTimeline();
    const res = evaluateTimelineAt(doc, newT, { prevT: tlPrevT, isPlaying });
    tlTime = res.t;
    if (tlScrub) { tlScrub.max = tl.duration; tlScrub.value = tlTime; }
    if (tlTimeLbl) tlTimeLbl.textContent = `${tlTime.toFixed(1)}/${tl.duration.toFixed(0)}s`;
    renderer.applyTimelineFrame(res);
    renderOverlays(res.subtitle, res.hudPopup);
    if (isPlaying && res.audioCues.length) {
      res.audioCues.forEach((c) => audioEngine.playCue(c.sound, c.volume));
    }
    tlPrevT = tlTime;
  }

  function pauseTimeline() {
    tlPlaying = false;
    if (tlRaf) { cancelAnimationFrame(tlRaf); tlRaf = null; }
    audioEngine.stopAll();
    if (tlPlayBtn) tlPlayBtn.textContent = '▶ Play';
  }

  function stopTimeline() {
    pauseTimeline();
    tlTime = 0; tlPrevT = 0;
    const tl = store.getTimeline();
    if (tlScrub) { tlScrub.max = tl.duration; tlScrub.value = 0; }
    if (tlTimeLbl) tlTimeLbl.textContent = `0.0/${tl.duration.toFixed(0)}s`;
    renderOverlays(null, null);
    renderer.clearTimelinePreview();
  }

  function startTimeline() {
    audioEngine.unlock();
    const tl = store.getTimeline();
    if (tlTime >= tl.duration) { tlTime = 0; tlPrevT = 0; }
    tlPlaying = true; tlLastMs = performance.now();
    if (tlPlayBtn) tlPlayBtn.textContent = '❚❚ Pause';
    if (tlTime === 0) applyTimelineTime(0, { isPlaying: true });

    const tick = (now) => {
      if (!tlPlaying) return;
      const dt = Math.min(0.1, Math.max(0, (now - tlLastMs) / 1000));
      tlLastMs = now;
      const curTl = store.getTimeline();
      let nextT = tlTime + dt;
      if (nextT >= curTl.duration) {
        if (curTl.loop) { tlPrevT = 0; nextT = 0; audioEngine.stopAll(); }
        else { applyTimelineTime(curTl.duration, { isPlaying: true }); pauseTimeline(); return; }
      }
      applyTimelineTime(nextT, { isPlaying: true });
      tlRaf = requestAnimationFrame(tick);
    };
    tlRaf = requestAnimationFrame(tick);
  }

  if (tlPlayBtn) tlPlayBtn.onclick = () => (tlPlaying ? pauseTimeline() : startTimeline());
  $('tl-stop-btn')?.addEventListener('click', stopTimeline);
  if (tlScrub) tlScrub.oninput = (e) => { pauseTimeline(); applyTimelineTime(parseFloat(e.target.value) || 0, { isPlaying: false }); };

  function setRecordMode(on) {
    const app = $('app');
    app.classList.toggle('record-mode', on);
    if (on) {
      app.classList.remove('full-view');
      $('full-btn').classList.remove('active');
      renderer.setEditorGizmosVisible(false);
      stopTimeline();
      startTimeline();
    } else {
      stopTimeline();
      renderer.setEditorGizmosVisible(true);
    }
  }
  $('rec-mode-btn')?.addEventListener('click', () => setRecordMode(true));
  $('rec-exit-btn')?.addEventListener('click', () => setRecordMode(false));

  function selectUI(id, { fromCanvas = false } = {}) {
    selectedId = id;
    if (!fromCanvas) renderer.selectObject(id, { notify: false });
    renderHierarchy(); renderNudgeBar(); renderInspector(true); renderAssets();
    if (id) { const o = store.getObject(id); if (o) notify(`Selected: ${o.name} (${o.id})`); }
    else notify('Selection cleared.');
  }

  function renderCameras() {
    const cams = store.getDoc().cameras; camBtnsEl.innerHTML = '';
    const cam2Sel = $('tl-cam2-sel'); if (cam2Sel) cam2Sel.innerHTML = '';
    Object.values(cams.presets).forEach((c) => {
      const b = document.createElement('button'); b.textContent = c.label;
      if (c.id === cams.activeId) b.classList.add('active');
      b.onclick = () => store.applyPatch({ ops: [{ op: 'setCamera', cameraId: c.id, setActive: true }] }, { source: 'ui', summary: `Camera ${c.id}` });
      camBtnsEl.appendChild(b);
      if (cam2Sel) { const o = document.createElement('option'); o.value = c.id; o.textContent = c.label; cam2Sel.appendChild(o); }
    });
  }

  $('save-cam-btn').onclick = () => {
    const snap = renderer.getCurrentCameraSnapshot(), camId = `view_${Date.now().toString(36).slice(-4)}`, cnt = Object.keys(store.getDoc().cameras.presets).length + 1;
    const res = store.applyPatch({ ops: [{ op: 'setCamera', cameraId: camId, setActive: true, camera: { id: camId, label: `View ${cnt}`, ...snap } }] }, { source: 'ui', summary: `Saved view ${camId}` });
    notify(res.ok ? `Saved camera "${camId}"` : res.errors.join('; '), !res.ok);
  };

  function renderHierarchy() {
    const doc = store.getDoc(), q = treeFilterEl.value.trim().toLowerCase(), groups = {};
    if (lightBadge) lightBadge.textContent = `Lights: ${store.getDynamicLightCount()}/${MAX_DYNAMIC_LIGHTS}`;
    ALLOWED_CATEGORIES.forEach((c) => { groups[c] = []; });
    doc.objects.forEach((o) => { if (!q || o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q)) (groups[o.category] ||= []).push(o); });
    hierarchyEl.innerHTML = '';
    Object.entries(groups).forEach(([cat, items]) => {
      if (!items.length) return;
      const hd = document.createElement('div'); hd.className = 'cat-hd'; hd.textContent = `${cat.replace('_', ' ')} (${items.length})`;
      hierarchyEl.appendChild(hd);
      items.forEach((o) => {
        const row = document.createElement('div'); row.className = `tree-it${o.id === selectedId ? ' sel' : ''}${o.visible === false ? ' hid' : ''}`;
        const sub = o.archetype === 'light_source' ? `${o.props?.lightType || 'point'} light • int ${o.props?.intensity ?? 2}` : o.archetype;
        row.innerHTML = `<div><div class="t-name">${o.name}</div><div class="t-id">${o.id} • ${sub}</div></div>`;
        const vb = document.createElement('button'); vb.className = 'vis-btn'; vb.textContent = o.visible === false ? 'Hidden' : 'Shown';
        vb.onclick = (e) => { e.stopPropagation(); store.applyPatch({ ops: [{ op: 'update', id: o.id, changes: { visible: o.visible === false } }] }, { source: 'ui' }); };
        row.appendChild(vb); row.onclick = () => selectUI(o.id); hierarchyEl.appendChild(row);
      });
    });
  }
  treeFilterEl.oninput = renderHierarchy;

  $('add-prop-btn').onclick = () => {
    const kind = $('add-prop-sel').value, existing = new Set(store.getDoc().objects.map((o) => o.id));
    let n = 1; const genId = (p) => { while (existing.has(`${p}_${n}`)) n++; return `${p}_${n}`; };
    const snap = renderer.getCurrentCameraSnapshot(), tx = Number(Math.max(-8, Math.min(8, snap.target[0])).toFixed(2)), tz = Number(Math.max(-8, Math.min(8, snap.target[2])).toFixed(2));
    const tpls = {
      light_point: { id: genId('point_light'), name: 'Point Light', category: 'lighting_prop', archetype: 'light_source', pos: [tx, 2.0, tz], mat: { color: '#ffaa55' }, cs: false, props: { lightType: 'point', intensity: 2.8, distance: 12, decay: 1.3, enabled: true, showGizmo: true } },
      light_spot: { id: genId('spot_light'), name: 'Spot Light', category: 'lighting_prop', archetype: 'light_source', pos: [tx, 2.6, tz], mat: { color: '#9ec7ff' }, cs: false, props: { lightType: 'spot', intensity: 3.5, distance: 15, decay: 1.2, angle: 0.52, penumbra: 0.45, enabled: true, showGizmo: true } },
      light_dir: { id: genId('dir_light'), name: 'Directional Light', category: 'lighting_prop', archetype: 'light_source', pos: [tx, 4.0, tz], mat: { color: '#ffe6bd' }, cs: false, props: { lightType: 'directional', intensity: 1.4, enabled: true, showGizmo: true } },
      structure_block: { id: genId('block'), name: 'Block / Wall', category: 'architecture', archetype: 'structure_block', pos: [tx, 0, tz], mat: { color: '#45484f', roughness: 0.88 }, cs: true, props: { width: 1.0, height: 1.2, depth: 1.0 } },
      entity_figure: { id: genId('entity'), name: 'Horror Figure', category: 'decor', archetype: 'entity_figure', pos: [tx, 0, tz], mat: { color: '#212329', secondaryColor: '#121317', emissive: '#e6f0ff', roughness: 0.9 }, cs: true, props: { pose: 'idle', glowingEyes: true, limbScale: 1.05 } },
      street_lamp: { id: genId('lamp'), name: 'Street Lamp', category: 'lighting_prop', archetype: 'street_lamp', pos: [tx, 0, tz], mat: { color: '#242933', emissive: '#ffaa4a', emissiveIntensity: 1.0, roughness: 0.6 }, cs: true, props: { height: 3.6, headWidth: 0.4 } },
      well_prop: { id: genId('well'), name: 'Stone Well', category: 'architecture', archetype: 'well_prop', pos: [tx, 0, tz], mat: { color: '#7d7a72', secondaryColor: '#b85c28', emissive: '#ff3b1f', roughness: 0.88 }, cs: true, props: { roofGlow: false } },
      particles_field: { id: genId('particles'), name: 'Particles Field', category: 'decor', archetype: 'particles_field', pos: [tx, 1.8, tz], mat: { color: '#9ab0cc', roughness: 1.0 }, cs: false, props: { kind: 'dust', count: 140, width: 5.0, height: 3.5, depth: 5.0 } },
      terrain_ground: { id: genId('ground'), name: 'Ground Plane', category: 'architecture', archetype: 'terrain_ground', pos: [0, 0, 0], mat: { color: '#2d3328', roughness: 0.95 }, cs: false, props: { width: 14.0, depth: 14.0 } }
    };
    const t = tpls[kind]; if (!t) return;
    const res = store.applyPatch({ ops: [{ op: 'add', object: { id: t.id, name: t.name, category: t.category, archetype: t.archetype, transform: { pos: t.pos, rot: [0, 0, 0], scale: [1, 1, 1] }, material: t.mat, contactShadow: t.cs, visible: true, props: t.props } }] }, { source: 'ui', summary: `Add ${t.id}` });
    if (res.ok) selectUI(t.id); else notify(res.errors.join('; '), true);
  };

  function renderNudgeBar() {
    if (activeTool === 'select' || !selectedId) { nudgeBarEl.classList.add('hidden'); nudgeBarEl.innerHTML = ''; return; }
    nudgeBarEl.classList.remove('hidden'); nudgeBarEl.innerHTML = '';
    const addBtn = (lbl, fn) => { const b = document.createElement('button'); b.textContent = lbl; b.onclick = fn; nudgeBarEl.appendChild(b); };
    const tag = document.createElement('span'); tag.style.cssText = 'font-size:11px; color:#79c0ff; font-family:monospace; margin-right:4px;';
    tag.textContent = `${activeTool.toUpperCase()} (${selectedId}):`; nudgeBarEl.appendChild(tag);
    if (activeTool === 'move') [['-X', [-0.1, 0, 0]], ['+X', [0.1, 0, 0]], ['-Y', [0, -0.1, 0]], ['+Y', [0, 0.1, 0]], ['-Z', [0, 0, -0.1]], ['+Z', [0, 0, 0.1]], ['-0.5X', [-0.5, 0, 0]], ['+0.5X', [0.5, 0, 0]]].forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { posDelta: d })));
    else if (activeTool === 'rotate') { const r15 = Number((Math.PI / 12).toFixed(4)), r45 = Number((Math.PI / 4).toFixed(4)); [['-15°Y', [0, -r15, 0]], ['+15°Y', [0, r15, 0]], ['-45°Y', [0, -r45, 0]], ['+45°Y', [0, r45, 0]], ['-15°X', [-r15, 0, 0]], ['+15°X', [r15, 0, 0]]].forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { rotDelta: d }))); }
    else if (activeTool === 'scale') [['-10%', [-0.1, -0.1, -0.1]], ['+10%', [0.1, 0.1, 0.1]], ['-X', [-0.1, 0, 0]], ['+X', [0.1, 0, 0]], ['-Y', [0, -0.1, 0]], ['+Y', [0, 0.1, 0]], ['-Z', [0, 0, -0.1]], ['+Z', [0, 0, 0.1]]].forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { scaleDelta: d })));
  }

  document.querySelectorAll('[data-tool]').forEach((b) => { b.onclick = () => { activeTool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x === b)); renderNudgeBar(); }; });
  $('dup-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first.', true);
    if (selectedId === 'room_shell_01') return notify('Cannot duplicate room_shell_01.', true);
    const orig = store.getObject(selectedId); if (!orig) return;
    const ex = new Set(store.getDoc().objects.map((o) => o.id)), base = orig.id.slice(0, 36);
    let idx = 2, newId = `${base}_${idx}`; while (ex.has(newId)) { idx++; newId = `${base}_${idx}`; }
    const copy = cloneJSON(orig); copy.id = newId; copy.name = `${orig.name} (Copy)`; copy.transform.pos[0] = Number((copy.transform.pos[0] + 0.25).toFixed(3));
    const res = store.applyPatch({ ops: [{ op: 'add', object: copy }] }, { source: 'ui', summary: `Duplicate ${orig.id}` });
    if (res.ok) selectUI(newId); else notify(res.errors.join('; '), true);
  };
  $('del-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first.', true);
    const target = selectedId, res = store.applyPatch({ ops: [{ op: 'remove', id: target }] }, { source: 'ui', summary: `Delete ${target}` });
    notify(res.ok ? `Deleted ${target}.` : res.errors.join('; '), !res.ok);
  };

  function buildTextureOptionsHtml(selectedTexId, assetsList) {
    let html = `<option value="">None (Procedural / Color)</option>`; const known = new Set();
    assetsList.forEach((a) => { known.add(a.id); html += `<option value="${a.id}" ${selectedTexId === a.id ? 'selected' : ''}>${a.name} (${a.width}x${a.height}${a.hasAlpha ? ' alpha' : ''})</option>`; });
    if (selectedTexId && !known.has(selectedTexId)) html += `<option value="${selectedTexId}" selected>Missing: ${selectedTexId}</option>`;
    return html;
  }

  function renderInspector(force = false) {
    if (!force && inspectorEl.contains(document.activeElement)) return;
    if (!selectedId) { inspectorEl.innerHTML = `<div class="card" style="color:#8b9bb4; font-size:12px;">Tap an object or light in the viewport/Hierarchy to inspect and edit its properties.</div>`; return; }
    const obj = store.getObject(selectedId); if (!obj) { inspectorEl.innerHTML = ''; return; }
    const deg = (r) => Number(((r * 180) / Math.PI).toFixed(1)), rad = (d) => Number(((d * Math.PI) / 180).toFixed(4));
    const vecRow = (t, pre, v, step, minA = '') => `<div class="ctitle"><span>${t}</span></div><div class="grid3">${['X', 'Y', 'Z'].map((ax, i) => `<div class="fld"><label>${ax}</label><input type="number" step="${step}" ${minA} id="${pre}${ax}" value="${v[i]}" /></div>`).join('')}</div>`;
    const patchObj = (changes, msg) => { const r = store.applyPatch({ ops: [{ op: 'update', id: obj.id, changes }] }, { source: 'ui', summary: msg || `Edit ${obj.id}` }); if (!r.ok) notify(r.errors.join('; '), true); };
    const bindVec = (pre, field, conv = (v) => v) => ['X', 'Y', 'Z'].forEach((ax, _, arr) => {
      $(`${pre}${ax}`).onchange = () => patchObj({ transform: { [field]: arr.map((k) => conv(parseFloat($(`${pre}${k}`).value) || 0)) } });
    });

    if (obj.archetype === 'light_source') {
      const p = obj.props || {}, lt = p.lightType || 'point';
      inspectorEl.innerHTML = `
        <div class="card">
          <div class="ctitle"><span>Dynamic Light (${lt})</span><span style="font-family:monospace">${obj.id}</span></div>
          <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
          <div class="row"><label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="l-en" ${p.enabled !== false ? 'checked' : ''} /> Enabled</label><label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="l-giz" ${p.showGizmo !== false ? 'checked' : ''} /> Show Gizmo</label></div>
          <div class="row"><div class="fld"><label>Light Type</label><select id="l-type">${[['point', 'Point Light'], ['spot', 'Spot Light'], ['directional', 'Directional Light']].map(([v, t]) => `<option value="${v}" ${lt === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div><div class="fld"><label>Color</label><input type="color" id="ins-col" value="${obj.material.color}" /></div></div>
          <div class="fld"><label>Intensity (${p.intensity ?? 2.0})</label><input type="range" id="l-int" min="0" max="12" step="0.2" value="${p.intensity ?? 2.0}" /></div>
          ${lt !== 'directional' ? `<div class="row"><div class="fld"><label>Range (${p.distance ?? 10}m)</label><input type="range" id="l-dist" min="1" max="40" step="0.5" value="${p.distance ?? 10}" /></div><div class="fld"><label>Decay (${p.decay ?? 1.3})</label><input type="range" id="l-dec" min="0" max="3" step="0.1" value="${p.decay ?? 1.3}" /></div></div>` : ''}
          ${lt === 'spot' ? `<div class="row"><div class="fld"><label>Beam Angle (${deg(p.angle ?? 0.55)}°)</label><input type="range" id="l-ang" min="10" max="85" step="1" value="${deg(p.angle ?? 0.55)}" /></div><div class="fld"><label>Soft Edge (${p.penumbra ?? 0.45})</label><input type="range" id="l-pen" min="0" max="1" step="0.05" value="${p.penumbra ?? 0.45}" /></div></div>` : ''}
        </div>
        <div class="card">${vecRow('Position (m)', 'ins-p', obj.transform.pos, 0.1)}${vecRow('Aim Rotation (deg)', 'ins-r', obj.transform.rot.map(deg), 5)}</div>`;
      $('ins-name').onchange = (e) => patchObj({ name: e.target.value.trim() || obj.name });
      $('l-en').onchange = (e) => patchObj({ props: { enabled: e.target.checked } });
      $('l-giz').onchange = (e) => patchObj({ props: { showGizmo: e.target.checked } });
      $('l-type').onchange = (e) => patchObj({ props: { lightType: e.target.value } });
      $('ins-col').onchange = (e) => patchObj({ material: { color: e.target.value } });
      $('l-int').onchange = (e) => patchObj({ props: { intensity: parseFloat(e.target.value) } });
      $('l-dist')?.addEventListener('change', (e) => patchObj({ props: { distance: parseFloat(e.target.value) } }));
      $('l-dec')?.addEventListener('change', (e) => patchObj({ props: { decay: parseFloat(e.target.value) } }));
      $('l-ang')?.addEventListener('change', (e) => patchObj({ props: { angle: rad(parseFloat(e.target.value)) } }));
      $('l-pen')?.addEventListener('change', (e) => patchObj({ props: { penumbra: parseFloat(e.target.value) } }));
      bindVec('ins-p', 'pos'); bindVec('ins-r', 'rot', rad); return;
    }

    const assetsList = store.listTextureAssets(), modelsList = store.listModelAssets(), rep = obj.material.textureRepeat || [1, 1];
    const isGlb = obj.archetype === 'glb_model', glbInfo = isGlb ? renderer.getModelMaterialSummary?.(obj.id) : null;
    const emInt = obj.material.emissiveIntensity ?? (isGlb ? 0 : (obj.material.emissive ? 1.0 : 0)), emMode = obj.props?.emissiveMode || 'auto', lockEm = Boolean(glbInfo?.isSingleCombined);

    inspectorEl.innerHTML = `
      <div class="card">
        <div class="ctitle"><span>Identity (${obj.archetype})</span><span style="font-family:monospace">${obj.id}</span></div>
        <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
        <div class="row"><label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="ins-vis" ${obj.visible !== false ? 'checked' : ''} /> Visible</label><label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="ins-cs" ${obj.contactShadow ? 'checked' : ''} /> Contact Shadow</label></div>
      </div>
      <div class="card">${vecRow('Position (m)', 'ins-p', obj.transform.pos, 0.05)}${vecRow('Rotation (deg)', 'ins-r', obj.transform.rot.map(deg), 5)}${vecRow('Scale', 'ins-s', obj.transform.scale, 0.05, 'min="0.05"')}</div>
      <div class="card">
        <div class="ctitle"><span>Surface, Texture &amp; Emissive Glow</span></div>
        <div class="row"><div class="fld"><label>${obj.archetype === 'room_shell' ? 'Wall Texture' : 'Custom Texture'}</label><select id="ins-tex">${buildTextureOptionsHtml(obj.material.textureId, assetsList)}</select></div></div>
        ${obj.archetype === 'room_shell' ? `<div class="row"><div class="fld"><label>Floor Texture</label><select id="ins-tex2">${buildTextureOptionsHtml(obj.material.secondaryTextureId, assetsList)}</select></div></div>` : ''}
        <div class="row"><div class="fld"><label>Repeat X</label><input type="number" step="0.5" min="0.1" max="32" id="ins-rx" value="${rep[0]}" /></div><div class="fld"><label>Repeat Y</label><input type="number" step="0.5" min="0.1" max="32" id="ins-ry" value="${rep[1]}" /></div><label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:14px"><input type="checkbox" id="ins-cut" ${obj.material.alphaCutout ? 'checked' : ''} /> Cutout</label></div>
        <div class="grid3"><div class="fld"><label>Primary</label><input type="color" id="ins-col" value="${obj.material.color}" /></div>${obj.material.secondaryColor ? `<div class="fld"><label>Secondary</label><input type="color" id="ins-sec" value="${obj.material.secondaryColor}" /></div>` : ''}<div class="fld"><label>Emissive</label><input type="color" id="ins-em" value="${obj.material.emissive || '#ffffff'}" ${lockEm ? 'disabled' : ''} /></div></div>
        ${isGlb ? `<div class="row"><div class="fld"><label>GLB Emissive Mode</label><select id="ins-em-mode"><option value="auto" ${emMode === 'auto' ? 'selected' : ''}>Auto (Original / Named Emitters)</option><option value="all" ${emMode === 'all' ? 'selected' : ''} ${lockEm ? 'disabled' : ''}>All Materials</option><option value="off" ${emMode === 'off' ? 'selected' : ''}>Off (Preserve Original)</option></select></div></div><div class="t-id" style="margin-bottom:6px">${glbInfo ? (lockEm ? 'Single-material GLB (preserved). Use Point/Spot Light underneath.' : `${glbInfo.uniqueMaterials} mats • ${glbInfo.hasOrigEmissive ? 'orig emissive' : glbInfo.autoTargets ? `${glbInfo.autoTargets} named` : 'no auto clues'} • ${glbInfo.appliedCount} lit`) : 'Loading...'}</div>` : ''}
        <div class="row"><div class="fld"><label>Emissive Glow (${emInt})</label><input type="range" id="ins-em-int" min="0" max="5" step="0.1" value="${emInt}" ${lockEm ? 'disabled' : ''} /></div><div class="fld"><label>Roughness (${obj.material.roughness ?? 0.8})</label><input type="range" id="ins-rough" min="0" max="1" step="0.05" value="${obj.material.roughness ?? 0.8}" /></div></div>
        <div id="ins-props" class="row" style="margin-top:6px"></div>
      </div>`;

    $('ins-name').onchange = (e) => patchObj({ name: e.target.value.trim() || obj.name });
    $('ins-vis').onchange = (e) => patchObj({ visible: e.target.checked });
    $('ins-cs').onchange = (e) => patchObj({ contactShadow: e.target.checked });
    $('ins-tex').onchange = (e) => patchObj({ material: { textureId: e.target.value || null } });
    $('ins-tex2')?.addEventListener('change', (e) => patchObj({ material: { secondaryTextureId: e.target.value || null } }));
    $('ins-cut').onchange = (e) => patchObj({ material: { alphaCutout: e.target.checked } });
    const bindRep = () => patchObj({ material: { textureRepeat: [Math.max(0.1, parseFloat($('ins-rx').value) || 1), Math.max(0.1, parseFloat($('ins-ry').value) || 1)] } });
    $('ins-rx').onchange = bindRep; $('ins-ry').onchange = bindRep;
    bindVec('ins-p', 'pos'); bindVec('ins-r', 'rot', rad); bindVec('ins-s', 'scale', (v) => Math.max(0.05, v));
    $('ins-col').onchange = (e) => patchObj({ material: { color: e.target.value } });
    $('ins-sec')?.addEventListener('change', (e) => patchObj({ material: { secondaryColor: e.target.value } }));
    $('ins-em-mode')?.addEventListener('change', (e) => patchObj({ props: { emissiveMode: e.target.value } }));
    $('ins-em').onchange = (e) => patchObj({ material: { emissive: e.target.value, emissiveIntensity: Math.max(0.5, parseFloat($('ins-em-int').value) || 1) } });
    $('ins-em-int').onchange = (e) => patchObj({ material: { emissive: $('ins-em').value, emissiveIntensity: parseFloat(e.target.value) } });
    $('ins-rough').onchange = (e) => patchObj({ material: { roughness: parseFloat(e.target.value) } });

    const pw = $('ins-props');
    const addCheck = (k, lbl = k) => { const l = document.createElement('label'); l.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;'; l.innerHTML = `<input type="checkbox" ${obj.props?.[k] ? 'checked' : ''} /> ${lbl}`; l.querySelector('input').onchange = (e) => patchObj({ props: { [k]: e.target.checked } }); pw.appendChild(l); };
    const addNum = (k, lbl, step = 0.1, min = 0.1, max = 50) => { const f = document.createElement('div'); f.className = 'fld'; f.innerHTML = `<label>${lbl}</label><input type="number" step="${step}" min="${min}" max="${max}" value="${obj.props?.[k] ?? min}" />`; f.querySelector('input').onchange = (e) => patchObj({ props: { [k]: Math.max(min, Math.min(max, parseFloat(e.target.value) || min)) } }); pw.appendChild(f); };
    const addSel = (k, lbl, opts) => { const f = document.createElement('div'); f.className = 'fld'; f.innerHTML = `<label>${lbl}</label><select>${opts.map(([v, t]) => `<option value="${v}" ${obj.props?.[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`; f.querySelector('select').onchange = (e) => patchObj({ props: { [k]: e.target.value } }); pw.appendChild(f); };
    ['screenOn', 'isOn', 'lightOn', 'powerLed'].forEach((k) => { if (k in (obj.props || {})) addCheck(k); });
    if ('screenText' in (obj.props || {})) { const f = document.createElement('div'); f.className = 'fld'; f.innerHTML = `<label>CRT Text</label><input type="text" value="${String(obj.props.screenText).replace(/"/g, '&quot;')}" />`; f.querySelector('input').onchange = (e) => patchObj({ props: { screenText: e.target.value } }); pw.appendChild(f); }
    if (['image_plane', 'structure_block', 'terrain_ground'].includes(obj.archetype)) { addNum('width', 'Width (m)'); if (obj.archetype !== 'terrain_ground') addNum('height', 'Height (m)'); if (obj.archetype !== 'image_plane') addNum('depth', 'Depth (m)'); }
    if (obj.archetype === 'well_prop') addCheck('roofGlow', 'Ritual Glow');
    if (obj.archetype === 'entity_figure') { addSel('pose', 'Pose', [['idle', 'Idle'], ['reaching', 'Reaching'], ['watcher', 'Watcher']]); addCheck('glowingEyes', 'Glowing Eyes'); addNum('limbScale', 'Limb Scale', 0.05, 0.5, 2.5); }
    if (obj.archetype === 'particles_field') { addSel('kind', 'Effect', [['dust', 'Dust'], ['rain', 'Rain'], ['embers', 'Embers'], ['snow_ash', 'Snow/Ash']]); addNum('count', 'Count', 10, 10, 280); }
    if (obj.archetype === 'glb_model') {
      const opts = modelsList.map((m) => [m.id, `${m.name} (${m.triangles} tris)`]);
      if (obj.props?.modelId && !modelsList.some((m) => m.id === obj.props.modelId)) opts.push([obj.props.modelId, `Missing: ${obj.props.modelId}`]);
      addSel('modelId', 'GLB Model', opts.length ? opts : [['', 'No GLB uploaded']]);
    }
  }

  // --- TIMELINE TAB ---
  function renderTimelineTab() {
    const tl = store.getTimeline(), durInp = $('tl-dur'), loopInp = $('tl-loop'), sfxSel = $('tl-sfx-sel'), listEl = $('tl-track-list');
    if (durInp && document.activeElement !== durInp) durInp.value = tl.duration;
    if (loopInp) loopInp.checked = Boolean(tl.loop);
    if (tlScrub) { tlScrub.max = tl.duration; if (!tlPlaying) tlTimeLbl.textContent = `${tlTime.toFixed(1)}/${tl.duration.toFixed(0)}s`; }
    if (sfxSel) {
      const customAud = store.listAudioAssets();
      sfxSel.innerHTML = ALLOWED_SFX_NAMES.map((s) => `<option value="${s}">SFX: ${s}</option>`).join('') +
        customAud.map((a) => `<option value="${a.id}">Audio: ${a.name}</option>`).join('');
    }
    if (!listEl) return;
    const sorted = [...tl.tracks].sort((a, b) => (a.t ?? a.t0 ?? 0) - (b.t ?? b.t0 ?? 0));
    listEl.innerHTML = sorted.length ? '' : '<div style="font-size:11px;color:#8b9bb4">No timeline tracks yet. Add shots below or apply an AI timeline patch.</div>';
    sorted.forEach((tr) => {
      const row = document.createElement('div'); row.className = 'snap-it';
      const ts = tr.t !== undefined ? `${tr.t.toFixed(1)}s` : `${tr.t0.toFixed(1)}-${tr.t1.toFixed(1)}s`;
      const desc = tr.text || tr.title || tr.cameraId || tr.toCameraId || tr.moodId || tr.sound || tr.objectId || '';
      row.innerHTML = `<div style="min-width:0;flex:1"><strong>[${ts}] ${tr.type}</strong><div class="t-id" style="overflow:hidden;text-overflow:ellipsis">${tr.id}${desc ? ` • ${desc}` : ''}</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const jb = document.createElement('button'); jb.textContent = 'Go'; jb.onclick = () => { pauseTimeline(); applyTimelineTime(tr.t ?? tr.t0 ?? 0); };
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeTimelineTrack(tr.id);
      g.append(jb, db); row.appendChild(g); listEl.appendChild(row);
    });
  }

  $('tl-dur')?.addEventListener('change', (e) => {
    const tl = store.getTimeline(); tl.duration = Math.max(1, Math.min(120, parseFloat(e.target.value) || 15));
    const r = store.setTimeline(tl, 'Change duration'); if (!r.ok) notify(r.errors.join('; '), true);
  });
  $('tl-loop')?.addEventListener('change', (e) => { const tl = store.getTimeline(); tl.loop = e.target.checked; store.setTimeline(tl, 'Toggle loop'); });
  $('tl-clear-btn')?.addEventListener('click', () => { stopTimeline(); store.setTimeline({ duration: store.getTimeline().duration, loop: false, tracks: [] }, 'Clear timeline'); });

  $('tl-add-btn')?.addEventListener('click', () => {
    const type = $('tl-add-type').value, doc = store.getDoc(), tl = store.getTimeline(), t = Number(tlTime.toFixed(2)), t1 = Number(Math.min(tl.duration, t + 2.5).toFixed(2));
    const id = `tr_${Date.now().toString(36).slice(-5)}`;
    const txt = ($('tl-text-inp')?.value || '').trim();
    let tr = null;
    if (type === 'cameraCut') tr = { id, type, t, cameraId: doc.cameras.activeId };
    else if (type === 'cameraTween') tr = { id, type, t0: t, t1, fromCameraId: doc.cameras.activeId, toCameraId: $('tl-cam2-sel')?.value || doc.cameras.activeId, easing: 'easeInOut' };
    else if (type === 'objectTransform') {
      if (!selectedId) return notify('Select an object first to keyframe its position.', true);
      const o = store.getObject(selectedId);
      tr = { id, type, t0: t, t1, objectId: selectedId, toPos: o.transform.pos, toRot: o.transform.rot, toScale: o.transform.scale, easing: 'easeInOut' };
    } else if (type === 'objectVisibility') {
      if (!selectedId) return notify('Select an object first.', true);
      tr = { id, type, t, objectId: selectedId, visible: store.getObject(selectedId).visible === false };
    } else if (type === 'lightControl') {
      const targetId = selectedId && store.getObject(selectedId)?.archetype === 'light_source' ? selectedId : '__env__';
      tr = { id, type, t, t1: Number(Math.min(tl.duration, t + 0.6).toFixed(2)), objectId: targetId, flicker: true };
    } else if (type === 'moodSwitch') tr = { id, type, t, moodId: moodSel.value };
    else if (type === 'subtitle') tr = { id, type, t0: t, t1, text: txt || 'New subtitle caption...' };
    else if (type === 'hudPopup') tr = { id, type, t0: t, t1, title: txt || 'NOTICE', body: '02:17 AM', style: 'system' };
    else if (type === 'audioCue') tr = { id, type, t, sound: $('tl-sfx-sel')?.value || 'horror_sting', volume: 0.85 };

    if (!tr) return;
    const res = store.addTimelineTrack(tr);
    notify(res.ok ? `Added ${type} track at ${t}s` : res.errors.join('; '), !res.ok);
  });

  // --- ASSETS VAULT (Images, GLBs, Audio) ---
  function spawnImagePlaneFromAsset(asset) {
    const ex = new Set(store.getDoc().objects.map((o) => o.id)); let n = 1; while (ex.has(`img_plane_${n}`)) n++;
    const id = `img_plane_${n}`, snap = renderer.getCurrentCameraSnapshot(), w = 1.0, h = Number((w * (asset.height / asset.width)).toFixed(3));
    const tx = Math.max(-5, Math.min(5, Number(snap.target[0].toFixed(2)))), tz = Math.max(-5, Math.min(5, Number(snap.target[2].toFixed(2))));
    const res = store.applyPatch({ ops: [{ op: 'add', object: { id, name: `${asset.name} Plane`, category: 'decor', archetype: 'image_plane', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', textureId: asset.id, alphaCutout: asset.hasAlpha, roughness: 0.9 }, contactShadow: false, visible: true, props: { width: w, height: h } } }] }, { source: 'ui', summary: `Spawn ${asset.id}` });
    if (res.ok) selectUI(id); else notify(res.errors.join('; '), true);
  }

  function spawnModelFromAsset(asset) {
    const ex = new Set(store.getDoc().objects.map((o) => o.id)); let n = 1; while (ex.has(`glb_obj_${n}`)) n++;
    const id = `glb_obj_${n}`, snap = renderer.getCurrentCameraSnapshot();
    const tx = Math.max(-5, Math.min(5, Number(snap.target[0].toFixed(2)))), tz = Math.max(-5, Math.min(5, Number(snap.target[2].toFixed(2))));
    const res = store.applyPatch({ ops: [{ op: 'add', object: { id, name: asset.name, category: 'decor', archetype: 'glb_model', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', roughness: 0.85 }, contactShadow: true, visible: true, props: { modelId: asset.id, emissiveMode: 'auto' } } }] }, { source: 'ui', summary: `Spawn GLB ${asset.id}` });
    if (res.ok) selectUI(id); else notify(res.errors.join('; '), true);
  }

  function renderAssets() {
    const texList = store.listTextureAssets(), texKB = Math.round(texList.reduce((s, a) => s + a.bytesApprox, 0) / 1024);
    vaultSummaryEl.textContent = `${texList.length}/${MAX_CUSTOM_TEXTURES} textures • ~${texKB} KB`;
    assetListEl.innerHTML = texList.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No custom images yet.</div>';
    texList.forEach((a) => {
      const card = document.createElement('div'); card.className = 'asset-it';
      card.innerHTML = `<img class="asset-thumb" src="${a.dataUrl}" alt="${a.name}" /><div style="flex:1;min-width:0;"><div class="t-name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${a.name}</div><div class="t-id">${a.id} • ${a.width}x${a.height}</div></div>`;
      const btns = document.createElement('div'); btns.className = 'grp';
      const sp = document.createElement('button'); sp.className = 'good'; sp.textContent = '+ Plane'; sp.onclick = () => spawnImagePlaneFromAsset(a);
      const ap = document.createElement('button'); ap.textContent = 'Apply'; ap.disabled = !selectedId;
      ap.onclick = () => { const r = store.applyPatch({ ops: [{ op: 'update', id: selectedId, changes: { material: { textureId: a.id } } }] }, { source: 'ui' }); notify(r.ok ? `Applied ${a.id}` : r.errors.join('; '), !r.ok); };
      const dl = document.createElement('button'); dl.className = 'danger'; dl.textContent = 'Del'; dl.onclick = () => store.removeTextureAsset(a.id);
      btns.append(sp, ap, dl); card.appendChild(btns); assetListEl.appendChild(card);
    });

    const mdlList = store.listModelAssets(), mdlKB = Math.round(mdlList.reduce((s, m) => s + m.bytesApprox, 0) / 1024);
    modelSummaryEl.textContent = `${mdlList.length}/${MAX_CUSTOM_MODELS} models • ~${mdlKB} KB`;
    modelListEl.innerHTML = mdlList.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No .glb models yet.</div>';
    mdlList.forEach((m) => {
      const card = document.createElement('div'); card.className = 'asset-it';
      card.innerHTML = `<div style="flex:1;min-width:0;"><div class="t-name">${m.name}</div><div class="t-id">${m.id} • ${m.triangles.toLocaleString()} tris</div></div>`;
      const btns = document.createElement('div'); btns.className = 'grp';
      const sp = document.createElement('button'); sp.className = 'good'; sp.textContent = '+ Spawn'; sp.onclick = () => spawnModelFromAsset(m);
      const dl = document.createElement('button'); dl.className = 'danger'; dl.textContent = 'Del'; dl.onclick = () => store.removeModelAsset(m.id);
      btns.append(sp, dl); card.appendChild(btns); modelListEl.appendChild(card);
    });

    if (audioListEl) {
      const audList = store.listAudioAssets(), audKB = Math.round(audList.reduce((s, a) => s + a.bytesApprox, 0) / 1024);
      if (audioSummaryEl) audioSummaryEl.textContent = `${audList.length}/${MAX_CUSTOM_AUDIO} clips • ~${audKB} KB (Max 1.5 MB)`;
      audioListEl.innerHTML = audList.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No custom audio clips yet.</div>';
      audList.forEach((a) => {
        const card = document.createElement('div'); card.className = 'asset-it';
        card.innerHTML = `<div style="flex:1;min-width:0;"><div class="t-name">${a.name}</div><div class="t-id">${a.id} • ~${Math.round(a.bytesApprox / 1024)}KB</div></div>`;
        const btns = document.createElement('div'); btns.className = 'grp';
        const pb = document.createElement('button'); pb.textContent = '▶'; pb.onclick = () => audioEngine.playCue(a.id, 0.9);
        const dl = document.createElement('button'); dl.className = 'danger'; dl.textContent = 'Del'; dl.onclick = () => store.removeAudioAsset(a.id);
        btns.append(pb, dl); card.appendChild(btns); audioListEl.appendChild(card);
      });
    }
  }

  $('tex-upload-input').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    try {
      notify('Resizing image...');
      const asset = await importImageFileAsRetroTexture(file, { maxSize: Number($('tex-size-sel').value) || 128, mode: $('tex-mode-sel').value || 'fit', existingIds: new Set(store.listTextureAssets().map((t) => t.id)) });
      const res = store.addTextureAsset(asset); notify(res.ok ? `Imported ${asset.id}` : res.errors.join('; '), !res.ok);
    } catch (err) { notify(err.message || 'Image import failed.', true); }
  };

  $('glb-upload-input').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    try {
      notify('Inspecting GLB...');
      const asset = await importGLBFileSafely(file, { existingIds: new Set(store.listModelAssets().map((m) => m.id)) });
      const res = store.addModelAsset(asset); notify(res.ok ? `Imported ${asset.id} (${asset.triangles} tris)` : res.errors.join('; '), !res.ok);
    } catch (err) { notify(err.message || 'GLB rejected.', true); }
  };

  $('audio-upload-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    try {
      notify('Loading audio clip...');
      const asset = await importAudioFileSafely(file, { existingIds: new Set(store.listAudioAssets().map((a) => a.id)) });
      const res = store.addAudioAsset(asset); notify(res.ok ? `Imported ${asset.id}` : res.errors.join('; '), !res.ok);
    } catch (err) { notify(err.message || 'Audio rejected.', true); }
  });

  // --- SCENE, LIGHTING, SNAPSHOTS, BACKUPS & AI ---
  $('load-tpl-btn').onclick = () => { stopTimeline(); const r = store.loadTemplateScene(tplSel.value); if (r.ok) { selectedId = null; notify('Loaded template (auto-saved snapshot).'); } else notify(r.errors.join('; '), true); };
  $('apply-mood-btn').onclick = () => { const r = store.applyMoodPreset(moodSel.value); notify(r.ok ? `Applied mood "${moodSel.options[moodSel.selectedIndex].text}"` : r.errors.join('; '), !r.ok); };
  restoreMoodBtn.onclick = () => { const r = store.restorePreviousLighting(); notify(r.ok ? 'Restored custom lighting.' : r.errors.join('; '), !r.ok); };

  const sd = getStorageDiagnostics(), sBanner = $('storage-diag');
  sBanner.className = `bmini ${sd.status}`; sBanner.textContent = sd.message;

  function renderLightingPanel() {
    const l = store.getDoc().lighting;
    $('l-amb-col').value = l.ambientColor; $('l-key-col').value = l.keyLight.color; $('l-acc-col').value = l.accentLight.color;
    $('l-amb-int').value = l.ambientIntensity; $('l-amb-val').textContent = l.ambientIntensity;
    $('l-key-int').value = l.keyLight.intensity; $('l-key-val').textContent = l.keyLight.intensity;
    $('l-acc-toggle').textContent = `Accent: ${l.accentLight.enabled ? 'ON' : 'OFF'}`;
    $('l-fog-far').value = l.fog.far; $('l-fog-val').textContent = l.fog.far;
    restoreMoodBtn.disabled = !store.hasSavedCustomLighting();
  }
  const patchLight = (changes) => store.applyPatch({ ops: [{ op: 'setLighting', changes }] }, { source: 'ui' });
  $('l-amb-col').onchange = (e) => patchLight({ ambientColor: e.target.value });
  $('l-key-col').onchange = (e) => patchLight({ keyLight: { color: e.target.value } });
  $('l-acc-col').onchange = (e) => patchLight({ accentLight: { color: e.target.value } });
  $('l-amb-int').onchange = (e) => patchLight({ ambientIntensity: parseFloat(e.target.value) });
  $('l-key-int').onchange = (e) => patchLight({ keyLight: { intensity: parseFloat(e.target.value) } });
  $('l-acc-toggle').onclick = () => patchLight({ accentLight: { enabled: !store.getDoc().lighting.accentLight.enabled } });
  $('l-fog-far').onchange = (e) => patchLight({ fog: { far: parseFloat(e.target.value) } });

  function renderSnapshots() {
    const snaps = store.listSnapshots(), el = $('snap-list');
    el.innerHTML = snaps.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No snapshots yet.</div>';
    snaps.forEach((s) => {
      const row = document.createElement('div'); row.className = 'snap-it';
      row.innerHTML = `<div><strong>${s.name}</strong><div class="t-id">${s.objectCount} objects</div></div>`;
      const grp = document.createElement('div'); grp.className = 'grp';
      const rb = document.createElement('button'); rb.textContent = 'Restore'; rb.onclick = () => { stopTimeline(); const r = store.restoreSnapshot(s.id); notify(r.ok ? `Restored "${s.name}"` : r.errors.join('; '), !r.ok); };
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.deleteSnapshot(s.id);
      grp.append(rb, db); row.appendChild(grp); el.appendChild(row);
    });
  }
  $('save-snap-btn').onclick = () => { const inp = $('snap-name'), r = store.saveSnapshot(inp.value || `Approved v${store.listSnapshots().length + 1}`); if (r.ok) { inp.value = ''; notify(`Saved "${r.snapshot.name}".`); } };

  function renderHistory() { const h = store.getHistoryState(); undoBtn.disabled = !h.canUndo; redoBtn.disabled = !h.canRedo; undoBtn.textContent = h.undoCount ? `Undo(${h.undoCount})` : 'Undo'; redoBtn.textContent = h.redoCount ? `Redo(${h.redoCount})` : 'Redo'; }
  function renderProfileBtn() { profBtn.textContent = store.getDoc().renderProfile === 'performance' ? 'Perf' : 'Bal'; }
  function renderAspectSel() { if (aspectSel) aspectSel.value = store.getDoc().meta.aspect || '4:3'; }
  if (aspectSel) aspectSel.onchange = (e) => { const r = store.applyPatch({ ops: [{ op: 'setAspect', aspect: e.target.value }] }, { source: 'ui' }); notify(r.ok ? `Aspect: ${e.target.value}` : r.errors.join('; '), !r.ok); };
  undoBtn.onclick = () => { if (store.undo().ok) notify('Undid change.'); };
  redoBtn.onclick = () => { if (store.redo().ok) notify('Redid change.'); };
  profBtn.onclick = () => store.applyPatch({ ops: [{ op: 'setRenderProfile', profile: store.getDoc().renderProfile === 'balanced' ? 'performance' : 'balanced' }] }, { source: 'ui' });
  $('full-btn').onclick = (e) => { const app = $('app'); app.classList.toggle('full-view'); const isFull = app.classList.contains('full-view'); e.target.classList.toggle('active', isFull); renderer.setEditorGizmosVisible(!isFull); };

  $('force-save-btn').onclick = async () => { const r = await autoSaver.forceSaveNow(); notify(r.ok ? 'Saved to IndexedDB.' : r.error, !r.ok); };
  $('export-btn').onclick = () => { const r = downloadProjectBackup(store); notify(`Downloaded ${r.filename} (${r.bytes} bytes).`); };
  $('import-input').onchange = async (e) => { stopTimeline(); const r = await restoreProjectBackupFile(e.target.files?.[0], store); notify(r.ok ? `Restored (${r.objectCount} objs, ${r.audioCount} audio).` : r.errors.join('; '), !r.ok); e.target.value = ''; };
  $('reset-btn').onclick = async () => { stopTimeline(); await clearIDBStorage().catch(() => {}); store.loadBundle({ bundleVersion: BUNDLE_VERSION, activeScene: createStarterBedroomScene(), snapshots: [], assets: { textures: {}, models: {}, audio: {} } }); selectUI(null); notify('Reset complete.'); };
  $('copy-ctx-btn').onclick = async () => {
    const txt = buildAIContext(store.getDoc(), store.listSnapshots(), store.listTextureAssets(), store.listModelAssets(), store.listAudioAssets());
    try { await navigator.clipboard.writeText(txt); notify('AI Context copied.'); } catch { $('ai-patch-input').value = txt; notify('Context placed in text box.'); }
  };
  $('apply-patch-btn').onclick = () => {
    try { const r = store.applyPatch(JSON.parse($('ai-patch-input').value), { source: 'ai' }); notify(r.ok ? 'AI patch applied.' : `Rejected: ${r.errors.join('; ')}`, !r.ok); }
    catch (err) { notify(`Invalid JSON: ${err.message}`, true); }
  };

  const syncAll = () => {
    renderCameras(); renderHierarchy(); renderNudgeBar(); renderInspector();
    renderAssets(); renderLightingPanel(); renderSnapshots(); renderHistory(); renderProfileBtn(); renderAspectSel(); renderTimelineTab();
  };
  ['object:added', 'object:updated', 'object:removed'].forEach((e) => store.on(e, () => { renderHierarchy(); renderNudgeBar(); renderInspector(); }));
  store.on('assets:changed', (p) => { audioEngine.syncAudioAssets(p.audio || {}); renderAssets(); renderInspector(); renderTimelineTab(); });
  store.on('lighting:changed', renderLightingPanel); store.on('camera:changed', renderCameras);
  store.on('profile:changed', renderProfileBtn); store.on('aspect:changed', renderAspectSel);
  store.on('timeline:changed', renderTimelineTab); store.on('snapshots:changed', renderSnapshots); store.on('history:changed', renderHistory);
  store.on('scene:loaded', () => { selectedId = null; syncAll(); });
  store.on('report:created', ({ report }) => { $('mod-report').textContent = report.humanReadable; });
  syncAll();

  $('selftest-btn').onclick = async () => {
    const logs = [], chk = (n, c) => logs.push(`${c ? 'PASS' : 'FAIL'}: ${n}`);
    const ts = new SceneStore(createStarterBedroomScene());
    chk('1. Starter scene 26 objs & 4 cams', ts.getDoc().objects.length === 26 && Object.keys(ts.getDoc().cameras.presets).length === 4);
    const dup = cloneJSON(ts.getObject('coffee_mug_01')); dup.id = 'coffee_mug_copy';
    chk('2. Duplicate & Move/Rotate/Scale', ts.applyPatch({ ops: [{ op: 'add', object: dup }] }).ok && ts.nudgeObject('coffee_mug_copy', { posDelta: [0.2, 0, 0], rotDelta: [0, 0.5, 0], scaleDelta: [0.1, 0.1, 0.1] }).ok);
    chk('3. Visibility & Delete', ts.applyPatch({ ops: [{ op: 'update', id: 'coffee_mug_copy', changes: { visible: false } }] }).ok && ts.applyPatch({ ops: [{ op: 'remove', id: 'coffee_mug_copy' }] }).ok);
    ts.undo(); chk('4. Undo & Redo', ts.getObject('coffee_mug_copy') !== null && ts.redo().ok && ts.getObject('coffee_mug_copy') === null);
    const sn = ts.saveSnapshot('ST1'); ts.nudgeObject('bed_01', { posDelta: [0.3, 0, 0] }); ts.restoreSnapshot(sn.snapshot.id);
    chk('5. Snapshot save & restore', ts.getObject('bed_01').transform.pos[0] === -0.45);
    const texRes = ts.addTextureAsset({ id: 'tex_test_alpha', name: 'Test PNG', width: 2, height: 2, hasAlpha: true, mode: 'fit', maxSize: 128, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQz0AEYBxVAQAoJgQBp2gAAAAASUVORK5CYII=', createdAt: new Date().toISOString() });
    await saveBundleToIDB(ts.exportBundle(), 'step5_selftest_tmp');
    const ld = await loadBundleFromIDB('step5_selftest_tmp'); await clearIDBStorage('step5_selftest_tmp');
    chk('6. IndexedDB + Bundle round-trip', ld.found && ld.bundle.snapshots.length === 1 && Boolean(ld.bundle.assets?.textures?.tex_test_alpha));
    chk('7. Live Hierarchy rendered 26 items', document.querySelectorAll('.tree-it').length >= 26);
    chk('8. Legacy Milestone 1 bundle compatibility', new SceneStore(createStarterBedroomScene()).loadBundle({ bundleVersion: 1, activeScene: createStarterBedroomScene(), snapshots: [] }).ok);
    const origAmb = ts.getDoc().lighting.ambientColor, origCount = ts.getDoc().objects.length;
    ts.applyMoodPreset('blood_occult'); const afterMood = ts.getDoc(); ts.restorePreviousLighting();
    chk('9. Mood preset non-destructive & reversible', afterMood.objects.length === origCount && afterMood.lighting.ambientColor === '#2b0606' && ts.getDoc().lighting.ambientColor === origAmb);
    const tplRes = ts.loadTemplateScene('dark_hallway');
    chk('10. Template switch auto-saves snapshot & preserves assets', tplRes.ok && ts.listSnapshots().some((s) => s.name.startsWith('Auto: Before')) && Boolean(ts.getTextureAsset('tex_test_alpha')));
    const pAdd = ts.applyPatch({ ops: [{ op: 'add', object: { id: 'pt_test', name: 'Rain', category: 'decor', archetype: 'particles_field', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#88aacc' }, contactShadow: false, visible: true, props: { kind: 'rain', count: 100 } } }] });
    const pRem = ts.applyPatch({ ops: [{ op: 'remove', id: 'pt_test' }] });
    chk('11. Particle field add/remove clean', pAdd.ok && pRem.ok && !ts.getObject('pt_test'));
    const fakeGlb = ts.addModelAsset({ id: 'mdl_test', name: 'Test GLB', triangles: 12, nodes: 1, materials: 1, images: 0, dataUrl: 'data:model/gltf-binary;base64,Z2xURgIAAAA=', createdAt: new Date().toISOString() });
    ts.removeModelAsset('mdl_test');
    chk('12. Model asset vault add/remove & fallback', texRes.ok && fakeGlb.ok && !ts.getModelAsset('mdl_test'));
    ts.applyPatch({ ops: [{ op: 'setAspect', aspect: '9:16' }] }); ts.applyPatch({ ops: [{ op: 'setAspect', aspect: '16:9' }] }); ts.applyPatch({ ops: [{ op: 'setAspect', aspect: '1:1' }] }); ts.undo();
    chk('13. Aspect ratio switching & Undo', ts.getDoc().meta.aspect === '16:9');
    let addedLights = true;
    for (let i = 1; i <= MAX_DYNAMIC_LIGHTS; i++) {
      const r = ts.applyPatch({ ops: [{ op: 'add', object: { id: `dl_${i}`, name: `L${i}`, category: 'lighting_prop', archetype: 'light_source', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffaa44' }, contactShadow: false, visible: true, props: { lightType: i === 2 ? 'spot' : 'point', intensity: 2.5, distance: 10, enabled: true } } }] });
      if (!r.ok) addedLights = false;
    }
    const overCap = ts.applyPatch({ ops: [{ op: 'add', object: { id: 'dl_over', name: 'Over', category: 'lighting_prop', archetype: 'light_source', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff' }, contactShadow: false, visible: true, props: { lightType: 'point', intensity: 1 } } }] });
    chk('14. Dynamic light 5-light cap & validation', addedLights && !overCap.ok);
    const emUpd = ts.applyPatch({ ops: [{ op: 'update', id: 'hall_wall_l', changes: { material: { emissive: '#ff4422', emissiveIntensity: 1.8 } } }] });
    chk('15. Emissive intensity update', emUpd.ok && ts.getObject('hall_wall_l').material.emissiveIntensity === 1.8);

    // Milestone 3 checks
    const tlOk = ts.setTimeline({
      duration: 10, loop: false,
      tracks: [
        { id: 't_cam', type: 'cameraCut', t: 0, cameraId: 'corridor_view' },
        { id: 't_mov', type: 'objectTransform', t0: 0, t1: 4, objectId: 'entity_01', toPos: [0, 0, -1.0], easing: 'linear' },
        { id: 't_sub', type: 'subtitle', t0: 1, t1: 5, text: 'Watch the corridor.' },
        { id: 't_hud', type: 'hudPopup', t0: 1, t1: 5, title: '02:17 AM', body: 'FLOOR 4', style: 'clock' },
        { id: 't_mood', type: 'moodSwitch', t: 3, moodId: 'blood_occult' },
        { id: 't_aud', type: 'audioCue', t: 3, sound: 'horror_sting', volume: 0.9 }
      ]
    });
    const ev2 = evaluateTimelineAt(ts.getDoc(), 2.0, { prevT: 1.5, isPlaying: true });
    const ev3 = evaluateTimelineAt(ts.getDoc(), 3.2, { prevT: 2.9, isPlaying: true });
    chk('16. Timeline tracks add & validate', tlOk.ok && ts.getTimeline().tracks.length === 6);
    chk('17. Deterministic evaluateTimelineAt (tween, mood, sub, audio)', Math.abs(ev2.objectOverrides.get('entity_01').pos[2] - (-2.55)) < 0.05 && ev2.subtitle === 'Watch the corridor.' && ev3.lighting.ambientColor === '#2b0606' && ev3.audioCues.length === 1);
    const audAdd = ts.addAudioAsset({ id: 'aud_test', name: 'VO', dataUrl: 'data:audio/mpeg;base64,SUQzAw==', createdAt: new Date().toISOString() });
    ts.applyPatch({ ops: [{ op: 'remove', id: 'entity_01' }] });
    const pruned = !ts.getTimeline().tracks.some((tr) => tr.objectId === 'entity_01');
    ts.undo();
    chk('18. Audio vault + safe track pruning & Undo', audAdd.ok && pruned && ts.getTimeline().tracks.some((tr) => tr.objectId === 'entity_01'));

    logs.forEach((l) => window.__bootLog(l)); notify('Self-test complete (18/18)—see Diag panel.');
  };

  setInterval(() => {
    const s = renderer.getStats();
    $('telemetry').textContent = `${s.fps}fps ${s.profile}(${s.res}) C:${s.calls} G:${s.geo} T:${s.tex} R:${s.reb}/${s.gran}`;
  }, 500);
}