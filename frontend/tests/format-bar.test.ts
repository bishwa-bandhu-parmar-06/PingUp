import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

// Android draws its Cut / Copy menu above selected text, on top of the app
test('the bold / italic bar sits below the message box, not under the Cut / Copy menu', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/InputBar.tsx'), 'utf8');
  const bar = src.indexOf('FORMATS.map(');
  assert.ok(bar > 0);
  assert.equal(src.indexOf('FORMATS.map(', bar + 1), -1);
  assert.ok(bar > src.indexOf('<TextInput\n') && bar > src.indexOf('ref={input}'));
});
