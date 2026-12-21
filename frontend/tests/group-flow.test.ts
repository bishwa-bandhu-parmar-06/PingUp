import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allowed, DEFAULT_PERMS, disappearingLabel, groupDraft, MEMBER_CHANGE, membersTitle, PERMS, permValue } from '../src/lib/groupDraft';
import { groupCode, inviteCodeOf, parseGroupCode } from '../src/lib/profileLink';
import { toSafeRoute } from '../src/lib/deepLinks';
import { autoGroupTitle } from '../src/services/api/mappers';

describe('WhatsApp group flow', () => {
  test('an unnamed group is titled after its members', () => {
    assert.equal(membersTitle(['Bikash Parmar', '~ sweety singh🥰']), 'Bikash & sweety');
    assert.equal(membersTitle(['A One', 'B Two', 'C Three']), 'A, B & C');
    assert.equal(membersTitle(['A', 'B', 'C', 'D', 'E']), 'A, B, C & 2 others');
    assert.equal(membersTitle([]), 'Group');
    assert.equal(autoGroupTitle(['Bikash Parmar', 'Sweety Singh']), 'Bikash & Sweety');
  });
  test('default permissions match WhatsApp and read like its rows', () => {
    assert.deepEqual(DEFAULT_PERMS, { adminOnlyAdd: false, adminOnlyInvite: true, approvalRequired: false, adminOnlyMessages: false, adminOnlyEdit: false });
    const v = (k: string, on: boolean) => permValue(PERMS.find((p) => p.key === k)!, on);
    assert.equal(v('adminOnlyAdd', false), 'Everyone');
    assert.equal(v('adminOnlyInvite', true), 'Only admins');
    assert.equal(v('approvalRequired', false), 'Off');
    assert.deepEqual([...new Set(PERMS.map((p) => p.section))], ['Joining the group', 'Messaging', 'Managing the group']);
    assert.equal(allowed(true, false), false);
    assert.equal(allowed(true, true), true);
    assert.equal(allowed(false, false), true);
    assert.equal(disappearingLabel(604_800), '7 days');
    assert.equal(disappearingLabel(undefined), 'Off');
  });
  test('the draft keeps members and permissions until reset', () => {
    groupDraft.reset(['a', 'b']);
    groupDraft.setPerm('adminOnlyAdd', true);
    groupDraft.set({ name: 'Trip' });
    assert.deepEqual(groupDraft.get().members, ['a', 'b']);
    assert.equal(groupDraft.get().perms.adminOnlyAdd, true);
    groupDraft.reset();
    assert.deepEqual(groupDraft.get(), { members: [], name: '', icon: null, disappearingSeconds: 0, perms: DEFAULT_PERMS });
  });
  test('member changes are picked out of system messages', () => {
    for (const t of ['added Bikash and Sweety', 'removed Priya', 'left', 'joined using this group’s invite link', 'approved Raj to join', 'created this group']) assert.ok(MEMBER_CHANGE.test(t), t);
    assert.equal(MEMBER_CHANGE.test('changed the group description'), false);
  });
  test('group QR codes: only pingup://g/<code>', () => {
    assert.equal(groupCode('Ab12Cd34Ef56'), 'pingup://g/Ab12Cd34Ef56');
    assert.equal(parseGroupCode(' pingup://g/Ab12Cd34Ef56 '), 'Ab12Cd34Ef56');
    for (const s of ['pingup://g/ab', 'pingup://g/a-b-c-d-e', 'https://pingup.app/g/Ab12Cd34Ef56', 'pingup://u/priya']) assert.equal(parseGroupCode(s), null, s);
    assert.equal(inviteCodeOf('pingup.app/g/Ab12Cd34Ef56'), 'Ab12Cd34Ef56');
    assert.equal(inviteCodeOf(undefined), null);
    assert.equal(toSafeRoute('pingup://g/Ab12Cd34Ef56'), '/g/Ab12Cd34Ef56');
    assert.equal(toSafeRoute('pingup://g/../x'), '/');
  });
});
