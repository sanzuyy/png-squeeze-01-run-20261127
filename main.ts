// png-squeeze-01-run-20261127 — "Squeezy", a lossless PNG squeezer.
// Reads each /input/<id>/image.png (1280x720 RGBA), rewrites it as the
// smallest exact PNG it can find within a fixed, deterministic portfolio:
// colour-type reduction (palette / grey / grey+alpha / RGB / RGBA), three
// per-row filter pickers, and two zlib tunings, keeping the smallest file.
// Everything is Node 22 stdlib only; no clock, no randomness, no network,
// so two runs on the same set produce byte-identical outputs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// ---------------------------------------------------------------- CRC32
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function pngFile(
  colorType: number,
  width: number,
  height: number,
  plte: Uint8Array | null,
  trns: Uint8Array | null,
  idat: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  const parts: Uint8Array[] = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
  ];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', idat));
  parts.push(chunk('IEND', new Uint8Array(0)));
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ------------------------------------------------------------ PNG decode
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  let idatLen = 0;
  while (off + 8 <= bytes.length) {
    const len =
      ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
      height = ((data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7]) >>> 0;
      if (data[8] !== 8 || data[9] !== 6 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('unsupported input PNG format');
      }
    } else if (type === 'IDAT') {
      idat.push(data);
      idatLen += len;
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const z = new Uint8Array(idatLen);
  let p = 0;
  for (const d of idat) {
    z.set(d, p);
    p += d.length;
  }
  const raw = inflateSync(z);
  const stride = width * 4;
  const rgba = new Uint8Array(width * height * 4);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? rgba.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const v = raw[src++];
      const a = x >= 4 ? row[x - 4] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= 4 ? prev[x - 4] : 0;
      if (filter === 0) row[x] = v;
      else if (filter === 1) row[x] = (v + a) & 0xff;
      else if (filter === 2) row[x] = (v + b) & 0xff;
      else if (filter === 3) row[x] = (v + ((a + b) >> 1)) & 0xff;
      else row[x] = (v + paeth(a, b, c)) & 0xff;
    }
  }
  return { width, height, rgba };
}

// ------------------------------------------------------- candidate planes
interface Plane {
  colorType: number;
  bpp: number; // bytes per pixel
  plte: Uint8Array | null;
  trns: Uint8Array | null;
  rows: Uint8Array; // unfiltered, height * width * bpp
}

function buildPlanes(rgba: Uint8Array): Plane[] {
  const n = W * H;
  const planes: Plane[] = [];
  // Analyse once: distinct colours, grey-ness, opacity.
  const seen = new Map<number, number>();
  let grey = true;
  let opaque = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) opaque = false;
    const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }

  // Palette plane when the image uses at most 256 distinct colours.
  if (seen.size <= 256) {
    const entries = [...seen.entries()].sort((x, y) => y[1] - x[1]); // most used first
    const indexOf = new Map<number, number>();
    const plte = new Uint8Array(entries.length * 3);
    const alphas: number[] = [];
    let needTrns = false;
    entries.forEach(([key], idx) => {
      indexOf.set(key, idx);
      plte[idx * 3] = (key >>> 24) & 0xff;
      plte[idx * 3 + 1] = (key >>> 16) & 0xff;
      plte[idx * 3 + 2] = (key >>> 8) & 0xff;
      const a = key & 0xff;
      alphas.push(a);
      if (a !== 255) needTrns = true;
    });
    const rows = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const key =
        ((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]) >>>
        0;
      rows[i] = indexOf.get(key)!;
    }
    planes.push({
      colorType: 3,
      bpp: 1,
      plte,
      trns: needTrns ? Uint8Array.from(alphas) : null,
      rows,
    });
  }

  // Grey planes.
  if (grey) {
    if (opaque) {
      const rows = new Uint8Array(n);
      for (let i = 0; i < n; i++) rows[i] = rgba[i * 4];
      planes.push({ colorType: 0, bpp: 1, plte: null, trns: null, rows });
    } else {
      const rows = new Uint8Array(n * 2);
      for (let i = 0; i < n; i++) {
        rows[i * 2] = rgba[i * 4];
        rows[i * 2 + 1] = rgba[i * 4 + 3];
      }
      planes.push({ colorType: 4, bpp: 2, plte: null, trns: null, rows });
    }
  }

  // RGB when fully opaque, else RGBA.
  if (opaque) {
    const rows = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      rows[i * 3] = rgba[i * 4];
      rows[i * 3 + 1] = rgba[i * 4 + 1];
      rows[i * 3 + 2] = rgba[i * 4 + 2];
    }
    planes.push({ colorType: 2, bpp: 3, plte: null, trns: null, rows });
  }
  planes.push({ colorType: 6, bpp: 4, plte: null, trns: null, rows: rgba });
  return planes;
}

// ------------------------------------------------------------ row filters
function filterRow(
  out: Uint8Array,
  outOff: number,
  row: Uint8Array,
  prev: Uint8Array | null,
  bpp: number,
  filter: number,
): void {
  out[outOff] = filter;
  const len = row.length;
  for (let x = 0; x < len; x++) {
    const v = row[x];
    const a = x >= bpp ? row[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = prev && x >= bpp ? prev[x - bpp] : 0;
    let pred = 0;
    if (filter === 1) pred = a;
    else if (filter === 2) pred = b;
    else if (filter === 3) pred = (a + b) >> 1;
    else if (filter === 4) pred = paeth(a, b, c);
    out[outOff + 1 + x] = (v - pred) & 0xff;
  }
}

// Score a filtered row by an entropy estimate: sum over bytes of a
// per-value cost derived from the row's own value histogram.
const LOG2 = new Float64Array(257);
for (let i = 1; i <= 256; i++) LOG2[i] = Math.log2(i);
function entropyScore(filtered: Uint8Array, off: number, len: number): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < len; i++) hist[filtered[off + 1 + i]]++;
  let cost = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (c) cost += c * (LOG2[len] - LOG2[c]);
  }
  return cost;
}

function applyFilterPick(
  plane: Plane,
  picker: 'paeth' | 'entropy',
): Uint8Array {
  const rowLen = W * plane.bpp;
  const out = new Uint8Array(H * (rowLen + 1));
  const scratch = new Uint8Array(5 * (rowLen + 1));
  for (let y = 0; y < H; y++) {
    const row = plane.rows.subarray(y * rowLen, (y + 1) * rowLen);
    const prev = y > 0 ? plane.rows.subarray((y - 1) * rowLen, y * rowLen) : null;
    const dst = out.subarray(y * (rowLen + 1), (y + 1) * (rowLen + 1));
    if (picker === 'paeth') {
      filterRow(dst, 0, row, prev, plane.bpp, 4);
      continue;
    }
    let bestFilter = 0;
    let bestCost = Infinity;
    for (let f = 0; f <= 4; f++) {
      const slot = scratch.subarray(f * (rowLen + 1), (f + 1) * (rowLen + 1));
      filterRow(slot, 0, row, prev, plane.bpp, f);
      const cost = entropyScore(slot, 0, rowLen);
      if (cost < bestCost) {
        bestCost = cost;
        bestFilter = f;
      }
    }
    dst.set(scratch.subarray(bestFilter * (rowLen + 1), (bestFilter + 1) * (rowLen + 1)));
  }
  return out;
}

// ------------------------------------------------------------------ main
for (const id of readdirSync(IN_DIR).sort()) {
  const { width, height, rgba } = decodePng(
    new Uint8Array(readFileSync(join(IN_DIR, id, 'image.png'))),
  );
  if (width !== W || height !== H) throw new Error(`${id}: unexpected size ${width}x${height}`);
  const planes = buildPlanes(rgba);
  let best: Uint8Array | null = null;
  for (const plane of planes) {
    // Fixed Paeth gets both zlib tunings; the entropy picker (which wins
    // most often) gets the default tuning only — the filtered tuning never
    // won a final best for it on the practice set, and this keeps the
    // fixed work budget inside the 60 s wall on one CPU.
    const attempts: Array<{ picker: 'paeth' | 'entropy'; strategy: 0 | 1 }> = [
      { picker: 'paeth', strategy: 0 },
      { picker: 'paeth', strategy: 1 },
      { picker: 'entropy', strategy: 0 },
    ];
    for (const { picker, strategy } of attempts) {
      const filtered = applyFilterPick(plane, picker);
      const idat = deflateSync(filtered, { level: 9, memLevel: 9, strategy });
      const file = pngFile(plane.colorType, W, H, plane.plte, plane.trns, idat);
      if (best === null || file.length < best.length) best = file;
    }
  }
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'image.png'), best!);
}
