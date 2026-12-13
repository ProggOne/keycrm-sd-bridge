import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb, getDb } from './db.js';
import {
  baseCatalogName,
  findProductForKeycrmLine,
  toKeycrmOrderLine,
  toSdLineItem,
} from './services/products.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-products-'));
initDb(path.join(dir, 't.db'));
const T = 1;
const now = new Date().toISOString();

getDb()
  .prepare(
    `INSERT INTO products (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(
    T,
    '42',
    'Зарядна станція AUTOSTAR NRJ AUTO',
    null,
    'CLIENT-110-000001',
    21000,
    now,
  );

getDb()
  .prepare(
    `INSERT INTO products (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(
    T,
    '43',
    'Захисний корпус PREMIUM (Gen.3)',
    'AS-G3-001',
    'CLIENT-110-000002',
    17500,
    now,
  );

getDb()
  .prepare(
    `INSERT INTO products
      (tenant_id, keycrm_product_id, name, original_sku, internal_sku, price, updated_at, keycrm_parent_id, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(
    T,
    'offer:9001',
    'Starlink Mini — V1 (Роздріб)',
    'AS-MN-001-V1',
    'CLIENT-110-000003',
    12000,
    now,
    '26',
    3,
  );

test('toSdLineItem uses CLIENT-* as id; sku falls back to CLIENT when no original_sku', () => {
  const line = toSdLineItem(T, { name: 'Зарядна станція AUTOSTAR NRJ AUTO', price: 21000, quantity: 1 });
  assert.equal(line.id, 'CLIENT-110-000001');
  assert.equal(line.sku, 'CLIENT-110-000001');
  assert.equal(line.name, 'Зарядна станція AUTOSTAR NRJ AUTO');
});

test('toSdLineItem sku is KeyCRM original_sku when present', () => {
  const line = toSdLineItem(T, { name: 'Захисний корпус PREMIUM (Gen.3)', price: 17500, quantity: 1 });
  assert.equal(line.id, 'CLIENT-110-000002');
  assert.equal(line.sku, 'AS-G3-001');
});

test('toKeycrmOrderLine strips CLIENT-* when no original_sku (name-only fallback)', () => {
  const line = toKeycrmOrderLine(T, {
    name: 'Зарядна станція AUTOSTAR NRJ AUTO',
    sku: 'CLIENT-110-000001',
    costPerItem: 21000,
    amount: 1,
  });
  assert.equal(line.name, 'Зарядна станція AUTOSTAR NRJ AUTO');
  assert.equal(line.sku, undefined);
  assert.equal(line.price, 21000);
});

test('toKeycrmOrderLine prefers original_sku over CLIENT-*', () => {
  const line = toKeycrmOrderLine(T, {
    name: 'Захисний корпус PREMIUM (Gen.3)',
    sku: 'CLIENT-110-000002',
    costPerItem: 17500,
    amount: 1,
  });
  assert.equal(line.name, 'Захисний корпус PREMIUM (Gen.3)');
  assert.equal(line.sku, 'AS-G3-001');
  assert.equal(line.price, 17500);
});

test('baseCatalogName strips tariff suffix', () => {
  assert.equal(baseCatalogName('Starlink Mini — V1 (Роздріб)'), 'Starlink Mini');
  assert.equal(baseCatalogName('Starlink Mini'), 'Starlink Mini');
});

test('findProductForKeycrmLine matches offer id and unique parent', () => {
  assert.equal(findProductForKeycrmLine(T, { id: 9001 })?.internal_sku, 'CLIENT-110-000003');
  assert.equal(findProductForKeycrmLine(T, { id: 'offer:9001' })?.original_sku, 'AS-MN-001-V1');
  assert.equal(findProductForKeycrmLine(T, { id: 26 })?.internal_sku, 'CLIENT-110-000003');
});

test('findProductForKeycrmLine matches bare name to unique V-suffixed row', () => {
  assert.equal(
    findProductForKeycrmLine(T, { name: 'Starlink Mini' })?.internal_sku,
    'CLIENT-110-000003',
  );
});
