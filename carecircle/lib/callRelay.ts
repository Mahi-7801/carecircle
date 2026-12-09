/**
 * Self-hosted browser audio/video WebSocket relay helpers used automatically
 * when peer-to-peer WebRTC host candidates cannot connect across separate NATs.
 */

const TARGET_SAMPLE_RATE = 16000;
const MIN_BATCH_SAMPLES = 2560; // ~160ms @ 16kHz

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(binary);
}

function base64ToFloat32(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i += 1) {
    out[i] = int16[i] / 32768;
  }
  return out;
}

function downsampleToInt16(input: Float32Array, inRate: number, outRate: number): Int16Array {
  if (inRate <= outRate) {
    const res = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      res[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return res;
  }
  const ratio = inRate / outRate;
  const len = Math.max(1, Math.floor(input.length / ratio));
  const res = new Int16Array(len);
  for (let i = 0; i < len; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j];
      count += 1;
    }
    const sample = count > 0 ? sum / count : input[start] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    res[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return res;
}

type AudioContextCtor = new () => AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export function startPcmAudioSender(
  stream: MediaStream,
  isMuted: () => boolean,
  onPacket: (b64: string, sampleRate: number) => void
): () => void {
  const Ctor = getAudioContextCtor();
  const audioTracks = stream.getAudioTracks();
  if (!Ctor || audioTracks.length === 0) return () => {};

  let stopped = false;
  const ctx = new Ctor();
  void ctx.resume().catch(() => {});
  const audioOnly = new MediaStream(audioTracks);
  const source = ctx.createMediaStreamSource(audioOnly);
  const processor = ctx.createScriptProcessor(2048, 1, 1);
  const silent = ctx.createGain();
  silent.gain.value = 0;

  let acc: number[] = [];
  processor.onaudioprocess = (ev) => {
    if (stopped || isMuted()) {
      acc = [];
      return;
    }
    const input = ev.inputBuffer.getChannelData(0);
    const pcm = downsampleToInt16(input, ctx.sampleRate || 48000, TARGET_SAMPLE_RATE);
    for (let i = 0; i < pcm.length; i += 1) acc.push(pcm[i]);
    if (acc.length >= MIN_BATCH_SAMPLES) {
      const batch = Int16Array.from(acc);
      acc = [];
      onPacket(int16ToBase64(batch), TARGET_SAMPLE_RATE);
    }
  };

  source.connect(processor);
  processor.connect(silent);
  silent.connect(ctx.destination);

  return () => {
    stopped = true;
    try {
      processor.disconnect();
      source.disconnect();
      silent.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    void ctx.close().catch(() => {});
  };
}

export interface PcmAudioPlayer {
  playChunk: (b64: string, sampleRate?: number) => void;
  resume: () => void;
  close: () => void;
}

export function createPcmAudioPlayer(onBlocked?: () => void): PcmAudioPlayer {
  const Ctor = getAudioContextCtor();
  let ctx: AudioContext | null = null;
  let nextPlayTime = 0;
  let closed = false;

  const ensureCtx = (): AudioContext | null => {
    if (closed || !Ctor) return null;
    if (!ctx) ctx = new Ctor();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => onBlocked?.());
    }
    return ctx;
  };

  return {
    playChunk(b64: string, sampleRate = TARGET_SAMPLE_RATE) {
      const audioCtx = ensureCtx();
      if (!audioCtx) return;
      try {
        const floats = base64ToFloat32(b64);
        if (floats.length === 0) return;
        const rate = sampleRate > 0 ? sampleRate : TARGET_SAMPLE_RATE;
        const buf = audioCtx.createBuffer(1, floats.length, rate);
        buf.getChannelData(0).set(floats);
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(audioCtx.destination);
        const now = audioCtx.currentTime;
        if (nextPlayTime < now || nextPlayTime - now > 0.35) {
          nextPlayTime = now + 0.05;
        }
        src.start(nextPlayTime);
        nextPlayTime += buf.duration;
      } catch {
        // Ignore malformed packet
      }
    },
    resume() {
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    },
    close() {
      closed = true;
      if (ctx) {
        void ctx.close().catch(() => {});
        ctx = null;
      }
    },
  };
}

export function startCanvasFrameSender(
  getVideoEl: () => HTMLVideoElement | null,
  isCamOff: () => boolean,
  onFrame: (dataUrl: string) => void
): () => void {
  if (typeof document === 'undefined') return () => {};
  const canvas = document.createElement('canvas');
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return () => {};

  const timer = setInterval(() => {
    if (isCamOff()) return;
    const video = getVideoEl();
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    const maxDim = 240;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(64, Math.round(video.videoWidth * scale));
    const h = Math.max(64, Math.round(video.videoHeight * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx2d.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.44);
    if (dataUrl && dataUrl.startsWith('data:image/')) {
      onFrame(dataUrl);
    }
  }, 180);

  return () => clearInterval(timer);
}
