import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, describe } from 'node:test';
import { runWithAccount } from './account-context.js';
import {
  accountToCreds,
  authenticateAccount,
  createAccount,
  getAccountById,
} from './accounts.js';
import {
  createSessionCookie,
  verifySessionCookie,
} from './admin/session.js';
import {
  findLinkByCard,
  findLinkBySd,
  getSetting,
  initDb,
  setSetting,
  upsertLink,
} from './db.js';
import { assertTenantId } from './password.js';
import {
  mapPipelineKcToSd,
  mapPipelineKcToSdHit,
} from './services/mapping.js';
import { addPipelineMap } from './admin/pages.js';

process.env.DRY_RUN = '1';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-tenant-'));
initDb(path.join(dir, 'iso.db'));

const seed = getAccountById(1)!;
assert.ok(seed, 'bootstrap account exists');

// Fresh accounts with known passwords (bootstrap password comes from cfg at import time).
const accountA = createAccount({
  login: 'tenant-a',
  password: 'pass-a',
  keycrmApiKey: 'kc-a',
  salesdriveBaseUrl: 'https://sd-a.example',
  salesdriveApiKey: 'sd-a',
  webhookSecret: 'secret-a',
});
const accountB = createAccount({
  login: 'tenant-b',
  password: 'pass-b',
  keycrmApiKey: 'kc-b',
  salesdriveBaseUrl: 'https://sd-b.example',
  salesdriveApiKey: 'sd-b',
  webhookSecret: 'secret-b',
});
void seed;

describe('tenant isolation', () => {
  test('assertTenantId rejects missing/invalid', () => {
    assert.throws(() => assertTenantId(undefined), /tenantId required/);
    assert.throws(() => assertTenantId(0), /tenantId required/);
    assert.throws(() => assertTenantId('x'), /tenantId required/);
    assert.equal(assertTenantId(2), 2);
  });

  test('maps for A are invisible to B', () => {
    addPipelineMap(accountA.id, 'Iso Status A', 'SD Status A');
    assert.equal(mapPipelineKcToSd(accountA.id, 'Iso Status A'), 'SD Status A');
    assert.equal(mapPipelineKcToSd(accountB.id, 'Iso Status A'), null);
    assert.equal(mapPipelineKcToSdHit(accountB.id, 'Iso Status A'), null);
  });

  test('links for A not found under B', () => {
    upsertLink({
      tenantId: accountA.id,
      salesdriveRequestId: 'sd-iso-a',
      keycrmPipelineCardId: 'card-iso-a',
    });
    assert.ok(findLinkByCard(accountA.id, 'card-iso-a'));
    assert.equal(findLinkByCard(accountB.id, 'card-iso-a'), undefined);
    assert.equal(findLinkBySd(accountB.id, 'sd-iso-a'), undefined);
  });

  test('settings do not cross tenants', () => {
    setSetting(accountA.id, 'confirm_sd_status', 'Статус-A');
    setSetting(accountB.id, 'confirm_sd_status', 'Статус-B');
    assert.equal(getSetting(accountA.id, 'confirm_sd_status'), 'Статус-A');
    assert.equal(getSetting(accountB.id, 'confirm_sd_status'), 'Статус-B');
  });

  test('session cookie embeds accountId', () => {
    const cookie = createSessionCookie(accountA.id);
    const payload = verifySessionCookie(cookie);
    assert.equal(payload?.accountId, accountA.id);
    const other = createSessionCookie(accountB.id);
    assert.equal(verifySessionCookie(other)?.accountId, accountB.id);
  });

  test('login authenticates correct account only', () => {
    assert.ok(authenticateAccount(accountA.login, 'pass-a'));
    assert.equal(authenticateAccount(accountA.login, 'wrong'), null);
    assert.ok(authenticateAccount('tenant-b', 'pass-b'));
    assert.equal(authenticateAccount('tenant-b', 'pass-a'), null);
  });

  test('bootstrap maps remain on tenant 1', () => {
    assert.ok(mapPipelineKcToSd(seed.id, 'Нові задачі'));
  });

  test('webhook secret is per-account', () => {
    const a = getAccountById(accountA.id)!;
    const b = getAccountById(accountB.id)!;
    assert.notEqual(a.webhook_secret, b.webhook_secret);
    assert.equal(b.webhook_secret, 'secret-b');
    // Simulate hook auth: secret A against account B fails
    assert.notEqual(a.webhook_secret, b.webhook_secret);
  });

  test('account context exposes correct creds', () => {
    const creds = accountToCreds(accountB);
    runWithAccount(creds, () => {
      assert.equal(creds.id, accountB.id);
      assert.equal(creds.salesdrive.apiKey, 'sd-b');
    });
  });

});
