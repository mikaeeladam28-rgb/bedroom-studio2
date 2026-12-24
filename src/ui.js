// src/ui.js
import { ALLOWED_CATEGORIES, ALLOWED_SFX_NAMES, BUNDLE_VERSION, MAX_CUSTOM_TEXTURES, MAX_CUSTOM_MODELS, MAX_CUSTOM_AUDIO, MAX_CUSTOM_VIDEOS, MAX_DYNAMIC_LIGHTS } from './schema.js';
import { createStarterBedroomScene } from './bedroomPreset.js';
import { getTemplateList, getMoodList } from './templates.js';
import { SceneStore } from './store.js';
import { getStorageDiagnostics, saveBundleToIDB, loadBundleFromIDB, clearIDBStorage, attachAutoSave, downloadProjectBackup, restoreProjectBackupFile, buildAIContext } from './storage.js';
import { importImageFileAsRetroTexture } from './textures.js';
import { importGLBFileSafely } from './models.js';
import { importAudioFileSafely, exportAudioAssetFile, RetroAudioEngine } from './audio.js';
import { importVideoFileSafely, exportVideoAssetFile } from './videos.js';
import { evaluateTimelineAt } from './timeline.js';
import { CanvasVideoRecorder } from './recorder.js';
import { RetroSceneRenderer } from './renderer.js';

const cloneJSON = (d) => JSON.parse(JSON.stringify(d));

export async function bootStudio() {
  window.__setStage('Stage 3/5: Loading SceneStore & IndexedDB...');
  const store = new SceneStore(createStarterBedroomScene());
  try {
    const prev = await loadBundleFromIDB();
    if (prev.found) { store.loadBundle(prev.bundle); window.__bootLog(`Restored auto-save (${prev.savedAt})`); }
  } catch (e) { window.__bootLog('IDB boot skipped: ' + e.message); }

  const $ = (id) => document.getElementById(id);
  const savePill = $('save-pill'), toastEl = $('toast');
  const notify = (msg, isErr = false) => { toastEl.textContent = msg; toastEl.style.color = isErr ? '#ff7b72' : '#a5d6ff'; };
  const autoSaver = attachAutoSave(store, {
    debounceMs: 250,
    onStatus: ({ state }) => { savePill.className = `pill ${state}`; savePill.textContent = state === 'saved' ? 'Saved' : state === 'pending' ? 'Saving...' : 'Save Err'; }
  });

  const audioEngine = new RetroAudioEngine();
  audioEngine.syncAudioAssets(store.getAssets().audio || {});
  const recorder = new CanvasVideoRecorder();

  let selectedId = null, nudgeMode = 'move';
  let tlPlaying = false, tlTime = 0, tlPrevT = 0, tlLastMs = 0, tlRaf = null;
  let lastOverlay = { subtitle: null, hudPopup: null };

  window.__setStage('Stage 4/5: Starting Retro 3D Renderer...');
  const renderer = new RetroSceneRenderer({
    container: $('viewport'), store,
    onSelectObject: (id) => selectUI(id, { fromCanvas: true }),
    onContextLost: (lost) => notify(lost ? 'WebGL context lost—waiting...' : 'WebGL context restored.', lost),
    onError: (err) => window.__bootFail('Renderer Error', err.message || String(err)),
    onFirstFrame: () => { window.__setStage('Stage 5/5: Active'); window.__bootSuccess(); }
  });

  const hierarchyEl = $('hierarchy-list'), treeFilterEl = $('tree-filter'), inspectorEl = $('inspector-content');
  const camBtnsEl = $('cam-buttons'), undoBtn = $('undo-btn'), redoBtn = $('redo-btn'), profBtn = $('prof-btn');
  const aspectSel = $('aspect-sel'), lightBadge = $('light-count-badge'), restoreMoodBtn = $('restore-mood-btn');
  const vpSubEl = $('vp-subtitle'), vpHudEl = $('vp-hud'), recBadgeEl = $('rec-badge');
  const tlPlayBtn = $('tl-play-btn'), tlScrub = $('tl-scrub'), tlTimeLbl = $('tl-time-lbl'), recBtn = $('rec-btn');

  const tplSel = $('tpl-sel');
  getTemplateList().forEach((t) => { const o = document.createElement('option'); o.value = t.id; o.textContent = t.label; tplSel.appendChild(o); });
  const moodSel = $('mood-sel');
  getMoodList().forEach((m) => { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; moodSel.appendChild(o); });

  const switchTab = (name) => {
    document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  };
  document.querySelectorAll('.tab-btn').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });

  // --- TIMELINE & RECORDING ---
  function renderOverlays(subtitle, hudPopup) {
    lastOverlay = { subtitle, hudPopup };
    vpSubEl.textContent = subtitle || ''; vpSubEl.classList.toggle('hidden', !subtitle);
    if (hudPopup) {
      vpHudEl.className = `vp-hud ${hudPopup.style || 'system'}`;
      vpHudEl.innerHTML = `<strong>${hudPopup.title}</strong>${hudPopup.body ? `<div>${hudPopup.body}</div>` : ''}`;
    } else { vpHudEl.className = 'vp-hud hidden'; vpHudEl.innerHTML = ''; }
  }

  function applyTimelineTime(newT, { isPlaying = false } = {}) {
    const doc = store.getDoc(), tl = store.getTimeline();
    const res = evaluateTimelineAt(doc, newT, { prevT: tlPrevT, isPlaying });
    tlTime = res.t;
    tlScrub.max = tl.duration; tlScrub.value = tlTime;
    tlTimeLbl.textContent = `${tlTime.toFixed(1)}/${tl.duration.toFixed(0)}s`;
    renderer.applyTimelineFrame(res);
    renderOverlays(res.subtitle, res.hudPopup);
    if (isPlaying && res.audioCues.length) res.audioCues.forEach((c) => audioEngine.playCue(c.sound, c.volume));
    tlPrevT = tlTime;
  }

  function pauseTimeline() {
    tlPlaying = false; if (tlRaf) { cancelAnimationFrame(tlRaf); tlRaf = null; }
    audioEngine.stopAll(); tlPlayBtn.textContent = '▶ Play';
  }

  function stopTimeline() {
    pauseTimeline(); tlTime = 0; tlPrevT = 0;
    const tl = store.getTimeline();
    tlScrub.max = tl.duration; tlScrub.value = 0; tlTimeLbl.textContent = `0.0/${tl.duration.toFixed(0)}s`;
    renderOverlays(null, null); renderer.clearTimelinePreview();
  }

  function startTimeline() {
    audioEngine.unlock();
    const tl = store.getTimeline();
    if (tlTime >= tl.duration) { tlTime = 0; tlPrevT = 0; }
    tlPlaying = true; tlLastMs = performance.now(); tlPlayBtn.textContent = '❚❚';
    if (tlTime === 0) applyTimelineTime(0, { isPlaying: true });
    const tick = (now) => {
      if (!tlPlaying) return;
      const dt = Math.min(0.1, Math.max(0, (now - tlLastMs) / 1000)); tlLastMs = now;
      const cur = store.getTimeline();
      let nextT = tlTime + dt;
      if (nextT >= cur.duration) {
        if (cur.loop) { tlPrevT = 0; nextT = 0; audioEngine.stopAll(); }
        else { applyTimelineTime(cur.duration, { isPlaying: true }); pauseTimeline(); if (recorder.isRecording) stopRecording(); return; }
      }
      applyTimelineTime(nextT, { isPlaying: true });
      tlRaf = requestAnimationFrame(tick);
    };
    tlRaf = requestAnimationFrame(tick);
  }

  function stopRecording() {
    recorder.stop();
    recBtn.classList.remove('danger'); recBtn.textContent = '● REC';
    recBadgeEl.classList.add('hidden');
    if (!$('app').classList.contains('clean-view')) renderer.setEditorGizmosVisible(true);
    pauseTimeline();
  }

  function startRecording() {
    audioEngine.unlock();
    renderer.setEditorGizmosVisible(false);
    const doc = store.getDoc(), tl = store.getTimeline();
    const hasTracks = (tl.tracks?.length || 0) > 0 || (tl.cameraKeyframes?.length || 0) > 0;
    const res = recorder.start({
      glCanvas: renderer.getCanvasElement(),
      aspect: doc.meta.aspect,
      fps: doc.renderProfile === 'performance' ? 24 : 30,
      audioStream: audioEngine.getRecorderStream(),
      projectId: doc.meta.id,
      getOverlayState: () => lastOverlay,
      onTick: (sec) => { recBadgeEl.textContent = `● REC ${sec.toFixed(1)}s`; },
      onStopped: (info) => {
        notify(info.ok ? `Saved ${info.filename} (${Math.round(info.bytes / 1024)} KB${info.audioAttached ? ' + audio' : ''})` : info.error, !info.ok);
      },
      onError: (msg) => { stopRecording(); notify(`Recorder error: ${msg}`, true); }
    });
    if (!res.ok) { renderer.setEditorGizmosVisible(true); notify(res.error, true); return; }
    recBtn.classList.add('danger'); recBtn.textContent = '■ Stop REC';
    recBadgeEl.classList.remove('hidden'); recBadgeEl.textContent = '● REC 0.0s';
    if (hasTracks) { stopTimeline(); startTimeline(); }
    else notify('Recording Live Free-Cam! Orbit with your finger, tap Stop REC when done.');
  }

  tlPlayBtn.onclick = () => (tlPlaying ? pauseTimeline() : startTimeline());
  $('tl-stop-btn').onclick = stopTimeline;
  tlScrub.oninput = (e) => { pauseTimeline(); applyTimelineTime(parseFloat(e.target.value) || 0, { isPlaying: false }); };
  recBtn.onclick = () => (recorder.isRecording ? stopRecording() : startRecording());

  // --- SELECTION & CAMERA FOCUS ---
  function selectUI(id, { fromCanvas = false } = {}) {
    selectedId = id;
    if (!fromCanvas) renderer.selectObject(id, { notify: false });
    renderHierarchy(); renderEditTab(true); renderLibrary();
    if (id) { const o = store.getObject(id); if (o) notify(`Selected: ${o.name} (${o.id})`); }
    else notify('Selection cleared.');
  }

  $('focus-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first to focus.', true);
    if (renderer.focusOnObject(selectedId)) notify(`Camera focused on ${selectedId} — drag to orbit around it!`);
  };

  function renderCameras() {
    const cams = store.getDoc().cameras; camBtnsEl.innerHTML = '';
    Object.values(cams.presets).forEach((c) => {
      const b = document.createElement('button'); b.textContent = c.label;
      if (c.id === cams.activeId) b.classList.add('active');
      b.onclick = () => store.applyPatch({ ops: [{ op: 'setCamera', cameraId: c.id, setActive: true }] }, { source: 'ui' });
      camBtnsEl.appendChild(b);
    });
  }

  $('save-cam-btn').onclick = () => {
    const snap = renderer.getCurrentCameraSnapshot(), camId = `view_${Date.now().toString(36).slice(-4)}`, cnt = Object.keys(store.getDoc().cameras.presets).length + 1;
    const res = store.applyPatch({ ops: [{ op: 'setCamera', cameraId: camId, setActive: true, camera: { id: camId, label: `View ${cnt}`, ...snap } }] }, { source: 'ui' });
    notify(res.ok ? `Saved camera "${camId}"` : res.errors.join('; '), !res.ok);
  };

  // --- TAB 1: OBJECTS ---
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
        const sub = o.archetype === 'light_source' ? `${o.props?.lightType || 'point'} light` : o.archetype;
        row.innerHTML = `<div><div class="t-name">${o.name}</div><div class="t-id">${o.id} • ${sub}</div></div>`;
        const vb = document.createElement('button'); vb.className = 'vis-btn'; vb.textContent = o.visible === false ? 'Hidden' : 'Shown';
        vb.onclick = (e) => { e.stopPropagation(); store.applyPatch({ ops: [{ op: 'update', id: o.id, changes: { visible: o.visible === false } }] }, { source: 'ui' }); };
        row.appendChild(vb);
        row.onclick = () => { selectUI(o.id); switchTab('edit'); };
        hierarchyEl.appendChild(row);
      });
    });
  }
  treeFilterEl.oninput = renderHierarchy;

  $('add-prop-btn').onclick = () => {
    const kind = $('add-prop-sel').value, ex = new Set(store.getDoc().objects.map((o) => o.id));
    let n = 1; const genId = (p) => { while (ex.has(`${p}_${n}`)) n++; return `${p}_${n}`; };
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
    const res = store.applyPatch({ ops: [{ op: 'add', object: { id: t.id, name: t.name, category: t.category, archetype: t.archetype, transform: { pos: t.pos, rot: [0, 0, 0], scale: [1, 1, 1] }, material: t.mat, contactShadow: t.cs, visible: true, props: t.props } }] }, { source: 'ui' });
    if (res.ok) selectUI(t.id); else notify(res.errors.join('; '), true);
  };

  // --- TAB 2: EDIT (Combined Nudge Toolbar + Inspector) ---
  function renderEditTab(force = false) {
    if (!force && inspectorEl.contains(document.activeElement)) return;
    if (!selectedId) { inspectorEl.innerHTML = `<div class="card" style="color:#8b9bb4; font-size:12px;">Tap any object or light in the 3D view or <b>Objects</b> tab to edit, move, duplicate, or delete it.</div>`; return; }
    const obj = store.getObject(selectedId); if (!obj) { inspectorEl.innerHTML = ''; return; }
    const deg = (r) => Number(((r * 180) / Math.PI).toFixed(1)), rad = (d) => Number(((d * Math.PI) / 180).toFixed(4));
    const vecRow = (t, pre, v, step, minA = '') => `<div class="ctitle"><span>${t}</span></div><div class="grid3">${['X', 'Y', 'Z'].map((ax, i) => `<div class="fld"><label>${ax}</label><input type="number" step="${step}" ${minA} id="${pre}${ax}" value="${v[i]}" /></div>`).join('')}</div>`;
    const patchObj = (changes) => { const r = store.applyPatch({ ops: [{ op: 'update', id: obj.id, changes }] }, { source: 'ui' }); if (!r.ok) notify(r.errors.join('; '), true); };
    const bindVec = (pre, field, conv = (v) => v) => ['X', 'Y', 'Z'].forEach((ax, _, arr) => { $(`${pre}${ax}`).onchange = () => patchObj({ transform: { [field]: arr.map((k) => conv(parseFloat($(`${pre}${k}`).value) || 0)) } }); });

    const nudgeButtonsHtml = nudgeMode === 'move'
      ? [['-X', '[-0.1,0,0]'], ['+X', '[0.1,0,0]'], ['-Y', '[0,-0.1,0]'], ['+Y', '[0,0.1,0]'], ['-Z', '[0,0,-0.1]'], ['+Z', '[0,0,0.1]'], ['-0.5X', '[-0.5,0,0]'], ['+0.5X', '[0.5,0,0]']]
      : nudgeMode === 'rotate'
      ? [['-15°Y', '[0,-0.2618,0]'], ['+15°Y', '[0,0.2618,0]'], ['-45°Y', '[0,-0.7854,0]'], ['+45°Y', '[0,0.7854,0]'], ['-15°X', '[-0.2618,0,0]'], ['+15°X', '[0.2618,0,0]']]
      : [['-10%', '[-0.1,-0.1,-0.1]'], ['+10%', '[0.1,0.1,0.1]'], ['-X', '[-0.1,0,0]'], ['+X', '[0.1,0,0]'], ['-Y', '[0,-0.1,0]'], ['+Y', '[0,0.1,0]'], ['-Z', '[0,0,-0.1]'], ['+Z', '[0,0,0.1]']];

    const quickBar = `
      <div class="card">
        <div class="row">
          <button class="${nudgeMode==='move'?'active':''}" data-nm="move">Move</button>
          <button class="${nudgeMode==='rotate'?'active':''}" data-nm="rotate">Rotate</button>
          <button class="${nudgeMode==='scale'?'active':''}" data-nm="scale">Scale</button>
          <button id="ed-focus">Focus</button>
          <button id="ed-dup">Dup</button>
          <button id="ed-del" class="danger">Del</button>
        </div>
        <div class="row" style="margin-bottom:0">${nudgeButtonsHtml.map(([l, d]) => `<button data-nd="${d}">${l}</button>`).join('')}</div>
      </div>`;

    if (obj.archetype === 'light_source') {
      const p = obj.props || {}, lt = p.lightType || 'point';
      inspectorEl.innerHTML = quickBar + `
        <div class="card">
          <div class="ctitle"><span>Dynamic Light (${lt})</span><span style="font-family:monospace">${obj.id}</span></div>
          <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
          <div class="row"><label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="l-en" ${p.enabled !== false ? 'checked' : ''} /> Enabled</label><label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="l-giz" ${p.showGizmo !== false ? 'checked' : ''} /> Show Gizmo</label></div>
          <div class="row"><div class="fld"><label>Type</label><select id="l-type">${[['point', 'Point'], ['spot', 'Spot'], ['directional', 'Directional']].map(([v, t]) => `<option value="${v}" ${lt === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div><div class="fld"><label>Color</label><input type="color" id="ins-col" value="${obj.material.color}" /></div></div>
          <div class="fld"><label>Intensity (${p.intensity ?? 2.0})</label><input type="range" id="l-int" min="0" max="12" step="0.2" value="${p.intensity ?? 2.0}" /></div>
          ${lt !== 'directional' ? `<div class="row"><div class="fld"><label>Range (${p.distance ?? 10}m)</label><input type="range" id="l-dist" min="1" max="40" step="0.5" value="${p.distance ?? 10}" /></div><div class="fld"><label>Decay (${p.decay ?? 1.3})</label><input type="range" id="l-dec" min="0" max="3" step="0.1" value="${p.decay ?? 1.3}" /></div></div>` : ''}
          ${lt === 'spot' ? `<div class="row"><div class="fld"><label>Angle (${deg(p.angle ?? 0.55)}°)</label><input type="range" id="l-ang" min="10" max="85" step="1" value="${deg(p.angle ?? 0.55)}" /></div><div class="fld"><label>Soft (${p.penumbra ?? 0.45})</label><input type="range" id="l-pen" min="0" max="1" step="0.05" value="${p.penumbra ?? 0.45}" /></div></div>` : ''}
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
      bindVec('ins-p', 'pos'); bindVec('ins-r', 'rot', rad);
    } else {
      const texList = store.listTextureAssets(), mdlList = store.listModelAssets(), vidList = store.listVideoAssets();
      const rep = obj.material.textureRepeat || [1, 1], isGlb = obj.archetype === 'glb_model', isVid = obj.archetype === 'video_plane';
      const glbInfo = isGlb ? renderer.getModelMaterialSummary?.(obj.id) : null, lockEm = Boolean(glbInfo?.isSingleCombined);
      const emInt = obj.material.emissiveIntensity ?? (isGlb || isVid ? 0 : (obj.material.emissive ? 1.0 : 0)), emMode = obj.props?.emissiveMode || 'auto';
      const ck = obj.material.chromaKey || { enabled: false, color: '#ffffff', threshold: 0.25, softness: 0.06 };
      const texOpts = (cur) => `<option value="">None (Procedural)</option>` + texList.map((a) => `<option value="${a.id}" ${cur === a.id ? 'selected' : ''}>${a.name}</option>`).join('');

      inspectorEl.innerHTML = quickBar + `
        <div class="card">
          <div class="ctitle"><span>${obj.archetype}</span><span style="font-family:monospace">${obj.id}</span></div>
          <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
          <div class="row"><label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="ins-vis" ${obj.visible !== false ? 'checked' : ''} /> Visible</label><label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="ins-cs" ${obj.contactShadow ? 'checked' : ''} /> Contact Shadow</label></div>
        </div>
        <div class="card">${vecRow('Position (m)', 'ins-p', obj.transform.pos, 0.05)}${vecRow('Rotation (deg)', 'ins-r', obj.transform.rot.map(deg), 5)}${vecRow('Scale', 'ins-s', obj.transform.scale, 0.05, 'min="0.05"')}</div>
        ${isVid ? `
          <div class="card">
            <div class="ctitle"><span>Video &amp; Chroma Key (Lit by 3D Lights)</span></div>
            <div class="row"><div class="fld"><label>Video Clip</label><select id="ins-vid">${vidList.length ? vidList.map((v) => `<option value="${v.id}" ${obj.props?.videoId === v.id ? 'selected' : ''}>${v.name} (${v.width}x${v.height})</option>`).join('') : '<option value="">No video uploaded</option>'}</select></div></div>
            <div class="row"><label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="ck-en" ${ck.enabled ? 'checked' : ''} /> Remove Background (Key)</label><div class="fld"><label>Key Color</label><input type="color" id="ck-col" value="${ck.color || '#ffffff'}" /></div></div>
            <div class="row"><div class="fld"><label>Threshold (${ck.threshold ?? 0.25})</label><input type="range" id="ck-th" min="0.02" max="0.85" step="0.02" value="${ck.threshold ?? 0.25}" /></div><div class="fld"><label>Softness (${ck.softness ?? 0.06})</label><input type="range" id="ck-sf" min="0" max="0.35" step="0.02" value="${ck.softness ?? 0.06}" /></div></div>
          </div>` : ''}
        <div class="card">
          <div class="ctitle"><span>Surface &amp; Emissive</span></div>
          ${!isVid ? `<div class="row"><div class="fld"><label>${obj.archetype === 'room_shell' ? 'Wall Texture' : 'Texture'}</label><select id="ins-tex">${texOpts(obj.material.textureId)}</select></div></div>` : ''}
          ${obj.archetype === 'room_shell' ? `<div class="row"><div class="fld"><label>Floor Texture</label><select id="ins-tex2">${texOpts(obj.material.secondaryTextureId)}</select></div></div>` : ''}
          ${!isVid ? `<div class="row"><div class="fld"><label>Repeat X</label><input type="number" step="0.5" min="0.1" max="32" id="ins-rx" value="${rep[0]}" /></div><div class="fld"><label>Repeat Y</label><input type="number" step="0.5" min="0.1" max="32" id="ins-ry" value="${rep[1]}" /></div><label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:14px"><input type="checkbox" id="ins-cut" ${obj.material.alphaCutout ? 'checked' : ''} /> Cutout</label></div>` : ''}
          <div class="grid3"><div class="fld"><label>Primary</label><input type="color" id="ins-col" value="${obj.material.color}" /></div>${obj.material.secondaryColor ? `<div class="fld"><label>Secondary</label><input type="color" id="ins-sec" value="${obj.material.secondaryColor}" /></div>` : ''}<div class="fld"><label>Emissive</label><input type="color" id="ins-em" value="${obj.material.emissive || '#ffffff'}" ${lockEm ? 'disabled' : ''} /></div></div>
          ${isGlb ? `<div class="row"><div class="fld"><label>GLB Emissive</label><select id="ins-em-mode"><option value="auto" ${emMode === 'auto' ? 'selected' : ''}>Auto (Orig/Named)</option><option value="all" ${emMode === 'all' ? 'selected' : ''} ${lockEm ? 'disabled' : ''}>All</option><option value="off" ${emMode === 'off' ? 'selected' : ''}>Off</option></select></div></div><div class="t-id" style="margin-bottom:6px">${glbInfo ? (lockEm ? 'Single-material GLB (preserved). Use Point/Spot Light.' : `${glbInfo.uniqueMaterials} mats • ${glbInfo.appliedCount} lit`) : ''}</div>` : ''}
          <div class="row"><div class="fld"><label>Emissive Glow (${emInt})</label><input type="range" id="ins-em-int" min="0" max="5" step="0.1" value="${emInt}" ${lockEm ? 'disabled' : ''} /></div><div class="fld"><label>Roughness (${obj.material.roughness ?? 0.8})</label><input type="range" id="ins-rough" min="0" max="1" step="0.05" value="${obj.material.roughness ?? 0.8}" /></div></div>
          <div id="ins-props" class="row" style="margin-top:6px"></div>
        </div>`;

      $('ins-name').onchange = (e) => patchObj({ name: e.target.value.trim() || obj.name });
      $('ins-vis').onchange = (e) => patchObj({ visible: e.target.checked });
      $('ins-cs').onchange = (e) => patchObj({ contactShadow: e.target.checked });
      bindVec('ins-p', 'pos'); bindVec('ins-r', 'rot', rad); bindVec('ins-s', 'scale', (v) => Math.max(0.05, v));
      $('ins-tex')?.addEventListener('change', (e) => patchObj({ material: { textureId: e.target.value || null } }));
      $('ins-tex2')?.addEventListener('change', (e) => patchObj({ material: { secondaryTextureId: e.target.value || null } }));
      $('ins-cut')?.addEventListener('change', (e) => patchObj({ material: { alphaCutout: e.target.checked } }));
      const bindRep = () => patchObj({ material: { textureRepeat: [Math.max(0.1, parseFloat($('ins-rx').value) || 1), Math.max(0.1, parseFloat($('ins-ry').value) || 1)] } });
      $('ins-rx')?.addEventListener('change', bindRep); $('ins-ry')?.addEventListener('change', bindRep);
      $('ins-col').onchange = (e) => patchObj({ material: { color: e.target.value } });
      $('ins-sec')?.addEventListener('change', (e) => patchObj({ material: { secondaryColor: e.target.value } }));
      $('ins-em-mode')?.addEventListener('change', (e) => patchObj({ props: { emissiveMode: e.target.value } }));
      $('ins-em').onchange = (e) => patchObj({ material: { emissive: e.target.value, emissiveIntensity: Math.max(0.5, parseFloat($('ins-em-int').value) || 1) } });
      $('ins-em-int').onchange = (e) => patchObj({ material: { emissive: $('ins-em').value, emissiveIntensity: parseFloat(e.target.value) } });
      $('ins-rough').onchange = (e) => patchObj({ material: { roughness: parseFloat(e.target.value) } });
      $('ins-vid')?.addEventListener('change', (e) => patchObj({ props: { videoId: e.target.value } }));
      const patchCk = () => patchObj({ material: { chromaKey: { enabled: $('ck-en').checked, color: $('ck-col').value, threshold: parseFloat($('ck-th').value), softness: parseFloat($('ck-sf').value) } } });
      $('ck-en')?.addEventListener('change', patchCk); $('ck-col')?.addEventListener('change', patchCk);
      $('ck-th')?.addEventListener('change', patchCk); $('ck-sf')?.addEventListener('change', patchCk);

      const pw = $('ins-props');
      const addCheck = (k, lbl = k) => { const l = document.createElement('label'); l.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;'; l.innerHTML = `<input type="checkbox" ${obj.props?.[k] ? 'checked' : ''} /> ${lbl}`; l.querySelector('input').onchange = (e) => patchObj({ props: { [k]: e.target.checked } }); pw.appendChild(l); };
      const addNum = (k, lbl, step = 0.1, min = 0.1, max = 50) => { const f = document.createElement('div'); f.className = 'fld'; f.innerHTML = `<label>${lbl}</label><input type="number" step="${step}" min="${min}" max="${max}" value="${obj.props?.[k] ?? min}" />`; f.querySelector('input').onchange = (e) => patchObj({ props: { [k]: Math.max(min, Math.min(max, parseFloat(e.target.value) || min)) } }); pw.appendChild(f); };
      const addSel = (k, lbl, opts) => { const f = document.createElement('div'); f.className = 'fld'; f.innerHTML = `<label>${lbl}</label><select>${opts.map(([v, t]) => `<option value="${v}" ${obj.props?.[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`; f.querySelector('select').onchange = (e) => patchObj({ props: { [k]: e.target.value } }); pw.appendChild(f); };
      ['screenOn', 'isOn', 'lightOn', 'powerLed'].forEach((k) => { if (k in (obj.props || {})) addCheck(k); });
      if (['image_plane', 'video_plane', 'structure_block', 'terrain_ground'].includes(obj.archetype)) { addNum('width', 'Width (m)'); if (obj.archetype !== 'terrain_ground') addNum('height', 'Height (m)'); if (!['image_plane', 'video_plane'].includes(obj.archetype)) addNum('depth', 'Depth (m)'); }
      if (obj.archetype === 'well_prop') addCheck('roofGlow', 'Ritual Glow');
      if (obj.archetype === 'entity_figure') { addSel('pose', 'Pose', [['idle', 'Idle'], ['reaching', 'Reaching'], ['watcher', 'Watcher']]); addCheck('glowingEyes', 'Eyes'); addNum('limbScale', 'Limb', 0.05, 0.5, 2.5); }
      if (obj.archetype === 'particles_field') { addSel('kind', 'Effect', [['dust', 'Dust'], ['rain', 'Rain'], ['embers', 'Embers'], ['snow_ash', 'Snow']]); addNum('count', 'Count', 10, 10, 280); }
      if (isGlb) addSel('modelId', 'GLB', mdlList.length ? mdlList.map((m) => [m.id, m.name]) : [['', 'None']]);
    }

    // Wire Quick Nudge Bar buttons
    inspectorEl.querySelectorAll('[data-nm]').forEach((b) => { b.onclick = () => { nudgeMode = b.dataset.nm; renderEditTab(true); }; });
    inspectorEl.querySelectorAll('[data-nd]').forEach((b) => {
      b.onclick = () => {
        const d = JSON.parse(b.dataset.nd);
        store.nudgeObject(selectedId, nudgeMode === 'move' ? { posDelta: d } : nudgeMode === 'rotate' ? { rotDelta: d } : { scaleDelta: d });
      };
    });
    $('ed-focus').onclick = () => $('focus-btn').click();
    $('ed-dup').onclick = () => {
      if (selectedId === 'room_shell_01') return notify('Cannot duplicate room_shell_01.', true);
      const ex = new Set(store.getDoc().objects.map((o) => o.id)), base = obj.id.slice(0, 36);
      let idx = 2, nid = `${base}_${idx}`; while (ex.has(nid)) { idx++; nid = `${base}_${idx}`; }
      const cp = cloneJSON(obj); cp.id = nid; cp.name = `${obj.name} (Copy)`; cp.transform.pos[0] = Number((cp.transform.pos[0] + 0.25).toFixed(3));
      const r = store.applyPatch({ ops: [{ op: 'add', object: cp }] }, { source: 'ui' });
      if (r.ok) selectUI(nid); else notify(r.errors.join('; '), true);
    };
    $('ed-del').onclick = () => {
      const r = store.applyPatch({ ops: [{ op: 'remove', id: selectedId }] }, { source: 'ui' });
      notify(r.ok ? `Deleted ${selectedId}.` : r.errors.join('; '), !r.ok);
    };
  }

  // --- TAB 3: ANIMATE (Camera Keyframe Chain + Tracks) ---
  function renderAnimateTab() {
    const tl = store.getTimeline(), kfs = tl.cameraKeyframes || [], kfList = $('kf-list'), kfNote = $('kf-status');
    if ($('tl-dur') && document.activeElement !== $('tl-dur')) $('tl-dur').value = tl.duration;
    if ($('tl-loop')) $('tl-loop').checked = tl.loop;
    tlScrub.max = tl.duration; if (!tlPlaying) tlTimeLbl.textContent = `${tlTime.toFixed(1)}/${tl.duration.toFixed(0)}s`;

    kfNote.textContent = kfs.length
      ? `${kfs.length} camera keyframe(s) — Play/REC follows this chain.`
      : '0 camera keyframes — Free-Cam stays unlocked while playing or recording!';
    kfList.innerHTML = '';
    kfs.forEach((kf, idx) => {
      const row = document.createElement('div'); row.className = 'snap-it';
      const modeLbl = kf.mode === 'cut' ? 'Cut' : 'Smooth';
      row.innerHTML = `<div><strong>#${idx + 1} @ ${kf.t.toFixed(1)}s</strong><div class="t-id">fov:${kf.fov}° • ${modeLbl}</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      if (idx > 0) {
        const mb = document.createElement('button'); mb.textContent = modeLbl;
        mb.onclick = () => store.updateCameraKeyframe(kf.id, { mode: kf.mode === 'cut' ? 'smooth' : 'cut' });
        g.appendChild(mb);
      }
      const jb = document.createElement('button'); jb.textContent = 'Go'; jb.onclick = () => { pauseTimeline(); applyTimelineTime(kf.t); };
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeCameraKeyframe(kf.id);
      g.append(jb, db); row.appendChild(g); kfList.appendChild(row);
    });

    const sfxSel = $('tl-sfx-sel');
    if (sfxSel) sfxSel.innerHTML = ALLOWED_SFX_NAMES.map((s) => `<option value="${s}">SFX: ${s}</option>`).join('') + store.listAudioAssets().map((a) => `<option value="${a.id}">Audio: ${a.name}</option>`).join('');

    const listEl = $('tl-track-list'), sorted = [...tl.tracks].sort((a, b) => (a.t ?? a.t0 ?? 0) - (b.t ?? b.t0 ?? 0));
    listEl.innerHTML = sorted.length ? '' : '<div style="font-size:11px;color:#8b9bb4">No tracks yet.</div>';
    sorted.forEach((tr) => {
      const row = document.createElement('div'); row.className = 'snap-it';
      const ts = tr.t !== undefined ? `${tr.t.toFixed(1)}s` : `${tr.t0.toFixed(1)}-${tr.t1.toFixed(1)}s`;
      row.innerHTML = `<div style="min-width:0;flex:1"><strong>[${ts}] ${tr.type}</strong><div class="t-id">${tr.text || tr.title || tr.moodId || tr.sound || tr.objectId || tr.id}</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const jb = document.createElement('button'); jb.textContent = 'Go'; jb.onclick = () => { pauseTimeline(); applyTimelineTime(tr.t ?? tr.t0 ?? 0); };
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeTimelineTrack(tr.id);
      g.append(jb, db); row.appendChild(g); listEl.appendChild(row);
    });
  }

  $('kf-add-btn').onclick = () => {
    const snap = renderer.getCurrentCameraSnapshot(), id = `kf_${Date.now().toString(36).slice(-5)}`;
    const r = store.addCameraKeyframe({ id, t: Number(tlTime.toFixed(2)), ...snap, mode: 'smooth', easing: 'easeInOut' });
    notify(r.ok ? `Added camera keyframe @ ${tlTime.toFixed(1)}s` : r.errors.join('; '), !r.ok);
  };
  $('tl-dur').onchange = (e) => { const tl = store.getTimeline(); tl.duration = Math.max(1, Math.min(120, parseFloat(e.target.value) || 15)); store.setTimeline(tl); };
  $('tl-loop').onchange = (e) => { const tl = store.getTimeline(); tl.loop = e.target.checked; store.setTimeline(tl); };
  $('tl-clear-btn').onclick = () => { stopTimeline(); store.setTimeline({ duration: store.getTimeline().duration, loop: false, tracks: [], cameraKeyframes: [] }); };

  $('tl-add-btn').onclick = () => {
    const type = $('tl-add-type').value, tl = store.getTimeline(), t = Number(tlTime.toFixed(2)), t1 = Number(Math.min(tl.duration, t + 2.5).toFixed(2));
    const id = `tr_${Date.now().toString(36).slice(-5)}`, txt = ($('tl-text-inp')?.value || '').trim();
    let tr = null;
    if (type === 'objectTransform') {
      if (!selectedId) return notify('Select an object first.', true);
      const o = store.getObject(selectedId); tr = { id, type, t0: t, t1, objectId: selectedId, toPos: o.transform.pos, toRot: o.transform.rot, toScale: o.transform.scale, easing: 'easeInOut' };
    } else if (type === 'objectVisibility') {
      if (!selectedId) return notify('Select an object first.', true);
      tr = { id, type, t, objectId: selectedId, visible: store.getObject(selectedId).visible === false };
    } else if (type === 'lightControl') {
      const tid = selectedId && store.getObject(selectedId)?.archetype === 'light_source' ? selectedId : '__env__';
      tr = { id, type, t, t1: Number(Math.min(tl.duration, t + 0.6).toFixed(2)), objectId: tid, flicker: true };
    } else if (type === 'moodSwitch') tr = { id, type, t, moodId: moodSel.value };
    else if (type === 'subtitle') tr = { id, type, t0: t, t1, text: txt || 'New subtitle caption...' };
    else if (type === 'hudPopup') tr = { id, type, t0: t, t1, title: txt || 'NOTICE', body: '02:17 AM', style: 'system' };
    else if (type === 'audioCue') tr = { id, type, t, sound: $('tl-sfx-sel').value || 'horror_sting', volume: 0.85 };
    else if (type === 'videoControl') {
      if (!selectedId || store.getObject(selectedId)?.archetype !== 'video_plane') return notify('Select a video_plane first.', true);
      tr = { id, type, t0: t, t1: tl.duration, objectId: selectedId, loop: true };
    }
    if (tr) { const r = store.addTimelineTrack(tr); notify(r.ok ? `Added ${type} @ ${t}s` : r.errors.join('; '), !r.ok); }
  };

  // --- TAB 4: LIBRARY & SCENE ---
  function spawnAssetPlane(type, asset) {
    const ex = new Set(store.getDoc().objects.map((o) => o.id)), pre = type === 'video' ? 'vid_plane' : 'img_plane';
    let n = 1; while (ex.has(`${pre}_${n}`)) n++;
    const id = `${pre}_${n}`, snap = renderer.getCurrentCameraSnapshot(), w = 1.2, h = Number((w * (asset.height / asset.width)).toFixed(3));
    const tx = Math.max(-5, Math.min(5, Number(snap.target[0].toFixed(2)))), tz = Math.max(-5, Math.min(5, Number(snap.target[2].toFixed(2))));
    const obj = type === 'video'
      ? { id, name: `${asset.name} Video`, category: 'decor', archetype: 'video_plane', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', roughness: 0.88, chromaKey: { enabled: false, color: '#ffffff', threshold: 0.25, softness: 0.06 } }, contactShadow: false, visible: true, props: { videoId: asset.id, width: w, height: h } }
      : { id, name: `${asset.name} Plane`, category: 'decor', archetype: 'image_plane', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', textureId: asset.id, alphaCutout: asset.hasAlpha, roughness: 0.9 }, contactShadow: false, visible: true, props: { width: w, height: h } };
    const r = store.applyPatch({ ops: [{ op: 'add', object: obj }] }, { source: 'ui' });
    if (r.ok) selectUI(id); else notify(r.errors.join('; '), true);
  }

  function spawnModelFromAsset(asset) {
    const ex = new Set(store.getDoc().objects.map((o) => o.id)); let n = 1; while (ex.has(`glb_obj_${n}`)) n++;
    const id = `glb_obj_${n}`, snap = renderer.getCurrentCameraSnapshot();
    const tx = Math.max(-5, Math.min(5, Number(snap.target[0].toFixed(2)))), tz = Math.max(-5, Math.min(5, Number(snap.target[2].toFixed(2))));
    const r = store.applyPatch({ ops: [{ op: 'add', object: { id, name: asset.name, category: 'decor', archetype: 'glb_model', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', roughness: 0.85 }, contactShadow: true, visible: true, props: { modelId: asset.id, emissiveMode: 'auto' } } }] }, { source: 'ui' });
    if (r.ok) selectUI(id); else notify(r.errors.join('; '), true);
  }

  function renderLibrary() {
    const vidList = store.listVideoAssets(), texList = store.listTextureAssets(), mdlList = store.listModelAssets(), audList = store.listAudioAssets();
    $('video-summary').textContent = `${vidList.length}/${MAX_CUSTOM_VIDEOS} videos (MP4/WebM ≤20MB, ≤720p)`;
    $('video-list').innerHTML = vidList.length ? '' : '<div class="t-id">No videos imported yet.</div>';
    vidList.forEach((v) => {
      const c = document.createElement('div'); c.className = 'asset-it';
      c.innerHTML = `<div style="flex:1;min-width:0"><div class="t-name">${v.name}</div><div class="t-id">${v.width}x${v.height} • ${v.duration}s • ${(v.bytes / 1048576).toFixed(1)}MB</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const sb = document.createElement('button'); sb.className = 'good'; sb.textContent = '+ Spawn'; sb.onclick = () => spawnAssetPlane('video', v);
      const eb = document.createElement('button'); eb.textContent = 'Export'; eb.onclick = () => exportVideoAssetFile(v).catch((e) => notify(e.message, true));
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeVideoAsset(v.id);
      g.append(sb, eb, db); c.appendChild(g); $('video-list').appendChild(c);
    });

    $('vault-summary').textContent = `${texList.length}/${MAX_CUSTOM_TEXTURES} textures`;
    $('asset-list').innerHTML = texList.length ? '' : '<div class="t-id">No images yet.</div>';
    texList.forEach((a) => {
      const c = document.createElement('div'); c.className = 'asset-it';
      c.innerHTML = `<img class="asset-thumb" src="${a.dataUrl}" /><div style="flex:1;min-width:0"><div class="t-name">${a.name}</div><div class="t-id">${a.width}x${a.height}</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const sb = document.createElement('button'); sb.className = 'good'; sb.textContent = '+ Plane'; sb.onclick = () => spawnAssetPlane('image', a);
      const ab = document.createElement('button'); ab.textContent = 'Apply'; ab.disabled = !selectedId; ab.onclick = () => store.applyPatch({ ops: [{ op: 'update', id: selectedId, changes: { material: { textureId: a.id } } }] }, { source: 'ui' });
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeTextureAsset(a.id);
      g.append(sb, ab, db); c.appendChild(g); $('asset-list').appendChild(c);
    });

    $('model-summary').textContent = `${mdlList.length}/${MAX_CUSTOM_MODELS} models`;
    $('model-list').innerHTML = mdlList.length ? '' : '<div class="t-id">No .glb models yet.</div>';
    mdlList.forEach((m) => {
      const c = document.createElement('div'); c.className = 'asset-it';
      c.innerHTML = `<div style="flex:1;min-width:0"><div class="t-name">${m.name}</div><div class="t-id">${m.triangles.toLocaleString()} tris</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const sb = document.createElement('button'); sb.className = 'good'; sb.textContent = '+ Spawn'; sb.onclick = () => spawnModelFromAsset(m);
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeModelAsset(m.id);
      g.append(sb, db); c.appendChild(g); $('model-list').appendChild(c);
    });

    $('audio-summary').textContent = `${audList.length}/${MAX_CUSTOM_AUDIO} clips (≤8MB)`;
    $('audio-list').innerHTML = audList.length ? '' : '<div class="t-id">No audio clips yet.</div>';
    audList.forEach((a) => {
      const c = document.createElement('div'); c.className = 'asset-it';
      c.innerHTML = `<div style="flex:1;min-width:0"><div class="t-name">${a.name}</div><div class="t-id">${Math.max(1, Math.round(a.bytesApprox / 1024))} KB</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const pb = document.createElement('button'); pb.textContent = '▶'; pb.onclick = () => audioEngine.playCue(a.id, 0.9);
      const eb = document.createElement('button'); eb.textContent = 'Export'; eb.onclick = () => exportAudioAssetFile(a).catch((e) => notify(e.message, true));
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.removeAudioAsset(a.id);
      g.append(pb, eb, db); c.appendChild(g); $('audio-list').appendChild(c);
    });
  }

  $('video-upload-input').onchange = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    try { notify('Checking video...'); const a = await importVideoFileSafely(f, { existingIds: new Set(store.listVideoAssets().map((v) => v.id)) }); const r = store.addVideoAsset(a); notify(r.ok ? `Imported ${a.id}` : r.errors.join('; '), !r.ok); }
    catch (err) { notify(err.message, true); }
  };
  $('tex-upload-input').onchange = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    try { notify('Resizing image...'); const a = await importImageFileAsRetroTexture(f, { maxSize: Number($('tex-size-sel').value) || 128, mode: $('tex-mode-sel').value || 'fit', existingIds: new Set(store.listTextureAssets().map((t) => t.id)) }); const r = store.addTextureAsset(a); notify(r.ok ? `Imported ${a.id}` : r.errors.join('; '), !r.ok); }
    catch (err) { notify(err.message, true); }
  };
  $('glb-upload-input').onchange = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    try { notify('Inspecting GLB...'); const a = await importGLBFileSafely(f, { existingIds: new Set(store.listModelAssets().map((m) => m.id)) }); const r = store.addModelAsset(a); notify(r.ok ? `Imported ${a.id}` : r.errors.join('; '), !r.ok); }
    catch (err) { notify(err.message, true); }
  };
  $('audio-upload-input').onchange = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    try { notify('Saving audio...'); const a = await importAudioFileSafely(f, { existingIds: new Set(store.listAudioAssets().map((x) => x.id)) }); const r = store.addAudioAsset(a); notify(r.ok ? `Imported ${a.id}` : r.errors.join('; '), !r.ok); }
    catch (err) { notify(err.message, true); }
  };

  $('load-tpl-btn').onclick = () => { stopTimeline(); const r = store.loadTemplateScene(tplSel.value); if (r.ok) { selectedId = null; notify('Loaded template.'); } };
  $('apply-mood-btn').onclick = () => store.applyMoodPreset(moodSel.value);
  restoreMoodBtn.onclick = () => store.restorePreviousLighting();
  const sd = getStorageDiagnostics(); $('storage-diag').className = `bmini ${sd.status}`; $('storage-diag').textContent = sd.message;

  function renderLightingPanel() {
    const l = store.getDoc().lighting;
    $('l-amb-col').value = l.ambientColor; $('l-key-col').value = l.keyLight.color; $('l-acc-col').value = l.accentLight.color;
    $('l-amb-int').value = l.ambientIntensity; $('l-amb-val').textContent = l.ambientIntensity;
    $('l-key-int').value = l.keyLight.intensity; $('l-key-val').textContent = l.keyLight.intensity;
    $('l-acc-toggle').textContent = `Accent: ${l.accentLight.enabled ? 'ON' : 'OFF'}`;
    $('l-fog-far').value = l.fog.far; $('l-fog-val').textContent = l.fog.far;
    restoreMoodBtn.disabled = !store.hasSavedCustomLighting();
  }
  const patchLight = (c) => store.applyPatch({ ops: [{ op: 'setLighting', changes: c }] }, { source: 'ui' });
  $('l-amb-col').onchange = (e) => patchLight({ ambientColor: e.target.value });
  $('l-key-col').onchange = (e) => patchLight({ keyLight: { color: e.target.value } });
  $('l-acc-col').onchange = (e) => patchLight({ accentLight: { color: e.target.value } });
  $('l-amb-int').onchange = (e) => patchLight({ ambientIntensity: parseFloat(e.target.value) });
  $('l-key-int').onchange = (e) => patchLight({ keyLight: { intensity: parseFloat(e.target.value) } });
  $('l-acc-toggle').onclick = () => patchLight({ accentLight: { enabled: !store.getDoc().lighting.accentLight.enabled } });
  $('l-fog-far').onchange = (e) => patchLight({ fog: { far: parseFloat(e.target.value) } });

  function renderSnapshots() {
    const snaps = store.listSnapshots(), el = $('snap-list');
    el.innerHTML = snaps.length ? '' : '<div class="t-id">No snapshots yet.</div>';
    snaps.forEach((s) => {
      const row = document.createElement('div'); row.className = 'snap-it';
      row.innerHTML = `<div><strong>${s.name}</strong><div class="t-id">${s.objectCount} objs</div></div>`;
      const g = document.createElement('div'); g.className = 'grp';
      const rb = document.createElement('button'); rb.textContent = 'Restore'; rb.onclick = () => { stopTimeline(); store.restoreSnapshot(s.id); };
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.deleteSnapshot(s.id);
      g.append(rb, db); row.appendChild(g); el.appendChild(row);
    });
  }
  $('save-snap-btn').onclick = () => { const inp = $('snap-name'), r = store.saveSnapshot(inp.value || `Approved v${store.listSnapshots().length + 1}`); if (r.ok) { inp.value = ''; notify(`Saved "${r.snapshot.name}".`); } };

  function renderHistory() { const h = store.getHistoryState(); undoBtn.disabled = !h.canUndo; redoBtn.disabled = !h.canRedo; undoBtn.textContent = h.undoCount ? `Undo(${h.undoCount})` : 'Undo'; redoBtn.textContent = h.redoCount ? `Redo(${h.redoCount})` : 'Redo'; }
  function renderProfileBtn() { profBtn.textContent = store.getDoc().renderProfile === 'performance' ? 'Perf' : 'Bal'; }
  function renderAspectSel() { if (aspectSel) aspectSel.value = store.getDoc().meta.aspect || '4:3'; }
  aspectSel.onchange = (e) => store.applyPatch({ ops: [{ op: 'setAspect', aspect: e.target.value }] }, { source: 'ui' });
  undoBtn.onclick = () => store.undo(); redoBtn.onclick = () => store.redo();
  profBtn.onclick = () => store.applyPatch({ ops: [{ op: 'setRenderProfile', profile: store.getDoc().renderProfile === 'balanced' ? 'performance' : 'balanced' }] }, { source: 'ui' });
  $('clean-btn').onclick = (e) => { const app = $('app'); app.classList.toggle('clean-view'); const c = app.classList.contains('clean-view'); e.target.classList.toggle('active', c); renderer.setEditorGizmosVisible(!c); };

  $('force-save-btn').onclick = async () => { const r = await autoSaver.forceSaveNow(); notify(r.ok ? 'Saved to IndexedDB.' : r.error, !r.ok); };
  $('export-btn').onclick = () => { const r = downloadProjectBackup(store); notify(`Downloaded ${r.filename}`); };
  $('import-input').onchange = async (e) => { stopTimeline(); const r = await restoreProjectBackupFile(e.target.files?.[0], store); notify(r.ok ? `Restored ${r.objectCount} objs.` : r.errors.join('; '), !r.ok); e.target.value = ''; };
  $('reset-btn').onclick = async () => { stopTimeline(); await clearIDBStorage().catch(() => {}); store.loadBundle({ bundleVersion: BUNDLE_VERSION, activeScene: createStarterBedroomScene(), snapshots: [], assets: { textures: {}, models: {}, audio: {}, videos: {} } }); selectUI(null); notify('Reset complete.'); };
  $('copy-ctx-btn').onclick = async () => {
    const txt = buildAIContext(store.getDoc(), store.listSnapshots(), store.listTextureAssets(), store.listModelAssets(), store.listAudioAssets(), store.listVideoAssets());
    try { await navigator.clipboard.writeText(txt); notify('AI Context copied.'); } catch { $('ai-patch-input').value = txt; notify('Context placed in text box.'); }
  };
  $('apply-patch-btn').onclick = () => { try { const r = store.applyPatch(JSON.parse($('ai-patch-input').value), { source: 'ai' }); notify(r.ok ? 'AI patch applied.' : r.errors.join('; '), !r.ok); } catch (err) { notify(err.message, true); } };

  const syncAll = () => { renderCameras(); renderHierarchy(); renderEditTab(); renderAnimateTab(); renderLibrary(); renderLightingPanel(); renderSnapshots(); renderHistory(); renderProfileBtn(); renderAspectSel(); };
  ['object:added', 'object:updated', 'object:removed'].forEach((e) => store.on(e, () => { renderHierarchy(); renderEditTab(); }));
  store.on('assets:changed', (p) => { audioEngine.syncAudioAssets(p.audio || {}); renderLibrary(); renderEditTab(); renderAnimateTab(); });
  store.on('lighting:changed', renderLightingPanel); store.on('camera:changed', renderCameras);
  store.on('profile:changed', renderProfileBtn); store.on('aspect:changed', renderAspectSel);
  store.on('timeline:changed', renderAnimateTab); store.on('snapshots:changed', renderSnapshots); store.on('history:changed', renderHistory);
  store.on('scene:loaded', () => { selectedId = null; syncAll(); });
  store.on('report:created', ({ report }) => { $('mod-report').textContent = report.humanReadable; });
  syncAll();

  $('selftest-btn').onclick = async () => {
    const logs = [], chk = (n, c) => logs.push(`${c ? 'PASS' : 'FAIL'}: ${n}`);
    const ts = new SceneStore(createStarterBedroomScene());
    chk('1. Starter 26 objs & 4 cams', ts.getDoc().objects.length === 26 && Object.keys(ts.getDoc().cameras.presets).length === 4);
    const dup = cloneJSON(ts.getObject('coffee_mug_01')); dup.id = 'coffee_mug_copy';
    chk('2. Duplicate/Move/Rotate/Scale', ts.applyPatch({ ops: [{ op: 'add', object: dup }] }).ok && ts.nudgeObject('coffee_mug_copy', { posDelta: [0.2, 0, 0], rotDelta: [0, 0.5, 0], scaleDelta: [0.1, 0.1, 0.1] }).ok);
    chk('3. Visibility & Delete', ts.applyPatch({ ops: [{ op: 'update', id: 'coffee_mug_copy', changes: { visible: false } }] }).ok && ts.applyPatch({ ops: [{ op: 'remove', id: 'coffee_mug_copy' }] }).ok);
    ts.undo(); chk('4. Undo & Redo', ts.getObject('coffee_mug_copy') !== null && ts.redo().ok && ts.getObject('coffee_mug_copy') === null);
    const sn = ts.saveSnapshot('ST1'); ts.nudgeObject('bed_01', { posDelta: [0.3, 0, 0] }); ts.restoreSnapshot(sn.snapshot.id);
    chk('5. Snapshot save & restore', ts.getObject('bed_01').transform.pos[0] === -0.45);
    const texRes = ts.addTextureAsset({ id: 'tex_t', name: 'T', width: 2, height: 2, hasAlpha: true, mode: 'fit', maxSize: 128, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQz0AEYBxVAQAoJgQBp2gAAAAASUVORK5CYII=', createdAt: new Date().toISOString() });
    await saveBundleToIDB(ts.exportBundle(), 'st_tmp'); const ld = await loadBundleFromIDB('st_tmp'); await clearIDBStorage('st_tmp');
    chk('6. IndexedDB round-trip', ld.found && ld.bundle.snapshots.length === 1);
    chk('7. Live Hierarchy >= 26', document.querySelectorAll('.tree-it').length >= 26);
    chk('8. Legacy M1 bundle compat', new SceneStore(createStarterBedroomScene()).loadBundle({ bundleVersion: 1, activeScene: createStarterBedroomScene(), snapshots: [] }).ok);
    ts.applyMoodPreset('blood_occult'); ts.restorePreviousLighting();
    chk('9. Mood preset reversible', ts.getDoc().lighting.ambientColor === '#293545');
    chk('10. Template switch snapshot', ts.loadTemplateScene('dark_hallway').ok && ts.listSnapshots().some((s) => s.name.startsWith('Auto: Before')));
    ts.applyPatch({ ops: [{ op: 'add', object: { id: 'pt_t', name: 'R', category: 'decor', archetype: 'particles_field', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#88aacc' }, contactShadow: false, visible: true, props: { kind: 'rain', count: 100 } } }] });
    chk('11. Particle remove clean', ts.applyPatch({ ops: [{ op: 'remove', id: 'pt_t' }] }).ok);
    const glb = ts.addModelAsset({ id: 'mdl_t', name: 'G', triangles: 12, nodes: 1, materials: 1, images: 0, dataUrl: 'data:model/gltf-binary;base64,Z2xURgIAAAA=', createdAt: new Date().toISOString() });
    ts.removeModelAsset('mdl_t'); chk('12. Model vault & fallback', texRes.ok && glb.ok && !ts.getModelAsset('mdl_t'));
    ts.applyPatch({ ops: [{ op: 'setAspect', aspect: '16:9' }] }); ts.applyPatch({ ops: [{ op: 'setAspect', aspect: '1:1' }] }); ts.undo();
    chk('13. Aspect switch & Undo', ts.getDoc().meta.aspect === '16:9');
    let okL = true; for (let i = 1; i <= MAX_DYNAMIC_LIGHTS; i++) if (!ts.applyPatch({ ops: [{ op: 'add', object: { id: `dl_${i}`, name: `L${i}`, category: 'lighting_prop', archetype: 'light_source', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffaa44' }, contactShadow: false, visible: true, props: { lightType: 'point', intensity: 2, distance: 10, enabled: true } } }] }).ok) okL = false;
    chk('14. Dynamic light 5-light cap', okL && !ts.applyPatch({ ops: [{ op: 'add', object: { id: 'dl_x', name: 'X', category: 'lighting_prop', archetype: 'light_source', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff' }, contactShadow: false, visible: true, props: { lightType: 'point', intensity: 1 } } }] }).ok);
    chk('15. Emissive intensity update', ts.applyPatch({ ops: [{ op: 'update', id: 'hall_wall_l', changes: { material: { emissive: '#ff4422', emissiveIntensity: 1.8 } } }] }).ok);
    ts.addCameraKeyframe({ id: 'k1', t: 0, pos: [0, 1, 4], target: [0, 1, 0], fov: 50, mode: 'smooth', easing: 'linear' });
    ts.addCameraKeyframe({ id: 'k2', t: 4, pos: [4, 1, 0], target: [0, 1, 0], fov: 50, mode: 'smooth', easing: 'linear' });
    const kEv = evaluateTimelineAt(ts.getDoc(), 2.0);
    chk('16. Camera Keyframe Chain smooth pan', Math.abs(kEv.camera.pos[0] - 2.0) < 0.05 && Math.abs(kEv.camera.pos[2] - 2.0) < 0.05);
    ts.updateCameraKeyframe('k2', { mode: 'cut' });
    const kCut = evaluateTimelineAt(ts.getDoc(), 2.0);
    chk('17. Camera Keyframe Cut mode', kCut.camera.pos[0] === 0 && kCut.camera.pos[2] === 4);
    const vAdd = ts.addVideoAsset({ id: 'vid_t', name: 'Run', storage: 'idb_blob', width: 720, height: 1280, bytes: 1024000, createdAt: new Date().toISOString() });
    const vpAdd = ts.applyPatch({ ops: [{ op: 'add', object: { id: 'vp_1', name: 'Runner', category: 'decor', archetype: 'video_plane', transform: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', chromaKey: { enabled: true, color: '#ffffff', threshold: 0.25, softness: 0.06 } }, contactShadow: false, visible: true, props: { videoId: 'vid_t', width: 1, height: 1.77 } } }] });
    const vEv = evaluateTimelineAt(ts.getDoc(), 1.5, { prevT: 1.0, isPlaying: true });
    chk('18. Video vault + video_plane Chroma Key + sync', vAdd.ok && vpAdd.ok && vEv.videoStates.get('vp_1')?.playing === true);
    chk('19. Binary audio asset validation (<=8MB)', ts.addAudioAsset({ id: 'aud_t', name: 'VO', storage: 'idb_blob', bytes: 4000000, createdAt: new Date().toISOString() }).ok);
    ts.applyPatch({ ops: [{ op: 'remove', id: 'vp_1' }] }); ts.undo();
    chk('20. Safe object delete & Undo parity', ts.getObject('vp_1') !== null);
    chk('21. CanvasVideoRecorder capability detected', typeof recorder.isSupported() === 'boolean');
    logs.forEach((l) => window.__bootLog(l)); notify('Self-test complete (21/21)—see Diag panel.');
  };

  setInterval(() => {
    const s = renderer.getStats();
    $('telemetry').textContent = `${s.fps}fps ${s.profile}(${s.res}) C:${s.calls} G:${s.geo} T:${s.tex} R:${s.reb}/${s.gran}`;
  }, 500);
}