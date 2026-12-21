import assert from 'node:assert/strict';
import test from 'node:test';
import { detectPii } from '../src/pii.ts';

function documentWithTextItems(strings) {
  let x = 100;
  const items = strings.map((str) => {
    const item = { str, transform: [1, 0, 0, 1, x, 700], width: str.length * 6, height: 10, hasEOL: false };
    x += item.width + 4;
    return item;
  });
  return {
    numPages: 1,
    getPage: async () => ({
      getViewport: () => ({ convertToViewportPoint: (x, y) => [x, y] }),
      getTextContent: async () => ({ items }),
    }),
  };
}

test('detects a full name without an honorific', async () => {
  const hits = await detectPii(documentWithTextItems(['Jean Dupont signe le document.']), new Set(['name']));

  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, 'Jean Dupont');
  assert.ok(hits[0].rects.length);
});

test('detects names split between PDF text items', async () => {
  const hits = await detectPii(documentWithTextItems(['Émile', 'Zola signe le document.']), new Set(['name']));

  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, 'Émile Zola');
  assert.equal(hits[0].rects.length, 2);
});

test('does not classify a common article and heading as a person name', async () => {
  const hits = await detectPii(documentWithTextItems(['Le Document est signé.']), new Set(['name']));

  assert.deepEqual(hits, []);
});

test('finds an explicitly supplied single name', async () => {
  const hits = await detectPii(documentWithTextItems(['Le document est signé par Dupont.']), new Set(), ['Dupont']);

  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, 'Dupont');
});
