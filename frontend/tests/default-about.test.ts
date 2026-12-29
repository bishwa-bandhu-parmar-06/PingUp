/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_ABOUT } from '@/lib/aboutList';

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
test('the starting About is the same text in the app and on the server', () => {
  assert.ok(read('../backend/src/db/schema.ts').includes(`DEFAULT_ABOUT = '${DEFAULT_ABOUT}'`));
});
test('profile setup never saves a blank About', () => {
  assert.match(read('src/app/profile-setup.tsx'), /about\.trim\(\) \|\| DEFAULT_ABOUT/);
});
