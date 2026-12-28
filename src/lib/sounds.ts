let audioCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  freq: number,
  duration: number,
  type: OscillatorType = "sine",
  volume = 0.08,
  endFreq?: number
) {
  const ctx = getCtx();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
  }

  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + duration);
}

export type SoundKind =
  | "move"
  | "capture"
  | "check"
  | "castle"
  | "start"
  | "end"
  | "notify";

export function playSound(kind: SoundKind, enabled = true) {
  if (!enabled) return;
  try {
    switch (kind) {
      case "move":
        playTone(280, 0.065, "triangle", 0.09, 170);
        break;
      case "capture":
        playTone(220, 0.09, "sawtooth", 0.07, 90);
        setTimeout(() => playTone(160, 0.06, "triangle", 0.08, 80), 25);
        break;
      case "castle":
        playTone(260, 0.06, "triangle", 0.08, 180);
        setTimeout(() => playTone(320, 0.06, "triangle", 0.08, 220), 80);
        break;
      case "check":
        playTone(520, 0.12, "triangle", 0.09, 410);
        setTimeout(() => playTone(660, 0.14, "sine", 0.07, 500), 60);
        break;
      case "start":
        playTone(440, 0.12, "sine", 0.07);
        setTimeout(() => playTone(554, 0.16, "sine", 0.07), 110);
        break;
      case "end":
        playTone(523, 0.16, "sine", 0.08);
        setTimeout(() => playTone(392, 0.18, "sine", 0.08), 140);
        setTimeout(() => playTone(330, 0.28, "sine", 0.07), 290);
        break;
      case "notify":
        playTone(620, 0.09, "sine", 0.05);
        break;
    }
  } catch {
    // Ignore audio errors on restricted devices
  }
}

