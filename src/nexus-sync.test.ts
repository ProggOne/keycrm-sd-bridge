import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildOnlinePaymentNote,
  buildSdPayloadFromNexusOrder,
  buildSdProductFromNexus,
  extractProductFromBody,
  nexusProductFingerprint,
  parseNexusDimensionsCm,
  paymentStatusForLink,
  sdOrphanDeleteIds,
  sdOrphanSkus,
} from './services/nexus-sync.js';
import type { NexusOrder, NexusProduct } from './clients/nexus.js';

const sampleOrder: NexusOrder = {
  id: 'NEXUS-MXKIUAPN-E15071',
  number: 'NEXUS-MXKIUAPN-E15071',
  status: 'pending',
  paymentMethod: 'cash_on_delivery',
  paymentStatus: 'cod_due',
  amount: 1380,
  currency: 'UAH',
  customer: { name: 'Тест Тестович', phone: '+380000000000', email: 'test@example.com' },
  delivery: {
    type: 'branch',
    cityRef: '1b7d7822-8859-11e9-898c-005056b24375',
    cityName: 'Миколаїв (Львівська обл., Радехівський р-н)',
    warehouseRef: '19de2a8e-93f3-11e9-898c-005056b24375',
    warehouseName: 'Пункт приймання-видачі (до 30 кг): вул. Зарічна, 1а',
    comment: '',
  },
  managerNote: '',
  ttn: null,
  items: [
    {
      id: '84230941-6548-4d95-bca5-28691d3bf71b',
      title: 'Бездротові навушники Hoco Pro Max W65 (Чорний)',
      sku: 'BN198',
      price: 1380,
      quantity: 1,
      sum: 1380,
      productUrl:
        'https://nexus-zone.site/p/bezdrotovi-navushnyky-hoco-pro-max-w65-chornyi-bn198',
      cost: 889,
      margin: 491,
      marginTotal: 491,
    },
  ],
};

test('buildSdPayloadFromNexusOrder: contact, externalId, NP refs + shipping_method', () => {
  const p = buildSdPayloadFromNexusOrder(sampleOrder);
  assert.equal(p.externalId, 'NEXUS-MXKIUAPN-E15071');
  assert.equal(p.fName, 'Тест');
  assert.equal(p.lName, 'Тестович');
  assert.equal(p.phone, '+380000000000');
  assert.equal(p.email, 'test@example.com');
  assert.equal(p.payment_method, 'Накладений платіж');
  assert.equal(p.shipping_method, 'Нова Пошта');
  assert.equal(p.payedAmount, undefined);
  assert.equal(p.restPay, undefined);
  assert.equal(p.paymentDate, undefined);
  const np = p.novaposhta as Record<string, unknown>;
  assert.equal(np.city, sampleOrder.delivery!.cityRef);
  assert.equal(np.branch, sampleOrder.delivery!.warehouseRef);
});

test('buildSdPayloadFromNexusOrder: online paid → payedAmount/restPay/paymentDate', () => {
  const p = buildSdPayloadFromNexusOrder({
    ...sampleOrder,
    paymentMethod: 'online',
    paymentStatus: 'paid',
    paymentUpdatedAt: '2026-12-15T08:00:00.000Z',
    amount: 1380,
  });
  assert.equal(p.payment_method, 'Онлайн-оплата');
  assert.equal(p.payedAmount, 1380);
  assert.equal(p.restPay, 0);
  assert.equal(p.paymentDate, '2026-12-15');
  assert.doesNotMatch(String(p.comment || ''), /Оплата:.*paid/i);
});

test('buildSdPayloadFromNexusOrder: online failed → payedAmount 0, restPay amount', () => {
  const p = buildSdPayloadFromNexusOrder({
    ...sampleOrder,
    paymentMethod: 'card',
    paymentStatus: 'failed',
    amount: 990,
  });
  assert.equal(p.payment_method, 'Оплата карткою');
  assert.equal(p.payedAmount, 0);
  assert.equal(p.restPay, 990);
  assert.equal(p.paymentDate, undefined);
});

test('buildSdPayloadFromNexusOrder: online without paid/failed skips amounts', () => {
  const p = buildSdPayloadFromNexusOrder({
    ...sampleOrder,
    paymentMethod: 'online',
    paymentStatus: 'pending',
    amount: 500,
  });
  assert.equal(p.payment_method, 'Онлайн-оплата');
  assert.ok(!('payedAmount' in p));
  assert.ok(!('restPay' in p));
});

test('buildSdPayloadFromNexusOrder: COD does not set payedAmount/restPay', () => {
  const p = buildSdPayloadFromNexusOrder(sampleOrder);
  assert.equal(p.payment_method, 'Накладений платіж');
  assert.ok(!('payedAmount' in p));
  assert.ok(!('restPay' in p));
  assert.match(String(p.comment || ''), /Оплата: cash_on_delivery \/ cod_due/);
});

test('buildOnlinePaymentNote: paid / failed / skip', () => {
  assert.equal(buildOnlinePaymentNote(sampleOrder), null);
  assert.equal(
    buildOnlinePaymentNote({
      ...sampleOrder,
      paymentMethod: 'online',
      paymentStatus: 'pending',
    }),
    null,
  );
  assert.equal(
    buildOnlinePaymentNote({
      ...sampleOrder,
      paymentMethod: 'online',
      paymentStatus: 'paid',
      paymentUpdatedAt: '2026-12-15T08:00:00.000Z',
      amount: 1380,
    }),
    '[Nexus] Онлайн-оплата: успішно. 1380 UAH. дата 2026-12-15.',
  );
  assert.equal(
    buildOnlinePaymentNote({
      ...sampleOrder,
      paymentMethod: 'card',
      paymentStatus: 'failed',
      amount: 990,
    }),
    '[Nexus] Оплата карткою: неуспішно. 990 UAH.',
  );
});

test('paymentStatusForLink: sparse terminal without method keeps prev', () => {
  assert.equal(
    paymentStatusForLink(
      { ...sampleOrder, paymentMethod: undefined, paymentStatus: 'failed' },
      null,
    ),
    null,
  );
  assert.equal(
    paymentStatusForLink(
      { ...sampleOrder, paymentMethod: '', paymentStatus: 'paid' },
      'pending',
    ),
    'pending',
  );
  assert.equal(
    paymentStatusForLink(
      { ...sampleOrder, paymentMethod: 'online', paymentStatus: 'failed' },
      'pending',
    ),
    'failed',
  );
});

test('buildSdPayloadFromNexusOrder: sell price in costPerItem; costPrice from cost; landing URL', () => {
  const p = buildSdPayloadFromNexusOrder(sampleOrder);
  const products = p.products as Array<Record<string, unknown>>;
  assert.equal(products.length, 1);
  assert.equal(products[0].id, 'BN198');
  assert.equal(products[0].sku, 'BN198');
  assert.equal(products[0].costPerItem, 1380);
  assert.equal(products[0].costPrice, 889);
  assert.equal(products[0].amount, 1);
  assert.doesNotMatch(String(p.comment || ''), /Собівартість/i);
  assert.doesNotMatch(String(p.comment || ''), /margin/i);
  assert.ok(!('margin' in products[0]));
  assert.equal(
    p.storinkaLendingu,
    'https://nexus-zone.site/p/bezdrotovi-navushnyky-hoco-pro-max-w65-chornyi-bn198',
  );
});

test('buildSdPayloadFromNexusOrder: no shipping_method without NP refs', () => {
  const order: NexusOrder = {
    ...sampleOrder,
    delivery: { type: 'branch', cityName: 'Київ', comment: '' },
  };
  const p = buildSdPayloadFromNexusOrder(order);
  assert.equal(p.shipping_method, undefined);
  assert.equal(p.novaposhta, undefined);
});

test('buildSdPayloadFromNexusOrder: postomat → NP warehouse; courier → NP doors', () => {
  const postomat = buildSdPayloadFromNexusOrder({
    ...sampleOrder,
    delivery: {
      type: 'postomat',
      cityRef: sampleOrder.delivery!.cityRef,
      warehouseRef: sampleOrder.delivery!.warehouseRef,
    },
  });
  assert.equal(postomat.shipping_method, 'Нова Пошта');
  const npPost = postomat.novaposhta as Record<string, unknown>;
  assert.equal(npPost.ServiceType, 'WarehouseWarehouse');
  assert.equal(npPost.branch, sampleOrder.delivery!.warehouseRef);

  const courier = buildSdPayloadFromNexusOrder({
    ...sampleOrder,
    delivery: {
      type: 'courier',
      address: 'вул. Хрещатик, 1',
      cityName: 'Київ',
      cityRef: sampleOrder.delivery!.cityRef,
    },
  });
  assert.equal(courier.shipping_method, 'Нова Пошта');
  const npCour = courier.novaposhta as Record<string, unknown>;
  assert.equal(npCour.ServiceType, 'WarehouseDoors');
  assert.equal(npCour.address, 'вул. Хрещатик, 1');
  assert.equal(npCour.Street, 'вул. Хрещатик, 1');
  assert.match(String(courier.comment), /НП адреса/);
  assert.match(String(courier.comment), /Хрещатик/);
  assert.doesNotMatch(String(courier.shipping_method), /courier/i);
});

test('extractProductFromBody: nested product and product.* bare', () => {
  assert.equal(extractProductFromBody({ event: 'order.updated', order: sampleOrder }), null);
  assert.equal(extractProductFromBody({ event: 'product.updated' }), null);
  const nested = extractProductFromBody({
    event: 'product.updated',
    product: { sku: 'BN012', title: 'TWS', price: 470 },
  });
  assert.equal(nested?.sku, 'BN012');
  assert.equal(nested?.title, 'TWS');
  const bare = extractProductFromBody({
    event: 'product.created',
    sku: 'BN099',
    title: 'Bare',
  } as never);
  assert.equal(bare?.sku, 'BN099');
});

test('nexusProductFingerprint changes when price, image, desc or dims change', () => {
  const base: NexusProduct = {
    sku: 'BN012',
    title: 'TWS',
    price: 470,
    cost: 219,
    image: 'https://example.com/a.jpg',
    category: 'Бездротові навушники',
    available: true,
    url: 'https://nexus-zone.site/p/bn012',
    descriptionText: 'short',
    weightKg: 1,
    dimensionsCm: { length: 30, width: 20, height: 10 },
  };
  const a = nexusProductFingerprint(base);
  assert.match(a, /^v3\|/);
  const b = nexusProductFingerprint({ ...base, price: 480 });
  const c = nexusProductFingerprint({ ...base, image: 'https://example.com/b.jpg' });
  const d = nexusProductFingerprint({ ...base, category: 'Інше' });
  const e = nexusProductFingerprint({ ...base, weightKg: 1.5 });
  const f = nexusProductFingerprint({ ...base, descriptionText: 'longer text' });
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
  assert.notEqual(a, e);
  assert.notEqual(a, f);
  assert.equal(a, nexusProductFingerprint({ ...base }));
});

test('parseNexusDimensionsCm: object and array', () => {
  assert.deepEqual(parseNexusDimensionsCm({ length: 30, width: 20, height: 10 }), {
    length: 30,
    width: 20,
    height: 10,
  });
  assert.deepEqual(parseNexusDimensionsCm([30, 20, 10]), {
    length: 30,
    width: 20,
    height: 10,
  });
  assert.deepEqual(parseNexusDimensionsCm(null), {});
});

test('buildSdProductFromNexus: descriptionText, weightKg, dimensionsCm, url', () => {
  const row = buildSdProductFromNexus({
    sku: 'BN023',
    title: 'Бездротові навушники 3 (Білий)',
    category: 'Бездротові навушники',
    price: 600,
    cost: 296,
    image: 'https://example.com/bn023.jpg',
    url: 'https://nexus-zone.site/p/bezdrotovi-navushnyky-3-bilyi-bn023',
    description: '<p>HTML</p>',
    descriptionText: 'Plain full description',
    weightKg: 1,
    dimensionsCm: { length: 30, width: 20, height: 10 },
  });
  assert.ok(row);
  assert.equal(row!.id, 'BN023');
  assert.equal(row!.sku, 'BN023');
  assert.equal(row!.costPerItem, 600);
  assert.equal(row!.costPrice, 296);
  assert.deepEqual(row!.images, [{ fullsize: 'https://example.com/bn023.jpg' }]);
  assert.equal(row!.url, 'https://nexus-zone.site/p/bezdrotovi-navushnyky-3-bilyi-bn023');
  assert.equal(row!.category?.name, 'Бездротові навушники');
  assert.equal(row!.description, 'Plain full description');
  assert.equal(row!.weight, 1);
  assert.equal(row!.length, 30);
  assert.equal(row!.width, 20);
  assert.equal(row!.height, 10);
  assert.equal(row!.volume, 0.006);
});

test('buildSdProductFromNexus: falls back to HTML description; skips zero cost', () => {
  assert.equal(buildSdProductFromNexus({ title: 'no sku' }), null);
  const row = buildSdProductFromNexus({
    sku: 'BN012',
    title: 'TWS',
    price: 470,
    cost: 0,
    url: '',
    weightKg: 0,
    description: '<b>Only HTML</b>',
  });
  assert.ok(row);
  assert.equal(row!.costPerItem, 470);
  assert.equal(row!.costPrice, undefined);
  assert.equal(row!.url, undefined);
  assert.equal(row!.weight, undefined);
  assert.equal(row!.images, undefined);
  assert.equal(row!.description, '<b>Only HTML</b>');
});

test('sdOrphanSkus: SD sku/parameter not in Nexus set', () => {
  const nexus = new Set(['BN012', 'BN198']);
  const orphans = sdOrphanSkus(
    [
      { sku: 'BN012', parameter: 'BN012' },
      { sku: '56631', parameter: '56631' },
      { sku: '', parameter: 'BN200' },
      { sku: 'BN198' },
      { sku: '56631' },
    ],
    nexus,
  );
  assert.deepEqual(orphans.sort(), ['56631', 'BN200'].sort());
});

test('sdOrphanDeleteIds: prefers numeric SD id', () => {
  const nexus = new Set(['BN012']);
  const ids = sdOrphanDeleteIds(
    [
      { id: 181013, sku: 'BN012' },
      { id: 999001, sku: 'SO6746' },
      { sku: 'TEST' },
    ],
    nexus,
  );
  assert.deepEqual(ids.sort(), ['999001', 'TEST'].sort());
});
