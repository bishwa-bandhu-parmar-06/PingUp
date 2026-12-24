/// <reference types="node" />
/** Contact and location messages: building, strict parsing of what arrives, and their text forms. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parsePayload } from '@/lib/e2ee/protocol';
import { normalizeE164 } from '@/lib/phone';
import { kindLabel } from '@/components/screenLogic';
import { messagePreview } from '@/lib/notifySettingsCore';
import {
  accuracyText, buildContact, buildLocation, contactText, coordsText, geoUri, locationText, MAX_PHONES, validContact, validLocation,
} from '@/lib/shareCards';

const msg = (extra: Record<string, unknown>) =>
  JSON.stringify({ t: 'msg', chatId: 'c1', id: 'm1', at: 1, ...extra });

describe('contact cards', () => {
  it('keeps real numbers once, adds the sender’s E.164, caps the list', () => {
    const c = buildContact('  Asha   Rao ', [
      { number: '98765 43210', label: 'Mobile' },
      { number: '+91 98765 43210' },
      { number: '12' },
      ...Array.from({ length: 8 }, (_, i) => ({ number: `+4420 7946 00${10 + i}` })),
    ], (n) => normalizeE164(n));
    assert.ok(c);
    assert.equal(c.name, 'Asha Rao');
    assert.equal(c.phones.length, MAX_PHONES);
    assert.deepEqual(c.phones[0], { number: '98765 43210', label: 'Mobile', e164: '+919876543210' });
    assert.equal(c.phones.filter((p) => p.number.includes('12') && p.number.length < 4).length, 0, 'too-short number dropped');
  });

  it('needs at least one number; a nameless contact is named by its number', () => {
    assert.equal(buildContact('Nobody', []), null);
    assert.equal(buildContact('', [{ number: '+919876543210' }])?.name, '+919876543210');
  });

  it('rejects odd shapes from a sender', () => {
    assert.ok(validContact({ name: 'A', phones: [{ number: '+919876543210', e164: '+919876543210' }] }));
    assert.ok(!validContact({ name: '', phones: [{ number: '123' }] }));
    assert.ok(!validContact({ name: 'A', phones: [] }));
    assert.ok(!validContact({ name: 'A', phones: [{ number: '123', e164: 'not-a-number' }] }));
    assert.ok(!validContact({ name: 'A', phones: Array.from({ length: 6 }, () => ({ number: '12345' })) }));
  });

  it('reads as text for export, reports and servers without encryption', () => {
    const c = buildContact('Asha', [{ number: '+91 98765 43210', label: 'Work' }])!;
    assert.equal(contactText(c), 'Contact: Asha\nWork: +91 98765 43210');
    assert.equal(kindLabel({ kind: 'contact', contact: c }), '👤 Asha');
    assert.equal(messagePreview('contact', 'Asha'), '👤 Asha');
  });
});

describe('location pins', () => {
  it('rounds to ~1 m and rejects impossible coordinates', () => {
    assert.deepEqual(buildLocation(12.9716012345, 77.5946098765, 12.4), { lat: 12.9716, lng: 77.59461, accuracy: 12 });
    assert.equal(buildLocation(91, 0), null);
    assert.equal(buildLocation(Number.NaN, 0), null);
    assert.deepEqual(buildLocation(1, 2, null), { lat: 1, lng: 2 });
  });

  it('formats and opens on the phone', () => {
    const l = { lat: 12.9716, lng: 77.5946, accuracy: 1500 };
    assert.equal(coordsText(l), '12.97160, 77.59460');
    assert.equal(accuracyText(8), '±8 m');
    assert.equal(accuracyText(1500), '±1.5 km');
    assert.ok(geoUri(l).startsWith('geo:12.9716,77.5946'));
    assert.ok(locationText(l).includes('query=12.9716,77.5946'));
    assert.ok(validLocation(l));
    assert.ok(!validLocation({ lat: 0, lng: 200 }));
    assert.equal(messagePreview('location'), '📍 Location');
  });
});

describe('encrypted payload parsing', () => {
  it('accepts a contact and strips unknown fields', () => {
    const p = parsePayload(msg({ kind: 'contact', contact: { name: 'A', phones: [{ number: '+919876543210', extra: 'x' }], evil: 1 } }));
    assert.ok(p && p.t === 'msg');
    assert.deepEqual(p.contact, { name: 'A', phones: [{ number: '+919876543210' }] });
  });

  it('accepts a location and strips unknown fields', () => {
    const p = parsePayload(msg({ kind: 'location', location: { lat: 1, lng: 2, accuracy: 5, note: 'x' } }));
    assert.ok(p && p.t === 'msg');
    assert.deepEqual(p.location, { lat: 1, lng: 2, accuracy: 5 });
  });

  it('drops a card without its content, or content on the wrong kind', () => {
    assert.equal(parsePayload(msg({ kind: 'contact' })), null);
    assert.equal(parsePayload(msg({ kind: 'location', location: { lat: 100, lng: 0 } })), null);
    assert.equal(parsePayload(msg({ kind: 'text', text: 'hi', location: { lat: 1, lng: 2 } })), null);
    assert.equal(parsePayload(msg({ kind: 'text', text: 'hi', contact: { name: 'A', phones: [{ number: '12345' }] } })), null);
  });
});
