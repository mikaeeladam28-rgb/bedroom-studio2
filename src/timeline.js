// src/timeline.js
import { MOOD_PRESETS } from './templates.js';

const clone = (d) => JSON.parse(JSON.stringify(d));
const lerp = (a, b, t) => a + (b - a) * t;
const lerpVec3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

export function applyEasing(p, easing = 'easeInOut') {
  const x = Math.max(0, Math.min(1, p));
  if (easing === 'linear') return x;
  if (easing === 'easeIn') return x * x * x;
  if (easing === 'easeOut') return 1 - Math.pow(1 - x, 3);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function trackStartTime(tr) {
  return tr.t !== undefined ? tr.t : (tr.t0 ?? 0);
}

function evaluateCameraKeyframes(kfs, t) {
  if (!kfs || !kfs.length) return null;
  const sorted = [...kfs].sort((a, b) => a.t - b.t);
  if (t <= sorted[0].t || sorted.length === 1) {
    const k = sorted[0];
    return { pos: [...k.pos], target: [...k.target], fov: k.fov };
  }
  const last = sorted[sorted.length - 1];
  if (t >= last.t) return { pos: [...last.pos], target: [...last.target], fov: last.fov };

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (t >= a.t && t <= b.t) {
      if (b.mode === 'cut') return { pos: [...a.pos], target: [...a.target], fov: a.fov };
      const rawP = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
      const e = applyEasing(rawP, b.easing || 'easeInOut');
      return { pos: lerpVec3(a.pos, b.pos, e), target: lerpVec3(a.target, b.target, e), fov: lerp(a.fov, b.fov, e) };
    }
  }
  return null;
}

export function evaluateTimelineAt(baseDoc, rawT, { prevT = null, isPlaying = false } = {}) {
  const tl = baseDoc.timeline || { duration: 15, loop: false, tracks: [], cameraKeyframes: [] };
  const duration = tl.duration || 15;
  const t = Math.max(0, Math.min(duration, rawT));
  const tracks = [...(tl.tracks || [])].sort((a, b) => trackStartTime(a) - trackStartTime(b));

  // 1. Camera evaluation: Keyframe Chain takes priority; if none, legacy camera tracks; if neither, null (keeps Free-Cam unlocked!)
  let camera = evaluateCameraKeyframes(tl.cameraKeyframes, t);
  if (!camera) {
    const presets = baseDoc.cameras?.presets || {};
    for (const tr of tracks) {
      if (tr.type === 'cameraCut' && t >= tr.t && presets[tr.cameraId]) {
        const p = presets[tr.cameraId];
        camera = { pos: [...p.pos], target: [...p.target], fov: p.fov };
      } else if (tr.type === 'cameraTween' && t >= tr.t0 && presets[tr.fromCameraId] && presets[tr.toCameraId]) {
        const a = presets[tr.fromCameraId], b = presets[tr.toCameraId];
        const e = applyEasing(tr.t1 > tr.t0 ? (t - tr.t0) / (tr.t1 - tr.t0) : 1, tr.easing);
        camera = { pos: lerpVec3(a.pos, b.pos, e), target: lerpVec3(a.target, b.target, e), fov: lerp(a.fov, b.fov, e) };
      }
    }
  }

  // 2. Mood & Global Environment Lighting
  let lighting = clone(baseDoc.lighting);
  for (const tr of tracks) {
    if (tr.type === 'moodSwitch' && t >= tr.t && MOOD_PRESETS[tr.moodId]) {
      lighting = clone(MOOD_PRESETS[tr.moodId].lighting);
    } else if (tr.type === 'lightControl' && tr.objectId === '__env__' && t >= tr.t) {
      if (tr.color) lighting.keyLight.color = tr.color;
      let intVal = tr.intensity !== undefined ? tr.intensity : lighting.keyLight.intensity;
      if (tr.enabled === false) intVal = 0;
      if (tr.flicker && t <= (tr.t1 ?? tr.t + 0.6)) intVal *= (Math.sin(t * 73) * Math.cos(t * 31) > 0.05 ? 1.0 : 0.12);
      lighting.keyLight.intensity = intVal;
    }
  }

  // 3. Objects, Dynamic Lights & Video States
  const baseObjMap = new Map(baseDoc.objects.map((o) => [o.id, o]));
  const objectOverrides = new Map();
  const getOv = (id) => {
    if (!objectOverrides.has(id)) {
      const base = baseObjMap.get(id);
      if (!base) return null;
      objectOverrides.set(id, {
        pos: [...base.transform.pos], rot: [...base.transform.rot], scale: [...base.transform.scale],
        visible: base.visible !== false, color: base.material?.color,
        lightProps: base.archetype === 'light_source' ? { ...(base.props || {}) } : null
      });
    }
    return objectOverrides.get(id);
  };

  const videoStates = new Map();
  const controlledVideos = new Set();

  for (const tr of tracks) {
    if (tr.type === 'objectVisibility' && t >= tr.t) {
      const ov = getOv(tr.objectId);
      if (ov) ov.visible = tr.visible;
    } else if (tr.type === 'objectTransform' && t >= tr.t0) {
      const ov = getOv(tr.objectId);
      if (!ov) continue;
      const e = applyEasing(tr.t1 > tr.t0 ? (t - tr.t0) / (tr.t1 - tr.t0) : 1, tr.easing);
      if (tr.toPos) ov.pos = lerpVec3(ov.pos, tr.toPos, e);
      if (tr.toRot) ov.rot = lerpVec3(ov.rot, tr.toRot, e);
      if (tr.toScale) ov.scale = lerpVec3(ov.scale, tr.toScale, e);
    } else if (tr.type === 'lightControl' && tr.objectId !== '__env__' && t >= tr.t) {
      const ov = getOv(tr.objectId);
      if (!ov || !ov.lightProps) continue;
      if (tr.color) ov.color = tr.color;
      if (tr.enabled !== undefined) ov.lightProps.enabled = tr.enabled;
      if (tr.intensity !== undefined) ov.lightProps.intensity = tr.intensity;
      if (tr.flicker && t <= (tr.t1 ?? tr.t + 0.6)) ov.lightProps.intensity = (ov.lightProps.intensity ?? 2.0) * (Math.sin(t * 73) * Math.cos(t * 31) > 0.05 ? 1.0 : 0.12);
    } else if (tr.type === 'videoControl') {
      const oid = tr.objectId || tr.idTarget;
      controlledVideos.add(oid);
      if (t >= tr.t0 && t <= tr.t1) {
        videoStates.set(oid, { active: true, playing: isPlaying, time: (tr.startOffset || 0) + (t - tr.t0), loop: tr.loop !== false });
      }
    }
  }

  // Default playback for video_plane objects with no explicit videoControl track
  for (const o of baseDoc.objects) {
    if (o.archetype === 'video_plane' && !controlledVideos.has(o.id)) {
      videoStates.set(o.id, { active: true, playing: isPlaying, time: t, loop: true });
    }
  }

  // 4. Subtitles, HUD & Audio Cues
  let subtitle = null, hudPopup = null;
  for (const tr of tracks) {
    if (tr.type === 'subtitle' && t >= tr.t0 && t <= tr.t1) subtitle = tr.text;
    if (tr.type === 'hudPopup' && t >= tr.t0 && t <= tr.t1) hudPopup = { title: tr.title, body: tr.body || '', style: tr.style || 'system' };
  }

  const audioCues = [];
  if (isPlaying && prevT !== null) {
    for (const tr of tracks) {
      if (tr.type !== 'audioCue') continue;
      if ((prevT === 0 && tr.t === 0) || (tr.t > prevT && tr.t <= t)) {
        audioCues.push({ sound: tr.sound, volume: tr.volume ?? 0.8 });
      }
    }
  }

  return { t, duration, camera, lighting, objectOverrides, videoStates, subtitle, hudPopup, audioCues };
}