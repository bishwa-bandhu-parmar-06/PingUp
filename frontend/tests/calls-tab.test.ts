import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { WEB_URL } from '@/lib/webUrl';
import { callLinkUrl, canJoinEvent, eventWhen, nextHalfHour, parseCallLink, reminderPlan, timeLabel, type CallEvent } from '../src/lib/callLinks';
import { toSafeRoute } from '../src/lib/deepLinks';

const ev = (over: Partial<CallEvent> = {}): CallEvent => ({
  id: 'e1', title: 'Sync', description: null, cover: null, startsAt: '2026-12-20T12:30:00.000Z', endsAt: '2026-12-20T13:00:00.000Z',
  media: 'video', requireApproval: false, linkCode: 'abcDEF1234', reminderMinutes: 15, cancelled: false,
  host: { id: 'h', name: 'Host' }, isHost: false, going: null, guests: [], ...over,
});

describe('Calls tab', () => {
  test('call links: <website>/l/<code> round-trips, older forms still work; anything else is refused', () => {
    assert.equal(callLinkUrl('abcDEF1234'), `${WEB_URL}/l/abcDEF1234`);
    assert.equal(parseCallLink(callLinkUrl('abcDEF1234')), 'abcDEF1234');
    assert.equal(parseCallLink('pingup.app/l/abcDEF1234'), 'abcDEF1234');
    assert.equal(toSafeRoute(callLinkUrl('abcDEF1234')), '/l/abcDEF1234');
    assert.equal(parseCallLink('pingup://l/abcDEF1234'), 'abcDEF1234');
    assert.equal(parseCallLink('pingup://l/ab'), null);
    assert.equal(parseCallLink('https://evil.example/l/abcDEF1234'), null);
    assert.equal(parseCallLink('pingup://g/abcDEF1234'), null);
    // the deep link opens the join screen, never a call directly
    assert.equal(toSafeRoute('pingup://l/abcDEF1234'), '/l/abcDEF1234');
    assert.equal(toSafeRoute('pingup://l/../calls'), '/');
  });

  test('scheduling defaults and labels', () => {
    const d = nextHalfHour(new Date(2026, 11, 20, 12, 7).getTime());
    assert.equal(`${d.getHours()}:${d.getMinutes()}`, '12:30');
    const e = nextHalfHour(new Date(2026, 11, 20, 12, 40).getTime());
    assert.equal(`${e.getHours()}:${e.getMinutes()}`, '13:0');
    assert.equal(timeLabel(new Date(2026, 11, 20, 0, 5)), '12:05 am');
    assert.equal(timeLabel(new Date(2026, 11, 20, 13, 0)), '1:00 pm');
    const now = new Date(2026, 11, 20, 9).getTime();
    assert.match(eventWhen(new Date(2026, 11, 20, 12, 30).toISOString(), new Date(2026, 11, 20, 13).toISOString(), now), /^Today, 12:30 pm – 1:00 pm$/);
  });

  test('join opens 15 minutes early and closes at the end; cancelled never', () => {
    const start = Date.parse('2026-12-20T12:30:00.000Z');
    assert.equal(canJoinEvent(ev(), start - 16 * 60_000), false);
    assert.equal(canJoinEvent(ev(), start - 15 * 60_000), true);
    assert.equal(canJoinEvent(ev(), Date.parse('2026-12-20T13:00:00.000Z')), false);
    assert.equal(canJoinEvent(ev({ cancelled: true }), start), false);
  });

  test('in-app reminders: the reminder and "starting now", not for declined or cancelled', () => {
    const start = Date.parse('2026-12-20T12:30:00.000Z');
    const plan = reminderPlan([ev()], start - 20 * 60_000);
    assert.deepEqual(plan.map((p) => p.inMs), [5 * 60_000, 20 * 60_000]);
    assert.match(plan[0].body, /in 15 minutes/);
    assert.equal(reminderPlan([ev({ going: false })], start - 20 * 60_000).length, 0);
    assert.equal(reminderPlan([ev({ cancelled: true })], start - 20 * 60_000).length, 0);
    assert.equal(reminderPlan([ev({ reminderMinutes: null })], start - 20 * 60_000).length, 1);
  });
});
