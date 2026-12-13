import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { initDb } from './db.js';
import {
  isConfirmSdStatus,
  mapLeadRejectReason,
  mapOrderKcToSd,
  mapOrderKcToSdHit,
  mapOrderReject,
  mapPipelineKcToSd,
  mapPipelineKcToSdHit,
  mapPipelineSdToKc,
  sdStatusRequiresReason,
} from './services/mapping.js';
import { addOrderMap, addPipelineMap, validateStatusMapReason } from './admin/pages.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-map-'));
initDb(path.join(dir, 'test.db'));
const T = 1;

test('pipeline seed mapping', () => {
  assert.equal(mapPipelineKcToSd(T, 'Нові задачі'), 'Новий');
  assert.equal(mapPipelineSdToKc(T, 'Підтверджено'), 'Оформлення замовлення');
  assert.equal(mapPipelineKcToSd(T, 'Очікуємо оплату'), 'Очікує рахунок-фактуру');
  assert.equal(mapPipelineKcToSd(T, 'Холд'), null);
});

test('Нелід reverse needs reason — without it do not guess Дорого', () => {
  addPipelineMap(T, 'Дорого', 'Невідповідальне скасування (Нелід)', 'Проблеми з грошима');
  addPipelineMap(T, 'Не цільовий', 'Невідповідальне скасування (Нелід)', 'Помилкове замовлення');
  addPipelineMap(T, 'Недозвон', 'Невідповідальне скасування (Нелід)', "Не вдалось зв'язатись");
  // Several KC statuses share SD «Нелід»; bare reverse must not pick arbitrary «Дорого».
  assert.equal(mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)'), null);
  assert.equal(
    mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', 'Проблеми з грошима'),
    'Дорого',
  );
  assert.equal(
    mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', 'Помилкове замовлення'),
    'Не цільовий',
  );
});

test('lead reject mapping', () => {
  assert.equal(mapLeadRejectReason(T, 'Дорого'), 'Проблеми з грошима');
  assert.equal(mapLeadRejectReason(T, 'ПОВЕРНЕННЯ'), null);
});

test('order reject mapping', () => {
  const m = mapOrderReject(T, 'НЕДОЗВОН');
  assert.ok(m);
  assert.equal(m.salesdrive_status, 'Скасоване замовлення');

  // KeyCRM English cancel status aliases & mixed-case Cyrillic
  assert.deepEqual(mapOrderReject(T, 'underbid'), {
    salesdrive_status: 'Скасоване замовлення',
    salesdrive_reason: "Не вдалось зв'язатись",
  });
  assert.deepEqual(mapOrderReject(T, 'not_available'), {
    salesdrive_status: 'Скасоване замовлення',
    salesdrive_reason: 'Закінчився товар',
  });
  assert.deepEqual(mapOrderReject(T, 'bought_elsewhere'), {
    salesdrive_status: 'Скасоване замовлення',
    salesdrive_reason: 'Вже придбав в іншому магазині',
  });
  assert.deepEqual(mapOrderReject(T, 'did_not_arrange_price'), {
    salesdrive_status: 'Скасоване замовлення',
    salesdrive_reason: 'Проблеми з грошима',
  });
  assert.deepEqual(mapOrderReject(T, 'Відмова від отримання'), {
    salesdrive_status: 'Відмова',
    salesdrive_reason: 'ВІДМОВА: Передумав',
  });
  // Bare KC cancel must carry SD rejectionReason (UI requires it for this status).
  assert.deepEqual(mapOrderReject(T, 'canceled'), {
    salesdrive_status: 'Скасоване замовлення',
    salesdrive_reason: 'Відміна через менеджера',
  });
});

test('order cancel & return statuses map to SD', () => {
  assert.equal(mapOrderKcToSd(T, 'canceled'), 'Скасоване замовлення');
  assert.equal(mapOrderKcToSd(T, 'повернення'), 'Повернення');
});

test('confirm status normalizes checkmark', () => {
  assert.equal(isConfirmSdStatus('✅ Підтверджено', 'Підтверджено'), true);
  assert.equal(isConfirmSdStatus('Новий', 'Підтверджено'), false);
});

test('SD statuses that require rejectionReason', () => {
  assert.equal(sdStatusRequiresReason('Невідповідальне скасування (Нелід)'), true);
  assert.equal(sdStatusRequiresReason('Скасоване замовлення'), true);
  assert.equal(sdStatusRequiresReason('Відмова'), true);
  assert.equal(sdStatusRequiresReason('Повернення'), true);
  assert.equal(sdStatusRequiresReason('Видалений'), false);
  assert.equal(sdStatusRequiresReason('Новий'), false);
  assert.equal(validateStatusMapReason('Невідповідальне скасування (Нелід)', '').ok, false);
  assert.equal(validateStatusMapReason('Повернення', '').ok, false);
  assert.equal(validateStatusMapReason('Невідповідальне скасування (Нелід)', 'ДУБЛЬ').ok, true);
  assert.equal(validateStatusMapReason('Новий', null).ok, true);
});

test('pipeline/order map stores salesdrive_reason', () => {
  addPipelineMap(T, 'НедозвонМап', 'Невідповідальне скасування (Нелід)', 'ДУБЛЬ');
  assert.deepEqual(mapPipelineKcToSdHit(T, 'НедозвонМап'), {
    salesdrive_status: 'Невідповідальне скасування (Нелід)',
    salesdrive_reason: 'ДУБЛЬ',
  });
  addOrderMap(T, 'cancelWithReason', 'Скасоване замовлення', 'Передумав купувати');
  assert.deepEqual(mapOrderKcToSdHit(T, 'cancelWithReason'), {
    salesdrive_status: 'Скасоване замовлення',
    salesdrive_reason: 'Передумав купувати',
  });
});
