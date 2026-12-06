// src/textures.js
import * as THREE from 'three';

export const MAX_SOURCE_FILE_BYTES = 8 * 1024 * 1024; // 8 MB safety limit for 4 GB Android RAM
export const MAX_SOURCE_PIXELS = 4096 * 4096;          // 16 MP max decoded pixel guard
export const MAX_SOURCE_DIM = 4096;

function loadImageElement(srcUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image file.'));
    img.src = srcUrl;
  });
}

function detectCanvasAlpha(ctx, w, h) {
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 250) return true;
  }
  return false;
}

function makeUniqueTextureId(filename, existingIds = new Set()) {
  const stem = String(filename || 'texture')
    .replace(/\.[^/.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 26) || 'tex';
  let id = `tex_${stem}`;
  let n = 2;
  while (existingIds.has(id)) {
    id = `tex_${stem.slice(0, 22)}_${n++}`;
  }
  return id;
}

// Resizes phone image/PNG into a retro <=256px PNG dataUrl, preserving transparency & aspect (for 'fit')
export async function importImageFileAsRetroTexture(file, { maxSize = 128, mode = 'fit', existingIds = new Set() } = {}) {
  if (!file) throw new Error('No image file selected.');
  if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type || '') && !/\.(png|jpe?g|webp|gif)$/i.test(file.name || '')) {
    throw new Error('Unsupported format. Please select a PNG, JPG, or WebP image.');
  }
  if (file.size > MAX_SOURCE_FILE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    throw new Error(`Image too large (${mb} MB). Max source file size is 8.0 MB to protect phone memory.`);
  }

  const sizeLimit = [64, 128, 256].includes(Number(maxSize)) ? Number(maxSize) : 128;
  const safeMode = mode === 'tile' ? 'tile' : 'fit';
  const objUrl = URL.createObjectURL(file);

  try {
    const img = await loadImageElement(objUrl);
    const sw = img.naturalWidth || img.width;
    const sh = img.naturalHeight || img.height;
    if (!sw || !sh) throw new Error('Image has zero dimensions.');
    if (sw > MAX_SOURCE_DIM || sh > MAX_SOURCE_DIM || sw * sh > MAX_SOURCE_PIXELS) {
      throw new Error(`Image resolution (${sw}x${sh}) exceeds 4096px / 16 MP safe limit for 4 GB RAM.`);
    }

    let tw, th;
    if (safeMode === 'tile') {
      tw = sizeLimit;
      th = sizeLimit;
    } else {
      const scale = Math.min(1, sizeLimit / Math.max(sw, sh));
      tw = Math.max(1, Math.round(sw * scale));
      th = Math.max(1, Math.round(sh * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, tw, th);
    // Keep pixel art sharp if already small; smooth-downsample large camera photos to reduce aliasing
    const isDownscalingPhoto = Math.max(sw, sh) > sizeLimit;
    ctx.imageSmoothingEnabled = isDownscalingPhoto;
    ctx.imageSmoothingQuality = isDownscalingPhoto ? 'medium' : 'low';
    ctx.drawImage(img, 0, 0, tw, th);

    const hasAlpha = detectCanvasAlpha(ctx, tw, th);
    const dataUrl = canvas.toDataURL('image/png');
    const id = makeUniqueTextureId(file.name, existingIds);
    const cleanName = (file.name || id).replace(/\.[^/.]+$/, '').slice(0, 40) || id;

    return {
      id,
      name: cleanName,
      dataUrl,
      width: tw,
      height: th,
      hasAlpha,
      mode: safeMode,
      maxSize: sizeLimit,
      createdAt: new Date().toISOString()
    };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export class RetroTextureLibrary {
  constructor() {
    this._cache = new Map();
    this._customBase = new Map(); // id -> { dataUrl, texture, mode, width, height, hasAlpha }
  }

  _mk(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  _noise(ctx, w, h, n, c1, c2, sz = 2) {
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = i % 3 === 0 ? c1 : c2;
      ctx.fillRect((i * 29) % w, (i * 47) % h, sz, sz);
    }
  }

  // --- CUSTOM ASSET VAULT TEXTURES ---
  syncCustomTextures(texturesMap = {}, onTextureReady = null) {
    const nextIds = new Set(Object.keys(texturesMap || {}));

    // Remove deleted custom textures cleanly
    for (const id of [...this._customBase.keys()]) {
      if (!nextIds.has(id)) this.removeCustomTexture(id);
    }

    // Add or update custom textures
    for (const [id, asset] of Object.entries(texturesMap || {})) {
      const prev = this._customBase.get(id);
      if (prev && prev.dataUrl === asset.dataUrl) continue;
      if (prev) this.removeCustomTexture(id);

      const entry = {
        id,
        dataUrl: asset.dataUrl,
        mode: asset.mode || 'fit',
        width: asset.width,
        height: asset.height,
        hasAlpha: Boolean(asset.hasAlpha),
        texture: null,
        ready: false
      };
      this._customBase.set(id, entry);

      loadImageElement(asset.dataUrl)
        .then((img) => {
          const cur = this._customBase.get(id);
          if (!cur || cur.dataUrl !== asset.dataUrl) return;
          const tex = new THREE.Texture(img);
          tex.magFilter = THREE.NearestFilter;
          tex.minFilter = THREE.NearestFilter;
          tex.generateMipmaps = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.needsUpdate = true;
          cur.texture = tex;
          cur.ready = true;
          onTextureReady?.(id);
        })
        .catch(() => {
          // Safe fallback: leave ready=false so objects keep procedural/color appearance
        });
    }
  }

  getCustomTexture(id, repeat = [1, 1]) {
    if (!id) return null;
    const base = this._customBase.get(id);
    if (!base || !base.ready || !base.texture) return null;

    const rx = Array.isArray(repeat) ? Number(repeat[0]) || 1 : 1;
    const ry = Array.isArray(repeat) ? Number(repeat[1]) || 1 : 1;
    if (rx === 1 && ry === 1) {
      base.texture.wrapS = base.mode === 'tile' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      base.texture.wrapT = base.mode === 'tile' ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      return base.texture;
    }

    const repKey = `__custom_${id}_${rx}x${ry}`;
    if (this._cache.has(repKey)) return this._cache.get(repKey);

    const cloneTex = base.texture.clone();
    cloneTex.wrapS = THREE.RepeatWrapping;
    cloneTex.wrapT = THREE.RepeatWrapping;
    cloneTex.repeat.set(rx, ry);
    cloneTex.needsUpdate = true;
    this._cache.set(repKey, cloneTex);
    return cloneTex;
  }

  getCustomMeta(id) {
    const base = this._customBase.get(id);
    if (!base) return null;
    return { id: base.id, width: base.width, height: base.height, hasAlpha: base.hasAlpha, mode: base.mode, ready: base.ready };
  }

  removeCustomTexture(id) {
    const entry = this._customBase.get(id);
    if (entry?.texture) entry.texture.dispose();
    this._customBase.delete(id);
    const prefix = `__custom_${id}_`;
    for (const k of [...this._cache.keys()]) {
      if (k.startsWith(prefix)) {
        this._cache.get(k).dispose();
        this._cache.delete(k);
      }
    }
  }

  // --- PROCEDURAL PS1 TEXTURES (PRESERVED & SAFE FALLBACKS) ---
  get(key, fn, repeat = [1, 1]) {
    const ck = `${key}_${repeat[0]}x${repeat[1]}`;
    if (this._cache.has(ck)) return this._cache.get(ck);
    const tex = new THREE.CanvasTexture(fn());
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
    tex.needsUpdate = true;
    this._cache.set(ck, tex);
    return tex;
  }

  getContactShadowTexture() {
    if (this._cache.has('__cs')) return this._cache.get('__cs');
    const c = this._mk(64, 64), x = c.getContext('2d');
    const g = x.createRadialGradient(32, 32, 4, 32, 32, 31);
    g.addColorStop(0, 'rgba(0,0,0,0.62)');
    g.addColorStop(0.65, 'rgba(0,0,0,0.28)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    this._cache.set('__cs', tex);
    return tex;
  }

  getPlasterWall(base = '#334d52', rep = [3, 2]) {
    return this.get(`pl_${base}`, () => {
      const c = this._mk(64, 64), x = c.getContext('2d');
      x.fillStyle = base;
      x.fillRect(0, 0, 64, 64);
      this._noise(x, 64, 64, 380, 'rgba(255,255,255,0.045)', 'rgba(0,0,0,0.075)');
      x.fillStyle = 'rgba(0,0,0,0.06)';
      x.fillRect(14, 0, 2, 64);
      x.fillRect(46, 0, 3, 64);
      return c;
    }, rep);
  }

  getWoodPlanks(base = '#261c15', rep = [4, 4]) {
    return this.get(`wp_${base}`, () => {
      const c = this._mk(64, 64), x = c.getContext('2d');
      x.fillStyle = base;
      x.fillRect(0, 0, 64, 64);
      for (let y = 0; y < 64; y += 16) {
        x.fillStyle = 'rgba(0,0,0,0.35)';
        x.fillRect(0, y, 64, 1);
        x.fillRect((y * 3 + 20) % 64, y, 1, 16);
        x.fillStyle = 'rgba(255,220,180,0.05)';
        x.fillRect(0, y + 2, 64, 3);
      }
      this._noise(x, 64, 64, 140, 'rgba(255,255,255,0.03)', 'rgba(0,0,0,0.08)', 4);
      return c;
    }, rep);
  }

  getWoodGrain(base = '#4d311f') {
    return this.get(`wg_${base}`, () => {
      const c = this._mk(64, 64), x = c.getContext('2d');
      x.fillStyle = base;
      x.fillRect(0, 0, 64, 64);
      for (let i = 0; i < 64; i += 4) {
        x.fillStyle = i % 8 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,210,160,0.05)';
        x.fillRect(i, 0, 2, 64);
      }
      return c;
    });
  }

  getRugTexture(p = '#6b6458', s = '#3d3731') {
    return this.get(`rg_${p}_${s}`, () => {
      const c = this._mk(64, 64), x = c.getContext('2d');
      x.fillStyle = p;
      x.fillRect(0, 0, 64, 64);
      x.strokeStyle = s;
      x.lineWidth = 4;
      x.strokeRect(5, 5, 54, 54);
      x.lineWidth = 2;
      x.strokeRect(12, 12, 40, 40);
      this._noise(x, 64, 64, 220, 'rgba(255,255,255,0.04)', 'rgba(0,0,0,0.09)', 2);
      return c;
    });
  }

  getCRTScreen(em = '#2fa84f', txt = 'C:\\> SCANNING...') {
    return this.get(`crt_${em}_${txt}`, () => {
      const c = this._mk(96, 72), x = c.getContext('2d');
      x.fillStyle = '#07120a';
      x.fillRect(0, 0, 96, 72);
      x.fillStyle = em;
      x.font = 'bold 8px monospace';
      x.fillText('BIOS v2.01 READY', 6, 14);
      x.fillText('MEM: 64MB OK', 6, 26);
      x.fillText(String(txt).slice(0, 15), 6, 40);
      x.fillRect(6, 48, 8, 9);
      for (let y = 0; y < 72; y += 2) {
        x.fillStyle = 'rgba(0,0,0,0.28)';
        x.fillRect(0, y, 96, 1);
      }
      return c;
    });
  }

  getCorkboard(bg = '#8a623c') {
    return this.get(`ck_${bg}`, () => {
      const c = this._mk(96, 64), x = c.getContext('2d');
      x.fillStyle = bg;
      x.fillRect(0, 0, 96, 64);
      this._noise(x, 96, 64, 220, 'rgba(255,230,190,0.08)', 'rgba(0,0,0,0.12)');
      x.strokeStyle = '#b82c2c';
      x.lineWidth = 1;
      x.beginPath();
      x.moveTo(18, 16); x.lineTo(46, 14); x.lineTo(74, 20); x.lineTo(62, 42); x.lineTo(28, 42);
      x.stroke();
      [[10, 10, 18, 20, '#e8df9e'], [36, 8, 22, 18, '#e3e8eb'], [66, 14, 18, 22, '#f0d295'], [20, 36, 20, 18, '#d9dfe6'], [52, 38, 24, 16, '#edd58c']]
        .forEach(([px, py, w, h, col]) => {
          x.fillStyle = col;
          x.fillRect(px, py, w, h);
          x.fillStyle = '#cc2e2e';
          x.fillRect(px + Math.floor(w / 2) - 1, py + 1, 3, 3);
        });
      return c;
    });
  }

  getPosterTexture(title = 'POSTER', p = '#9e2a24', s = '#171717') {
    return this.get(`ps_${title}_${p}_${s}`, () => {
      const c = this._mk(64, 96), x = c.getContext('2d');
      x.fillStyle = s;
      x.fillRect(0, 0, 64, 96);
      x.fillStyle = p;
      x.fillRect(5, 6, 54, 62);
      x.fillStyle = s;
      if (title.includes('NEVERMIND')) {
        x.beginPath(); x.arc(32, 37, 15, 0, Math.PI * 2); x.strokeStyle = s; x.lineWidth = 3; x.stroke();
        x.fillRect(25, 31, 4, 4); x.fillRect(35, 31, 4, 4); x.fillRect(24, 42, 16, 3);
      } else if (title.includes('ORBIT')) {
        x.beginPath(); x.arc(32, 36, 13, 0, Math.PI * 2); x.fill();
        x.strokeStyle = '#e8d79b'; x.lineWidth = 3; x.beginPath(); x.ellipse(32, 38, 22, 6, -0.35, 0, Math.PI * 2); x.stroke();
      } else if (title.includes('TURBO')) {
        x.fillRect(12, 40, 40, 12); x.fillRect(19, 31, 24, 10);
        x.fillStyle = '#e0533c'; x.fillRect(14, 44, 6, 4); x.fillRect(44, 44, 6, 4);
      } else {
        x.fillRect(16, 18, 32, 42);
        x.fillStyle = '#e6dec8';
        x.fillRect(22, 24, 20, 20);
      }
      x.fillStyle = '#e8e2d5';
      x.font = 'bold 8px monospace';
      x.fillText(String(title).slice(0, 10), 6, 84);
      return c;
    });
  }

  disposeAll() {
    for (const t of this._cache.values()) t.dispose();
    this._cache.clear();
    for (const id of [...this._customBase.keys()]) this.removeCustomTexture(id);
  }
}