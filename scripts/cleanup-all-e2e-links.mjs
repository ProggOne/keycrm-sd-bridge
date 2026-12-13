import 'dotenv/config';
import { getDb, initDb } from '../src/db.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { refreshKeycrmStatusIds, resolvePipelineStatusId } from '../src/services/status-catalog.ts';

initDb();
await refreshKeycrmStatusIds();
const db = getDb();
const kcReject = resolvePipelineStatusId('Не цільовий');
const sdCancel = 'Скасоване замовлення';
const links = db.prepare('SELECT * FROM links').all();
let cancelOrderId = 19;

for (const link of links) {
  const cardId = String(link.keycrm_pipeline_card_id || '');
  const isFake = cardId.startsWith('e2e-');
  const isTestCard = /^87(4[3-8])$/.test(cardId);
  if (!isFake && !isTestCard) continue;

  console.log('cleanup link', link);
  if (!isFake && isTestCard) {
    try {
      const card = await keycrm.getPipelineCard(cardId);
      await keycrm.updatePipelineCard(cardId, {
        ...(kcReject != null ? { status_id: kcReject } : {}),
        title: `[TEST REMOVED] ${card.title || ''}`.slice(0, 200),
      });
    } catch (e) {
      console.log('card', cardId, String(e));
    }
  }
  try {
    await salesdrive.updateRequest(link.salesdrive_request_id, { status: sdCancel });
  } catch (e) {
    console.log('sd', link.salesdrive_request_id, String(e));
  }
  if (link.keycrm_order_id) {
    try {
      await keycrm.updateOrder(link.keycrm_order_id, { status_id: cancelOrderId });
      console.log('order', link.keycrm_order_id, 'canceled');
    } catch (e) {
      console.log('order', link.keycrm_order_id, String(e));
    }
  }
  db.prepare('DELETE FROM links WHERE id = ?').run(link.id);
}

db.exec('DELETE FROM sync_events');
console.log('done links', db.prepare('SELECT COUNT(*) AS c FROM links').get());