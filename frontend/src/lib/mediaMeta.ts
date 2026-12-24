/** Lossless metadata removal for "Original quality" sends (pure, unit tested). The picture / video data is copied
 *  byte for byte; only the parts that can carry location, camera and owner details are left out. */

const u16 = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32 = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

export const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (b: Uint8Array) => b.length > 8 && PNG_SIG.every((x, i) => b[i] === x);

/** EXIF orientation of a JPEG (1–8); 1 when it has none or it can't be read. */
export function jpegOrientation(b: Uint8Array): number {
  if (!isJpeg(b)) return 1;
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1];
    if (m === 0xda || m === 0xd9) break;
    const len = u16(b, i + 2);
    if (m === 0xe1 && len >= 16 && ascii(b, i + 4, 4) === 'Exif') {
      const t = i + 10; // TIFF header
      const le = b[t] === 0x49; // 'II' little-endian, 'MM' big-endian
      const r16 = (o: number) => (le ? b[t + o] | (b[t + o + 1] << 8) : u16(b, t + o));
      const r32 = (o: number) => (le ? (b[t + o] | (b[t + o + 1] << 8) | (b[t + o + 2] << 16)) + b[t + o + 3] * 0x1000000 : u32(b, t + o));
      const ifd = r32(4);
      if (t + ifd + 2 > i + 2 + len) return 1;
      const n = r16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (t + e + 12 > i + 2 + len) return 1;
        if (r16(e) === 0x0112) {
          const v = r16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/** The size a JPEG / PNG shows at (a JPEG turned by its EXIF orientation 5–8 swaps width and height), read from the
 *  file itself; null when it can't be read. */
export function displaySize(b: Uint8Array): { width: number; height: number } | null {
  if (isPng(b)) return b.length >= 24 ? { width: u32(b, 16), height: u32(b, 20) } : null;
  if (!isJpeg(b)) return null;
  let i = 2;
  while (i + 9 < b.length && b[i] === 0xff) {
    const m = b[i + 1];
    if (m === 0xda || m === 0xd9) return null;
    // SOF0–SOF15 except DHT (C4), JPG (C8), DAC (CC)
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const height = u16(b, i + 5);
      const width = u16(b, i + 7);
      return jpegOrientation(b) >= 5 ? { width: height, height: width } : { width, height };
    }
    i += 2 + u16(b, i + 2);
  }
  return null;
}

/** Marker segments kept: JFIF/JFXX (APP0), ICC colour profile (APP2), Adobe colour transform (APP14). */
function keepSegment(b: Uint8Array, i: number, m: number): boolean {
  if (m === 0xfe) return false; // comment
  if (m === 0xe0 || m === 0xee) return true;
  if (m === 0xe2) return ascii(b, i + 4, 11) === 'ICC_PROFILE';
  if (m >= 0xe1 && m <= 0xef) return false; // EXIF/XMP, vendor blocks, IPTC/Photoshop, MPF
  return true; // tables, frame / scan headers…
}

/** A minimal EXIF block holding only the orientation (1–8): a photo the camera stored sideways and marked "turn me"
 *  keeps showing upright, without any of the other details. */
export function orientationOnlyExif(orientation: number): Uint8Array {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, /* IFD0: 1 entry */ 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, /* no next IFD */ 0, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]; // "Exif\0\0"
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

/** The JPEG without metadata, or null when it isn't a JPEG this can walk safely. A photo with an EXIF orientation
 *  other than 1 gets a minimal EXIF block with just that orientation back, so it still shows the right way up. */
export function stripJpegMetadata(b: Uint8Array): Uint8Array | null {
  if (!isJpeg(b)) return null;
  const orientation = jpegOrientation(b);
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  // the orientation block goes right after JFIF (APP0) when there is one, else right after SOI
  if (orientation !== 1) {
    if (!(b[2] === 0xff && b[3] === 0xe0)) parts.push(orientationOnlyExif(orientation));
    else {
      const end = 2 + 2 + u16(b, 4);
      if (end > b.length) return null;
      parts.push(b.subarray(2, end), orientationOnlyExif(orientation));
      i = end;
    }
  }
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (b[i + 1] === 0xff) i++; // fill bytes
    const m = b[i + 1];
    if (m === undefined) return null;
    if (m === 0xd9) { parts.push(b.subarray(i, i + 2)); return concat(parts); } // EOI: drop what follows
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > b.length) return null;
    const end = i + 2 + u16(b, i + 2);
    if (end > b.length || end < i + 4) return null;
    if (keepSegment(b, i, m)) parts.push(b.subarray(i, end));
    i = end;
    if (m === 0xda) {
      // entropy-coded data: runs to the next marker that isn't stuffing (FF00) or a restart (FFD0–D7)
      const start = i;
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7) && b[i + 1] !== 0xff)) i++;
      if (i + 1 >= b.length) return null; // no end of image
      parts.push(b.subarray(start, i));
    }
  }
  return null;
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

/** The PNG without text / EXIF / time chunks, or null when it isn't a well-formed PNG. */
export function stripPngMetadata(b: Uint8Array): Uint8Array | null {
  if (!isPng(b)) return null;
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32(b, i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (!PNG_DROP.has(type)) parts.push(b.subarray(i, end));
    if (type === 'IEND') return concat(parts);
    i = end;
  }
  return null;
}

const MP4_GPS = new Set(['\u00a9xyz', 'loci']);
const MP4_WALK = new Set(['moov', 'trak', 'udta', 'mdia', 'minf', 'meta', 'ilst']);
/** QuickTime metadata keys (moov/meta/keys) for place details: ISO6709 coordinates, name, body, accuracy… */
const LOC_KEY = 'com.apple.quicktime.location';

/** Turns the GPS boxes of an MP4 / MOV into zero-filled 'free' boxes, in place: classic udta location (moov, tracks)
 *  and QuickTime moov/meta location keys. Returns how many were removed (0 → the file is unchanged). */
export function scrubMp4Location(b: Uint8Array): number {
  let removed = 0;
  const scrub = (i: number, header: number, size: number) => {
    b.set([0x66, 0x72, 0x65, 0x65], i + 4); // 'free'
    b.fill(0, i + header, i + size);
    removed++;
  };
  /** Box [i, size, header, type] list of one level. */
  const boxes = (from: number, to: number) => {
    const out: { i: number; size: number; header: number; type: string }[] = [];
    let i = from;
    while (i + 8 <= to) {
      let size = u32(b, i);
      let header = 8;
      if (size === 1) {
        if (i + 16 > to) break;
        size = u32(b, i + 8) * 0x100000000 + u32(b, i + 12);
        header = 16;
      } else if (size === 0) size = to - i;
      if (size < header || i + size > to) break;
      out.push({ i, size, header, type: String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]) });
      i += size;
    }
    return out;
  };
  /** 1-based indexes of location entries in a 'keys' box body. */
  const locationKeys = (from: number, to: number) => {
    const found = new Set<number>();
    if (from + 8 > to) return found;
    const count = u32(b, from + 4);
    let k = from + 8;
    for (let n = 1; n <= count && k + 8 <= to; n++) {
      const len = u32(b, k);
      if (len < 8 || k + len > to) break;
      if (ascii(b, k + 8, Math.min(len - 8, LOC_KEY.length)) === LOC_KEY) found.add(n);
      k += len;
    }
    return found;
  };
  const walk = (from: number, to: number, ilstKeys?: Set<number>) => {
    const level = boxes(from, to);
    for (const { i, size, header, type } of level) {
      if (ilstKeys && ilstKeys.has(u32(b, i + 4))) scrub(i, header, size);
      else if (MP4_GPS.has(type)) scrub(i, header, size);
      else if (type === 'meta') {
        // ISO 'meta' is a full box (4 bytes version/flags); QuickTime's starts straight with its children
        let body = i + header;
        if (body + 4 <= i + size && u32(b, body) === 0) body += 4;
        const kids = boxes(body, i + size);
        const keys = kids.find((x) => x.type === 'keys');
        const loc = keys ? locationKeys(keys.i + keys.header, keys.i + keys.size) : new Set<number>();
        for (const kid of kids) {
          if (kid.type === 'ilst') walk(kid.i + kid.header, kid.i + kid.size, loc);
          else if (MP4_GPS.has(kid.type)) scrub(kid.i, kid.header, kid.size);
          else if (MP4_WALK.has(kid.type)) walk(kid.i + kid.header, kid.i + kid.size);
        }
      } else if (MP4_WALK.has(type) && !ilstKeys) walk(i + header, i + size);
    }
  };
  walk(0, b.length);
  return removed;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
