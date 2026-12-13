import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createSessionCookie,
  csrfToken,
  verifyCsrf,
  verifySessionCookie,
} from './session.js';

test('session cookie round-trip', () => {
  const cookie = createSessionCookie(1);
  assert.ok(verifySessionCookie(cookie));
});

test('tampered session cookie rejected', () => {
  const cookie = createSessionCookie(1);
  const bad = cookie.slice(0, -2) + (cookie.endsWith('aa') ? 'bb' : 'aa');
  assert.equal(verifySessionCookie(bad), null);
});

test('expired session cookie rejected', () => {
  const cookie = createSessionCookie(1, Date.now() - 8 * 24 * 60 * 60 * 1000);
  assert.equal(verifySessionCookie(cookie), null);
});

test('csrf matches session', () => {
  const cookie = createSessionCookie(1);
  const token = csrfToken(cookie);
  assert.equal(verifyCsrf(cookie, token), true);
  assert.equal(verifyCsrf(cookie, 'wrong'), false);
  assert.equal(verifyCsrf(cookie, undefined), false);
});

test('session carries accountId', () => {
  const cookie = createSessionCookie(42);
  const payload = verifySessionCookie(cookie);
  assert.equal(payload?.accountId, 42);
});
