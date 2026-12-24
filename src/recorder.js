// src/recorder.js
import { downloadBlobFile } from './storage.js';

const EXPORT_DIMS = {
  '4:3':  [720, 540],
  '9:16': [540, 960],
  '16:9': [960, 540],
  '1:1':  [640, 640]
};

function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  for (const m of candidates) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
  }
  return '';
}

export class CanvasVideoRecorder {
  constructor() {
    this.isRecording = false;
    this._mr = null;
    this._chunks = [];
    this._rafId = null;
    this._compCanvas = null;
    this._compCtx = null;
    this._stream = null;
    this._startMs = 0;
  }

  isSupported() {
    return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';
  }

  start({ glCanvas, aspect = '4:3', fps = 24, audioStream = null, getOverlayState = null, projectId = 'scene', onTick = null, onStopped = null, onError = null }) {
    if (this.isRecording) return { ok: false, error: 'Already recording.' };
    if (!this.isSupported()) return { ok: false, error: 'In-app MediaRecorder unsupported on this browser—use Clean Live View + Android Screen Recorder.' };
    if (!glCanvas) return { ok: false, error: 'WebGL canvas missing.' };

    const [ew, eh] = EXPORT_DIMS[aspect] || EXPORT_DIMS['4:3'];
    this._compCanvas = document.createElement('canvas');
    this._compCanvas.width = ew;
    this._compCanvas.height = eh;
    this._compCtx = this._compCanvas.getContext('2d');

    const drawFrame = () => {
      if (!this.isRecording) return;
      this._rafId = requestAnimationFrame(drawFrame);

      const ctx = this._compCtx;
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, ew, eh);
      try { ctx.drawImage(glCanvas, 0, 0, ew, eh); } catch {}

      const ov = getOverlayState ? getOverlayState() : null;
      if (ov?.hudPopup) {
        const pad = 12, boxW = Math.round(ew * 0.68);
        ctx.save();
        ctx.fillStyle = ov.hudPopup.style === 'warning' ? 'rgba(48,10,12,0.86)' : 'rgba(8,18,38,0.84)';
        ctx.strokeStyle = ov.hudPopup.style === 'warning' ? '#f85149' : (ov.hudPopup.style === 'clock' ? '#ff6b6b' : '#6eafff');
        ctx.lineWidth = 2;
        const boxH = ov.hudPopup.body ? 48 : 28;
        ctx.fillRect(14, 14, boxW, boxH);
        ctx.strokeRect(14, 14, boxW, boxH);
        ctx.fillStyle = '#e8f1ff';
        ctx.font = 'bold 14px monospace';
        ctx.fillText(String(ov.hudPopup.title).slice(0, 34), 14 + pad, 34);
        if (ov.hudPopup.body) {
          ctx.font = '12px monospace';
          ctx.fillText(String(ov.hudPopup.body).slice(0, 38), 14 + pad, 52);
        }
        ctx.restore();
      }
      if (ov?.subtitle) {
        ctx.save();
        ctx.font = 'bold 18px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(0,0,0,0.92)';
        ctx.fillStyle = '#f6f8ff';
        ctx.strokeText(ov.subtitle, ew / 2, eh - 22, ew - 36);
        ctx.fillText(ov.subtitle, ew / 2, eh - 22, ew - 36);
        ctx.restore();
      }

      if (onTick) onTick((performance.now() - this._startMs) / 1000);
    };

    const videoStream = this._compCanvas.captureStream(fps);
    const tracks = [...videoStream.getVideoTracks()];
    let audioAttached = false;
    if (audioStream) {
      const aTracks = audioStream.getAudioTracks();
      if (aTracks.length) { tracks.push(aTracks[0]); audioAttached = true; }
    }

    let mimeType = pickMimeType();
    let stream = new MediaStream(tracks);
    let mr;
    try {
      mr = mimeType ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1800000 }) : new MediaRecorder(stream);
    } catch {
      // Fallback to video-only if audio+video muxing isn't supported on device
      stream = new MediaStream(videoStream.getVideoTracks());
      audioAttached = false;
      try {
        mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      } catch (err) {
        return { ok: false, error: err.message || 'Failed to start MediaRecorder.' };
      }
    }

    this._mr = mr;
    this._stream = stream;
    this._chunks = [];
    this.isRecording = true;
    this._startMs = performance.now();

    mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) this._chunks.push(e.data); };
    mr.onerror = (e) => {
      this.isRecording = false;
      cancelAnimationFrame(this._rafId);
      onError?.(e.error?.message || 'Recorder error.');
    };
    mr.onstop = () => {
      this.isRecording = false;
      cancelAnimationFrame(this._rafId);
      const finalMime = mr.mimeType || mimeType || 'video/webm';
      const ext = finalMime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(this._chunks, { type: finalMime });
      this._chunks = [];
      this._stream?.getTracks().forEach((t) => { if (t.kind === 'video') t.stop(); });
      this._stream = null; this._compCanvas = null; this._compCtx = null;

      if (blob.size > 0) {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const info = downloadBlobFile(blob, `${projectId}_${stamp}.${ext}`);
        onStopped?.({ ok: true, ...info, audioAttached });
      } else {
        onStopped?.({ ok: false, error: 'Recorded file was empty (0 bytes).' });
      }
    };

    mr.start(250);
    drawFrame();
    return { ok: true, audioAttached, mimeType: mr.mimeType || mimeType || 'video/webm' };
  }

  stop() {
    if (!this.isRecording || !this._mr) return;
    this.isRecording = false;
    cancelAnimationFrame(this._rafId);
    try { if (this._mr.state !== 'inactive') this._mr.stop(); } catch {}
  }
}