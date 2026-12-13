import 'dotenv/config';
import { getDb, initDb } from '../src/db.ts';
import { handleKeycrmHook, handleSalesdriveHook } from '../src/services/sync.ts';

initDb();

const stamp = Date.now();
const cardId = `e2e-${stamp}`;
const phone = '380661112233';

console.log('--- 1) KeyCRM → SD: Нові задачі ---');
const step1 = await handleKeycrmHook({
  entity: 'pipeline',
  card_id: cardId,
  status_name: 'Нові задачі',
  title: `E2E Лид ${stamp}`,
  contact_name: 'E2E Тест',
  contact_phone: phone,
  products: [
    {
      name: 'Зарядна станція AUTOSTAR NRJ AUTO',
      sku: 'CLIENT-110-000001',
      price: 21000,
      quantity: 1,
    },
  ],
});
console.log(step1);

const link = getDb()
  .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
  .get(cardId) as
  | {
      salesdrive_request_id: string;
      keycrm_order_id: string | null;
    }
  | undefined;

if (!link?.salesdrive_request_id) {
  console.error('FAIL: no SD link after step1');
  process.exit(1);
}
console.log('SD request', link.salesdrive_request_id);

console.log('--- 2) SD → KeyCRM: Підтверджено ---');
const step2 = await handleSalesdriveHook({
  id: link.salesdrive_request_id,
  statusName: 'Підтверджено',
  data: {
    id: Number(link.salesdrive_request_id),
    fName: 'E2E Тест',
    phone,
    shipping_method: 'novaposhta',
    city: 'Київ',
    branch: 'Відділення 1',
    products: [
      {
        name: 'Зарядна станція AUTOSTAR NRJ AUTO',
        sku: 'CLIENT-110-000001',
        costPerItem: 21000,
        amount: 1,
      },
    ],
  },
});
console.log(step2);

const link2 = getDb()
  .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
  .get(cardId) as
  | {
      salesdrive_request_id: string;
      keycrm_order_id: string | null;
    }
  | undefined;

console.log('final link', link2);
if (!link2?.keycrm_order_id) {
  console.error('FAIL: no KeyCRM order after confirm');
  process.exit(1);
}

console.log('OK e2e');
console.log(
  JSON.stringify(
    {
      cardId,
      salesdriveRequestId: link2.salesdrive_request_id,
      keycrmOrderId: link2.keycrm_order_id,
    },
    null,
    2,
  ),
);
