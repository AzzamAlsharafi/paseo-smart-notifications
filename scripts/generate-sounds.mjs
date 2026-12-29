#!/usr/bin/env node
/**
 * Regenerates assets/sounds/alert.wav (original Gentle Alert chime, Apache-2.0 / CC0-1.0).
 * Run with: node scripts/generate-sounds.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "..", "assets", "sounds");
mkdirSync(outDir, { recursive: true });

const SAMPLE_RATE = 44100;
const BELL_HARMONICS = [
  [1, 1.0, 5.2],
  [2, 0.34, 8.5],
  [3, 0.14, 13.0],
  [4.02, 0.05, 18.0],
];
const MARIMBA_HARMONICS = [
  [1, 1.0, 9.5],
  [4, 0.28, 22.0],
  [10, 0.04, 40.0],
];

const durationSec = 0.68;
const notes = [
  { startSec: 0.0, freq: 783.99, durationSec: 0.34, amp: 0.85, pan: -0.12, harmonics: MARIMBA_HARMONICS },
  { startSec: 0.15, freq: 659.25, durationSec: 0.48, amp: 0.9, pan: 0.12, harmonics: BELL_HARMONICS },
];

const numSamples = Math.floor(durationSec * SAMPLE_RATE);
const left = new Float64Array(numSamples);
const right = new Float64Array(numSamples);

for (const note of notes) {
  const startIdx = Math.floor(note.startSec * SAMPLE_RATE);
  const length = Math.floor(note.durationSec * SAMPLE_RATE);
  const panL = Math.cos(((note.pan + 1) * Math.PI) / 4);
  const panR = Math.sin(((note.pan + 1) * Math.PI) / 4);
  for (let i = 0; i < length; i += 1) {
    const idx = startIdx + i;
    if (idx >= numSamples) break;
    const t = i / SAMPLE_RATE;
    const attack = t < 0.006 ? t / 0.006 : 1;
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
for (let i = 0; i < numSamples; i += 1) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
const scale = peak > 0 ? 0.78 / peak : 1;

const dataSize = numSamples * 4;
const buffer = Buffer.alloc(44 + dataSize);
buffer.write("RIFF", 0);
buffer.writeUInt32LE(36 + dataSize, 4);
buffer.write("WAVE", 8);
buffer.write("fmt ", 12);
buffer.writeUInt32LE(16, 16);
buffer.writeUInt16LE(1, 20);
buffer.writeUInt16LE(2, 22);
buffer.writeUInt32LE(SAMPLE_RATE, 24);
buffer.writeUInt32LE(SAMPLE_RATE * 4, 28);
buffer.writeUInt16LE(4, 32);
buffer.writeUInt16LE(16, 34);
buffer.write("data", 36);
buffer.writeUInt32LE(dataSize, 40);

let offset = 44;
for (let i = 0; i < numSamples; i += 1) {
  buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i] * scale)) * 32767), offset);
  buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i] * scale)) * 32767), offset + 2);
  offset += 4;
}

const target = join(outDir, "alert.wav");
writeFileSync(target, buffer);
console.log(`Generated ${target} (${buffer.length} bytes)`);
