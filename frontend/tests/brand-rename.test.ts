/** The app is now Vaanio. Names inside encryption and storage keep the old "pingup" spelling; old links still open. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isPlaceholderName, PLACEHOLDER_NAME } from '@/data/people';
import { INVITE_URL } from '@/lib/contactSync';
import { isOAuthRedirect, toSafeRoute } from '@/lib/deepLinks';
import { backupFileName } from '@/lib/backup/format';
import { driveFileName } from '@/lib/backup/driveCore';
import { ROOT_NAME } from '@/lib/storage/paths';
import { groupCode, parseGroupCode, parseProfileCode, profileCode } from '@/lib/profileLink';
import { isReservedUsername } from '@/lib/validation';
import { linkCode } from '@/lib/webUrl';

const root = path.join(__dirname, '..');
const read = (f: string) => readFileSync(path.join(root, f), 'utf8');

describe('Vaanio rename', () => {
  // renaming any of these makes old messages, PINs, chats, settings or backups unreadable
  const KEPT: Record<string, string[]> = {
    'src/lib/e2ee/x3dh.ts': ["'PingUp-X3DH-v1'"],
    'src/lib/e2ee/ratchet.ts': ["'PingUp-Ratchet-v1'", "'PingUp-MessageKeys-v1'"],
    'src/lib/e2ee/senderKeys.ts': ['`PingUp-Group-v1|'],
    'src/lib/e2ee/safetyNumber.ts': ['`pingup-sn:1:'],
    'src/lib/e2ee/store.ts': ['`pingup.e2ee.'],
    'src/lib/appLockCore.ts': ["'pingup-app-lock-pin-v1'"],
    'src/lib/chatLockCore.ts': ["'pingup-chat-lock-secret-v1'", '`pingup.chatlock.secret.'],
    'src/lib/backup/format.ts': ['`pingup-backup-owner-v1|'],
    'src/lib/backup/device.ts': ["'PingUpBackup'"],
    'src/lib/backup/manager.ts': ['`pingup.backup.'],
    'src/lib/storage/expo.ts': ["'pingup.db'"],
    'src/lib/wallpaperStore.ts': ["'PingUp', 'Wallpapers'"],
    'src/lib/rtc/engine.ts': ["'pingup-cc'"],
    'src/services/api/index.ts': ["'pingup.session'"],
    'src/services/pinVault.ts': ["'pingup.applock.pin.v1'"],
  };
  for (const [file, names] of Object.entries(KEPT)) {
    it(`${file} keeps its internal names`, () => {
      const src = read(file);
      for (const n of names) assert.ok(src.includes(n), `${n} must not be renamed`);
    });
  }

  it('media folder and backup file names stay the same', () => {
    assert.equal(ROOT_NAME, 'PingUp');
    assert.match(backupFileName('u1'), /^pingup-[0-9a-f]{32}\.pubak$/);
    assert.equal(driveFileName('ab', 5), 'pingup-ab-5.pubak');
  });

  it('new links use vaanio://, and old pingup:// links still open', () => {
    assert.equal(profileCode('priya'), 'vaanio://u/priya');
    assert.equal(groupCode('Ab12Cd34'), 'vaanio://g/Ab12Cd34');
    for (const s of ['vaanio', 'pingup']) {
      assert.equal(toSafeRoute(`${s}://chat/priya`), '/chat/priya');
      assert.equal(toSafeRoute(`${s}://app-lock`), '/', 'private screens stay closed to links');
      assert.equal(parseProfileCode(`${s}://u/priya`), 'priya');
      assert.equal(parseGroupCode(`${s}://g/Ab12Cd34`), 'Ab12Cd34');
      assert.equal(linkCode(`${s}://l/Ab12Cd34`, 'l'), 'Ab12Cd34');
    }
    assert.equal(toSafeRoute('https://vaanio.app/g/Ab12Cd34'), '/', 'not trusted until we own the domain');
  });

  it('the app ID is the same everywhere it is written down', () => {
    const { expo } = JSON.parse(read('app.json'));
    const id = expo.android.package as string;
    assert.equal(id, 'app.vaanio.mobile');
    assert.deepEqual(expo.scheme, ['vaanio', 'pingup']);
    assert.equal(expo.slug, 'pingup', 'the Expo project keeps its slug');
    assert.ok(isOAuthRedirect(`${id}:/oauthredirect?code=x`), 'Google sign-in comes back to this app');
    assert.ok(INVITE_URL.endsWith(`id=${id}`));
    const links = JSON.parse(read('../frontend-website/public/.well-known/assetlinks.json')) as { target: { package_name: string } }[];
    assert.deepEqual(links.map((l) => l.target.package_name), [id, 'app.pingup.mobile']);
  });

  it('nobody can take the new or the old app name', () => {
    for (const n of ['vaanio', 'vaanio_official', 'va.anio', 'pingup', 'ping_up']) assert.ok(isReservedUsername(n), n);
    assert.ok(!isReservedUsername('vaani'), 'Vaani is a common first name');
  });

  it('a saved "PingUp user" still counts as an unknown name', () => {
    assert.equal(PLACEHOLDER_NAME, 'Vaanio user');
    assert.ok(isPlaceholderName('Vaanio user') && isPlaceholderName('PingUp user') && !isPlaceholderName('Priya'));
  });

  it('no translation or Android text shows the old name', () => {
    const dir = path.join(root, 'src/i18n/strings');
    for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(path.join(dir, f), 'utf8'), /\bPingUp\b/, f);
    const mods = path.join(root, 'modules');
    for (const f of readdirSync(mods, { recursive: true }) as string[]) {
      if (/[\\/]res[\\/]values[^\\/]*[\\/].*\.xml$/.test(f)) assert.doesNotMatch(readFileSync(path.join(mods, f), 'utf8'), /\bPingUp\b/, f);
    }
    assert.doesNotMatch(read('app.json'), /\bPingUp\b/);
    assert.equal(JSON.parse(read('app.json')).expo.name, 'Vaanio');
  });
});
