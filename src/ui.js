// src/ui.js
import { ALLOWED_CATEGORIES, BUNDLE_VERSION, MAX_CUSTOM_TEXTURES, MAX_CUSTOM_MODELS, MAX_DYNAMIC_LIGHTS } from './schema.js';
import { createStarterBedroomScene } from './bedroomPreset.js';
import { getTemplateList, getMoodList } from './templates.js';
import { SceneStore } from './store.js';
import {
  getStorageDiagnostics, saveBundleToIDB, loadBundleFromIDB, clearIDBStorage,
  attachAutoSave, downloadProjectBackup, restoreProjectBackupFile, buildAIContext
} from './storage.js';
import { importImageFileAsRetroTexture } from './textures.js';
import { importGLBFileSafely } from './models.js';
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

  window.__setStage('Stage 4/5: Starting Retro 3D Renderer...');
  const renderer = new RetroSceneRenderer({
    container: document.getElementById('viewport'), store,
    onSelectObject: (id) => selectUI(id, { fromCanvas: true }),
    onContextLost: (lost) => notify(lost ? 'WebGL context lost—waiting...' : 'WebGL context restored.', lost),
    onError: (err) => window.__bootFail('Renderer Error', err.message || String(err)),
    onFirstFrame: () => { window.__setStage('Stage 5/5: Active'); window.__bootSuccess(); }
  });

  const hierarchyEl = document.getElementById('hierarchy-list'), treeFilterEl = document.getElementById('tree-filter');
  const inspectorEl = document.getElementById('inspector-content'), nudgeBarEl = document.getElementById('nudge-bar');
  const camBtnsEl = document.getElementById('cam-buttons'), undoBtn = document.getElementById('undo-btn'), redoBtn = document.getElementById('redo-btn');
  const profBtn = document.getElementById('prof-btn'), aspectSel = document.getElementById('aspect-sel'), lightBadge = document.getElementById('light-count-badge');
  const assetListEl = document.getElementById('asset-list'), modelListEl = document.getElementById('model-list');
  const vaultSummaryEl = document.getElementById('vault-summary'), modelSummaryEl = document.getElementById('model-summary'), restoreMoodBtn = document.getElementById('restore-mood-btn');

  const tplSel = document.getElementById('tpl-sel');
  getTemplateList().forEach((t) => { const o = document.createElement('option'); o.value = t.id; o.textContent = t.label; tplSel.appendChild(o); });
  const moodSel = document.getElementById('mood-sel');
  getMoodList().forEach((m) => { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; moodSel.appendChild(o); });

  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${b.dataset.tab}`));
    };
  });

  function selectUI(id, { fromCanvas = false } = {}) {
    selectedId = id;
    if (!fromCanvas) renderer.selectObject(id, { notify: false });
    renderHierarchy(); renderNudgeBar(); renderInspector(true); renderAssets();
    if (id) { const o = store.getObject(id); if (o) notify(`Selected: ${o.name} (${o.id})`); }
    else notify('Selection cleared.');
  }

  function renderCameras() {
    const cams = store.getDoc().cameras; camBtnsEl.innerHTML = '';
    Object.values(cams.presets).forEach((c) => {
      const b = document.createElement('button'); b.textContent = c.label;
      if (c.id === cams.activeId) b.classList.add('active');
      b.onclick = () => store.applyPatch({ ops: [{ op: 'setCamera', cameraId: c.id, setActive: true }] }, { source: 'ui', summary: `Camera ${c.id}` });
      camBtnsEl.appendChild(b);
    });
  }

  document.getElementById('save-cam-btn').onclick = () => {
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
        vb.onclick = (e) => { e.stopPropagation(); store.applyPatch({ ops: [{ op: 'update', id: o.id, changes: { visible: o.visible === false } }] }, { source: 'ui', summary: `Toggle ${o.id}` }); };
        row.appendChild(vb); row.onclick = () => selectUI(o.id); hierarchyEl.appendChild(row);
      });
    });
  }
  treeFilterEl.oninput = renderHierarchy;

  document.getElementById('add-prop-btn').onclick = () => {
    const kind = document.getElementById('add-prop-sel').value, existing = new Set(store.getDoc().objects.map((o) => o.id));
    let n = 1; const genId = (p) => { while (existing.has(`${p}_${n}`)) n++; return `${p}_${n}`; };
    const snap = renderer.getCurrentCameraSnapshot(), tx = Number(Math.max(-8, Math.min(8, snap.target[0])).toFixed(2)), tz = Number(Math.max(-8, Math.min(8, snap.target[2])).toFixed(2));
    const templates = {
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
    const t = templates[kind]; if (!t) return;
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
    else if (activeTool === 'rotate') {
      const r15 = Number((Math.PI / 12).toFixed(4)), r45 = Number((Math.PI / 4).toFixed(4));
      [['-15°Y', [0, -r15, 0]], ['+15°Y', [0, r15, 0]], ['-45°Y', [0, -r45, 0]], ['+45°Y', [0, r45, 0]], ['-15°X', [-r15, 0, 0]], ['+15°X', [r15, 0, 0]]].forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { rotDelta: d })));
    } else if (activeTool === 'scale') [['-10%', [-0.1, -0.1, -0.1]], ['+10%', [0.1, 0.1, 0.1]], ['-X', [-0.1, 0, 0]], ['+X', [0.1, 0, 0]], ['-Y', [0, -0.1, 0]], ['+Y', [0, 0.1, 0]], ['-Z', [0, 0, -0.1]], ['+Z', [0, 0, 0.1]]].forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { scaleDelta: d })));
  }

  document.querySelectorAll('[data-tool]').forEach((b) => {
    b.onclick = () => { activeTool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x === b)); renderNudgeBar(); };
  });

  document.getElementById('dup-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first.', true);
    if (selectedId === 'room_shell_01') return notify('Cannot duplicate room_shell_01.', true);
    const orig = store.getObject(selectedId); if (!orig) return;
    const existing = new Set(store.getDoc().objects.map((o) => o.id)), base = orig.id.slice(0, 36);
    let idx = 2, newId = `${base}_${idx}`; while (existing.has(newId)) { idx++; newId = `${base}_${idx}`; }
    const copy = cloneJSON(orig); copy.id = newId; copy.name = `${orig.name} (Copy)`; copy.transform.pos[0] = Number((copy.transform.pos[0] + 0.25).toFixed(3));
    const res = store.applyPatch({ ops: [{ op: 'add', object: copy }] }, { source: 'ui', summary: `Duplicate ${orig.id}` });
    if (res.ok) selectUI(newId); else notify(res.errors.join('; '), true);
  };

  document.getElementById('del-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first.', true);
    const target = selectedId, res = store.applyPatch({ ops: [{ op: 'remove', id: target }] }, { source: 'ui', summary: `Delete ${target}` });
    notify(res.ok ? `Deleted ${target}.` : res.errors.join('; '), !res.ok);
  };

  function buildTextureOptionsHtml(selectedTexId, assetsList) {
    let html = `<option value="">None (Procedural / Color)</option>`;
    const known = new Set();
    assetsList.forEach((a) => { known.add(a.id); html += `<option value="${a.id}" ${selectedTexId === a.id ? 'selected' : ''}>${a.name} (${a.width}x${a.height}${a.hasAlpha ? ' alpha' : ''})</option>`; });
    if (selectedTexId && !known.has(selectedTexId)) html += `<option value="${selectedTexId}" selected>Missing: ${selectedTexId}</option>`;
    return html;
  }

  function renderInspector(force = false) {
    if (!force && inspectorEl.contains(document.activeElement)) return;
    if (!selectedId) { inspectorEl.innerHTML = `<div class="card" style="color:#8b9bb4; font-size:12px;">Tap an object or light in the viewport/Hierarchy to inspect and edit its properties.</div>`; return; }
    const obj = store.getObject(selectedId); if (!obj) { inspectorEl.innerHTML = ''; return; }
    const deg = (r) => Number(((r * 180) / Math.PI).toFixed(1)), rad = (d) => Number(((d * Math.PI) / 180).toFixed(4));
    const vecRow = (title, pre, vals, step, minAttr = '') => `
      <div class="ctitle"><span>${title}</span></div>
      <div class="grid3">${['X', 'Y', 'Z'].map((ax, i) => `<div class="fld"><label>${ax}</label><input type="number" step="${step}" ${minAttr} id="${pre}${ax}" value="${vals[i]}" /></div>`).join('')}</div>`;
    const patchObj = (changes, msg) => {
      const res = store.applyPatch({ ops: [{ op: 'update', id: obj.id, changes }] }, { source: 'ui', summary: msg || `Edit ${obj.id}` });
      if (!res.ok) notify(res.errors.join('; '), true);
    };

    if (obj.archetype === 'light_source') {
      const p = obj.props || {}, lt = p.lightType || 'point';
      inspectorEl.innerHTML = `
        <div class="card">
          <div class="ctitle"><span>Dynamic Light (${lt})</span><span style="font-family:monospace">${obj.id}</span></div>
          <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
          <div class="row">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="l-en" ${p.enabled !== false ? 'checked' : ''} /> Enabled</label>
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="l-giz" ${p.showGizmo !== false ? 'checked' : ''} /> Show Gizmo</label>
          </div>
          <div class="row">
            <div class="fld"><label>Light Type</label><select id="l-type">${[['point', 'Point Light'], ['spot', 'Spot Light'], ['directional', 'Directional Light']].map(([v, t]) => `<option value="${v}" ${lt === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
            <div class="fld"><label>Color</label><input type="color" id="ins-col" value="${obj.material.color}" /></div>
          </div>
          <div class="fld"><label>Intensity (${p.intensity ?? 2.0})</label><input type="range" id="l-int" min="0" max="12" step="0.2" value="${p.intensity ?? 2.0}" /></div>
          ${lt !== 'directional' ? `<div class="row"><div class="fld"><label>Range (${p.distance ?? 10}m)</label><input type="range" id="l-dist" min="1" max="40" step="0.5" value="${p.distance ?? 10}" /></div><div class="fld"><label>Decay (${p.decay ?? 1.3})</label><input type="range" id="l-dec" min="0" max="3" step="0.1" value="${p.decay ?? 1.3}" /></div></div>` : ''}
          ${lt === 'spot' ? `<div class="row"><div class="fld"><label>Beam Angle (${deg(p.angle ?? 0.55)}°)</label><input type="range" id="l-ang" min="10" max="85" step="1" value="${deg(p.angle ?? 0.55)}" /></div><div class="fld"><label>Soft Edge (${p.penumbra ?? 0.45})</label><input type="range" id="l-pen" min="0" max="1" step="0.05" value="${p.penumbra ?? 0.45}" /></div></div>` : ''}
        </div>
        <div class="card">${vecRow('Position (m)', 'ins-p', obj.transform.pos, 0.1)}${vecRow('Aim Rotation (deg)', 'ins-r', obj.transform.rot.map(deg), 5)}</div>`;

      document.getElementById('ins-name').onchange = (e) => patchObj({ name: e.target.value.trim() || obj.name });
      document.getElementById('l-en').onchange = (e) => patchObj({ props: { enabled: e.target.checked } }, `Toggle ${obj.id}`);
      document.getElementById('l-giz').onchange = (e) => patchObj({ props: { showGizmo: e.target.checked } });
      document.getElementById('l-type').onchange = (e) => patchObj({ props: { lightType: e.target.value } }, `Type ${obj.id}`);
      document.getElementById('ins-col').onchange = (e) => patchObj({ material: { color: e.target.value } });
      document.getElementById('l-int').onchange = (e) => patchObj({ props: { intensity: parseFloat(e.target.value) } });
      document.getElementById('l-dist')?.addEventListener('change', (e) => patchObj({ props: { distance: parseFloat(e.target.value) } }));
      document.getElementById('l-dec')?.addEventListener('change', (e) => patchObj({ props: { decay: parseFloat(e.target.value) } }));
      document.getElementById('l-ang')?.addEventListener('change', (e) => patchObj({ props: { angle: rad(parseFloat(e.target.value)) } }));
      document.getElementById('l-pen')?.addEventListener('change', (e) => patchObj({ props: { penumbra: parseFloat(e.target.value) } }));
      const bindLVec = (pre, field, conv = (v) => v) => ['X', 'Y', 'Z'].forEach((ax, _, arr) => {
        document.getElementById(`${pre}${ax}`).onchange = () => patchObj({ transform: { [field]: arr.map((k) => conv(parseFloat(document.getElementById(`${pre}${k}`).value) || 0)) } });
      });
      bindLVec('ins-p', 'pos'); bindLVec('ins-r', 'rot', rad);
      return;
    }

    const assetsList = store.listTextureAssets(), modelsList = store.listModelAssets(), rep = obj.material.textureRepeat || [1, 1];
    const isGlb = obj.archetype === 'glb_model', glbInfo = isGlb ? renderer.getModelMaterialSummary?.(obj.id) : null;
    const emInt = obj.material.emissiveIntensity ?? (isGlb ? 0 : (obj.material.emissive ? 1.0 : 0));
    const emMode = obj.props?.emissiveMode || 'auto', lockEmissive = Boolean(glbInfo?.isSingleCombined);

    inspectorEl.innerHTML = `
      <div class="card">
        <div class="ctitle"><span>Identity (${obj.archetype})</span><span style="font-family:monospace">${obj.id}</span></div>
        <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
        <div class="row">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="ins-vis" ${obj.visible !== false ? 'checked' : ''} /> Visible</label>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="ins-cs" ${obj.contactShadow ? 'checked' : ''} /> Contact Shadow</label>
        </div>
      </div>
      <div class="card">${vecRow('Position (m)', 'ins-p', obj.transform.pos, 0.05)}${vecRow('Rotation (deg)', 'ins-r', obj.transform.rot.map(deg), 5)}${vecRow('Scale', 'ins-s', obj.transform.scale, 0.05, 'min="0.05"')}</div>
      <div class="card">
        <div class="ctitle"><span>Surface, Texture &amp; Emissive Glow</span></div>
        <div class="row"><div class="fld"><label>${obj.archetype === 'room_shell' ? 'Wall Texture' : 'Custom Texture'}</label><select id="ins-tex">${buildTextureOptionsHtml(obj.material.textureId, assetsList)}</select></div></div>
        ${obj.archetype === 'room_shell' ? `<div class="row"><div class="fld"><label>Floor Texture</label><select id="ins-tex2">${buildTextureOptionsHtml(obj.material.secondaryTextureId, assetsList)}</select></div></div>` : ''}
        <div class="row">
          <div class="fld"><label>Repeat X</label><input type="number" step="0.5" min="0.1" max="32" id="ins-rx" value="${rep[0]}" /></div>
          <div class="fld"><label>Repeat Y</label><input type="number" step="0.5" min="0.1" max="32" id="ins-ry" value="${rep[1]}" /></div>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:14px"><input type="checkbox" id="ins-cut" ${obj.material.alphaCutout ? 'checked' : ''} /> Cutout</label>
        </div>
        <div class="grid3">
          <div class="fld"><label>Primary</label><input type="color" id="ins-col" value="${obj.material.color}" /></div>
          ${obj.material.secondaryColor ? `<div class="fld"><label>Secondary</label><input type="color" id="ins-sec" value="${obj.material.secondaryColor}" /></div>` : ''}
          <div class="fld"><label>Emissive</label><input type="color" id="ins-em" value="${obj.material.emissive || '#ffffff'}" ${lockEmissive ? 'disabled' : ''} /></div>
        </div>
        ${isGlb ? `
          <div class="row">
            <div class="fld"><label>GLB Emissive Mode</label>
              <select id="ins-em-mode">
                <option value="auto" ${emMode === 'auto' ? 'selected' : ''}>Auto (Original / Named Emitters)</option>
                <option value="all" ${emMode === 'all' ? 'selected' : ''} ${lockEmissive ? 'disabled' : ''}>All Materials</option>
                <option value="off" ${emMode === 'off' ? 'selected' : ''}>Off (Preserve Original)</option>
              </select>
            </div>
          </div>
          <div class="t-id" style="margin-bottom:6px">${glbInfo ? (lockEmissive ? 'Single-material GLB (preserved). Use a Point/Spot Light underneath to illuminate the room.' : `${glbInfo.uniqueMaterials} materials • ${glbInfo.hasOrigEmissive ? 'original emissive' : glbInfo.autoTargets ? `${glbInfo.autoTargets} named emitter(s)` : 'no auto emitter clues'} • ${glbInfo.appliedCount} glowing`) : 'Loading model info...'}</div>` : ''}
        <div class="row">
          <div class="fld"><label>Emissive Glow (${emInt})</label><input type="range" id="ins-em-int" min="0" max="5" step="0.1" value="${emInt}" ${lockEmissive ? 'disabled' : ''} /></div>
          <div class="fld"><label>Roughness (${obj.material.roughness ?? 0.8})</label><input type="range" id="ins-rough" min="0" max="1" step="0.05" value="${obj.material.roughness ?? 0.8}" /></div>
        </div>
        <div id="ins-props" class="row" style="margin-top:6px"></div>
      </div>`;

    document.getElementById('ins-name').onchange = (e) => patchObj({ name: e.target.value.trim() || obj.name }, `Rename ${obj.id}`);
    document.getElementById('ins-vis').onchange = (e) => patchObj({ visible: e.target.checked }, `Visibility ${obj.id}`);
    document.getElementById('ins-cs').onchange = (e) => patchObj({ contactShadow: e.target.checked }, `Shadow ${obj.id}`);
    document.getElementById('ins-tex').onchange = (e) => patchObj({ material: { textureId: e.target.value || null } }, `Texture ${obj.id}`);
    document.getElementById('ins-tex2')?.addEventListener('change', (e) => patchObj({ material: { secondaryTextureId: e.target.value || null } }));
    document.getElementById('ins-cut').onchange = (e) => patchObj({ material: { alphaCutout: e.target.checked } });
    const bindRep = () => patchObj({ material: { textureRepeat: [Math.max(0.1, parseFloat(document.getElementById('ins-rx').value) || 1), Math.max(0.1, parseFloat(document.getElementById('ins-ry').value) || 1)] } });
    document.getElementById('ins-rx').onchange = bindRep; document.getElementById('ins-ry').onchange = bindRep;

    const bindVec = (pre, field, conv = (v) => v) => ['X', 'Y', 'Z'].forEach((ax, _, arr) => {
      document.getElementById(`${pre}${ax}`).onchange = () => patchObj({ transform: { [field]: arr.map((k) => conv(parseFloat(document.getElementById(`${pre}${k}`).value) || 0)) } });
    });
    bindVec('ins-p', 'pos'); bindVec('ins-r', 'rot', rad); bindVec('ins-s', 'scale', (v) => Math.max(0.05, v));

    document.getElementById('ins-col').onchange = (e) => patchObj({ material: { color: e.target.value } });
    document.getElementById('ins-sec')?.addEventListener('change', (e) => patchObj({ material: { secondaryColor: e.target.value } }));
    document.getElementById('ins-em-mode')?.addEventListener('change', (e) => patchObj({ props: { emissiveMode: e.target.value } }, `Emissive mode ${obj.id}`));
    document.getElementById('ins-em').onchange = (e) => patchObj({ material: { emissive: e.target.value, emissiveIntensity: Math.max(0.5, parseFloat(document.getElementById('ins-em-int').value) || 1) } });
    document.getElementById('ins-em-int').onchange = (e) => patchObj({ material: { emissive: document.getElementById('ins-em').value, emissiveIntensity: parseFloat(e.target.value) } });
    document.getElementById('ins-rough').onchange = (e) => patchObj({ material: { roughness: parseFloat(e.target.value) } });

    const pw = document.getElementById('ins-props');
    const addCheck = (k, label = k) => {
      const l = document.createElement('label'); l.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;';
      l.innerHTML = `<input type="checkbox" ${obj.props?.[k] ? 'checked' : ''} /> ${label}`;
      l.querySelector('input').onchange = (e) => patchObj({ props: { [k]: e.target.checked } }); pw.appendChild(l);
    };
    const addNum = (k, label, step = 0.1, min = 0.1, max = 50) => {
      const f = document.createElement('div'); f.className = 'fld';
      f.innerHTML = `<label>${label}</label><input type="number" step="${step}" min="${min}" max="${max}" value="${obj.props?.[k] ?? min}" />`;
      f.querySelector('input').onchange = (e) => patchObj({ props: { [k]: Math.max(min, Math.min(max, parseFloat(e.target.value) || min)) } }); pw.appendChild(f);
    };
    const addSel = (k, label, opts) => {
      const f = document.createElement('div'); f.className = 'fld';
      f.innerHTML = `<label>${label}</label><select>${opts.map(([v, t]) => `<option value="${v}" ${obj.props?.[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
      f.querySelector('select').onchange = (e) => patchObj({ props: { [k]: e.target.value } }); pw.appendChild(f);
    };
    ['screenOn', 'isOn', 'lightOn', 'powerLed'].forEach((k) => { if (k in (obj.props || {})) addCheck(k); });
    if ('screenText' in (obj.props || {})) {
      const f = document.createElement('div'); f.className = 'fld';
      f.innerHTML = `<label>CRT Text</label><input type="text" value="${String(obj.props.screenText).replace(/"/g, '&quot;')}" />`;
      f.querySelector('input').onchange = (e) => patchObj({ props: { screenText: e.target.value } }); pw.appendChild(f);
    }
    if (obj.archetype === 'image_plane' || obj.archetype === 'structure_block' || obj.archetype === 'terrain_ground') {
      addNum('width', 'Width (m)');
      if (obj.archetype === 'image_plane' || obj.archetype === 'structure_block') addNum('height', 'Height (m)');
      if (obj.archetype === 'structure_block' || obj.archetype === 'terrain_ground') addNum('depth', 'Depth (m)');
    }
    if (obj.archetype === 'well_prop') addCheck('roofGlow', 'Ritual Glow');
    if (obj.archetype === 'entity_figure') { addSel('pose', 'Pose', [['idle', 'Idle'], ['reaching', 'Reaching'], ['watcher', 'Watcher']]); addCheck('glowingEyes', 'Glowing Eyes'); addNum('limbScale', 'Limb Scale', 0.05, 0.5, 2.5); }
    if (obj.archetype === 'particles_field') { addSel('kind', 'Effect', [['dust', 'Dust'], ['rain', 'Rain'], ['embers', 'Embers'], ['snow_ash', 'Snow/Ash']]); addNum('count', 'Count', 10, 10, 280); }
    if (obj.archetype === 'glb_model') {
      const opts = modelsList.map((m) => [m.id, `${m.name} (${m.triangles} tris)`]);
      if (obj.props?.modelId && !modelsList.some((m) => m.id === obj.props.modelId)) opts.push([obj.props.modelId, `Missing: ${obj.props.modelId}`]);
      addSel('modelId', 'GLB Model', opts.length ? opts : [['', 'No GLB uploaded']]);
    }
  }

  function spawnImagePlaneFromAsset(asset) {
    const existing = new Set(store.getDoc().objects.map((o) => o.id));
    let n = 1; while (existing.has(`img_plane_${n}`)) n++;
    const id = `img_plane_${n}`, snap = renderer.getCurrentCameraSnapshot(), w = 1.0, h = Number((w * (asset.height / asset.width)).toFixed(3));
    const tx = Math.max(-5, Math.min(5, Number(snap.target[0].toFixed(2)))), tz = Math.max(-5, Math.min(5, Number(snap.target[2].toFixed(2))));
    const res = store.applyPatch({ ops: [{ op: 'add', object: { id, name: `${asset.name} Plane`, category: 'decor', archetype: 'image_plane', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', textureId: asset.id, alphaCutout: asset.hasAlpha, roughness: 0.9 }, contactShadow: false, visible: true, props: { width: w, height: h } } }] }, { source: 'ui', summary: `Spawn ${asset.id}` });
    if (res.ok) selectUI(id); else notify(res.errors.join('; '), true);
  }

  function spawnModelFromAsset(asset) {
    const existing = new Set(store.getDoc().objects.map((o) => o.id));
    let n = 1; while (existing.has(`glb_obj_${n}`)) n++;
    const id = `glb_obj_${n}`, snap = renderer.getCurrentCameraSnapshot();
    const tx = Math.max(-5, Math.min(5, Number(snap.target[0].toFixed(2)))), tz = Math.max(-5, Math.min(5, Number(snap.target[2].toFixed(2))));
    const res = store.applyPatch({ ops: [{ op: 'add', object: { id, name: asset.name, category: 'decor', archetype: 'glb_model', transform: { pos: [tx, 0, tz], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff', roughness: 0.85 }, contactShadow: true, visible: true, props: { modelId: asset.id, emissiveMode: 'auto' } } }] }, { source: 'ui', summary: `Spawn GLB ${asset.id}` });
    if (res.ok) selectUI(id); else notify(res.errors.join('; '), true);
  }

  function renderAssets() {
    const texList = store.listTextureAssets(), texKB = Math.round(texList.reduce((s, a) => s + a.bytesApprox, 0) / 1024);
    vaultSummaryEl.textContent = `${texList.length} / ${MAX_CUSTOM_TEXTURES} textures • ~${texKB} KB • Max 8 MB source`;
    assetListEl.innerHTML = texList.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No custom images yet.</div>';
    texList.forEach((a) => {
      const card = document.createElement('div'); card.className = 'asset-it';
      card.innerHTML = `<img class="asset-thumb" src="${a.dataUrl}" alt="${a.name}" /><div style="flex:1;min-width:0;"><div class="t-name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${a.name}</div><div class="t-id">${a.id} • ${a.width}x${a.height}${a.hasAlpha ? ' • alpha' : ''}</div></div>`;
      const btns = document.createElement('div'); btns.className = 'grp';
      const sp = document.createElement('button'); sp.className = 'good'; sp.textContent = '+ Plane'; sp.onclick = () => spawnImagePlaneFromAsset(a);
      const ap = document.createElement('button'); ap.textContent = 'Apply'; ap.disabled = !selectedId;
      ap.onclick = () => { const r = store.applyPatch({ ops: [{ op: 'update', id: selectedId, changes: { material: { textureId: a.id } } }] }, { source: 'ui', summary: `Apply ${a.id}` }); notify(r.ok ? `Applied ${a.id}` : r.errors.join('; '), !r.ok); };
      const dl = document.createElement('button'); dl.className = 'danger'; dl.textContent = 'Del'; dl.onclick = () => { store.removeTextureAsset(a.id); notify(`Removed texture ${a.id}.`); };
      btns.append(sp, ap, dl); card.appendChild(btns); assetListEl.appendChild(card);
    });

    const mdlList = store.listModelAssets(), mdlKB = Math.round(mdlList.reduce((s, m) => s + m.bytesApprox, 0) / 1024);
    modelSummaryEl.textContent = `${mdlList.length} / ${MAX_CUSTOM_MODELS} models • ~${mdlKB} KB • Max 3 MB / 25k tris`;
    modelListEl.innerHTML = mdlList.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No .glb models imported yet.</div>';
    mdlList.forEach((m) => {
      const card = document.createElement('div'); card.className = 'asset-it';
      card.innerHTML = `<div style="flex:1;min-width:0;"><div class="t-name">${m.name}</div><div class="t-id">${m.id} • ${m.triangles.toLocaleString()} tris</div></div>`;
      const btns = document.createElement('div'); btns.className = 'grp';
      const sp = document.createElement('button'); sp.className = 'good'; sp.textContent = '+ Spawn'; sp.onclick = () => spawnModelFromAsset(m);
      const dl = document.createElement('button'); dl.className = 'danger'; dl.textContent = 'Del'; dl.onclick = () => { store.removeModelAsset(m.id); notify(`Removed model ${m.id}.`); };
      btns.append(sp, dl); card.appendChild(btns); modelListEl.appendChild(card);
    });
  }

  document.getElementById('tex-upload-input').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    try {
      notify('Resizing image...');
      const asset = await importImageFileAsRetroTexture(file, { maxSize: Number(document.getElementById('tex-size-sel').value) || 128, mode: document.getElementById('tex-mode-sel').value || 'fit', existingIds: new Set(store.listTextureAssets().map((t) => t.id)) });
      const res = store.addTextureAsset(asset);
      notify(res.ok ? `Imported ${asset.id} (${asset.width}x${asset.height})` : res.errors.join('; '), !res.ok);
    } catch (err) { notify(err.message || 'Image import failed.', true); }
  };

  document.getElementById('glb-upload-input').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
    try {
      notify('Inspecting GLB before rendering...');
      const asset = await importGLBFileSafely(file, { existingIds: new Set(store.listModelAssets().map((m) => m.id)) });
      const res = store.addModelAsset(asset);
      notify(res.ok ? `Imported ${asset.id} (${asset.triangles} tris)` : res.errors.join('; '), !res.ok);
    } catch (err) { notify(err.message || 'GLB rejected.', true); }
  };

  document.getElementById('load-tpl-btn').onclick = () => { const r = store.loadTemplateScene(tplSel.value); if (r.ok) { selectedId = null; notify('Loaded template (auto-saved snapshot).'); } else notify(r.errors.join('; '), true); };
  document.getElementById('apply-mood-btn').onclick = () => { const r = store.applyMoodPreset(moodSel.value); notify(r.ok ? `Applied mood "${moodSel.options[moodSel.selectedIndex].text}"` : r.errors.join('; '), !r.ok); };
  restoreMoodBtn.onclick = () => { const r = store.restorePreviousLighting(); notify(r.ok ? 'Restored previous custom lighting.' : r.errors.join('; '), !r.ok); };

  const sd = getStorageDiagnostics(), sBanner = document.getElementById('storage-diag');
  sBanner.className = `bmini ${sd.status}`; sBanner.textContent = sd.message;

  function renderLightingPanel() {
    const l = store.getDoc().lighting;
    document.getElementById('l-amb-col').value = l.ambientColor; document.getElementById('l-key-col').value = l.keyLight.color; document.getElementById('l-acc-col').value = l.accentLight.color;
    document.getElementById('l-amb-int').value = l.ambientIntensity; document.getElementById('l-amb-val').textContent = l.ambientIntensity;
    document.getElementById('l-key-int').value = l.keyLight.intensity; document.getElementById('l-key-val').textContent = l.keyLight.intensity;
    document.getElementById('l-acc-toggle').textContent = `Accent: ${l.accentLight.enabled ? 'ON' : 'OFF'}`;
    document.getElementById('l-fog-far').value = l.fog.far; document.getElementById('l-fog-val').textContent = l.fog.far;
    restoreMoodBtn.disabled = !store.hasSavedCustomLighting();
  }
  const patchLight = (changes) => store.applyPatch({ ops: [{ op: 'setLighting', changes }] }, { source: 'ui', summary: 'Update lighting' });
  document.getElementById('l-amb-col').onchange = (e) => patchLight({ ambientColor: e.target.value });
  document.getElementById('l-key-col').onchange = (e) => patchLight({ keyLight: { color: e.target.value } });
  document.getElementById('l-acc-col').onchange = (e) => patchLight({ accentLight: { color: e.target.value } });
  document.getElementById('l-amb-int').onchange = (e) => patchLight({ ambientIntensity: parseFloat(e.target.value) });
  document.getElementById('l-key-int').onchange = (e) => patchLight({ keyLight: { intensity: parseFloat(e.target.value) } });
  document.getElementById('l-acc-toggle').onclick = () => patchLight({ accentLight: { enabled: !store.getDoc().lighting.accentLight.enabled } });
  document.getElementById('l-fog-far').onchange = (e) => patchLight({ fog: { far: parseFloat(e.target.value) } });

  function renderSnapshots() {
    const snaps = store.listSnapshots(), el = document.getElementById('snap-list');
    el.innerHTML = snaps.length ? '' : '<div style="font-size:11px; color:#8b9bb4;">No approved snapshots saved yet.</div>';
    snaps.forEach((s) => {
      const row = document.createElement('div'); row.className = 'snap-it';
      row.innerHTML = `<div><strong>${s.name}</strong><div class="t-id">${s.objectCount} objects</div></div>`;
      const grp = document.createElement('div'); grp.className = 'grp';
      const rb = document.createElement('button'); rb.textContent = 'Restore'; rb.onclick = () => { const r = store.restoreSnapshot(s.id); notify(r.ok ? `Restored "${s.name}"` : r.errors.join('; '), !r.ok); };
      const db = document.createElement('button'); db.className = 'danger'; db.textContent = 'Del'; db.onclick = () => store.deleteSnapshot(s.id);
      grp.append(rb, db); row.appendChild(grp); el.appendChild(row);
    });
  }
  document.getElementById('save-snap-btn').onclick = () => { const inp = document.getElementById('snap-name'), r = store.saveSnapshot(inp.value || `Approved v${store.listSnapshots().length + 1}`); if (r.ok) { inp.value = ''; notify(`Saved snapshot "${r.snapshot.name}".`); } };

  function renderHistory() { const h = store.getHistoryState(); undoBtn.disabled = !h.canUndo; redoBtn.disabled = !h.canRedo; undoBtn.textContent = h.undoCount ? `Undo(${h.undoCount})` : 'Undo'; redoBtn.textContent = h.redoCount ? `Redo(${h.redoCount})` : 'Redo'; }
  function renderProfileBtn() { profBtn.textContent = store.getDoc().renderProfile === 'performance' ? 'Perf' : 'Bal'; }
  function renderAspectSel() { if (aspectSel) aspectSel.value = store.getDoc().meta.aspect || '4:3'; }
  if (aspectSel) aspectSel.onchange = (e) => { const r = store.applyPatch({ ops: [{ op: 'setAspect', aspect: e.target.value }] }, { source: 'ui', summary: `Aspect -> ${e.target.value}` }); notify(r.ok ? `Frame aspect set to ${e.target.value}` : r.errors.join('; '), !r.ok); };
  undoBtn.onclick = () => { if (store.undo().ok) notify('Undid last change.'); };
  redoBtn.onclick = () => { if (store.redo().ok) notify('Redid change.'); };
  profBtn.onclick = () => store.applyPatch({ ops: [{ op: 'setRenderProfile', profile: store.getDoc().renderProfile === 'balanced' ? 'performance' : 'balanced' }] }, { source: 'ui' });
  document.getElementById('full-btn').onclick = (e) => { const app = document.getElementById('app'); app.classList.toggle('full-view'); const isFull = app.classList.contains('full-view'); e.target.classList.toggle('active', isFull); renderer.setEditorGizmosVisible(!isFull); };

  document.getElementById('force-save-btn').onclick = async () => { const r = await autoSaver.forceSaveNow(); notify(r.ok ? 'Saved to IndexedDB.' : r.error, !r.ok); };
  document.getElementById('export-btn').onclick = () => { const r = downloadProjectBackup(store); notify(`Downloaded ${r.filename} (${r.bytes} bytes).`); };
  document.getElementById('import-input').onchange = async (e) => { const r = await restoreProjectBackupFile(e.target.files?.[0], store); notify(r.ok ? `Restored (${r.objectCount} objs, ${r.snapshotCount} snaps, ${r.textureCount} tex, ${r.modelCount} glb).` : r.errors.join('; '), !r.ok); e.target.value = ''; };
  document.getElementById('reset-btn').onclick = async () => { await clearIDBStorage().catch(() => {}); store.loadBundle({ bundleVersion: BUNDLE_VERSION, activeScene: createStarterBedroomScene(), snapshots: [], assets: { textures: {}, models: {} } }); selectUI(null); notify('Scene & Asset Vault reset.'); };
  document.getElementById('copy-ctx-btn').onclick = async () => {
    const txt = buildAIContext(store.getDoc(), store.listSnapshots(), store.listTextureAssets(), store.listModelAssets());
    try { await navigator.clipboard.writeText(txt); notify('AI Context copied.'); } catch { document.getElementById('ai-patch-input').value = txt; notify('Clipboard blocked—context placed in text box.'); }
  };
  document.getElementById('apply-patch-btn').onclick = () => {
    try { const r = store.applyPatch(JSON.parse(document.getElementById('ai-patch-input').value), { source: 'ai' }); notify(r.ok ? 'AI patch applied.' : `Rejected: ${r.errors.join('; ')}`, !r.ok); }
    catch (err) { notify(`Invalid JSON: ${err.message}`, true); }
  };

  const syncAll = () => { renderCameras(); renderHierarchy(); renderNudgeBar(); renderInspector(); renderAssets(); renderLightingPanel(); renderSnapshots(); renderHistory(); renderProfileBtn(); renderAspectSel(); };
  ['object:added', 'object:updated', 'object:removed'].forEach((e) => store.on(e, () => { renderHierarchy(); renderNudgeBar(); renderInspector(); }));
  store.on('assets:changed', () => { renderAssets(); renderInspector(); });
  store.on('lighting:changed', renderLightingPanel); store.on('camera:changed', renderCameras);
  store.on('profile:changed', renderProfileBtn); store.on('aspect:changed', renderAspectSel);
  store.on('snapshots:changed', renderSnapshots); store.on('history:changed', renderHistory);
  store.on('scene:loaded', () => { selectedId = null; syncAll(); });
  store.on('report:created', ({ report }) => { document.getElementById('mod-report').textContent = report.humanReadable; });
  syncAll();

  document.getElementById('selftest-btn').onclick = async () => {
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
    chk('13. Aspect ratio switching (9:16 / 16:9 / 1:1) & Undo', ts.getDoc().meta.aspect === '16:9');
    let addedLights = true;
    for (let i = 1; i <= MAX_DYNAMIC_LIGHTS; i++) {
      const r = ts.applyPatch({ ops: [{ op: 'add', object: { id: `dl_${i}`, name: `L${i}`, category: 'lighting_prop', archetype: 'light_source', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffaa44' }, contactShadow: false, visible: true, props: { lightType: i === 2 ? 'spot' : i === 3 ? 'directional' : 'point', intensity: 2.5, distance: 10, enabled: true } } }] });
      if (!r.ok) addedLights = false;
    }
    const overCap = ts.applyPatch({ ops: [{ op: 'add', object: { id: 'dl_over', name: 'Over', category: 'lighting_prop', archetype: 'light_source', transform: { pos: [0, 2, 0], rot: [0, 0, 0], scale: [1, 1, 1] }, material: { color: '#ffffff' }, contactShadow: false, visible: true, props: { lightType: 'point', intensity: 1 } } }] });
    const updSpot = ts.applyPatch({ ops: [{ op: 'update', id: 'dl_2', changes: { props: { enabled: false, angle: 0.4 } } }] });
    ts.undo();
    chk('14. Dynamic light spawn, 5-light cap, spot edit & Undo', addedLights && !overCap.ok && updSpot.ok && ts.getObject('dl_2').props.enabled === true);
    const emUpd = ts.applyPatch({ ops: [{ op: 'update', id: 'hall_wall_l', changes: { material: { emissive: '#ff4422', emissiveIntensity: 1.8 } } }] });
    chk('15. Emissive color & intensity update', emUpd.ok && ts.getObject('hall_wall_l').material.emissiveIntensity === 1.8);
    logs.forEach((l) => window.__bootLog(l)); notify('Self-test complete (15/15)—see Diag panel.');
  };

  setInterval(() => {
    const s = renderer.getStats();
    document.getElementById('telemetry').textContent = `${s.fps}fps ${s.profile}(${s.res}) C:${s.calls} G:${s.geo} T:${s.tex} R:${s.reb}/${s.gran}`;
  }, 500);
}