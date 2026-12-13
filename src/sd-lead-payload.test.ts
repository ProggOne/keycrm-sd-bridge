import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initDb, setSetting, upsertLink } from './db.js';
import {
  handleSalesdriveHook,
  splitPersonName,
  toKeycrmShippingFromSd,
  toSdLeadPayload,
} from './services/sync.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sd-lead-'));
initDb(path.join(dir, 'test.db'));
const T = 1;

test('splitPersonName: first word fName, rest lName', () => {
  assert.deepEqual(splitPersonName('Іван Петренко'), { fName: 'Іван', lName: 'Петренко' });
  assert.deepEqual(splitPersonName('Марія Анна Коваленко'), {
    fName: 'Марія',
    lName: 'Анна Коваленко',
  });
  assert.deepEqual(splitPersonName('Олег'), { fName: 'Олег', lName: '' });
  assert.deepEqual(splitPersonName('  '), { fName: '', lName: '' });
});

test('toSdLeadPayload: email, utm, comment, split name, userId', () => {
  setSetting(T, 'salesdrive_user_id', '42');
  const body = toSdLeadPayload(T, {
    contactName: 'Олена Сидоренко',
    contactPhone: '+380501112233',
    contactEmail: 'olena@example.com',
    managerComment: 'Передзвонити після 18:00',
    utmSource: 'fb',
    utmMedium: 'cpc',
    utmCampaign: 'spring',
    utmTerm: 'dress',
    utmContent: 'banner1',
  });
  assert.equal(body.fName, 'Олена');
  assert.equal(body.lName, 'Сидоренко');
  assert.equal(body.phone, '+380501112233');
  assert.equal(body.email, 'olena@example.com');
  assert.equal(body.comment, 'Передзвонити після 18:00');
  assert.equal(body.utmSource, 'fb');
  assert.equal(body.utmMedium, 'cpc');
  assert.equal(body.utmCampaign, 'spring');
  assert.equal(body.utmTerm, 'dress');
  assert.equal(body.utmContent, 'banner1');
  assert.equal(body.userId, 42);
});

test('toSdLeadPayload: prefers explicit first/last; skips empty userId', () => {
  setSetting(T, 'salesdrive_user_id', '');
  const body = toSdLeadPayload(T, {
    contactFirstName: 'Anna',
    contactLastName: 'Bond',
    contactName: 'Ignored Whole',
    title: 'Lead title',
  });
  assert.equal(body.fName, 'Anna');
  assert.equal(body.lName, 'Bond');
  assert.equal(body.userId, undefined);
  assert.equal(body.email, undefined);
});

test('handleSalesdriveHook: confirm reads nested primaryContact + ord_delivery_data', async () => {
  process.env.DRY_RUN = '1';
  upsertLink({ tenantId: T, salesdriveRequestId: '582058', keycrmPipelineCardId: '8753' });
  const r = await handleSalesdriveHook(T, {
    statusName: '✅Підтверджено',
    data: {
      id: 582058,
      primaryContact: { fName: 'Лідія', lName: 'Тестенко', phone: ['38033333333'] },
      ord_delivery_data: [{ provider: 'novaposhta', cityName: 'Київ', branchNumber: '12' }],
      products: [{ text: "З'єднувач RJ-45", sku: 'CLIENT-110-000069', amount: 1, price: 800 }],
    },
  });
  assert.equal(r.ok, true);
  assert.match(r.detail, /created order/);
});

test('toKeycrmShippingFromSd: prefers відділення text over bare branchNumber + NP refs', () => {
  const shipping = toKeycrmShippingFromSd(T, {
    ord_delivery_data: [
      {
        provider: 'novaposhta',
        type: 'WarehouseWarehouse',
        cityName: 'Київ',
        areaName: 'Київська',
        branchNumber: 1,
        address: 'відділення №1',
        branchRef: '1ec09d88-e1c2-11e3-8c4a-0050568002cf',
      },
    ],
  });
  assert.equal(shipping.shipping_address_city, 'Київ');
  assert.equal(shipping.shipping_address_region, 'Київська');
  assert.equal(shipping.shipping_receive_point, 'відділення №1');
  assert.equal(shipping.delivery_service_id, 1);
  assert.equal(shipping.warehouse_ref, '1ec09d88-e1c2-11e3-8c4a-0050568002cf');
  assert.equal(shipping.is_warehouse, true);
});

test('toKeycrmShippingFromSd: builds відділення №N when only branchNumber present', () => {
  const shipping = toKeycrmShippingFromSd(T, {
    ord_delivery_data: [{ provider: 'novaposhta', cityName: 'Львів', branchNumber: 12 }],
  });
  assert.equal(shipping.shipping_receive_point, 'відділення №12');
  assert.equal(shipping.shipping_address_city, 'Львів');
});

test('handleSalesdriveHook: confirm without shipping/city still creates order', async () => {
  process.env.DRY_RUN = '1';
  upsertLink({ tenantId: T, salesdriveRequestId: '582099', keycrmPipelineCardId: '8799' });
  const r = await handleSalesdriveHook(T, {
    statusName: 'Підтверджено',
    data: {
      id: 582099,
      primaryContact: { fName: 'Олег', lName: 'Тест', phone: ['380501112233'] },
      products: [{ text: 'Товар без доставки', sku: 'CLIENT-110-000001', amount: 1, price: 100 }],
    },
  });
  assert.equal(r.ok, true);
  assert.match(r.detail, /created order/);
});

test('handleSalesdriveHook: confirm without products still creates order', async () => {
  process.env.DRY_RUN = '1';
  upsertLink({ tenantId: T, salesdriveRequestId: '582100', keycrmPipelineCardId: '8800' });
  const r = await handleSalesdriveHook(T, {
    statusName: 'Підтверджено',
    data: {
      id: 582100,
      primaryContact: { fName: 'Олег', lName: 'Тест', phone: ['380501112233'] },
      products: [],
    },
  });
  assert.equal(r.ok, true);
  assert.match(r.detail, /created order/);
});

