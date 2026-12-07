import { Asset } from 'expo-asset';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { Platform, Vibration } from 'react-native';

export type SoundKind = 'sos' | 'alert' | 'message' | 'call' | 'ringback' | 'confirm';

const SOS_ALARM_DEFAULT_MS = 22_000;

let heartSafeModePref = false;
let soundVolumePrefPct = 100;

export function isVibrateOnlyActive(): boolean {
  return soundVolumePrefPct <= 0;
}

function effectiveSoundScale(isUrgentSos: boolean = false): number {
  if (soundVolumePrefPct <= 0) return 0;
  const base = Math.max(0, Math.min(100, soundVolumePrefPct)) / 100;
  return heartSafeModePref ? base * (isUrgentSos ? 0.45 : 0.72) : base;
}

export function triggerGentleVibrate(pattern: number[] = [0, 220, 140, 220]): void {
  try {
    if (Platform.OS === 'web') {
      const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { vibrate?: (p: number | number[]) => boolean }) : null;
      nav?.vibrate?.(pattern);
    } else {
      Vibration.vibrate(pattern);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => { });
    }
  } catch {
    /* ignore vibration unsupported */
  }
}

export function getSoundPreferences(): { heartSafeMode: boolean; soundVolume: number; vibrateOnly: boolean } {
  return {
    heartSafeMode: heartSafeModePref,
    soundVolume: soundVolumePrefPct,
    vibrateOnly: isVibrateOnlyActive(),
  };
}

export function setSoundPreferences(opts: { heartSafeMode?: boolean; soundVolume?: number }): void {
  if (opts.heartSafeMode !== undefined) {
    heartSafeModePref = Boolean(opts.heartSafeMode);
  }
  if (opts.soundVolume !== undefined && Number.isFinite(opts.soundVolume)) {
    soundVolumePrefPct = Math.max(0, Math.min(100, Math.round(opts.soundVolume)));
  } else if (opts.heartSafeMode === true && opts.soundVolume === undefined) {
    soundVolumePrefPct = 0;
  }
  if (isVibrateOnlyActive()) {
    try {
      Speech.stop();
    } catch {
      /* ignore */
    }
    stopSosAlarm();
    stopCallRingtone();
  }
}

const SOUND_ASSETS: Record<SoundKind, number> = {
  sos: require('../assets/sounds/sos.wav'),
  alert: require('../assets/sounds/alert.wav'),
  message: require('../assets/sounds/message.wav'),
  call: require('../assets/sounds/call.wav'),
  ringback: require('../assets/sounds/ringback.wav'),
  confirm: require('../assets/sounds/confirm.wav'),
};

const VOLUMES: Record<SoundKind, number> = {
  sos: 1.0,
  alert: 0.95,
  call: 0.98,
  ringback: 0.72,
  message: 0.85,
  confirm: 0.85,
};

let audioModeReady = false;
let webCtx: AudioContext | null = null;
let webMasterOut: AudioNode | null = null;
let webUnlockInstalled = false;
let webAudioUnlocked = Platform.OS !== 'web';
const webUnlockListeners = new Set<(unlocked: boolean) => void>();
const webBufferCache = new Map<SoundKind, AudioBuffer>();
const webBufferPromises = new Map<SoundKind, Promise<AudioBuffer | null>>();

function markWebAudioUnlocked(): void {
  if (webAudioUnlocked) return;
  webAudioUnlocked = true;
  for (const fn of webUnlockListeners) {
    try {
      fn(true);
    } catch {
      /* ignore */
    }
  }
}

export function isWebAudioUnlocked(): boolean {
  if (Platform.OS !== 'web') return true;
  if (webCtx && (webCtx.state as AudioContextState) === 'running') return true;
  return webAudioUnlocked;
}

export function subscribeWebAudioUnlock(fn: (unlocked: boolean) => void): () => void {
  webUnlockListeners.add(fn);
  return () => {
    webUnlockListeners.delete(fn);
  };
}

export async function unlockWebAudioNow(): Promise<boolean> {
  if (Platform.OS !== 'web') return true;
  const ctx = getWebAudioCtx();
  if (ctx) {
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => { });
    }
    if ((ctx.state as AudioContextState) === 'running') {
      markWebAudioUnlocked();
      return true;
    }
  }
  return false;
}

let ringtoneTimer: ReturnType<typeof setInterval> | null = null;
let ringtonePlayer: AudioPlayer | null = null;
let ringtoneWebSource: AudioBufferSourceNode | null = null;
let ringtoneWebAudioEl: HTMLAudioElement | null = null;
let ringtoneKindActive: 'call' | 'ringback' | null = null;

let sosAlarmActive = false;
let sosStopTimer: ReturnType<typeof setTimeout> | null = null;
let sosHapticTimer: ReturnType<typeof setInterval> | null = null;
let sosNativePlayer: AudioPlayer | null = null;
let sosWebSource: AudioBufferSourceNode | null = null;
let sosWebGainNode: GainNode | null = null;
let sosWebAudioEl: HTMLAudioElement | null = null;
let sosWebSynthTimer: ReturnType<typeof setInterval> | null = null;
let sosDuckActive = false;
let sosDuckRestoreTimer: ReturnType<typeof setTimeout> | null = null;
let sosUrgentSpeechTimers: ReturnType<typeof setTimeout>[] = [];
const sosListeners = new Set<(active: boolean) => void>();

function notifySosListeners(): void {
  for (const fn of sosListeners) {
    try {
      fn(sosAlarmActive);
    } catch {
      /* ignore */
    }
  }
}

export function isSosAlarmActive(): boolean {
  return sosAlarmActive;
}

export function subscribeSosAlarm(fn: (active: boolean) => void): () => void {
  sosListeners.add(fn);
  return () => {
    sosListeners.delete(fn);
  };
}

function getWebAudioCtx(): AudioContext | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  if (!webCtx) {
    const Ctor =
      (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctor) {
      webCtx = new Ctor();
    }
  }
  return webCtx;
}

function getWebMasterOut(ctx: AudioContext): AudioNode {
  if (webMasterOut) return webMasterOut;
  // DynamicsCompressor keeps boosted alarm audio maximally loud on laptop/phone speakers without digital clipping
  if (typeof ctx.createDynamicsCompressor === 'function') {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 6;
    comp.ratio.value = 12;
    comp.attack.value = 0.003;
    comp.release.value = 0.12;
    comp.connect(ctx.destination);
    webMasterOut = comp;
    return comp;
  }
  webMasterOut = ctx.destination;
  return ctx.destination;
}

function installWebAudioUnlocker(): void {
  if (Platform.OS !== 'web' || webUnlockInstalled || typeof window === 'undefined') return;
  webUnlockInstalled = true;
  const unlock = () => {
    const ctx = getWebAudioCtx();
    if (ctx) {
      if (ctx.state === 'suspended') {
        void ctx.resume()
          .then(() => {
            if ((ctx.state as AudioContextState) === 'running') markWebAudioUnlocked();
          })
          .catch(() => { });
      } else if ((ctx.state as AudioContextState) === 'running') {
        markWebAudioUnlocked();
      }
    } else {
      markWebAudioUnlocked();
    }
  };
  for (const ev of ['pointerdown', 'touchstart', 'keydown', 'click'] as const) {
    window.addEventListener(ev, unlock, { passive: true, capture: true });
  }
}

installWebAudioUnlocker();

async function ensureAudioMode(): Promise<void> {
  if (audioModeReady) return;
  audioModeReady = true;
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      interruptionMode: 'mixWithOthers',
    });
  } catch {
    // Web / unsupported platforms can ignore audio session mode setup.
  }
}

function triggerHaptic(kind: SoundKind): void {
  if (Platform.OS === 'web') return;
  try {
    const task =
      kind === 'sos'
        ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
        : kind === 'alert'
          ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
          : kind === 'confirm'
            ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
            : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Promise.resolve(task).catch(() => {
      // Ignore haptic unavailability on simulators or unsupported devices.
    });
  } catch {
    // Ignore synchronous haptic errors.
  }
}

async function loadWebAudioBuffer(kind: SoundKind): Promise<AudioBuffer | null> {
  if (webBufferCache.has(kind)) return webBufferCache.get(kind)!;
  const pending = webBufferPromises.get(kind);
  if (pending) return pending;

  const p = (async () => {
    try {
      const ctx = getWebAudioCtx();
      if (!ctx) return null;
      const asset = Asset.fromModule(SOUND_ASSETS[kind]);
      if (!asset.uri) await asset.downloadAsync();
      if (!asset.uri) return null;
      const res = await fetch(asset.uri);
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      webBufferCache.set(kind, decoded);
      return decoded;
    } catch {
      return null;
    } finally {
      webBufferPromises.delete(kind);
    }
  })();

  webBufferPromises.set(kind, p);
  return p;
}

function playWebSynthTone(ctx: AudioContext, kind: SoundKind): void {
  const now = ctx.currentTime;
  const out = getWebMasterOut(ctx);
  const notes: Record<SoundKind, [number, number, number][]> = {
    sos: [
      [880, 0.0, 0.34],
      [1320, 0.0, 0.34],
      [1175, 0.36, 0.34],
      [1760, 0.36, 0.34],
      [880, 0.72, 0.34],
      [1320, 0.72, 0.34],
    ],
    alert: [
      [784, 0.0, 0.16],
      [988, 0.18, 0.18],
    ],
    message: [[784, 0.0, 0.14]],
    call: [
      [659, 0.0, 0.22],
      [880, 0.24, 0.26],
      [1318, 0.56, 0.24],
    ],
    ringback: [
      [440, 0.0, 0.85],
      [480, 0.0, 0.85],
    ],
    confirm: [
      [587, 0.0, 0.1],
      [880, 0.11, 0.15],
    ],
  };

  for (const [freq, startOffset, dur] of notes[kind]) {
    const scale = effectiveSoundScale(kind === 'sos');
    if (scale <= 0) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'sos' ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(freq, now + startOffset);
    const amp = (kind === 'sos' ? (sosDuckActive ? 0.08 : 0.65) : VOLUMES[kind] * 0.28) * scale;
    gain.gain.setValueAtTime(0.001, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(amp, now + startOffset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + dur);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + dur + 0.02);
  }
}

async function tryResumeWebCtx(ctx: AudioContext, maxWaitMs = 90): Promise<boolean> {
  if (ctx.state === 'running') {
    markWebAudioUnlocked();
    return true;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      ctx.resume().catch(() => { }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  const running = (ctx.state as AudioContextState) === 'running';
  if (running) {
    markWebAudioUnlocked();
  }
  return running;
}

async function playOnceWeb(kind: SoundKind): Promise<void> {
  if (isVibrateOnlyActive()) {
    triggerGentleVibrate();
    return;
  }
  installWebAudioUnlocker();
  const ctx = getWebAudioCtx();
  if (!ctx) return;

  // Never await ctx.resume() unboundedly: in browsers before user gesture it hangs until a
  // random future click, which otherwise replays stale sounds minutes later.
  const unlocked = await tryResumeWebCtx(ctx, 90);
  if (!unlocked) return;

  const scale = effectiveSoundScale(kind === 'sos');
  if (scale <= 0) return;

  const buf = await loadWebAudioBuffer(kind);
  if (buf && ctx.state === 'running') {
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = (kind === 'sos' ? 2.4 : VOLUMES[kind] * 1.25) * scale;
    src.buffer = buf;
    src.connect(gain);
    gain.connect(getWebMasterOut(ctx));
    src.start(0);
    return;
  }
  if (ctx.state === 'running') {
    playWebSynthTone(ctx, kind);
  }
}

function playOnceNative(kind: SoundKind): void {
  const scale = effectiveSoundScale(kind === 'sos');
  if (scale <= 0) {
    triggerGentleVibrate();
    return;
  }
  try {
    // Fresh player per play avoids stale seekTo(0)/isLoaded issues on repeated triggers
    const player = createAudioPlayer(SOUND_ASSETS[kind]);
    player.volume = Math.max(0.02, Math.min(1, VOLUMES[kind] * scale));
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      sub.remove();
      clearTimeout(safetyTimer);
      try {
        player.remove();
      } catch {
        /* already removed */
      }
    };
    const sub = player.addListener('playbackStatusUpdate', (st) => {
      if (st.didJustFinish) dispose();
    });
    const safetyTimer = setTimeout(dispose, 5500);
    player.play();
  } catch {
    /* ignore playback failures on unsupported devices */
  }
}

function clearUrgentSosSpeechTimers(): void {
  for (const id of sosUrgentSpeechTimers) {
    clearTimeout(id);
  }
  sosUrgentSpeechTimers = [];
}

function setSosAlarmDucked(ducked: boolean): void {
  sosDuckActive = ducked;
  if (sosDuckRestoreTimer) {
    clearTimeout(sosDuckRestoreTimer);
    sosDuckRestoreTimer = null;
  }
  if (sosNativePlayer) {
    try {
      const scale = effectiveSoundScale(true);
      sosNativePlayer.volume = scale <= 0 ? 0 : ducked ? Math.min(0.06, scale * 0.06) : Math.min(1.0, scale);
    } catch {
      /* ignore */
    }
  }
  if (sosWebGainNode) {
    const scale = effectiveSoundScale(true);
    const val = scale <= 0 ? 0 : (ducked ? 0.16 : 2.6) * scale;
    try {
      if (webCtx) {
        sosWebGainNode.gain.setValueAtTime(val, webCtx.currentTime);
      } else {
        sosWebGainNode.gain.value = val;
      }
    } catch {
      sosWebGainNode.gain.value = val;
    }
  }
  if (ducked) {
    sosDuckRestoreTimer = setTimeout(() => {
      if (sosAlarmActive) {
        setSosAlarmDucked(false);
      }
    }, 9500);
  }
}

/** Stop any active 20+ second SOS emergency siren immediately. */
export function stopSosAlarm(): void {
  const wasActive = sosAlarmActive;
  sosAlarmActive = false;
  sosDuckActive = false;
  clearUrgentSosSpeechTimers();
  if (sosDuckRestoreTimer) {
    clearTimeout(sosDuckRestoreTimer);
    sosDuckRestoreTimer = null;
  }
  if (sosStopTimer) {
    clearTimeout(sosStopTimer);
    sosStopTimer = null;
  }
  if (sosHapticTimer) {
    clearInterval(sosHapticTimer);
    sosHapticTimer = null;
  }
  if (sosWebSynthTimer) {
    clearInterval(sosWebSynthTimer);
    sosWebSynthTimer = null;
  }
  if (sosWebSource) {
    try {
      sosWebSource.stop();
      sosWebSource.disconnect();
    } catch {
      /* already stopped */
    }
    sosWebSource = null;
  }
  if (sosWebGainNode) {
    try {
      sosWebGainNode.disconnect();
    } catch {
      /* ignore */
    }
    sosWebGainNode = null;
  }
  if (sosWebAudioEl) {
    try {
      sosWebAudioEl.loop = false;
      sosWebAudioEl.pause();
      sosWebAudioEl.currentTime = 0;
    } catch {
      /* ignore */
    }
    sosWebAudioEl = null;
  }
  if (sosNativePlayer) {
    try {
      sosNativePlayer.loop = false;
      sosNativePlayer.pause();
      sosNativePlayer.remove();
    } catch {
      /* ignore */
    }
    sosNativePlayer = null;
  }
  if (wasActive) notifySosListeners();
}

/**
 * Play a loud, continuous SOS emergency siren for at least 20 seconds (default 22s).
 * Boosted through a DynamicsCompressor on Web so laptop & phone speakers sound loud and clear.
 */
export async function startSosAlarm(durationMs: number = SOS_ALARM_DEFAULT_MS): Promise<void> {
  stopSosAlarm();
  const safeDurationMs = Math.max(20_000, durationMs);
  sosAlarmActive = true;
  notifySosListeners();

  // Heart Safety Vibrate Only: no sudden loud siren burst on this phone; vibrate gently instead
  if (isVibrateOnlyActive()) {
    triggerGentleVibrate([0, 260, 200, 260]);
    sosHapticTimer = setInterval(() => triggerGentleVibrate([0, 240, 200, 240]), 2800);
    sosStopTimer = setTimeout(() => {
      stopSosAlarm();
    }, safeDurationMs);
    return;
  }

  triggerHaptic('sos');
  if (Platform.OS !== 'web') {
    sosHapticTimer = setInterval(() => triggerHaptic('sos'), 2500);
  }
  await ensureAudioMode();
  if (!sosAlarmActive) return;

  sosStopTimer = setTimeout(() => {
    stopSosAlarm();
  }, safeDurationMs);

  const scale = effectiveSoundScale(true);

  if (Platform.OS === 'web') {
    installWebAudioUnlocker();
    const ctx = getWebAudioCtx();
    if (ctx) {
      const unlocked = await tryResumeWebCtx(ctx, 140);
      if (!sosAlarmActive) return;
      if (unlocked) {
        const buf = await loadWebAudioBuffer('sos');
        if (!sosAlarmActive) return;
        if (buf && ctx.state === 'running') {
          const src = ctx.createBufferSource();
          const gain = ctx.createGain();
          gain.gain.value = (sosDuckActive ? 0.16 : 2.6) * scale; // Boost RMS alarm loudness through DynamicsCompressor limiter
          src.buffer = buf;
          src.loop = true;
          src.connect(gain);
          gain.connect(getWebMasterOut(ctx));
          src.start(0);
          sosWebSource = src;
          sosWebGainNode = gain;
          return;
        }
        if (ctx.state === 'running') {
          playWebSynthTone(ctx, 'sos');
          sosWebSynthTimer = setInterval(() => {
            if (sosAlarmActive) playWebSynthTone(ctx, 'sos');
          }, 1150);
          return;
        }
      }
    }
    return;
  }

  // Native iOS / Android: play SOS siren scaled by user volume for safeDurationMs
  try {
    const player = createAudioPlayer(SOUND_ASSETS.sos);
    player.volume = Math.max(0.02, Math.min(1.0, scale));
    player.loop = true;
    sosNativePlayer = player;
    player.play();
  } catch {
    /* ignore */
  }
}

/** Play one of CareCircle's built-in sound effects reliably (SOS plays >= 20s loud alarm, or gentle vibrate in Heart Safety mode). */
export async function playSound(kind: SoundKind): Promise<void> {
  if (kind === 'sos') {
    await startSosAlarm(SOS_ALARM_DEFAULT_MS);
    return;
  }
  if (isVibrateOnlyActive()) {
    triggerGentleVibrate();
    return;
  }
  triggerHaptic(kind);
  await ensureAudioMode();
  if (Platform.OS === 'web') {
    await playOnceWeb(kind);
  } else {
    playOnceNative(kind);
  }
}

async function startLoopingCallTone(kind: 'call' | 'ringback'): Promise<void> {
  if (ringtoneKindActive === kind) return;
  stopCallRingtone();
  ringtoneKindActive = kind;
  if (isVibrateOnlyActive()) {
    if (kind === 'call') {
      triggerGentleVibrate([0, 260, 200, 260]);
      ringtoneTimer = setInterval(() => {
        if (ringtoneKindActive === 'call') triggerGentleVibrate([0, 260, 200, 260]);
      }, 2200);
    }
    return;
  }
  if (kind === 'call') triggerHaptic('call');
  await ensureAudioMode();
  if (ringtoneKindActive !== kind) return;

  const scale = effectiveSoundScale(false);
  if (scale <= 0) return;

  if (Platform.OS === 'web') {
    installWebAudioUnlocker();
    const ctx = getWebAudioCtx();
    if (ctx) {
      const unlocked = await tryResumeWebCtx(ctx, 140);
      if (ringtoneKindActive !== kind) return;
      if (unlocked) {
        const buf = await loadWebAudioBuffer(kind);
        if (ringtoneKindActive !== kind) return;
        if (buf && ctx.state === 'running') {
          const src = ctx.createBufferSource();
          const gain = ctx.createGain();
          gain.gain.value = (kind === 'call' ? 1.5 : 0.9) * scale;
          src.buffer = buf;
          src.loop = true;
          src.connect(gain);
          gain.connect(getWebMasterOut(ctx));
          src.start(0);
          ringtoneWebSource = src;
          return;
        }
        if (ctx.state === 'running') {
          playWebSynthTone(ctx, kind);
          ringtoneTimer = setInterval(() => {
            if (ringtoneKindActive === kind) {
              if (kind === 'call') triggerHaptic('call');
              playWebSynthTone(ctx, kind);
            }
          }, kind === 'call' ? 2000 : 2600);
          return;
        }
      }
    }
    return;
  }

  // Native iOS / Android: loop cleanly + periodic haptic pulse for incoming calls
  try {
    const p = createAudioPlayer(SOUND_ASSETS[kind]);
    p.volume = Math.max(0.02, Math.min(1, VOLUMES[kind] * scale));
    p.loop = true;
    ringtonePlayer = p;
    p.play();
    if (kind === 'call') {
      ringtoneTimer = setInterval(() => {
        if (ringtoneKindActive === 'call') triggerHaptic('call');
      }, 2100);
    }
  } catch {
    /* ignore */
  }
}

/** Start looping the built-in incoming call ringtone on the receiver's device. */
export async function startCallRingtone(): Promise<void> {
  await startLoopingCallTone('call');
}

/** Start looping the built-in outgoing calling (ringback) tone on the caller's device. */
export async function startOutgoingRingtone(): Promise<void> {
  await startLoopingCallTone('ringback');
}

/** Stop any active incoming ringtone or outgoing calling tone immediately. */
export function stopCallRingtone(): void {
  ringtoneKindActive = null;
  if (ringtoneTimer) {
    clearInterval(ringtoneTimer);
    ringtoneTimer = null;
  }
  if (ringtoneWebSource) {
    try {
      ringtoneWebSource.stop();
      ringtoneWebSource.disconnect();
    } catch {
      /* already stopped */
    }
    ringtoneWebSource = null;
  }
  if (ringtoneWebAudioEl) {
    try {
      ringtoneWebAudioEl.loop = false;
      ringtoneWebAudioEl.pause();
      ringtoneWebAudioEl.currentTime = 0;
    } catch {
      /* ignore */
    }
    ringtoneWebAudioEl = null;
  }
  if (ringtonePlayer) {
    try {
      ringtonePlayer.loop = false;
      ringtonePlayer.pause();
      ringtonePlayer.remove();
    } catch {
      // Ignore cleanup errors.
    }
    ringtonePlayer = null;
  }
}

let speechSeq = 0;
let speechDelayTimer: ReturnType<typeof setTimeout> | null = null;
let voiceEntitlementAllowed = true;
let activeSpeechUrgent = false;
let cachedVoiceLangs: string[] | null = null;
let loadingVoicesPromise: Promise<string[]> | null = null;

async function loadAvailableVoiceLangs(): Promise<string[]> {
  if (cachedVoiceLangs && cachedVoiceLangs.length > 0) return cachedVoiceLangs;
  if (!loadingVoicesPromise) {
    loadingVoicesPromise = Speech.getAvailableVoicesAsync()
      .then((voices) => {
        const list = Array.isArray(voices)
          ? voices
            .map((v) => (typeof v?.language === 'string' ? v.language.trim() : ''))
            .filter(Boolean)
          : [];
        if (list.length > 0) cachedVoiceLangs = list;
        return list;
      })
      .catch(() => [])
      .finally(() => {
        loadingVoicesPromise = null;
      });
  }
  return loadingVoicesPromise;
}

if (Platform.OS !== 'web') {
  // Pre-warm available TTS voice locales at startup so first reminder never hits cold-start timeout
  void loadAvailableVoiceLangs();
}

function pickBestSpeechConfig(
  text: string,
  lang: string,
  fallbackText?: string
): { speakText: string; locale: string | undefined } {
  const voices = cachedVoiceLangs;
  if (lang === 'te') {
    if (voices && voices.length > 0) {
      const teVoice = voices.find((v) => v.toLowerCase().startsWith('te'));
      if (teVoice) return { speakText: text, locale: teVoice };
      if (fallbackText?.trim()) {
        const enVoice =
          voices.find((v) => v.toLowerCase() === 'en-in') ||
          voices.find((v) => v.toLowerCase() === 'en-us') ||
          voices.find((v) => v.toLowerCase().startsWith('en'));
        return { speakText: fallbackText.trim(), locale: enVoice };
      }
    }
    return { speakText: text, locale: 'te-IN' };
  }

  if (voices && voices.length > 0) {
    const enVoice =
      voices.find((v) => v.toLowerCase() === 'en-in') ||
      voices.find((v) => v.toLowerCase() === 'en-us') ||
      voices.find((v) => v.toLowerCase().startsWith('en'));
    return { speakText: text, locale: enVoice };
  }
  return { speakText: text, locale: 'en-IN' };
}

/** Sync whether spoken voice reminders are permitted by current plan/trial entitlement. */
export function setVoiceEntitlementAllowed(allowed: boolean): void {
  voiceEntitlementAllowed = allowed;
  if (!allowed && !activeSpeechUrgent) stopReminderSpeech();
}

/** Stop any active spoken reminder immediately. */
export function stopReminderSpeech(): void {
  speechSeq++;
  activeSpeechUrgent = false;
  if (speechDelayTimer) {
    clearTimeout(speechDelayTimer);
    speechDelayTimer = null;
  }
  if (sosDuckActive && sosAlarmActive) {
    setSosAlarmDucked(false);
  }
  try {
    Speech.stop();
  } catch {
    // Ignore speech stop errors on unsupported browsers/devices.
  }
}

/** Speak a brief alert/message aloud cleanly across web and mobile. Urgent alerts (SOS) bypass voice locks and duck SOS siren. */
export function speakReminder(
  text: string,
  lang: string = 'en',
  opts?: { urgent?: boolean; fallbackText?: string; duckAlarm?: boolean }
): void {
  if (!voiceEntitlementAllowed && !opts?.urgent) return;
  if (isVibrateOnlyActive()) {
    triggerGentleVibrate();
    return;
  }
  const clean = text.trim();
  if (!clean) return;
  const seq = ++speechSeq;
  if (speechDelayTimer) {
    clearTimeout(speechDelayTimer);
    speechDelayTimer = null;
  }

  const shouldDuck = Boolean((opts?.urgent || opts?.duckAlarm) && sosAlarmActive);

  const speakNow = async () => {
    if (seq !== speechSeq) return;
    await Promise.race([
      loadAvailableVoiceLangs(),
      new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 500)),
    ]);
    if (seq !== speechSeq || isVibrateOnlyActive()) return;
    activeSpeechUrgent = Boolean(opts?.urgent);
    const { speakText, locale } = pickBestSpeechConfig(clean, lang, opts?.fallbackText);
    const speechVol = Math.max(0.05, Math.min(1.0, effectiveSoundScale(Boolean(opts?.urgent))));
    const restoreAlarm = () => {
      if (seq === speechSeq) {
        activeSpeechUrgent = false;
      }
      if (shouldDuck && seq === speechSeq && sosAlarmActive) {
        setSosAlarmDucked(false);
      }
    };
    if (shouldDuck && sosAlarmActive) {
      setSosAlarmDucked(true);
    }
    const fallbackClean = opts?.fallbackText?.trim();
    const speakUtterance = (utteranceText: string, utteranceLocale: string | undefined, allowFallbackRetry: boolean) => {
      try {
        Speech.speak(utteranceText, {
          ...(utteranceLocale ? { language: utteranceLocale } : {}),
          rate: 0.94,
          pitch: 1.0,
          volume: speechVol,
          onDone: restoreAlarm,
          onStopped: restoreAlarm,
          onError: () => {
            if (allowFallbackRetry && fallbackClean && fallbackClean !== utteranceText && seq === speechSeq && !isVibrateOnlyActive()) {
              const enFallbackConfig = pickBestSpeechConfig(fallbackClean, 'en');
              speakUtterance(enFallbackConfig.speakText, enFallbackConfig.locale, false);
              return;
            }
            restoreAlarm();
          },
        });
      } catch {
        if (allowFallbackRetry && fallbackClean && fallbackClean !== utteranceText && seq === speechSeq && !isVibrateOnlyActive()) {
          const enFallbackConfig = pickBestSpeechConfig(fallbackClean, 'en');
          speakUtterance(enFallbackConfig.speakText, enFallbackConfig.locale, false);
          return;
        }
        restoreAlarm();
      }
    };
    speakUtterance(speakText, locale, true);
  };

  try {
    const synth =
      Platform.OS === 'web' && typeof window !== 'undefined'
        ? (window as unknown as { speechSynthesis?: { speaking?: boolean; pending?: boolean } }).speechSynthesis
        : undefined;
    const isBusy = Platform.OS !== 'web' || Boolean(synth?.speaking || synth?.pending);
    if (isBusy) {
      Speech.stop();
      // Delay slightly after Speech.stop() so Chromium/Windows speechSynthesis does not drop the new utterance
      speechDelayTimer = setTimeout(() => {
        void speakNow();
      }, Platform.OS === 'web' ? 85 : 40);
      return;
    }
  } catch {
    // Fall through to speak directly
  }
  void speakNow();
}

/**
 * Play urgent SOS voice (location name & sender) clearly over a looping SOS siren:
 * lets the initial siren ring briefly, ducks siren volume while speaking, and repeats once cleanly.
 */
export function scheduleUrgentSosSpeech(
  text: string,
  lang: string = 'en',
  fallbackText?: string
): void {
  if (isVibrateOnlyActive()) {
    triggerGentleVibrate([0, 260, 200, 260]);
    return;
  }
  const clean = text.trim();
  if (!clean) return;
  clearUrgentSosSpeechTimers();

  const t1 = setTimeout(() => {
    speakReminder(clean, lang, { urgent: true, fallbackText, duckAlarm: true });
  }, sosAlarmActive ? 1150 : 120);

  const t2 = setTimeout(() => {
    if (sosAlarmActive) {
      speakReminder(clean, lang, { urgent: true, fallbackText, duckAlarm: true });
    }
  }, 12_500);

  sosUrgentSpeechTimers.push(t1, t2);
}
