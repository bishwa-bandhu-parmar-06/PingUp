/// <reference types="node" />
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampStart, songFromFileName, songMime, songTime } from '../src/lib/musicMath';

test('status music: title and artist from the file name', () => {
  assert.deepEqual(songFromFileName('Arijit Singh - Tum Hi Ho.mp3'), { artist: 'Arijit Singh', title: 'Tum Hi Ho' });
  assert.deepEqual(songFromFileName('03. Zeher (Official Audio).m4a'), { title: 'Zeher' });
  assert.deepEqual(songFromFileName('Hamza_Malik_-_Alfaaz.ogg'), { artist: 'Hamza Malik', title: 'Alfaaz' });
  assert.deepEqual(songFromFileName('.mp3'), { title: 'Untitled song' });
});

test('status music: only file types the server takes', () => {
  assert.equal(songMime('a.mp3'), 'audio/mpeg');
  assert.equal(songMime('a.bin', 'audio/mp3'), 'audio/mpeg');
  assert.equal(songMime('a.m4a', 'audio/x-m4a'), 'audio/x-m4a');
  assert.equal(songMime('a.opus'), 'audio/ogg');
  assert.equal(songMime('a.wav', 'audio/wav'), null);
  assert.equal(songMime('a.flac'), null);
});

test('status music: the chosen part stays inside the song', () => {
  assert.equal(clampStart(-5, 200, 15), 0);
  assert.equal(clampStart(190, 200, 15), 185);
  assert.equal(clampStart(40, 200, 30), 40);
  assert.equal(clampStart(10, 12, 15), 0, 'shorter than the clip: from the start');
  assert.equal(clampStart(10, undefined, 15), 0);
  assert.equal(songTime(184), '3:04');
});
