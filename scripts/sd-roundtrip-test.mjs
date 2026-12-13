/**
 * Real round-trip: new KC card → hook → SD; SD status → hook → KC card move.
 */
import 'dotenv/config';
import { createPipelineCard } from '../src/clients/keycrm.ts';
import { getDb, getSetting, initDb } from '../src/db.ts';
import { handleKeycrmHook, handleSalesdriveHook } from '../src/services/sync.ts';
import {
  refreshKeycrmStatusIds,
  resolvePipelineStatusId,
  resolvePipelineStatusNameById,
} from '../src/services/status-catalog.ts';
import * as keycrm from '../src/clients/keycrm.ts';

initDb();
await refreshKeycrmStatusIds();

const pipeId = Number(getSetting('keycrm_pipeline_id', '0'));
const stamp = Date.now();

const statusConsult = resolvePipelineStatusId('Консультація');
const statusNew = resolvePipelineStatusId('Нові задачі');
const statusThink = resolvePipelineStatusId('Думає');

if (!pipeId || !statusNew || !statusThink) {
  console.error('FAIL: missing pipeline/status ids', { pipeId, statusNew, statusThink });
  process.exit(1);
}

console.log('--- 1) create card in Консультація ---');
const card = await createPipelineCard({
  title: `Bridge live ${stamp}`,
  pipeline_id: pipeId,
  status_id: statusConsult ?? statusNew,
  contact: { full_name: 'Bridge AutoTest', phone: '380661119900' },
  products: [{ name: 'Зарядна станція AUTOSTAR NRJ AUTO', price: 21000, quantity: 1 }],
});
if (!card?.id) {
  console.error('FAIL create card', card);
  process.exit(1);
}
console.log('card', card.id);

console.log('--- 2) KeyCRM hook → Нові задачі (as UI trigger) ---');
const kcHook = await handleKeycrmHook({
  event: 'lead.change_lead_status',
  context: { id: card.id, status_id: statusNew, pipeline_id: pipeId },
});
console.log(kcHook);

const link = getDb()
  .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id = ?')
  .get(String(card.id));
if (!link?.salesdrive_request_id) {
  console.error('FAIL: no SD link', link);
  process.exit(1);
}
console.log('SD', link.salesdrive_request_id);

console.log('--- 3) SD hook → Думає mapped status in SD ---');
const sdStatus = 'В роботі 📞 (Особисті передзвони)';
const sdHook = await handleSalesdriveHook({
  id: link.salesdrive_request_id,
  statusName: sdStatus,
});
console.log(sdHook);

const kcCard = await keycrm.getPipelineCard(card.id);
const name =
  resolvePipelineStatusNameById(kcCard.status_id) ||
  String(kcCard.status?.title || kcCard.status_name || '');
const ok = sdHook.ok && /дума/i.test(name);

console.log('KC status', kcCard.status_id, name, 'ok', ok);
if (!ok) process.exit(1);
console.log('OK sd→kc roundtrip', { card: card.id, sd: link.salesdrive_request_id });