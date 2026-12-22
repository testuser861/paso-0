export const RECORDING_WIDTH = 1280;
export const RECORDING_HEIGHT = 720;
export const RECORDING_FPS = 30;
export const RECORDING_BITRATE_BPS = 4_500_000;

export interface Rect2D {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MIME_CANDIDATES: ReadonlyArray<string> = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
];

export function pickSupportedRecordingMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const mime of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function buildRecordingFilename(date = new Date(), mimeType = 'video/webm'): string {
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  const ext = mimeType.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
  return `caldas-720p-${y}${mo}${d}-${h}${mi}${s}.${ext}`;
}

export function computeContainFitRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Rect2D {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
    return { x: 0, y: 0, w: Math.max(0, dstW), h: Math.max(0, dstH) };
  }
  const scale = Math.min(dstW / srcW, dstH / srcH);
  const w = Math.round(srcW * scale);
  const h = Math.round(srcH * scale);
  return {
    x: Math.round((dstW - w) * 0.5),
    y: Math.round((dstH - h) * 0.5),
    w,
    h,
  };
}

export function formatRecordingDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface RecordingStopResult {
  saved: boolean;
  filename: string | null;
  bytes: number;
  mimeType: string;
}

/**
 * Records the live WebGL game canvas scaled synchronously into an offscreen 1280x720 canvas
 * (works even with preserveDrawingBuffer: false and inside sandboxed iframes without screen-share prompts).
 */
export class GameRecorder720p {
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private captureStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private mimeType = 'video/webm';
  private recording = false;
  private lastFrameMs = 0;
  private startedAtMs = 0;
  private stopPromise: Promise<RecordingStopResult> | null = null;

  public isRecording(): boolean {
    return this.recording;
  }

  public getElapsedSec(): number {
    if (!this.recording || this.startedAtMs <= 0) return 0;
    return Math.max(0, (performance.now() - this.startedAtMs) / 1000);
  }

  public isSupported(): boolean {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    if (typeof MediaRecorder === 'undefined') return false;
    const probe = document.createElement('canvas');
    return typeof probe.captureStream === 'function';
  }

  public start(audioStream: MediaStream | null = null): { ok: boolean; error?: string } {
    if (this.recording) return { ok: true };
    if (!this.isSupported()) {
      return { ok: false, error: 'Este navegador no soporta grabación de canvas' };
    }

    const offscreen = document.createElement('canvas');
    offscreen.width = RECORDING_WIDTH;
    offscreen.height = RECORDING_HEIGHT;
    const ctx = offscreen.getContext('2d', { alpha: false });
    if (!ctx) {
      return { ok: false, error: 'No se pudo crear el lienzo de grabación' };
    }
    ctx.fillStyle = '#06090f';
    ctx.fillRect(0, 0, RECORDING_WIDTH, RECORDING_HEIGHT);

    const videoStream = offscreen.captureStream(RECORDING_FPS);
    const combinedTracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
    if (audioStream) {
      for (const track of audioStream.getAudioTracks()) {
        if (track.readyState === 'live') {
          combinedTracks.push(track);
        }
      }
    }
    const stream = new MediaStream(combinedTracks);
    const mimeType = pickSupportedRecordingMimeType();

    let recorder: MediaRecorder;
    try {
      const options: MediaRecorderOptions = {
        videoBitsPerSecond: RECORDING_BITRATE_BPS,
      };
      if (mimeType) {
        options.mimeType = mimeType;
      }
      recorder = new MediaRecorder(stream, options);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        for (const t of videoStream.getTracks()) t.stop();
        return { ok: false, error: 'No se pudo iniciar MediaRecorder' };
      }
    }

    this.offscreenCanvas = offscreen;
    this.offscreenCtx = ctx;
    this.captureStream = videoStream;
    this.recorder = recorder;
    this.chunks = [];
    this.mimeType = recorder.mimeType || mimeType || 'video/webm';
    this.lastFrameMs = 0;
    this.startedAtMs = performance.now();
    this.recording = true;
    this.stopPromise = null;

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    try {
      recorder.start(1000);
    } catch {
      this.cleanupTracks();
      this.recording = false;
      return { ok: false, error: 'No se pudo comenzar la grabación' };
    }

    return { ok: true };
  }

  public captureFrame(sourceCanvas: HTMLCanvasElement): void {
    if (!this.recording || !this.offscreenCtx || !this.offscreenCanvas) return;
    const now = performance.now();
    // Throttle gently toward 30 fps while letting first frame copy immediately
    if (this.lastFrameMs > 0 && now - this.lastFrameMs < 1000 / (RECORDING_FPS + 2)) {
      return;
    }
    const srcW = sourceCanvas.width;
    const srcH = sourceCanvas.height;
    if (srcW <= 0 || srcH <= 0) return;

    this.lastFrameMs = now;
    const ctx = this.offscreenCtx;
    const fit = computeContainFitRect(srcW, srcH, RECORDING_WIDTH, RECORDING_HEIGHT);
    if (fit.x > 0 || fit.y > 0) {
      ctx.fillStyle = '#06090f';
      ctx.fillRect(0, 0, RECORDING_WIDTH, RECORDING_HEIGHT);
    }
    ctx.drawImage(sourceCanvas, 0, 0, srcW, srcH, fit.x, fit.y, fit.w, fit.h);
  }

  public stop(): Promise<RecordingStopResult> {
    if (this.stopPromise) return this.stopPromise;
    const recorder = this.recorder;
    if (!this.recording || !recorder) {
      this.cleanupTracks();
      this.recording = false;
      return Promise.resolve({
        saved: false,
        filename: null,
        bytes: 0,
        mimeType: this.mimeType,
      });
    }

    this.recording = false;
    this.stopPromise = new Promise<RecordingStopResult>((resolve) => {
      const finalize = () => {
        const mime = this.mimeType || 'video/webm';
        const blob = new Blob(this.chunks, { type: mime });
        const bytes = blob.size;
        this.chunks = [];
        this.cleanupTracks();
        this.recorder = null;
        this.offscreenCanvas = null;
        this.offscreenCtx = null;
        this.startedAtMs = 0;

        if (bytes <= 0 || typeof document === 'undefined' || typeof URL === 'undefined') {
          resolve({ saved: false, filename: null, bytes: 0, mimeType: mime });
          return;
        }

        const filename = buildRecordingFilename(new Date(), mime);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);

        resolve({ saved: true, filename, bytes, mimeType: mime });
      };

      recorder.onstop = finalize;
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        } else {
          finalize();
        }
      } catch {
        finalize();
      }
    });

    return this.stopPromise;
  }

  public dispose(): void {
    const recorder = this.recorder;
    this.recording = false;
    this.chunks = [];
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        // Ignore teardown errors
      }
    }
    this.recorder = null;
    this.cleanupTracks();
    this.offscreenCanvas = null;
    this.offscreenCtx = null;
  }

  private cleanupTracks(): void {
    if (this.captureStream) {
      for (const track of this.captureStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      this.captureStream = null;
    }
  }
}
