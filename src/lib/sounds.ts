export type SoundKind =
  | "move"
  | "capture"
  | "check"
  | "castle"
  | "start"
  | "end"
  | "notify";

const SOUND_FILES = {
  move: "/sounds/Move.mp3",
  capture: "/sounds/Capture.mp3",
  check: "/sounds/GenericNotify.mp3",
  start: "/sounds/Confirmation.mp3",
  end: "/sounds/GenericNotify.mp3",
  notify: "/sounds/Error.mp3",
} as const;

type BufferKey = keyof typeof SOUND_FILES;

let audioCtx: AudioContext | null = null;
const bufferCache = new Map<BufferKey, AudioBuffer>();
const loadingCache = new Map<BufferKey, Promise<AudioBuffer | null>>();
let preloaded = false;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioContextClass) return null;
    audioCtx = new AudioContextClass();
  }
  return audioCtx;
}

async function loadBuffer(key: BufferKey): Promise<AudioBuffer | null> {
  const existing = bufferCache.get(key);
  if (existing) return existing;

  const inflight = loadingCache.get(key);
  if (inflight) return inflight;

  const ctx = getCtx();
  if (!ctx) return null;

  const promise = fetch(SOUND_FILES[key], { cache: "force-cache" })
    .then((res) => (res.ok ? res.arrayBuffer() : null))
    .then((arr) => (arr ? ctx.decodeAudioData(arr) : null))
    .then((decoded) => {
      if (decoded) bufferCache.set(key, decoded);
      return decoded;
    })
    .catch(() => null)
    .finally(() => {
      loadingCache.delete(key);
    });

  loadingCache.set(key, promise);
  return promise;
}

export function unlockAndPreloadSounds() {
  if (typeof window === "undefined") return;
  const ctx = getCtx();
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  if (!preloaded) {
    preloaded = true;
    (Object.keys(SOUND_FILES) as BufferKey[]).forEach((key) => {
      void loadBuffer(key);
    });
  }
}

function playBuffer(key: BufferKey, volume = 0.85, delaySec = 0) {
  const ctx = getCtx();
  const buffer = bufferCache.get(key);

  if (ctx && buffer) {
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(ctx.destination);
    source.start(ctx.currentTime + delaySec);
    return;
  }

  // Fallback before AudioBuffer finishes decoding
  if (typeof window === "undefined") return;
  const trigger = () => {
    try {
      const audio = new Audio(SOUND_FILES[key]);
      audio.volume = volume;
      audio.play().catch(() => {});
    } catch {
      // ignore autoplay blocks
    }
  };
  if (delaySec > 0) {
    setTimeout(trigger, delaySec * 1000);
  } else {
    trigger();
  }
  void loadBuffer(key);
}

export function playSound(kind: SoundKind, enabled = true) {
  if (!enabled || typeof window === "undefined") return;
  try {
    switch (kind) {
      case "move":
        playBuffer("move", 0.9);
        break;
      case "capture":
        playBuffer("capture", 0.95);
        break;
      case "castle":
        playBuffer("move", 0.85, 0);
        playBuffer("move", 0.85, 0.095);
        break;
      case "check":
        playBuffer("move", 0.8, 0);
        playBuffer("check", 0.75, 0.04);
        break;
      case "start":
        playBuffer("start", 0.75);
        break;
      case "end":
        playBuffer("end", 0.85);
        break;
      case "notify":
        playBuffer("notify", 0.65);
        break;
    }
  } catch {
    // Ignore audio errors on restricted devices
  }
}
