import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initDb, logEvent, upsertLink, findLinkByCard, wasRecentlySynced, getDb } from './db.js';
import { handleKeycrmHook } from './services/sync.js';
import { resolvePipelineStatusNameById } from './services/status-catalog.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sync-'));
process.env.DRY_RUN = '1';
initDb(path.join(dir, 'test.db'));
const T = 1;

test('upsert link keeps one row for card', () => {
  upsertLink({ tenantId: T, salesdriveRequestId: 'sd-1', keycrmPipelineCardId: '9738' });
  upsertLink({ tenantId: T, salesdriveRequestId: 'sd-1', keycrmOrderId: '500' });
  const link = findLinkByCard(T, '9738');
  assert.equal(link?.salesdrive_request_id, 'sd-1');
  assert.equal(link?.keycrm_order_id, '500');
});

test('echo window skips repeat', () => {
  logEvent({ tenantId: T, direction: 'bridge→salesdrive',
    entity: 'pipeline',
    entityId: '1',
    operation: 'pipeline:Нові задачі',
    result: 'ok',
  });
  assert.equal(wasRecentlySynced(T, 'bridge→salesdrive', 'pipeline', '1', 'pipeline:Нові задачі'), true);
});

test('pipeline event ignored after order linked', async () => {
  upsertLink({ tenantId: T, salesdriveRequestId: 'sd-locked',
    keycrmPipelineCardId: 'card-locked',
    keycrmOrderId: 'ord-1',
  });
  const r = await handleKeycrmHook(T, {
    entity: 'pipeline',
    card_id: 'card-locked',
    status_name: 'Думає',
  });
  assert.match(r.detail, /order linked/i);
});

test('resolves pipeline status name from status_id', () => {
  getDb()
    .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE keycrm_status = ?')
    .run(309, 'Нові задачі');
  assert.equal(resolvePipelineStatusNameById(T, 309), 'Нові задачі');
});

test('real KeyCRM lead webhook uses status_id', async () => {
  getDb()
    .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE keycrm_status = ?')
    .run(309, 'Нові задачі');
  const r = await handleKeycrmHook(T, {
    event: 'lead.change_lead_status',
    context: {
      id: 999001,
      title: 'Lead sparse',
      status_id: 309,
      pipeline_id: 24,
    },
    source: 'Лендінг',
  });
  // DRY_RUN createRequest → ok with Новий mapping
  assert.equal(r.ok, true);
  assert.match(r.detail, /sd=|Новий|created/i);
});
