import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { presets, type Preset } from './hosted-contract.ts';

export async function documentImage(preset: Preset, type: string, mismatch: boolean) {
  if (!['state-id', 'license', 'passport'].includes(type)) throw new Error('Invalid sample type');
  const name = mismatch ? 'Taylor Sample' : presets[preset].name;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="760"><rect width="1200" height="760" fill="#eef3f5"/><g font-family="DejaVu Sans,Arial,sans-serif" fill="#17252b"><text x="70" y="95" font-size="48">SYNTHETIC ${type.toUpperCase()}</text><text x="70" y="220" font-size="36">Full Name</text><text x="70" y="280" font-size="48">${name}</text><text x="70" y="395" font-size="36">Date of Birth</text><text x="70" y="455" font-size="48">1990-04-12</text><text x="70" y="680" font-size="30">FICTIONAL TEST DOCUMENT - NOT VALID ID</text></g></svg>`;
  const portrait = await sharp(await readFile(new URL('../src/samples/avery-id.jpg', import.meta.url)))
    .resize(270, 270, { fit: 'cover' }).toBuffer();
  return sharp(Buffer.from(svg)).composite([{ input: portrait, left: 870, top: 205 }]).jpeg({ quality: 92 }).toBuffer();
}
