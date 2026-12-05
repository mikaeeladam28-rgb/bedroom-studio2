// src/ui.js
import { ALLOWED_CATEGORIES, BUNDLE_VERSION } from './schema.js';
import { createStarterBedroomScene } from './bedroomPreset.js';
import { SceneStore } from './store.js';
import {
  getStorageDiagnostics,
  saveBundleToIDB,
  loadBundleFromIDB,
  clearIDBStorage,
  attachAutoSave,
  downloadProjectBackup,
  restoreProjectBackupFile,
  buildAIContext
} from './storage.js';
import { RetroSceneRenderer } from './renderer.js';

const cloneJSON = (d) => JSON.parse(JSON.stringify(d));

export async function bootStudio() {
  window.__setStage('Stage 3/5: Loading SceneStore & IndexedDB...');
  const store = new SceneStore(createStarterBedroomScene());

  try {
    const prev = await loadBundleFromIDB();
    if (prev.found) {
      store.loadBundle(prev.bundle);
      window.__bootLog(`Restored auto-saved session (${prev.savedAt})`);
    }
  } catch (e) {
    window.__bootLog('IDB boot load skipped: ' + e.message);
  }

  const savePill = document.getElementById('save-pill');
  const autoSaver = attachAutoSave(store, {
    debounceMs: 250,
    onStatus: ({ state }) => {
      savePill.className = `pill ${state}`;
      savePill.textContent = state === 'saved' ? 'Saved' : state === 'pending' ? 'Saving...' : 'Save Err';
    }
  });

  const toastEl = document.getElementById('toast');
  const notify = (msg, isErr = false) => {
    toastEl.textContent = msg;
    toastEl.style.color = isErr ? '#ff7b72' : '#a5d6ff';
  };

  let selectedId = null;
  let activeTool = 'select';

  window.__setStage('Stage 4/5: Starting Retro 3D Renderer...');
  const renderer = new RetroSceneRenderer({
    container: document.getElementById('viewport'),
    store,
    onSelectObject: (id) => selectUI(id, { fromCanvas: true }),
    onContextLost: (lost) => notify(lost ? 'WebGL context lost—waiting...' : 'WebGL context restored.', lost),
    onError: (err) => window.__bootFail('Renderer Error', err.message || String(err)),
    onFirstFrame: () => {
      window.__setStage('Stage 5/5: Active');
      window.__bootSuccess();
    }
  });

  const hierarchyEl = document.getElementById('hierarchy-list');
  const treeFilterEl = document.getElementById('tree-filter');
  const inspectorEl = document.getElementById('inspector-content');
  const nudgeBarEl = document.getElementById('nudge-bar');
  const camBtnsEl = document.getElementById('cam-buttons');
  const undoBtn = document.getElementById('undo-btn');
  const redoBtn = document.getElementById('redo-btn');
  const profBtn = document.getElementById('prof-btn');

  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${b.dataset.tab}`));
    };
  });

  function selectUI(id, { fromCanvas = false } = {}) {
    selectedId = id;
    if (!fromCanvas) renderer.selectObject(id, { notify: false });
    renderHierarchy();
    renderNudgeBar();
    renderInspector(true);
    if (id) {
      const o = store.getObject(id);
      if (o) notify(`Selected: ${o.name} (${o.id})`);
    } else {
      notify('Selection cleared.');
    }
  }

  function renderCameras() {
    const cams = store.getDoc().cameras;
    camBtnsEl.innerHTML = '';
    Object.values(cams.presets).forEach((c) => {
      const b = document.createElement('button');
      b.textContent = c.label;
      if (c.id === cams.activeId) b.classList.add('active');
      b.onclick = () => store.applyPatch({ ops: [{ op: 'setCamera', cameraId: c.id, setActive: true }] }, { source: 'ui', summary: `Camera ${c.id}` });
      camBtnsEl.appendChild(b);
    });
  }

  document.getElementById('save-cam-btn').onclick = () => {
    const snap = renderer.getCurrentCameraSnapshot();
    const camId = `view_${Date.now().toString(36).slice(-4)}`;
    const cnt = Object.keys(store.getDoc().cameras.presets).length + 1;
    const res = store.applyPatch(
      { ops: [{ op: 'setCamera', cameraId: camId, setActive: true, camera: { id: camId, label: `View ${cnt}`, ...snap } }] },
      { source: 'ui', summary: `Saved view ${camId}` }
    );
    notify(res.ok ? `Saved camera "${camId}"` : res.errors.join('; '), !res.ok);
  };

  function renderHierarchy() {
    const doc = store.getDoc(), q = treeFilterEl.value.trim().toLowerCase(), groups = {};
    ALLOWED_CATEGORIES.forEach((c) => { groups[c] = []; });
    doc.objects.forEach((o) => {
      if (!q || o.name.toLowerCase().includes(q) || o.id.toLowerCase().includes(q)) (groups[o.category] ||= []).push(o);
    });
    hierarchyEl.innerHTML = '';
    Object.entries(groups).forEach(([cat, items]) => {
      if (!items.length) return;
      const hd = document.createElement('div');
      hd.className = 'cat-hd';
      hd.textContent = `${cat.replace('_', ' ')} (${items.length})`;
      hierarchyEl.appendChild(hd);
      items.forEach((o) => {
        const row = document.createElement('div');
        row.className = `tree-it${o.id === selectedId ? ' sel' : ''}${o.visible === false ? ' hid' : ''}`;
        row.innerHTML = `<div><div class="t-name">${o.name}</div><div class="t-id">${o.id} • ${o.archetype}</div></div>`;
        const vb = document.createElement('button');
        vb.className = 'vis-btn';
        vb.textContent = o.visible === false ? 'Hidden' : 'Shown';
        vb.onclick = (e) => {
          e.stopPropagation();
          store.applyPatch({ ops: [{ op: 'update', id: o.id, changes: { visible: o.visible === false } }] }, { source: 'ui', summary: `Toggle ${o.id}` });
        };
        row.appendChild(vb);
        row.onclick = () => selectUI(o.id);
        hierarchyEl.appendChild(row);
      });
    });
  }
  treeFilterEl.oninput = renderHierarchy;

  function renderNudgeBar() {
    if (activeTool === 'select' || !selectedId) {
      nudgeBarEl.classList.add('hidden');
      nudgeBarEl.innerHTML = '';
      return;
    }
    nudgeBarEl.classList.remove('hidden');
    nudgeBarEl.innerHTML = '';
    const addBtn = (lbl, fn) => {
      const b = document.createElement('button');
      b.textContent = lbl;
      b.onclick = fn;
      nudgeBarEl.appendChild(b);
    };
    const tag = document.createElement('span');
    tag.style.cssText = 'font-size:11px; color:#79c0ff; font-family:monospace; margin-right:4px;';
    tag.textContent = `${activeTool.toUpperCase()} (${selectedId}):`;
    nudgeBarEl.appendChild(tag);

    if (activeTool === 'move') {
      [['-X', [-0.1, 0, 0]], ['+X', [0.1, 0, 0]], ['-Y', [0, -0.1, 0]], ['+Y', [0, 0.1, 0]], ['-Z', [0, 0, -0.1]], ['+Z', [0, 0, 0.1]], ['-0.5X', [-0.5, 0, 0]], ['+0.5X', [0.5, 0, 0]]]
        .forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { posDelta: d })));
    } else if (activeTool === 'rotate') {
      const r15 = Number((Math.PI / 12).toFixed(4)), r45 = Number((Math.PI / 4).toFixed(4));
      [['-15°Y', [0, -r15, 0]], ['+15°Y', [0, r15, 0]], ['-45°Y', [0, -r45, 0]], ['+45°Y', [0, r45, 0]], ['-15°X', [-r15, 0, 0]], ['+15°X', [r15, 0, 0]]]
        .forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { rotDelta: d })));
    } else if (activeTool === 'scale') {
      [['-10%', [-0.1, -0.1, -0.1]], ['+10%', [0.1, 0.1, 0.1]], ['-X', [-0.1, 0, 0]], ['+X', [0.1, 0, 0]], ['-Y', [0, -0.1, 0]], ['+Y', [0, 0.1, 0]], ['-Z', [0, 0, -0.1]], ['+Z', [0, 0, 0.1]]]
        .forEach(([l, d]) => addBtn(l, () => store.nudgeObject(selectedId, { scaleDelta: d })));
    }
  }

  document.querySelectorAll('[data-tool]').forEach((b) => {
    b.onclick = () => {
      activeTool = b.dataset.tool;
      document.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x === b));
      renderNudgeBar();
    };
  });

  document.getElementById('dup-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first.', true);
    if (selectedId === 'room_shell_01') return notify('Cannot duplicate room_shell_01.', true);
    const orig = store.getObject(selectedId);
    if (!orig) return;
    const existing = new Set(store.getDoc().objects.map((o) => o.id)), base = orig.id.slice(0, 36);
    let idx = 2, newId = `${base}_${idx}`;
    while (existing.has(newId)) { idx++; newId = `${base}_${idx}`; }
    const copy = cloneJSON(orig);
    copy.id = newId;
    copy.name = `${orig.name} (Copy)`;
    copy.transform.pos[0] = Number((copy.transform.pos[0] + 0.25).toFixed(3));
    const res = store.applyPatch({ ops: [{ op: 'add', object: copy }] }, { source: 'ui', summary: `Duplicate ${orig.id}` });
    if (res.ok) selectUI(newId);
    else notify(res.errors.join('; '), true);
  };

  document.getElementById('del-btn').onclick = () => {
    if (!selectedId) return notify('Select an object first.', true);
    const target = selectedId;
    const res = store.applyPatch({ ops: [{ op: 'remove', id: target }] }, { source: 'ui', summary: `Delete ${target}` });
    notify(res.ok ? `Deleted ${target}.` : res.errors.join('; '), !res.ok);
  };

  function renderInspector(force = false) {
    if (!force && inspectorEl.contains(document.activeElement)) return;
    if (!selectedId) {
      inspectorEl.innerHTML = `<div class="card" style="color:#8b9bb4; font-size:12px;">Tap an object in the 3D viewport or Hierarchy to inspect and edit its properties.</div>`;
      return;
    }
    const obj = store.getObject(selectedId);
    if (!obj) { inspectorEl.innerHTML = ''; return; }
    const deg = (r) => Number(((r * 180) / Math.PI).toFixed(1));
    const rad = (d) => Number(((d * Math.PI) / 180).toFixed(4));
    const vecRow = (title, pre, vals, step, minAttr = '') => `
      <div class="ctitle"><span>${title}</span></div>
      <div class="grid3">
        ${['X', 'Y', 'Z'].map((ax, i) => `<div class="fld"><label>${ax}</label><input type="number" step="${step}" ${minAttr} id="${pre}${ax}" value="${vals[i]}" /></div>`).join('')}
      </div>`;
    const patchObj = (changes, msg) => {
      const res = store.applyPatch({ ops: [{ op: 'update', id: obj.id, changes }] }, { source: 'ui', summary: msg || `Edit ${obj.id}` });
      if (!res.ok) notify(res.errors.join('; '), true);
    };

    inspectorEl.innerHTML = `
      <div class="card">
        <div class="ctitle"><span>Identity (${obj.archetype})</span><span style="font-family:monospace">${obj.id}</span></div>
        <div class="row"><div class="fld"><label>Name</label><input type="text" id="ins-name" value="${obj.name.replace(/"/g, '&quot;')}" /></div></div>
        <div class="row">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox" id="ins-vis" ${obj.visible !== false ? 'checked' : ''} /> Visible</label>
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-left:12px"><input type="checkbox" id="ins-cs" ${obj.contactShadow ? 'checked' : ''} /> Contact Shadow</label>
        </div>
      </div>
      <div class="card">
        ${vecRow('Position (m)', 'ins-p', obj.transform.pos, 0.05)}
        ${vecRow('Rotation (deg)', 'ins-r', obj.transform.rot.map(deg), 5)}
        ${vecRow('Scale', 'ins-s', obj.transform.scale, 0.05, 'min="0.05"')}
      </div>
      <div class="card">
        <div class="ctitle"><span>Appearance &amp; Material</span></div>
        <div class="grid3">
          <div class="fld"><label>Primary</label><input type="color" id="ins-col" value="${obj.material.color}" /></div>
          ${obj.material.secondaryColor ? `<div class="fld"><label>Secondary</label><input type="color" id="ins-sec" value="${obj.material.secondaryColor}" /></div>` : ''}
          ${obj.material.emissive ? `<div class="fld"><label>Emissive</label><input type="color" id="ins-em" value="${obj.material.emissive}" /></div>` : ''}
        </div>
        <div class="fld"><label>Roughness (${obj.material.roughness ?? 0.8})</label><input type="range" id="ins-rough" min="0" max="1" step="0.05" value="${obj.material.roughness ?? 0.8}" /></div>
        <div id="ins-props" class="row" style="margin-top:8px"></div>
      </div>`;

    document.getElementById('ins-name').onchange = (e) => patchObj({ name: e.target.value.trim() || obj.name }, `Rename ${obj.id}`);
    document.getElementById('ins-vis').onchange = (e) => patchObj({ visible: e.target.checked }, `Visibility ${obj.id}`);
    document.getElementById('ins-cs').onchange = (e) => patchObj({ contactShadow: e.target.checked }, `Shadow ${obj.id}`);

    const bindVec = (pre, field, conv = (v) => v) => ['X', 'Y', 'Z'].forEach((ax, _, arr) => {
      document.getElementById(`${pre}${ax}`).onchange = () =>
        patchObj({ transform: { [field]: arr.map((k) => conv(parseFloat(document.getElementById(`${pre}${k}`).value) || 0)) } });
    });
    bindVec('ins-p', 'pos');
    bindVec('ins-r', 'rot', rad);
    bindVec('ins-s', 'scale', (v) => Math.max(0.05, v));

    document.getElementById('ins-col').onchange = (e) => patchObj({ material: { color: e.target.value } });
    document.getElementById('ins-sec')?.addEventListener('change', (e) => patchObj({ material: { secondaryColor: e.target.value } }));
    document.getElementById('ins-em')?.addEventListener('change', (e) => patchObj({ material: { emissive: e.target.value } }));
    document.getElementById('ins-rough').onchange = (e) => patchObj({ material: { roughness: parseFloat(e.target.value) } });

    const pw = document.getElementById('ins-props');
    ['screenOn', 'isOn', 'lightOn', 'powerLed'].forEach((k) => {
      if (k in (obj.props || {})) {
        const l = document.createElement('label');
        l.style.cssText = 'display:flex; align-items:center; gap:6px; font-size:12px;';
        l.innerHTML = `<input type="checkbox" ${obj.props[k] ? 'checked' : ''} /> ${k}`;
        l.querySelector('input').onchange = (e) => patchObj({ props: { [k]: e.target.checked } });
        pw.appendChild(l);
      }
    });
    if ('screenText' in (obj.props || {})) {
      const f = document.createElement('div');
      f.className = 'fld';
      f.innerHTML = `<label>CRT Text</label><input type="text" value="${String(obj.props.screenText).replace(/"/g, '&quot;')}" />`;
      f.querySelector('input').onchange = (e) => patchObj({ props: { screenText: e.target.value } });
      pw.appendChild(f);
    }
  }

  const sd = getStorageDiagnostics(), sBanner = document.getElementById('storage-diag');
  sBanner.className = `bmini ${sd.status}`;
  sBanner.textContent = sd.message;

  function renderLightingPanel() {
    const l = store.getDoc().lighting;
    document.getElementById('l-amb-col').value = l.ambientColor;
    document.getElementById('l-key-col').value = l.keyLight.color;
    document.getElementById('l-acc-col').value = l.accentLight.color;
    document.getElementById('l-amb-int').value = l.ambientIntensity;
    document.getElementById('l-amb-val').textContent = l.ambientIntensity;
    document.getElementById('l-key-int').value = l.keyLight.intensity;
    document.getElementById('l-key-val').textContent = l.keyLight.intensity;
    document.getElementById('l-acc-toggle').textContent = `Accent: ${l.accentLight.enabled ? 'ON' : 'OFF'}`;
    document.getElementById('l-fog-far').value = l.fog.far;
    document.getElementById('l-fog-val').textContent = l.fog.far;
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
      const row = document.createElement('div');
      row.className = 'snap-it';
      row.innerHTML = `<div><strong>${s.name}</strong><div class="t-id">${s.objectCount} objects</div></div>`;
      const grp = document.createElement('div');
      grp.className = 'grp';
      const rb = document.createElement('button');
      rb.textContent = 'Restore';
      rb.onclick = () => {
        const r = store.restoreSnapshot(s.id);
        notify(r.ok ? `Restored "${s.name}"` : r.errors.join('; '), !r.ok);
      };
      const db = document.createElement('button');
      db.className = 'danger';
      db.textContent = 'Del';
      db.onclick = () => store.deleteSnapshot(s.id);
      grp.append(rb, db);
      row.appendChild(grp);
      el.appendChild(row);
    });
  }

  document.getElementById('save-snap-btn').onclick = () => {
    const inp = document.getElementById('snap-name');
    const res = store.saveSnapshot(inp.value || `Approved v${store.listSnapshots().length + 1}`);
    if (res.ok) { inp.value = ''; notify(`Saved snapshot "${res.snapshot.name}".`); }
  };

  function renderHistory() {
    const h = store.getHistoryState();
    undoBtn.disabled = !h.canUndo;
    redoBtn.disabled = !h.canRedo;
    undoBtn.textContent = h.undoCount ? `Undo(${h.undoCount})` : 'Undo';
    redoBtn.textContent = h.redoCount ? `Redo(${h.redoCount})` : 'Redo';
  }
  function renderProfileBtn() {
    profBtn.textContent = store.getDoc().renderProfile === 'performance' ? 'Perf' : 'Bal';
  }

  undoBtn.onclick = () => { if (store.undo().ok) notify('Undid last change.'); };
  redoBtn.onclick = () => { if (store.redo().ok) notify('Redid change.'); };
  profBtn.onclick = () => {
    const next = store.getDoc().renderProfile === 'balanced' ? 'performance' : 'balanced';
    store.applyPatch({ ops: [{ op: 'setRenderProfile', profile: next }] }, { source: 'ui', summary: `Profile -> ${next}` });
  };
  document.getElementById('full-btn').onclick = (e) => {
    const app = document.getElementById('app');
    app.classList.toggle('full-view');
    e.target.classList.toggle('active', app.classList.contains('full-view'));
  };

  document.getElementById('force-save-btn').onclick = async () => {
    const r = await autoSaver.forceSaveNow();
    notify(r.ok ? 'Saved to IndexedDB.' : r.error, !r.ok);
  };
  document.getElementById('export-btn').onclick = () => {
    const r = downloadProjectBackup(store);
    notify(`Downloaded ${r.filename} (${r.bytes} bytes).`);
  };
  document.getElementById('import-input').onchange = async (e) => {
    const r = await restoreProjectBackupFile(e.target.files?.[0], store);
    notify(r.ok ? `Restored (${r.objectCount} objs, ${r.snapshotCount} snaps).` : r.errors.join('; '), !r.ok);
    e.target.value = '';
  };
  document.getElementById('reset-btn').onclick = async () => {
    await clearIDBStorage().catch(() => {});
    store.loadBundle({ bundleVersion: BUNDLE_VERSION, activeScene: createStarterBedroomScene(), snapshots: [] });
    selectUI(null);
    notify('Scene reset to starter bedroom.');
  };
  document.getElementById('copy-ctx-btn').onclick = async () => {
    const txt = buildAIContext(store.getDoc(), store.listSnapshots());
    try { await navigator.clipboard.writeText(txt); notify('AI Context copied.'); }
    catch { document.getElementById('ai-patch-input').value = txt; notify('Clipboard blocked—context placed in text box.'); }
  };
  document.getElementById('apply-patch-btn').onclick = () => {
    try {
      const patch = JSON.parse(document.getElementById('ai-patch-input').value);
      const res = store.applyPatch(patch, { source: 'ai' });
      notify(res.ok ? 'AI patch applied.' : `Rejected: ${res.errors.join('; ')}`, !res.ok);
    } catch (err) {
      notify(`Invalid JSON: ${err.message}`, true);
    }
  };

  const syncAll = () => {
    renderCameras(); renderHierarchy(); renderNudgeBar();
    renderInspector(); renderLightingPanel(); renderSnapshots();
    renderHistory(); renderProfileBtn();
  };
  ['object:added', 'object:updated', 'object:removed'].forEach((e) => {
    store.on(e, () => { renderHierarchy(); renderNudgeBar(); renderInspector(); });
  });
  store.on('lighting:changed', renderLightingPanel);
  store.on('camera:changed', renderCameras);
  store.on('profile:changed', renderProfileBtn);
  store.on('snapshots:changed', renderSnapshots);
  store.on('history:changed', renderHistory);
  store.on('scene:loaded', () => { selectedId = null; syncAll(); });
  store.on('report:created', ({ report }) => { document.getElementById('mod-report').textContent = report.humanReadable; });
  syncAll();

  document.getElementById('selftest-btn').onclick = async () => {
    const logs = [], chk = (n, c) => logs.push(`${c ? 'PASS' : 'FAIL'}: ${n}`);
    const ts = new SceneStore(createStarterBedroomScene());
    chk('1. Starter scene 26 objs & 4 cams', ts.getDoc().objects.length === 26 && Object.keys(ts.getDoc().cameras.presets).length === 4);
    const dup = cloneJSON(ts.getObject('coffee_mug_01'));
    dup.id = 'coffee_mug_copy';
    chk('2. Duplicate & Move/Rotate/Scale', ts.applyPatch({ ops: [{ op: 'add', object: dup }] }).ok && ts.nudgeObject('coffee_mug_copy', { posDelta: [0.2, 0, 0], rotDelta: [0, 0.5, 0], scaleDelta: [0.1, 0.1, 0.1] }).ok);
    chk('3. Visibility & Delete', ts.applyPatch({ ops: [{ op: 'update', id: 'coffee_mug_copy', changes: { visible: false } }] }).ok && ts.applyPatch({ ops: [{ op: 'remove', id: 'coffee_mug_copy' }] }).ok);
    ts.undo();
    chk('4. Undo & Redo', ts.getObject('coffee_mug_copy') !== null && ts.redo().ok && ts.getObject('coffee_mug_copy') === null);
    const sn = ts.saveSnapshot('ST1');
    ts.nudgeObject('bed_01', { posDelta: [0.3, 0, 0] });
    ts.restoreSnapshot(sn.snapshot.id);
    chk('5. Snapshot save & restore', ts.getObject('bed_01').transform.pos[0] === -0.45);
    await saveBundleToIDB(ts.exportBundle(), 'step5_selftest_tmp');
    const ld = await loadBundleFromIDB('step5_selftest_tmp');
    await clearIDBStorage('step5_selftest_tmp');
    chk('6. IndexedDB + Bundle round-trip', ld.found && ld.bundle.snapshots.length === 1);
    chk('7. Live Hierarchy rendered 26 items', document.querySelectorAll('.tree-it').length >= 26);
    logs.forEach((l) => window.__bootLog(l));
    notify('Self-test complete—see Diag panel.');
  };

  setInterval(() => {
    const s = renderer.getStats();
    document.getElementById('telemetry').textContent = `${s.fps}fps ${s.profile}(${s.res}) C:${s.calls} G:${s.geo} T:${s.tex} R:${s.reb}/${s.gran}`;
  }, 500);
}