import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./css-stub-loader.mjs', import.meta.url);

const { resolveRoute } = await import('../src/patterns/router.js');

describe('router', () => {
  it('unknown hash resolves to /404', () => {
    assert.equal(resolveRoute('#/nope'), '/404');
  });

  it('known hash resolves to itself', () => {
    assert.equal(resolveRoute('#/operations'), '/operations');
  });

  it('empty hash defaults to /operations', () => {
    assert.equal(resolveRoute(''), '/operations');
  });
});
