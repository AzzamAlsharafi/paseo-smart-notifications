import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { SoundId } from "../shared/contracts";

const SAMPLE_RATE = 44100;

interface NoteSpec {
  startSec: number;
  freq: number;
  durationSec: number;
  amp: number;
  pan?: number;
  harmonics: ReadonlyArray<readonly [number, number, number]>;
}

const BELL_HARMONICS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1.0, 5.2],
  [2, 0.34, 8.5],
  [3, 0.14, 13.0],
  [4.02, 0.05, 18.0],
];

const MARIMBA_HARMONICS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1.0, 9.5],
  [4, 0.28, 22.0],
  [10, 0.04, 40.0],
];

function encodeWavStereo(left: Float64Array, right: Float64Array): Buffer {
  const numSamples = left.length;
  const numChannels = 2;
  const bitsPerSample = 16;
  const byteRate = (SAMPLE_RATE * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = numSamples * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), offset);
    buffer.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  return buffer;
}

function renderGentleAlertWav(): Buffer {
  const durationSec = 0.68;
  const notes: readonly NoteSpec[] = [
    { startSec: 0.0, freq: 783.99, durationSec: 0.34, amp: 0.85, pan: -0.12, harmonics: MARIMBA_HARMONICS },
    { startSec: 0.15, freq: 659.25, durationSec: 0.48, amp: 0.9, pan: 0.12, harmonics: BELL_HARMONICS },
  ];

  const numSamples = Math.floor(durationSec * SAMPLE_RATE);
  const left = new Float64Array(numSamples);
  const right = new Float64Array(numSamples);

  for (const note of notes) {
    const startIdx = Math.floor(note.startSec * SAMPLE_RATE);
    const length = Math.floor(note.durationSec * SAMPLE_RATE);
    const pan = note.pan ?? 0;
    const panL = Math.cos(((pan + 1) * Math.PI) / 4);
    const panR = Math.sin(((pan + 1) * Math.PI) / 4);
    const attackSec = 0.006;

    for (let i = 0; i < length; i += 1) {
      const idx = startIdx + i;
      if (idx >= left.length) break;
      const t = i / SAMPLE_RATE;
      const attack = t < attackSec ? t / attackSec : 1;
      const tailFade = t > note.durationSec - 0.02 ? Math.max(0, (note.durationSec - t) / 0.02) : 1;

      let sample = 0;
      for (const [ratio, weight, decay] of note.harmonics) {
        sample += weight * Math.exp(-t * decay) * Math.sin(2 * Math.PI * note.freq * ratio * t);
      }
      const v = sample * note.amp * attack * tailFade;
      left[idx] += v * panL;
      right[idx] += v * panR;
    }
  }

  let peak = 0;
  for (let i = 0; i < numSamples; i += 1) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  const scale = peak > 0 ? 0.78 / peak : 1;
  for (let i = 0; i < numSamples; i += 1) {
    left[i] *= scale;
    right[i] *= scale;
  }
  return encodeWavStereo(left, right);
}

let cachedAlertBase64: string | null = null;

function getAlertBase64(): string {
  if (!cachedAlertBase64) {
    cachedAlertBase64 = renderGentleAlertWav().toString("base64");
  }
  return cachedAlertBase64;
}

function mimeTypeForPath(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".mp3":
      return "audio/mpeg";
    case ".ogg":
    case ".oga":
      return "audio/ogg";
    case ".m4a":
      return "audio/mp4";
    case ".flac":
      return "audio/flac";
    default:
      return "audio/wav";
  }
}

export interface ResolvedSound {
  base64: string;
  mimeType: string;
  label: string;
}

export function resolveSoundAudio(soundId: SoundId, customSoundPath?: string): ResolvedSound {
  if (soundId === "custom") {
    const trimmed = customSoundPath?.trim() ?? "";
    if (trimmed.length > 0 && existsSync(trimmed)) {
      try {
        const bytes = readFileSync(trimmed);
        if (bytes.length > 0 && bytes.length <= 5 * 1024 * 1024) {
          return {
            base64: bytes.toString("base64"),
            mimeType: mimeTypeForPath(trimmed),
            label: "Custom Audio File",
          };
        }
      } catch (error) {
        console.warn("[paseo-notify] Failed to read custom sound file, falling back to Gentle Alert:", error);
      }
    }
    return {
      base64: getAlertBase64(),
      mimeType: "audio/wav",
      label: "Gentle Alert (fallback)",
    };
  }

  return {
    base64: getAlertBase64(),
    mimeType: "audio/wav",
    label: "Gentle Alert",
  };
}
