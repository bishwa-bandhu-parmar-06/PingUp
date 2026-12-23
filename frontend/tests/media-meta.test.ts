import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { displaySize, jpegOrientation, scrubMp4Location, stripJpegMetadata, stripPngMetadata } from '../src/lib/mediaMeta';
import { nextUploadQuality, parseDataSettings, UPLOAD_QUALITIES } from '../src/lib/dataSettingsCore';
import { exportSize } from '../src/lib/editorMath';

const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));
const has = (hay: Uint8Array, needle: string) => Buffer.from(hay).includes(Buffer.from(needle, 'latin1'));
const seg = (marker: number, body: number[] | string) => {
  const b = typeof body === 'string' ? [...body].map((c) => c.charCodeAt(0)) : body;
  const len = b.length + 2;
  return [0xff, marker, len >> 8, len & 0xff, ...b];
};

/** EXIF APP1 (big-endian TIFF) with Orientation and a GPS-looking payload. */
function exifApp1(orientation: number) {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, /* IFD0: 1 entry */ 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, /* next */ 0, 0, 0, 0];
  return seg(0xe1, [...'Exif\0\0'].map((c) => c.charCodeAt(0)).concat(tiff, [...'GPS 51.5N 0.12W'].map((c) => c.charCodeAt(0))));
}
const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, /* entropy with stuffing + restart */ 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

function jpeg(orientation: number, trailer: number[] = []) {
  return Uint8Array.from([
    0xff, 0xd8,
    ...seg(0xe0, 'JFIF\0\x01\x01'),
    ...exifApp1(orientation),
    ...seg(0xe2, 'ICC_PROFILE\0colour'),
    ...seg(0xe2, 'MPF\0index'),
    ...seg(0xed, 'Photoshop 3.0 IPTC owner'),
    ...seg(0xfe, 'shot by someone'),
    ...seg(0xdb, [0, 1, 2, 3]),
    ...scan,
    0xff, 0xd9,
    ...trailer,
  ]);
}

describe('Original quality: JPEG metadata', () => {
  test('reads the EXIF orientation (1 when missing)', () => {
    assert.equal(jpegOrientation(jpeg(6)), 6);
    assert.equal(jpegOrientation(jpeg(1)), 1);
    assert.equal(jpegOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])), 1);
    assert.equal(jpegOrientation(bytes('not a jpeg')), 1);
  });

  test('drops EXIF/GPS, IPTC, comments, MPF and trailing images; keeps JFIF, ICC and the picture bytes', () => {
    const src = jpeg(1, [0xff, 0xd8, ...exifApp1(1), 0xff, 0xd9]); // an MPF second image with its own EXIF
    const out = stripJpegMetadata(src)!;
    assert.ok(out);
    for (const gone of ['Exif', 'GPS', 'Photoshop', 'shot by', 'MPF']) assert.equal(has(out, gone), false, gone);
    for (const kept of ['JFIF', 'ICC_PROFILE']) assert.equal(has(out, kept), true, kept);
    assert.ok(Buffer.from(out).includes(Buffer.from(scan)), 'scan data copied byte for byte');
    assert.deepEqual([...out.subarray(-2)], [0xff, 0xd9]);
    assert.ok(out.length < src.length);
  });

  test('a sideways photo keeps only its orientation, so it still shows upright', () => {
    const out = stripJpegMetadata(jpeg(6))!;
    assert.equal(jpegOrientation(out), 6);
    assert.equal(has(out, 'GPS'), false);
    assert.equal(has(out, 'Photoshop'), false);
    // JFIF first, then the minimal EXIF block
    assert.deepEqual([...out.subarray(2, 4)], [0xff, 0xe0]);
    assert.equal(has(out, 'Exif'), true);
    // without JFIF it goes straight after SOI
    const bare = Uint8Array.from([0xff, 0xd8, ...exifApp1(8), ...seg(0xdb, [0]), ...scan, 0xff, 0xd9]);
    const o2 = stripJpegMetadata(bare)!;
    assert.deepEqual([...o2.subarray(2, 4)], [0xff, 0xe1]);
    assert.equal(jpegOrientation(o2), 8);
  });

  test('reads the shown size from the file (turned photos swap width and height)', () => {
    const sof = seg(0xc0, [8, 0x01, 0xe0, 0x02, 0x80, 3]); // 640 × 480
    const mk = (o: number) => Uint8Array.from([0xff, 0xd8, ...exifApp1(o), ...sof, ...scan, 0xff, 0xd9]);
    assert.deepEqual(displaySize(mk(1)), { width: 640, height: 480 });
    assert.deepEqual(displaySize(mk(6)), { width: 480, height: 640 });
    assert.equal(displaySize(bytes('nope')), null);
  });

  test('refuses what it cannot walk safely', () => {
    assert.equal(stripJpegMetadata(bytes('hello')), null);
    assert.equal(stripJpegMetadata(Uint8Array.from([0xff, 0xd8, ...seg(0xe0, 'JFIF'), ...scan])), null); // no end of image
    assert.equal(stripJpegMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), null); // segment past the end
  });
});

describe('Original quality: PNG metadata', () => {
  const chunk = (type: string, data: string) => {
    const len = data.length;
    return [0, 0, len >> 8, len & 0xff, ...[...type + data].map((c) => c.charCodeAt(0)), 1, 2, 3, 4];
  };
  const png = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', 'header13bytes'),
    ...chunk('tEXt', 'Author\0me'),
    ...chunk('eXIf', 'GPS'),
    ...chunk('IDAT', 'pixels'),
    ...chunk('tIME', 'when'),
    ...chunk('IEND', ''),
    ...[...'trailing junk'].map((c) => c.charCodeAt(0)),
  ]);

  test('keeps the image chunks, drops text / EXIF / time and anything after IEND', () => {
    const out = stripPngMetadata(png)!;
    for (const kept of ['IHDR', 'IDAT', 'IEND', 'pixels']) assert.equal(has(out, kept), true, kept);
    for (const gone of ['tEXt', 'Author', 'eXIf', 'GPS', 'tIME', 'trailing']) assert.equal(has(out, gone), false, gone);
    assert.equal(stripPngMetadata(bytes('nope')), null);
  });
});

describe('videos: recorded location', () => {
  const box = (type: string, body: number[]) => {
    const size = body.length + 8;
    return [size >>> 24, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff, ...[...type].map((c) => c.charCodeAt(0)), ...body];
  };
  const loc = [...'+51.5074-000.1278/'].map((c) => c.charCodeAt(0));

  test('renames the GPS boxes in moov/udta and track udta to free, same length', () => {
    const mp4 = Uint8Array.from([
      ...box('ftyp', [...'isom'].map((c) => c.charCodeAt(0))),
      ...box('mdat', [...'\u00a9xyz not a box here'].map((c) => c.charCodeAt(0))),
      ...box('moov', [...box('udta', box('\u00a9xyz', loc)), ...box('trak', box('udta', box('loci', loc)))]),
    ]);
    const before = mp4.length;
    assert.equal(scrubMp4Location(mp4), 2);
    assert.equal(mp4.length, before);
    assert.equal(has(mp4, 'loci'), false);
    assert.equal(has(mp4, 'free'), true);
    assert.equal(has(mp4, '\u00a9xyz not a box here'), true, 'media data is never touched');
    assert.equal(scrubMp4Location(mp4), 0, 'nothing left to remove');
  });

  test('a file without location (or not an MP4) is left alone', () => {
    const plain = Uint8Array.from(box('moov', box('udta', box('name', [1, 2]))));
    const copy = plain.slice();
    assert.equal(scrubMp4Location(plain), 0);
    assert.deepEqual(plain, copy);
    assert.equal(scrubMp4Location(bytes('junk')), 0);
  });
});

describe('upload quality setting', () => {
  test('Original is a saved choice, and the editor button cycles Standard → HD → Original', () => {
    assert.ok(UPLOAD_QUALITIES.some((q) => q.value === 'original'));
    assert.equal(parseDataSettings(JSON.stringify({ uploadQuality: 'original' })).uploadQuality, 'original');
    assert.equal(nextUploadQuality('standard'), 'hd');
    assert.equal(nextUploadQuality('hd'), 'original');
    assert.equal(nextUploadQuality('original'), 'standard');
  });

  test('a drawn-on photo is exported larger for Original, never upscaled', () => {
    assert.deepEqual(exportSize(8000, 6000, 'original'), { width: 4096, height: 3072 });
    assert.deepEqual(exportSize(4000, 3000, 'hd'), { width: 2560, height: 1920 });
    assert.deepEqual(exportSize(4000, 3000, 'original'), { width: 4000, height: 3000 });
  });
});
