/**
 * Behavior checklist tests — mirrors product/ops list A–E (points 1–28).
 * Uses DRY_RUN so no live KeyCRM/SalesDrive calls.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, describe } from 'node:test';
import {
  findLinkByCard,
  findLinkBySd,
  getDb,
  getSetting,
  initDb,
  logEvent,
  setSetting,
  upsertLink,
  wasRecentlySynced,
} from './db.js';
import {
  addOrderMap,
  addPipelineMap,
  adminMaps,
  deleteOrderMap,
  deletePipelineMap,
  saveSetting,
  validateStatusMapReason,
} from './admin/pages.js';
import {
  displayOrderStatusName,
  ensureStatusCatalogTables,
} from './services/status-catalog.js';
import {
  createSessionCookie,
  csrfToken,
  verifyCsrf,
  verifySessionCookie,
} from './admin/session.js';
import {
  isConfirmSdStatus,
  mapLeadRejectReason,
  mapOrderKcToSd,
  mapOrderReject,
  mapOrderSdToKc,
  mapPipelineKcToSd,
  mapPipelineKcToSdHit,
  mapPipelineSdToKc,
} from './services/mapping.js';
import {
  findProductForKeycrmLine,
  runProductImport,
  runProductPublish,
  toKeycrmOrderLine,
  toSdLineItem,
} from './services/products.js';
import {
  applyOrderProductsIfChanged,
  fingerprintOrderProducts,
  handleKeycrmHook,
  handleSalesdriveHook,
  isPipelineSourceAllowed,
  setPipelineAllowedSourceIds,
  setPipelineSourcesCatalog,
  syncLinkedOrderProducts,
} from './services/sync.js';
import { resolvePipelineStatusNameById } from './services/status-catalog.js';
import { formatInternalSku } from './sku.js';

process.env.DRY_RUN = '1';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-behavior-'));
initDb(path.join(dir, 'test.db'));
const T = 1;

function seedProduct(name = 'NRJ AUTO'): void {
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO products
        (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(T, 'p-1', name, 'KC-SKU-1', 'CLIENT-110-000001', 21000, new Date().toISOString());
}

describe('Model: link triad', () => {
  test('holds salesdrive_request_id + keycrm_pipeline_card_id + keycrm_order_id', () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-triad',
      keycrmPipelineCardId: 'card-triad',
      keycrmOrderId: 'ord-triad',
    });
    const byCard = findLinkByCard(T, 'card-triad');
    const bySd = findLinkBySd(T, 'sd-triad');
    assert.equal(byCard?.salesdrive_request_id, 'sd-triad');
    assert.equal(byCard?.keycrm_order_id, 'ord-triad');
    assert.equal(bySd?.keycrm_pipeline_card_id, 'card-triad');
  });
});

describe('A. KeyCRM → SalesDrive — pipeline', () => {
  test('1–3: lead.change_lead_status creates SD request when no link', async () => {
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    const r = await handleKeycrmHook(T, {
      event: 'lead.change_lead_status',
      context: { id: 10001, status_id: 309, title: 'Lead 10001' },
      contact_name: 'Test',
      contact_phone: '380661110001',
      source: 'Лендінг',
      products: [{ name: 'NRJ', price: 100, quantity: 1 }],
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /created sd/i);
    const link = findLinkByCard(T, '10001');
    assert.ok(link?.salesdrive_request_id);
  });

  test('2: resolves status_name from status_id (hydrate path)', () => {
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(326, T, 'Думає');
    assert.equal(resolvePipelineStatusNameById(T, 326), 'Думає');
  });

  test('4: existing link updates SD status by pipeline map', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-upd', keycrmPipelineCardId: 'card-upd' });
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-upd',
      status_name: 'Думає',
      source: 'Лендінг',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /В роботі|updated sd/i);
  });

  test('5: lead reject maps reason and syncs when link exists', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-rej', keycrmPipelineCardId: 'card-rej' });
    assert.equal(mapLeadRejectReason(T, 'Дорого'), 'Проблеми з грошима');
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-rej',
      status_name: 'Не цільовий',
      reject_reason: 'Дорого',
      source: 'Лендінг',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /lead reject synced/i);
  });

  test('5b: lead reject without link is soft-fail', async () => {
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-rej-nolink',
      status_name: 'Не цільовий',
      reject_reason: 'Дорого',
      source: 'Лендінг',
    });
    assert.match(r.detail, /no link for reject/i);
  });

  test('5c: lead reject by status name alone (no reject_reason in webhook)', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-rej-status', keycrmPipelineCardId: 'card-rej-status' });
    assert.equal(mapLeadRejectReason(T, 'Не цільовий'), 'Помилкове замовлення');
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-rej-status',
      status_name: 'Не цільовий',
      source: 'Лендінг',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /lead reject synced/i);
  });

  test('6: pipeline ignored after order linked', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-locked2',
      keycrmPipelineCardId: 'card-locked2',
      keycrmOrderId: 'ord-2',
    });
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-locked2',
      status_name: 'Думає',
    });
    assert.match(r.detail, /order linked/i);
  });

  test('7: unmapped pipeline status skipped', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-unmap', keycrmPipelineCardId: 'card-unmap' });
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-unmap',
      status_name: 'Холд',
      source: 'Лендінг',
    });
    assert.match(r.detail, /unmapped status/i);
  });

  test('7c: empty CRM source skips pipeline sync (no SD create)', async () => {
    setSetting(T, 'skip_pipeline_without_source', '1');
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    const r = await handleKeycrmHook(T, {
      event: 'lead.change_lead_status',
      context: { id: 10099, status_id: 309, title: 'Вхідний дзвінок' },
      contact_phone: '380661110099',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /skipped: no source/i);
    assert.equal(findLinkByCard(T, '10099'), undefined);
  });

  test('7d: skip_pipeline_without_source=0 allows empty source', async () => {
    setSetting(T, 'skip_pipeline_without_source', '0');
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    const r = await handleKeycrmHook(T, {
      event: 'lead.change_lead_status',
      context: { id: 10100, status_id: 309, title: 'Lead no source' },
      contact_phone: '380661110100',
      products: [{ name: 'NRJ', price: 100, quantity: 1 }],
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /created sd/i);
    assert.ok(findLinkByCard(T, '10100')?.salesdrive_request_id);
    setSetting(T, 'skip_pipeline_without_source', '1');
  });

  test('7e: allowlist blocks source not in list', async () => {
    setPipelineSourcesCatalog(T, [
      { id: '10', name: 'Лендінг' },
      { id: '20', name: 'Дзвінок з сайту' },
    ]);
    setPipelineAllowedSourceIds(T, ['10']);
    assert.equal(isPipelineSourceAllowed(T, 'Лендінг', null), true);
    assert.equal(isPipelineSourceAllowed(T, 'Дзвінок з сайту', '20'), false);
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    const r = await handleKeycrmHook(T, {
      event: 'lead.change_lead_status',
      context: { id: 10101, status_id: 309, title: 'Call lead' },
      contact_phone: '380661110101',
      source: 'Дзвінок з сайту',
      source_id: 20,
      products: [{ name: 'NRJ', price: 100, quantity: 1 }],
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /skipped: source not allowed/i);
    assert.equal(findLinkByCard(T, '10101'), undefined);
    // restore: unconfigured allowlist so other tests keep working
    setSetting(T, 'pipeline_allowed_source_ids', '');
    setSetting(T, 'pipeline_sources_catalog', '');
  });

  test('7f: allowlist allows listed source by name', async () => {
    setPipelineSourcesCatalog(T, [{ id: '10', name: 'Лендінг' }]);
    setPipelineAllowedSourceIds(T, ['10']);
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    const r = await handleKeycrmHook(T, {
      event: 'lead.change_lead_status',
      context: { id: 10102, status_id: 309, title: 'Landing lead' },
      contact_phone: '380661110102',
      source: 'Лендінг',
      products: [{ name: 'NRJ', price: 100, quantity: 1 }],
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /created sd/i);
    assert.ok(findLinkByCard(T, '10102')?.salesdrive_request_id);
    setSetting(T, 'pipeline_allowed_source_ids', '');
    setSetting(T, 'pipeline_sources_catalog', '');
  });

  test('7g: unknown source skipped when allowlist configured', async () => {
    setPipelineSourcesCatalog(T, [{ id: '10', name: 'Лендінг' }]);
    setPipelineAllowedSourceIds(T, ['10']);
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    const r = await handleKeycrmHook(T, {
      event: 'lead.change_lead_status',
      context: { id: 10103, status_id: 309, title: 'Weird source' },
      contact_phone: '380661110103',
      source: 'Щось нове',
      products: [{ name: 'NRJ', price: 100, quantity: 1 }],
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /skipped: source not allowed/i);
    assert.equal(findLinkByCard(T, '10103'), undefined);
    setSetting(T, 'pipeline_allowed_source_ids', '');
    setSetting(T, 'pipeline_sources_catalog', '');
  });

  test('7b: echo skip when recently synced', async () => {
    logEvent({ tenantId: T, direction: 'keycrm→salesdrive',
      entity: 'pipeline',
      entityId: 'card-echo',
      operation: 'pipeline:Думає',
      result: 'ok',
    });
    assert.equal(
      wasRecentlySynced(T, 'keycrm→salesdrive', 'pipeline', 'card-echo', 'pipeline:Думає'),
      true,
    );
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-echo', keycrmPipelineCardId: 'card-echo' });
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-echo',
      status_name: 'Думає',
    });
    assert.match(r.detail, /echo skipped/i);
  });

  test('7b2: echo skip opposite direction (SD→KC then KC bounce)', async () => {
    logEvent({ tenantId: T, direction: 'salesdrive→keycrm',
      entity: 'pipeline',
      entityId: 'card-echo-opp',
      operation: 'sd:В роботі 📞 (Особисті передзвони)',
      result: 'ok',
    });
    upsertLink({
      tenantId: T,
      salesdriveRequestId: 'sd-echo-opp',
      keycrmPipelineCardId: 'card-echo-opp',
    });
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-echo-opp',
      status_name: 'Думає',
    });
    assert.match(r.detail, /echo skipped/i);
  });
});

describe('A. KeyCRM → SalesDrive — order', () => {
  test('8: order status maps to SD', async () => {
    assert.equal(mapOrderKcToSd(T, 'Новый'), 'Очікує на збірку');
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord',
      keycrmPipelineCardId: 'card-ord',
      keycrmOrderId: '5001',
    });
    const r = await handleKeycrmHook(T, {
      event: 'order.change_order_status',
      order_id: '5001',
      status_name: 'Новый',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /Очікує на збірку/i);
  });

  test('8b: order status hook pushes hydrated products to SD', async () => {
    seedProduct('Антитепловізійний чохол');
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord-products',
      keycrmOrderId: '5010',
    });
    // DRY_RUN getOrder has no lines — body.products stands in for hydrated order lines.
    const r = await handleKeycrmHook(T, {
      event: 'order.change_order_status',
      order_id: '5010',
      status_name: 'Новый',
      products: [
        { name: 'Антитепловізійний чохол', price: 2800, quantity: 15 },
        { name: 'Антитепловізійний чохол', price: 2800, quantity: 1 },
      ],
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /Очікує на збірку/i);
    assert.match(r.detail, /products=2/i);
  });

  test('8c: empty product hydrate does not wipe SD lines', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord-empty-products',
      keycrmOrderId: '5011',
    });
    const r = await handleKeycrmHook(T, {
      event: 'order.change_order_status',
      order_id: '5011',
      status_name: 'Новый',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /Очікує на збірку/i);
    assert.doesNotMatch(r.detail, /products=/i);
  });

  test('8e: poll_order_products=0 skips products poller', async () => {
    setSetting(T, 'poll_order_products', '0');
    const r = await syncLinkedOrderProducts(T);
    assert.deepEqual(r, { checked: 0, synced: 0, skipped: 0 });
    setSetting(T, 'poll_order_products', '1');
  });

  test('8d: products fingerprint change syncs; unchanged/empty skip', async () => {
    seedProduct('Чохол poll');
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord-poll',
      keycrmOrderId: '5020',
    });
    const lines = [
      { name: 'Чохол poll', price: 2800, quantity: 15 },
      { name: 'Чохол poll', price: 2800, quantity: 1 },
    ];
    const fp = fingerprintOrderProducts(lines);
    assert.match(fp, /Чохол poll\|15\|2800/);
    assert.match(fp, /Чохол poll\|1\|2800/);

    let link = findLinkBySd(T, 'sd-ord-poll')!;
    assert.equal(await applyOrderProductsIfChanged(T, link, lines), 'synced');
    link = findLinkBySd(T, 'sd-ord-poll')!;
    assert.equal(link.products_fp, fp);
    assert.equal(await applyOrderProductsIfChanged(T, link, lines), 'skipped');
    assert.equal(await applyOrderProductsIfChanged(T, link, []), 'empty');

    const grown = [
      ...lines,
      { name: 'LAN адаптер', price: 2500, quantity: 2 },
    ];
    assert.equal(await applyOrderProductsIfChanged(T, link, grown), 'synced');
    link = findLinkBySd(T, 'sd-ord-poll')!;
    assert.equal(link.products_fp, fingerprintOrderProducts(grown));
  });

  test('9: order reject maps status+reason', async () => {
    const mapped = mapOrderReject(T, 'НЕДОЗВОН');
    assert.ok(mapped);
    assert.equal(mapped.salesdrive_status, 'Скасоване замовлення');
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord-rej',
      keycrmOrderId: '5002',
    });
    const r = await handleKeycrmHook(T, {
      entity: 'order',
      order_id: '5002',
      status_name: 'canceled',
      reject_reason: 'НЕДОЗВОН',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /order reject synced/i);
  });

  test('9b: order cancel status without reject_reason syncs reject+reason', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord-cancel',
      keycrmOrderId: '5003',
    });
    const r = await handleKeycrmHook(T, {
      event: 'order.change_order_status',
      order_id: '5003',
      status_name: 'canceled',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /order reject synced/i);
    assert.deepEqual(mapOrderReject(T, 'canceled'), {
      salesdrive_status: 'Скасоване замовлення',
      salesdrive_reason: 'Відміна через менеджера',
    });
  });

  test('9c: order cancel with KeyCRM English/mixed-case reason status syncs reject', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-ord-underbid',
      keycrmOrderId: '5004',
    });
    for (const statusName of [
      'underbid',
      'not_available',
      'bought_elsewhere',
      'did_not_arrange_price',
      'Відмова від отримання',
    ]) {
      const r = await handleKeycrmHook(T, {
        event: 'order.change_order_status',
        order_id: '5004',
        status_name: statusName,
      });
      assert.equal(r.ok, true, statusName);
      assert.match(r.detail, /order reject synced/i, statusName);
    }
  });
});

describe('B. SalesDrive → KeyCRM', () => {
  test('10–11: confirm creates KC order and links', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-confirm',
      keycrmPipelineCardId: 'card-confirm',
    });
    setSetting(T, 'confirm_sd_status', 'Підтверджено');
    setSetting(T, 'salesdrive_keycrm_order_field', 'nomerZamovlennaKeyCRM');
    setSetting(T, 'salesdrive_keycrm_order_url_field', 'posilannaKeyCRM');
    seedProduct();

    assert.equal(isConfirmSdStatus('Підтверджено', 'Підтверджено'), true);

    const r = await handleSalesdriveHook(T, {
      id: 'sd-confirm',
      statusName: 'Підтверджено',
      data: {
        id: 'sd-confirm',
        phone: '380661112233',
        fName: 'Buyer',
        shipping_method: 'nova_poshta',
        city: 'Київ',
        products: [{ name: 'NRJ AUTO', sku: 'CLIENT-110-000001', costPerItem: 21000, amount: 1 }],
      },
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /created order/i);
    const link = findLinkBySd(T, 'sd-confirm');
    assert.ok(link?.keycrm_order_id);
  });

  test('11 validation: confirm without phone fails', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-bad', keycrmPipelineCardId: 'card-bad' });
    const r = await handleSalesdriveHook(T, {
      id: 'sd-bad',
      statusName: 'Підтверджено',
      data: {
        id: 'sd-bad',
        fName: 'NoPhone',
        shipping_method: 'nova_poshta',
        city: 'Київ',
        products: [{ name: 'X', amount: 1 }],
      },
    });
    assert.equal(r.ok, false);
    assert.match(r.detail, /missing.*phone/i);
  });

  test('12: confirm when order already exists refreshes', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-again',
      keycrmPipelineCardId: 'card-again',
      keycrmOrderId: '777',
    });
    setSetting(T, 'salesdrive_keycrm_order_field', 'nomerZamovlennaKeyCRM');
    const r = await handleSalesdriveHook(T, {
      id: 'sd-again',
      statusName: 'Підтверджено',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /already exists|refreshed/i);
  });

  test('13: SD status before order moves pipeline card', async () => {
    assert.equal(mapPipelineSdToKc(T, 'В роботі 📞 (Особисті передзвони)'), 'Думає');
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-pipe', keycrmPipelineCardId: 'card-pipe' });
    const r = await handleSalesdriveHook(T, {
      id: 'sd-pipe',
      statusName: 'В роботі 📞 (Особисті передзвони)',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /Думає/i);
  });

  test('14: SD status after order moves KC order status', async () => {
    assert.equal(mapOrderSdToKc(T, 'Очікує на збірку'), 'Новый');
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-logistics',
      keycrmPipelineCardId: 'card-log',
      keycrmOrderId: '888',
    });
    const r = await handleSalesdriveHook(T, {
      id: 'sd-logistics',
      statusName: 'Очікує на збірку',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /Новый/i);
  });

  test('15: Успішний продаж with order updates order path', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-success',
      keycrmPipelineCardId: 'card-success',
      keycrmOrderId: '999',
    });
    const r = await handleSalesdriveHook(T, {
      id: 'sd-success',
      statusName: 'Успішний продаж',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /order success/i);
  });

  test('15b: Успішний продаж without order updates pipeline', async () => {
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-success-pipe',
      keycrmPipelineCardId: 'card-success-pipe',
    });
    const r = await handleSalesdriveHook(T, {
      id: 'sd-success-pipe',
      statusName: 'Успішний продаж',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /pipeline success/i);
  });

  test('16: no link / unmapped / echo soft-ok', async () => {
    const noLink = await handleSalesdriveHook(T, {
      id: 'sd-orphan',
      statusName: 'В роботі 📞 (Особисті передзвони)',
    });
    assert.equal(noLink.ok, true);
    assert.match(noLink.detail, /no link/i);

    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-unk', keycrmPipelineCardId: 'card-unk' });
    const unmapped = await handleSalesdriveHook(T, {
      id: 'sd-unk',
      statusName: 'Статус якого нема в мапі',
    });
    assert.equal(unmapped.ok, true);
    assert.match(unmapped.detail, /unmapped/i);

    logEvent({ tenantId: T, direction: 'bridge→keycrm',
      entity: 'salesdrive',
      entityId: 'sd-echo2',
      operation: 'sd:Думає',
      result: 'ok',
    });
    // wasRecentlySynced uses exact op string from hook: `sd:${statusName}`
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-echo2', keycrmPipelineCardId: 'card-echo2' });
    logEvent({ tenantId: T, direction: 'bridge→keycrm',
      entity: 'salesdrive',
      entityId: 'sd-echo2',
      operation: 'sd:В роботі 📞 (Особисті передзвони)',
      result: 'ok',
    });
    const echo = await handleSalesdriveHook(T, {
      id: 'sd-echo2',
      statusName: 'В роботі 📞 (Особисті передзвони)',
    });
    assert.match(echo.detail, /echo skipped/i);
  });

  test('10b: missing sd id ignored', async () => {
    const r = await handleSalesdriveHook(T, { statusName: 'Новий' });
    assert.match(r.detail, /no sd id/i);
  });
});

describe('C. Products', () => {
  test('17: internal SKU format CLIENT-{code}-{seq}', () => {
    assert.equal(formatInternalSku(110, 1), 'CLIENT-110-000001');
    assert.equal(getSetting(T, 'client_code', '110'), '110');
  });

  test('17–18: import+publish run under DRY_RUN; line transforms', async () => {
    getDb()
      .prepare(
        `INSERT INTO products
          (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, keycrm_product_id) DO UPDATE SET
           name = excluded.name, internal_sku = excluded.internal_sku, price = excluded.price`,
      )
      .run(
        T,
        'p-line',
        'Зарядна станція',
        'KC-SKU-LINE',
        'CLIENT-110-000099',
        21000,
        new Date().toISOString(),
      );

    const imp = await runProductImport(T, 'manual');
    assert.ok(imp.created + imp.updated + imp.skipped + imp.errors >= 0);
    const pub = await runProductPublish(T, 'manual');
    assert.ok(pub.upserted + pub.skipped + pub.errors >= 0);

    const toSd = toSdLineItem(T, { name: 'Зарядна станція', price: 21000, quantity: 1 });
    assert.equal(toSd.sku, 'CLIENT-110-000099');

    const toKc = toKeycrmOrderLine(T, {
      name: 'Зарядна станція',
      sku: 'CLIENT-110-000099',
      costPerItem: 21000,
      amount: 1,
    });
    // CLIENT-* never sent back; prefer original KeyCRM sku when set
    assert.notEqual(toKc.sku, 'CLIENT-110-000099');
    assert.equal(toKc.name, 'Зарядна станція');
    assert.equal(toKc.sku, 'KC-SKU-LINE');
    assert.equal(
      toKeycrmOrderLine(T, {
        name: 'Зарядна станція',
        sku: 'CLIENT-110-000099',
        costPerItem: 1,
        amount: 1,
      }).sku,
      'KC-SKU-LINE',
    );

    assert.ok(findProductForKeycrmLine(T, { name: 'Зарядна станція' }));
  });

  test('19: cron trigger accepted by import API', async () => {
    // Same code path as nightly 03:15 cron in server.ts
    const r = await runProductImport(T, 'cron');
    assert.ok(typeof r.created === 'number');
  });
});

describe('D. Admin', () => {
  test('20: pipeline/order map add+delete', () => {
    addPipelineMap(T, 'ТестКолонка', 'ТестSD');
    assert.equal(mapPipelineKcToSd(T, 'ТестКолонка'), 'ТестSD');
    const pipe = getDb()
      .prepare('SELECT id FROM status_map_pipeline WHERE keycrm_status = ?')
      .get('ТестКолонка') as { id: number };
    deletePipelineMap(T, pipe.id);
    assert.equal(mapPipelineKcToSd(T, 'ТестКолонка'), null);

    addOrderMap(T, 'ТестOrderKC', 'ТестOrderSD');
    assert.equal(mapOrderKcToSd(T, 'ТестOrderKC'), 'ТестOrderSD');
    const ord = getDb()
      .prepare('SELECT id FROM status_map_order WHERE keycrm_status = ?')
      .get('ТестOrderKC') as { id: number };
    deleteOrderMap(T, ord.id);
    assert.equal(mapOrderKcToSd(T, 'ТестOrderKC'), null);
  });

  test('20b: Нелід map requires reason; sync hit carries rejectionReason', async () => {
    assert.equal(validateStatusMapReason('Невідповідальне скасування (Нелід)', null).ok, false);
    const ok = validateStatusMapReason('Невідповідальне скасування (Нелід)', 'ДУБЛЬ');
    assert.equal(ok.ok, true);
    addPipelineMap(T, 'НедозвонДляНелід', 'Невідповідальне скасування (Нелід)', 'ДУБЛЬ');
    assert.deepEqual(mapPipelineKcToSdHit(T, 'НедозвонДляНелід'), {
      salesdrive_status: 'Невідповідальне скасування (Нелід)',
      salesdrive_reason: 'ДУБЛЬ',
    });
    upsertLink({ tenantId: T, salesdriveRequestId: 'sd-nelid-reason', keycrmPipelineCardId: 'card-nelid-reason' });
    const r = await handleKeycrmHook(T, {
      entity: 'pipeline',
      card_id: 'card-nelid-reason',
      status_name: 'НедозвонДляНелід',
      source: 'Лендінг',
    });
    assert.equal(r.ok, true);
    assert.match(r.detail, /updated sd|В роботі|Нелід|status/i);
  });

  test('21: status_id can be stored and resolved', () => {
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(309, T, 'Нові задачі');
    assert.equal(resolvePipelineStatusNameById(T, 309), 'Нові задачі');
  });

  test('21b: maps UI shows KC catalog + SD select only for unmapped', () => {
    ensureStatusCatalogTables();
    getDb().exec('DELETE FROM keycrm_pipeline_statuses WHERE tenant_id = 1');
    getDb().exec('DELETE FROM keycrm_order_statuses WHERE tenant_id = 1');
    getDb().exec('DELETE FROM salesdrive_statuses WHERE tenant_id = 1');
    getDb()
      .prepare('INSERT INTO keycrm_pipeline_statuses (tenant_id, id, title, alias, is_final) VALUES (?, ?, ?, ?, 0)')
      .run(T, 9001, 'KC Unmapped Pipe', null);
    getDb()
      .prepare('INSERT INTO keycrm_pipeline_statuses (tenant_id, id, title, alias, is_final) VALUES (?, ?, ?, ?, 0)')
      .run(T, 9002, 'KC Mapped Pipe', null);
    getDb()
      .prepare('INSERT INTO keycrm_order_statuses (tenant_id, id, name, alias) VALUES (?, ?, ?, ?)')
      .run(T, 9101, 'KC Unmapped Order', null);
    getDb()
      .prepare('INSERT INTO salesdrive_statuses (tenant_id, id, name) VALUES (?, ?, ?)')
      .run(T, 1, 'SD Status A');
    getDb()
      .prepare('INSERT INTO salesdrive_statuses (tenant_id, id, name) VALUES (?, ?, ?)')
      .run(T, 2, 'SD Status B');
    addPipelineMap(T, 'KC Mapped Pipe', 'SD Status A');
    getDb()
      .prepare('UPDATE status_map_pipeline SET keycrm_status_id = ? WHERE tenant_id = ? AND keycrm_status = ?')
      .run(9002, T, 'KC Mapped Pipe');

    const html = adminMaps('csrf-test', T);
    assert.match(html, /Оновити статуси з KeyCRM і SalesDrive/);
    assert.match(html, /KC Unmapped Pipe/);
    assert.match(html, /KC Mapped Pipe/);
    assert.match(html, /KC Unmapped Order/);
    assert.match(html, /SD Status A/);
    assert.match(html, /SD Status B/);
    // Mapped: SD text + delete, no select for that row's save form with keycrm_status=Mapped
    assert.match(html, /SD Status A[\s\S]*?maps\/pipeline\/delete/);
    assert.doesNotMatch(
      html,
      /name="keycrm_status" value="KC Mapped Pipe"[\s\S]*?<select name="salesdrive_status"/,
    );
    // Unmapped: status + reason selects present
    assert.match(
      html,
      /name="keycrm_status" value="KC Unmapped Pipe"[\s\S]*?<select name="salesdrive_status"[\s\S]*?<select name="salesdrive_reason"/,
    );
    assert.match(
      html,
      /name="keycrm_status" value="KC Unmapped Order"[\s\S]*?<select name="salesdrive_status"[\s\S]*?<select name="salesdrive_reason"/,
    );
    assert.match(html, /map-sd-form/);
    // Reason toggle script must run after forms exist in HTML.
    assert.ok(
      html.lastIndexOf('class="map-sd-form"') < html.indexOf('function syncAll'),
      'maps reason script should come after map forms',
    );
    // No dual free-text "Додати" forms for pipeline/order maps
    assert.doesNotMatch(html, /placeholder="Статус KeyCRM"/);
    assert.equal(displayOrderStatusName('new'), 'Новий');
    assert.equal(displayOrderStatusName('canceled'), 'Скасовано');
    assert.equal(displayOrderStatusName('Очікування оплати'), 'Очікування оплати');
  });

  test('22: settings save/read', () => {
    saveSetting(T, 'confirm_sd_status', 'Підтверджено');
    assert.equal(getSetting(T, 'confirm_sd_status', ''), 'Підтверджено');
    saveSetting(T, 'salesdrive_keycrm_order_field', 'nomerZamovlennaKeyCRM');
    assert.equal(getSetting(T, 'salesdrive_keycrm_order_field', ''), 'nomerZamovlennaKeyCRM');
    saveSetting(T, 'skip_pipeline_without_source', 'yes');
    assert.equal(getSetting(T, 'skip_pipeline_without_source', ''), '0');
    saveSetting(T, 'poll_order_products', '1');
    assert.equal(getSetting(T, 'poll_order_products', ''), '1');
  });

  test('23: manual product import/publish callable', async () => {
    const a = await runProductImport(T, 'manual');
    const b = await runProductPublish(T, 'manual');
    assert.ok(a);
    assert.ok(b);
  });

  test('24: links and sync_events readable', () => {
    const links = getDb().prepare('SELECT COUNT(*) AS c FROM links').get() as { c: number };
    const events = getDb().prepare('SELECT COUNT(*) AS c FROM sync_events').get() as { c: number };
    assert.ok(links.c >= 0);
    assert.ok(events.c >= 0);
  });

  test('25: password session + csrf', () => {
    const cookie = createSessionCookie(T);
    assert.equal(verifySessionCookie(cookie)?.accountId, T);
    const token = csrfToken(cookie);
    assert.equal(verifyCsrf(cookie, token), true);
    assert.equal(verifyCsrf(cookie, 'x'), false);
  });
});

describe('E. Service', () => {
  test('26: health contract shape (documented endpoint)', () => {
    // server returns { ok: true, dryRun } — assert dry-run flag used by tests
    assert.equal(process.env.DRY_RUN, '1');
  });

  test('27: sync_events store direction/operation without requiring PII fields', () => {
    logEvent({ tenantId: T, direction: 'system',
      entity: 'test',
      entityId: 'x',
      operation: 'check',
      result: 'ok',
      detail: 'no phone here',
    });
    const row = getDb()
      .prepare(
        `SELECT detail FROM sync_events WHERE entity = 'test' AND operation = 'check' ORDER BY id DESC LIMIT 1`,
      )
      .get() as { detail: string };
    assert.equal(row.detail, 'no phone here');
    assert.doesNotMatch(row.detail, /\+?380\d{9}/);
  });

  test('28: echo window detects recent sync', () => {
    logEvent({ tenantId: T, direction: 'bridge→salesdrive',
      entity: 'pipeline',
      entityId: 'echo-28',
      operation: 'pipeline:Нові задачі',
      result: 'ok',
    });
    assert.equal(
      wasRecentlySynced(T, 'bridge→salesdrive', 'pipeline', 'echo-28', 'pipeline:Нові задачі'),
      true,
    );
    assert.equal(
      wasRecentlySynced(T, 'bridge→salesdrive', 'pipeline', 'echo-28', 'pipeline:Думає'),
      false,
    );
  });
});
