import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatInternalSku, parseInternalSku } from './sku.js';

test('formatInternalSku CLIENT style for client 110', () => {
  assert.equal(formatInternalSku(110, 1), 'CLIENT-110-000001');
  assert.equal(formatInternalSku('110', 2), 'CLIENT-110-000002');
  assert.equal(formatInternalSku(111, 1), 'CLIENT-111-000001');
});

test('parseInternalSku supports CLIENT and legacy', () => {
  assert.deepEqual(parseInternalSku('CLIENT-110-000001'), {
    clientCode: 110,
    sequence: 1,
    format: 'client',
  });
  assert.deepEqual(parseInternalSku('101100001'), {
    clientCode: 110,
    sequence: 1,
    format: 'legacy',
  });
  assert.equal(parseInternalSku('bad'), null);
});

test('rejects bad sequence', () => {
  assert.throws(() => formatInternalSku(110, 0));
  assert.throws(() => formatInternalSku(110, 1_000_000));
});
