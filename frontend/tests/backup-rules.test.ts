/// <reference types="node" />
/**
 * Android Auto Backup / device-transfer rules (plugins/withPingUpBackupRules.js): only the encrypted
 * PingUpBackup/ folder may leave the phone; the plaintext SQLite database (+ WAL/SHM) and
 * SecureStore never do.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const rules = createRequire(__filename)('../plugins/withPingUpBackupRules.js') as { fullBackupXml: () => string; dataExtractionXml: () => string };

const tags = (xml: string, kind: 'include' | 'exclude') => [...xml.matchAll(new RegExp(`<${kind} domain="([^"]+)" path="([^"]+)"/>`, 'g'))].map((m) => `${m[1]}:${m[2]}`);
/** each section of the file (Android ≤11 has one; 12+ has cloud-backup and device-transfer) */
function sections(): [string, string][] {
  const ext = rules.dataExtractionXml();
  return [
    ['fullBackupContent (Android ≤ 11)', rules.fullBackupXml()],
    ['cloud-backup (Android 12+)', ext.slice(ext.indexOf('<cloud-backup>'), ext.indexOf('</cloud-backup>'))],
    ['device-transfer (Android 12+)', ext.slice(ext.indexOf('<device-transfer>'), ext.indexOf('</device-transfer>'))],
  ];
}

describe('Android backup rules', () => {
  for (const [name, xml] of sections()) {
    it(`${name}: includes only the encrypted PingUpBackup/ folder`, () => {
      assert.deepEqual(tags(xml, 'include'), ['file:PingUpBackup/']);
    });
    it(`${name}: excludes the SQLite database, its WAL/SHM/journal, and SecureStore`, () => {
      const ex = tags(xml, 'exclude');
      for (const p of ['file:SQLite/', 'file:SQLite/pingup.db', 'file:SQLite/pingup.db-wal', 'file:SQLite/pingup.db-shm', 'file:SQLite/pingup.db-journal', 'database:pingup.db', 'database:pingup.db-wal', 'database:pingup.db-shm', 'sharedpref:SecureStore']) {
        assert.ok(ex.includes(p), `${name} must exclude ${p}`);
      }
    });
  }
  it('both files are well-formed with the right root elements', () => {
    assert.match(rules.fullBackupXml(), /^<\?xml[^>]*\?>\n(<!--.*-->\n)?<full-backup-content>[\s\S]*<\/full-backup-content>\n$/);
    assert.match(rules.dataExtractionXml(), /<data-extraction-rules>\s*(<!--.*-->\s*)?<cloud-backup>[\s\S]*<\/cloud-backup>\s*<device-transfer>[\s\S]*<\/device-transfer>\s*<\/data-extraction-rules>\n$/);
  });
});
