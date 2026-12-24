/// <reference types="node" />
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';

it('Windows builds use the newest CMake that handles long paths, and keep the rest of local.properties', async () => {
  const script = pathToFileURL(path.resolve(__dirname, '../scripts/windows-cmake.mjs')).href;
  const { pickNewCmake } = (await import(script)) as { pickNewCmake: (dir: string, env: Record<string, string>) => boolean };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pingup-cmake-'));
  try {
    const file = path.join(dir, 'local.properties');
    const add = (v: string) => { fs.mkdirSync(path.join(dir, 'cmake', v, 'bin'), { recursive: true }); fs.writeFileSync(path.join(dir, 'cmake', v, 'bin', 'ninja.exe'), ''); };
    const env = { ANDROID_HOME: dir };
    add('3.22.1');
    assert.equal(pickNewCmake(dir, env), false);
    assert.equal(fs.existsSync(file), false);
    add('4.0.2');
    add('4.1.10');
    fs.writeFileSync(file, 'other=1\r\ncmake.dir=C\\:\\\\gone\r\n');
    assert.equal(pickNewCmake(dir, env), true);
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^other=1\ncmake\.dir=/);
    assert.equal(text.trim().split('cmake.dir=')[1].replace(/\\(.)/g, '$1'), path.join(dir, 'cmake', '4.1.10'));
    assert.equal(pickNewCmake(dir, env), true); // already set: left alone
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
