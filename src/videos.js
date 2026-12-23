// src/videos.js
import * as THREE from 'three';
import { VIDEO_LIMITS } from './schema.js';
import { saveBinaryBlobToIDB, loadBinaryBlobFromIDB, downloadBlobFile } from './storage.js';

function makeUniqueVideoId(filename, existingIds = new Set()) {
  const stem = String(filename || 'video')
    .replace(/\.[^/.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 26) || 'vid';
  let id = `vid_${stem}`, n = 2;
  while (existingIds.has(id)) id = `vid_${stem.slice(0, 22)}_${n++}`;
  return id;
}

function probeVideoMetadata(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';

    const cleanup = () => {
      clearTimeout(tid);
      v.onloadedmetadata = null;
      v.onerror = null;
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
    };

    const tid = setTimeout(() => { cleanup(); reject(new Error('Timed out reading video metadata.')); }, 6000);
    v.onloadedmetadata = () => {
      const w = v.videoWidth || 0, h = v.videoHeight || 0, d = Number(v.duration) || 0;
      cleanup();
      resolve({ width: w, height: h, duration: d });
    };
    v.onerror = () => { cleanup(); reject(new Error('Failed to decode video file. Use MP4 (H.264) or WebM.')); };
    v.src = url;
  });
}

export async function importVideoFileSafely(file, { existingIds = new Set() } = {}) {
  if (!file) throw new Error('No video file selected.');
  const extMatch = /\.(mp4|webm|mov)$/i.exec(file.name || '');
  const mimeOk = /^video\/(mp4|webm|quicktime)$/i.test(file.type || '');
  if (!mimeOk && !extMatch) throw new Error('Unsupported format. Please select an MP4 or WebM video.');
  if (file.size > VIDEO_LIMITS.maxFileBytes) {
    throw new Error(`Video too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Max is 20.0 MB for 4 GB RAM.`);
  }

  const { width, height, duration } = await probeVideoMetadata(file);
  if (!width || !height) throw new Error('Video has zero frame dimensions.');
  if (width > VIDEO_LIMITS.maxDim || height > VIDEO_LIMITS.maxDim) {
    throw new Error(`Video resolution (${width}x${height}) exceeds ${VIDEO_LIMITS.maxDim}px (720p) limit for 4 GB RAM.`);
  }

  const ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';
  const mimeType = mimeOk ? file.type.toLowerCase() : (ext === 'webm' ? 'video/webm' : 'video/mp4');
  const id = makeUniqueVideoId(file.name, existingIds);
  const name = (file.name || id).replace(/\.[^/.]+$/, '').slice(0, 40) || id;

  await saveBinaryBlobToIDB(id, file, { kind: 'video', name, mimeType, width, height, duration, bytes: file.size });
  return {
    id, name, storage: 'idb_blob', mimeType, ext,
    width, height, duration: Number(duration.toFixed(2)),
    bytes: file.size, createdAt: new Date().toISOString()
  };
}

export async function exportVideoAssetFile(asset) {
  if (!asset) throw new Error('Video asset not found.');
  const rec = await loadBinaryBlobFromIDB(asset.id);
  if (!rec?.blob) throw new Error('Video binary data missing from IndexedDB.');
  const safeName = (asset.name || asset.id).replace(/[^a-zA-Z0-9_-]/g, '_');
  return downloadBlobFile(rec.blob, `${safeName}.${asset.ext || 'mp4'}`);
}

export class RetroVideoLibrary {
  constructor() {
    this._entries = new Map(); // id -> { sig, video, url, texture, width, height, ready }
  }

  syncVideos(videosMap = {}, onVideoReady = null) {
    const nextIds = new Set(Object.keys(videosMap || {}));
    for (const id of [...this._entries.keys()]) {
      if (!nextIds.has(id)) this.removeVideo(id);
    }

    for (const [id, asset] of Object.entries(videosMap || {})) {
      const sig = `${asset.bytes}_${asset.width}x${asset.height}_${asset.createdAt}`;
      const prev = this._entries.get(id);
      if (prev && prev.sig === sig) continue;
      if (prev) this.removeVideo(id);

      const entry = { sig, video: null, url: null, texture: null, width: asset.width, height: asset.height, ready: false };
      this._entries.set(id, entry);

      loadBinaryBlobFromIDB(id).then((rec) => {
        const cur = this._entries.get(id);
        if (!cur || cur.sig !== sig || !rec?.blob) return;

        const url = URL.createObjectURL(rec.blob);
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.loop = true;
        video.preload = 'auto';
        video.crossOrigin = 'anonymous';
        cur.url = url;
        cur.video = video;

        video.onloadeddata = () => {
          const active = this._entries.get(id);
          if (!active || active.video !== video) return;
          const tex = new THREE.VideoTexture(video);
          tex.magFilter = THREE.NearestFilter;
          tex.minFilter = THREE.NearestFilter;
          tex.generateMipmaps = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          active.texture = tex;
          active.ready = true;
          try { video.currentTime = 0.02; } catch {}
          onVideoReady?.(id);
        };
        video.src = url;
      }).catch(() => {});
    }
  }

  getVideoEntry(id) {
    const e = this._entries.get(id);
    return (e && e.ready && e.texture) ? e : null;
  }

  syncPlaybackStates(videoStatesMap, idToVideoIdMap) {
    if (!videoStatesMap) return;
    for (const [objId, st] of videoStatesMap.entries()) {
      const vidId = idToVideoIdMap.get(objId);
      const entry = vidId ? this.getVideoEntry(vidId) : null;
      if (!entry) continue;
      const v = entry.video;
      v.loop = st.loop !== false;
      const dur = v.duration || 10;
      const targetT = v.loop ? (st.time % dur) : Math.min(dur, Math.max(0, st.time));
      if (Math.abs(v.currentTime - targetT) > 0.28) {
        try { v.currentTime = targetT; } catch {}
      }
      if (st.playing && v.paused) v.play().catch(() => {});
      else if (!st.playing && !v.paused) v.pause();
    }
  }

  pauseAllAndReset() {
    for (const entry of this._entries.values()) {
      if (entry.video) {
        entry.video.pause();
        try { entry.video.currentTime = 0.02; } catch {}
      }
    }
  }

  removeVideo(id) {
    const entry = this._entries.get(id);
    if (!entry) return;
    if (entry.video) {
      entry.video.pause();
      entry.video.onloadeddata = null;
      entry.video.removeAttribute('src');
      entry.video.load();
    }
    if (entry.url) URL.revokeObjectURL(entry.url);
    if (entry.texture) entry.texture.dispose();
    this._entries.delete(id);
  }

  disposeAll() {
    for (const id of [...this._entries.keys()]) this.removeVideo(id);
  }
}