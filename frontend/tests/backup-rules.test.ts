/// <reference types="node" />
/** Android backup rules: only the encrypted PingUpBackup/ folder may leave the phone, never SQLite or SecureStore. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const rules = createRequire(__filename)('../plugins/withPingUpBackupRules.js') as { fullBackupXml: () => string; dataExtractionXml: () => string };

/** every rule element, whatever its form, so nothing can slip past the check */
const ruleTags = (xml: string) => xml.match(/<(include|exclude)\b[^>]*>/g) ?? [];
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
    // Android backs up only what is included, so one <include> keeps the database and SecureStore out.
    // An <exclude> outside it fails the release build (lint FullBackupContent).
    it(`${name}: the encrypted PingUpBackup/ folder is the only rule`, () => {
      assert.deepEqual(ruleTags(xml), ['<include domain="file" path="PingUpBackup/"/>']);
    });
  }
  it('both files are well-formed with the right root elements', () => {
    assert.match(rules.fullBackupXml(), /^<\?xml[^>]*\?>\n(<!--.*-->\n)?<full-backup-content>[\s\S]*<\/full-backup-content>\n$/);
    assert.match(rules.dataExtractionXml(), /<data-extraction-rules>\s*(<!--.*-->\s*)?<cloud-backup>[\s\S]*<\/cloud-backup>\s*<device-transfer>[\s\S]*<\/device-transfer>\s*<\/data-extraction-rules>\n$/);
  });
});
