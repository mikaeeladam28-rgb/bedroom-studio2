// src/audio.js
import { AUDIO_LIMITS } from './schema.js';
import { saveBinaryBlobToIDB, loadBinaryBlobFromIDB, downloadBlobFile } from './storage.js';

function makeUniqueAudioId(filename, existingIds = new Set()) {
  const stem = String(filename || 'audio').replace(/\.[^/.]+$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 26) || 'clip';
  let id = `aud_${stem}`, n = 2;
  while (existingIds.has(id)) id = `aud_${stem.slice(0, 22)}_${n++}`;
  return id;
}

export async function importAudioFileSafely(file, { existingIds = new Set() } = {}) {
  if (!file) throw new Error('No audio file selected.');
  const extMatch = /\.(mp3|wav|ogg|webm|m4a|aac)$/i.exec(file.name || '');
  const mimeOk = /^audio\/(mpeg|mp3|wav|wave|ogg|webm|mp4|aac)$/i.test(file.type || '');
  if (!mimeOk && !extMatch) throw new Error('Unsupported format. Use MP3, WAV, OGG, or M4A/AAC.');
  if (file.size > AUDIO_LIMITS.maxFileBytes) {
    throw new Error(`Audio too large (${(file.size / (1024 * 1024)).toFixed(2)} MB). Max is 8.0 MB.`);
  }

  const ext = extMatch ? extMatch[1].toLowerCase() : 'mp3';
  const mimeType = mimeOk ? file.type.toLowerCase() : (ext === 'wav' ? 'audio/wav' : ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg');
  const id = makeUniqueAudioId(file.name, existingIds);
  const name = (file.name || id).replace(/\.[^/.]+$/, '').slice(0, 40) || id;

  await saveBinaryBlobToIDB(id, file, { kind: 'audio', name, mimeType, bytes: file.size });
  return { id, name, storage: 'idb_blob', mimeType, ext, bytes: file.size, createdAt: new Date().toISOString() };
}

export async function exportAudioAssetFile(asset) {
  if (!asset) throw new Error('Audio asset not found.');
  const safeName = (asset.name || asset.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  if (asset.storage === 'idb_blob') {
    const rec = await loadBinaryBlobFromIDB(asset.id);
    if (!rec?.blob) throw new Error('Audio binary data missing from IndexedDB.');
    return downloadBlobFile(rec.blob, `${safeName}.${asset.ext || 'mp3'}`);
  }
  const blob = await (await fetch(asset.dataUrl)).blob();
  return downloadBlobFile(blob, `${safeName}.mp3`);
}

export class RetroAudioEngine {
  constructor() {
    this._ctx = null;
    this._dest = null;
    this._buffers = new Map();
    this._activeSources = new Set();
  }

  unlock() {
    if (!this._ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this._ctx = new AC();
      try { this._dest = this._ctx.createMediaStreamDestination(); } catch {}
    }
    if (this._ctx.state === 'suspended') this._ctx.resume().catch(() => {});
    return this._ctx;
  }

  getRecorderStream() {
    this.unlock();
    return this._dest ? this._dest.stream : null;
  }

  _connectOut(node) {
    node.connect(this._ctx.destination);
    if (this._dest) node.connect(this._dest);
  }

  syncAudioAssets(audioMap = {}) {
    const nextIds = new Set(Object.keys(audioMap || {}));
    for (const id of [...this._buffers.keys()]) {
      if (!nextIds.has(id)) this._buffers.delete(id);
    }
    for (const [id, asset] of Object.entries(audioMap || {})) {
      const prev = this._buffers.get(id);
      const sig = asset.dataUrl || `${asset.storage}_${asset.bytes}_${asset.createdAt}`;
      if (prev && prev.sig === sig) continue;
      this._buffers.set(id, { sig, asset, buffer: null });
    }
  }

  async _getDecodedBuffer(id) {
    const entry = this._buffers.get(id);
    if (!entry) return null;
    if (entry.buffer) return entry.buffer;
    const ctx = this.unlock();
    if (!ctx) return null;
    try {
      let ab;
      if (entry.asset.storage === 'idb_blob') {
        const rec = await loadBinaryBlobFromIDB(id);
        if (!rec?.blob) return null;
        ab = await rec.blob.arrayBuffer();
      } else {
        ab = await (await fetch(entry.asset.dataUrl)).arrayBuffer();
      }
      entry.buffer = await ctx.decodeAudioData(ab);
      return entry.buffer;
    } catch {
      return null;
    }
  }

  _trackNode(node) {
    this._activeSources.add(node);
    node.onended = () => this._activeSources.delete(node);
  }

  stopAll() {
    for (const node of [...this._activeSources]) {
      try { node.stop(); } catch {}
      this._activeSources.delete(node);
    }
  }

  async playCue(sound, volume = 0.8) {
    const ctx = this.unlock();
    if (!ctx) return;
    const vol = Math.max(0, Math.min(1, volume)), now = ctx.currentTime;

    if (this._buffers.has(sound)) {
      const decoded = await this._getDecodedBuffer(sound);
      if (!decoded) return;
      const src = ctx.createBufferSource(), gain = ctx.createGain();
      src.buffer = decoded; gain.gain.value = vol;
      src.connect(gain); this._connectOut(gain);
      this._trackNode(src); src.start();
      return;
    }

    if (sound === 'chair_creak') {
      const osc = ctx.createOscillator(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
      osc.type = 'sawtooth'; osc.frequency.setValueAtTime(115, now);
      osc.frequency.linearRampToValueAtTime(80, now + 0.9); osc.frequency.linearRampToValueAtTime(98, now + 1.5);
      bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 4.5;
      g.gain.setValueAtTime(0.001, now); g.gain.linearRampToValueAtTime(0.14 * vol, now + 0.2); g.gain.exponentialRampToValueAtTime(0.001, now + 2.2);
      osc.connect(bp); bp.connect(g); this._connectOut(g);
      this._trackNode(osc); osc.start(now); osc.stop(now + 2.3);
    } else if (sound === 'light_switch') {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'triangle'; osc.frequency.setValueAtTime(620, now); osc.frequency.exponentialRampToValueAtTime(65, now + 0.06);
      g.gain.setValueAtTime(0.28 * vol, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.connect(g); this._connectOut(g);
      this._trackNode(osc); osc.start(now); osc.stop(now + 0.08);
    } else if (sound === 'horror_sting') {
      const sub = ctx.createOscillator(), sg = ctx.createGain();
      sub.type = 'sine'; sub.frequency.setValueAtTime(95, now); sub.frequency.exponentialRampToValueAtTime(34, now + 2.4);
      sg.gain.setValueAtTime(0.35 * vol, now); sg.gain.exponentialRampToValueAtTime(0.001, now + 2.6);
      sub.connect(sg); this._connectOut(sg);
      this._trackNode(sub); sub.start(now); sub.stop(now + 2.7);
    } else if (sound === 'footstep') {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'sine'; osc.frequency.setValueAtTime(135, now); osc.frequency.exponentialRampToValueAtTime(42, now + 0.11);
      g.gain.setValueAtTime(0.24 * vol, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(g); this._connectOut(g);
      this._trackNode(osc); osc.start(now); osc.stop(now + 0.13);
    } else if (sound === 'hud_beep') {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'square'; osc.frequency.setValueAtTime(880, now); osc.frequency.setValueAtTime(1320, now + 0.05);
      g.gain.setValueAtTime(0.08 * vol, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(g); this._connectOut(g);
      this._trackNode(osc); osc.start(now); osc.stop(now + 0.15);
    } else if (sound === 'wind_drone') {
      const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = buf; lp.type = 'lowpass'; lp.frequency.value = 190;
      g.gain.setValueAtTime(0.001, now); g.gain.linearRampToValueAtTime(0.14 * vol, now + 0.4); g.gain.exponentialRampToValueAtTime(0.001, now + 3.0);
      src.connect(lp); lp.connect(g); this._connectOut(g);
      this._trackNode(src); src.start(now); src.stop(now + 3.1);
    }
  }

  dispose() {
    this.stopAll();
    this._buffers.clear();
    if (this._ctx) { this._ctx.close().catch(() => {}); this._ctx = null; this._dest = null; }
  }
}