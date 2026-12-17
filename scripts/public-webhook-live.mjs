/**
 * Full path like production: HTTPS hooks only (no direct handler calls).
 */
import 'dotenv/config';
import { createPipelineCard } from '../src/clients/keycrm.ts';
import { getDb, getSetting, initDb } from '../src/db.ts';
import { refreshKeycrmStatusIds, resolvePipelineStatusNameById, resolvePipelineStatusId } from '../src/services/status-catalog.ts';
import * as keycrm from '../src/clients/keycrm.ts';

const base = 'https://sirencall-bridge.sinomarket.com.ua';
initDb();
await refreshKeycrmStatusIds();

const pipeId = Number(getSetting('keycrm_pipeline_id', '0'));
const statusNew = resolvePipelineStatusId('Нові задачі');
const stamp = Date.now();

const card = await createPipelineCard({
  title: `HTTPS test ${stamp}`,
  pipeline_id: pipeId,
  status_id: statusNew,
  contact: { full_name: 'HTTPS AutoTest', phone: '380661118877' },
  products: [{ name: 'Зарядна станція AUTOSTAR NRJ AUTO', price: 21000, quantity: 1 }],
});
console.log('card', card.id);

const kcRes = await fetch(`${base}/hooks/keycrm`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    event: 'lead.change_lead_status',
    context: { id: card.id, status_id: statusNew, pipeline_id: pipeId },
  }),
});
console.log('keycrm hook', kcRes.status, await kcRes.text());

await new Promise((r) => setTimeout(r, 1500));
const link = getDb()
  .prepare('SELECT salesdrive_request_id FROM links WHERE keycrm_pipeline_card_id = ?')
  .get(String(card.id));
if (!link?.salesdrive_request_id) {
  console.error('FAIL no SD link');
  process.exit(1);
}
console.log('SD', link.salesdrive_request_id);

const sdRes = await fetch(
  `${base}/hooks/salesdrive?secret=${encodeURIComponent(process.env.WEBHOOK_SECRET || '')}`,
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: link.salesdrive_request_id,
      statusName: 'В роботі 📞 (Особисті передзвони)',
    }),
  },
);
console.log('sd hook', sdRes.status, await sdRes.text());

await new Promise((r) => setTimeout(r, 2000));
const kcCard = await keycrm.getPipelineCard(card.id);
const name = resolvePipelineStatusNameById(kcCard.status_id) || '';
console.log('KC after SD', kcCard.status_id, name, /дума/i.test(name) ? 'OK' : 'FAIL');
process.exit(/дума/i.test(name) ? 0 : 1);