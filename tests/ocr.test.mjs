import test from 'node:test';
import assert from 'node:assert/strict';
import { textAxis, flatten } from '../js/ocr.js';

// Image d'essai : papier blanc, « lignes de texte » noires de 6 px tous les 14 px.
function stripes(w, h, vertical) {
  const g = new Uint8ClampedArray(w * h).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const along = vertical ? x : y, across = vertical ? y : x;
    if (along % 14 < 6 && across > 20 && across < (vertical ? h : w) - 20 && (across % 50) < 38) g[y * w + x] = 0;
  }
  return g;
}

test('sens du texte : photo droite ou prise de côté', () => {
  assert.equal(textAxis(stripes(200, 300, false), 200, 300), 'h');
  assert.equal(textAxis(stripes(300, 200, true), 300, 200), 'v');
});

test('correction de l’éclairage : l’encre reste sombre et le papier devient blanc, à l’ombre comme à la lumière', () => {
  const w = 240, h = 240;
  const Y = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const paper = x < w / 2 ? 230 : 110;           // moitié droite dans l'ombre
    const ink = y % 20 < 4 && x % 12 < 8;          // traits d'encre
    Y[y * w + x] = ink ? paper * 0.3 : paper;
  }
  const out = flatten(Y, w, h, 24);
  const at = (x, y) => out[y * w + x];
  assert.ok(at(40, 10) > 240 && at(200, 10) > 240, 'papier blanc des deux côtés');
  assert.ok(at(2, 1) < 60 && at(194, 1) < 60, 'encre sombre des deux côtés');
});
