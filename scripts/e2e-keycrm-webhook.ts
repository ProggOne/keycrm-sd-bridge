/**
 * Real KeyCRM automation shape: { event, context:{ id, status_id } } → hydrate → SD → confirm → order.
 */
import 'dotenv/config';
import { createPipelineCard } from '../src/clients/keycrm.ts';
import { getDb, getSetting, initDb } from '../src/db.ts';
import { handleKeycrmHook, handleSalesdriveHook } from '../src/services/sync.ts';
import { refreshKeycrmStatusIds } from '../src/services/status-catalog.ts';

initDb();

console.log('--- refresh status IDs ---');
console.log(await refreshKeycrmStatusIds());

const stamp = Date.now();
const pipeId = Number(getSetting('keycrm_pipeline_id', '0'));
const statusNew = getDb()
  .prepare('SELECT keycrm_status_id FROM status_map_pipeline WHERE keycrm_status = ?')
  .get('Нові задачі') as { keycrm_status_id: number | null } | undefined;

if (!pipeId || !statusNew?.keycrm_status_id) {
  console.error('FAIL: pipeline/status ids missing');
  process.exit(1);
}

console.log('--- create real pipeline card ---');
const card = await createPipelineCard({
  title: `Bridge E2E ${stamp}`,
  pipeline_id: pipeId,
  status_id: statusNew.keycrm_status_id,
  contact: { full_name: 'E2E Bridge', phone: '380661112244' },
  products: [
    {
      name: 'Зарядна станція AUTOSTAR NRJ AUTO',
      price: 21000,
      quantity: 1,
    },
  ],
});
if (!card?.id) {
  console.error('FAIL: create card', card);
  process.exit(1);
}
console.log('card', card.id);

console.log('--- 1) sparse KeyCRM webhook ---');
const step1 = await handleKeycrmHook({
  event: 'lead.change_lead_status',
  context: {
    id: card.id,
    title: `Bridge E2E ${stamp}`,
    status_id: statusNew.keycrm_status_id,
    pipeline_id: pipeId,
  },
});
console.log(step1);

const link = getDb()
  .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
  .get(String(card.id)) as
  | { salesdrive_request_id: string; keycrm_order_id: string | null }
  | undefined;

if (!link?.salesdrive_request_id) {
  console.error('FAIL: no SD link after sparse webhook');
  process.exit(1);
}
console.log('SD', link.salesdrive_request_id);

console.log('--- 2) SD Підтверджено ---');
const step2 = await handleSalesdriveHook({
  id: link.salesdrive_request_id,
  statusName: 'Підтверджено',
  data: {
    id: Number(link.salesdrive_request_id),
    fName: 'E2E Bridge',
    phone: '380661112244',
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
  .get(String(card.id)) as
  | { salesdrive_request_id: string; keycrm_order_id: string | null }
  | undefined;

if (!link2?.keycrm_order_id) {
  console.error('FAIL: no KeyCRM order', link2);
  process.exit(1);
}

// Verify order line has no CLIENT-* sku
const order = await (await import('../src/clients/keycrm.ts')).getOrder(link2.keycrm_order_id);
const skus = (order.products || []).map((p) => p.sku);
console.log('order products skus', skus);
if (skus.some((s) => s && /^CLIENT-/i.test(String(s)))) {
  console.error('FAIL: CLIENT-* sku leaked into KeyCRM order');
  process.exit(1);
}

console.log('OK bridge e2e', {
  cardId: card.id,
  sd: link2.salesdrive_request_id,
  order: link2.keycrm_order_id,
});
