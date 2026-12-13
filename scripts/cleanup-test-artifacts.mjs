/**
 * Remove bridge test data: DB links/events; SD → cancelled; KC cards → Не цільовий; orders → cancelled if API allows.
 */
import 'dotenv/config';
import { getDb, initDb } from '../src/db.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { refreshKeycrmStatusIds, resolvePipelineStatusId, resolveOrderStatusId } from '../src/services/status-catalog.ts';

initDb();
await refreshKeycrmStatusIds();

const db = getDb();
const cardIds = new Set(['8744', '8745', '8746', '8747', '8748']);
const sdCancel = 'Скасоване замовлення';
const kcReject = resolvePipelineStatusId('Не цільовий');
const orderCancelName = 'Скасоване'; // fallback try common names

const links = db.prepare('SELECT * FROM links').all().filter((l) => cardIds.has(String(l.keycrm_pipeline_card_id)));
if (!links.length) {
  console.log('no matching links in DB');
}

for (const link of links) {
  const cardId = link.keycrm_pipeline_card_id;
  const sdId = link.salesdrive_request_id;
  const orderId = link.keycrm_order_id;
  console.log('---', { cardId, sdId, orderId });

  try {
    const card = await keycrm.getPipelineCard(cardId);
    const title = String(card.title || '');
    if (!cardIds.has(String(cardId)) && !/bridge|e2e|https/i.test(title)) {
      console.log('skip card (title mismatch)', cardId, title);
      continue;
    }
    await keycrm.updatePipelineCard(cardId, {
      ...(kcReject != null ? { status_id: kcReject } : { status_name: 'Не цільовий' }),
      title: `[TEST REMOVED] ${title}`.slice(0, 200),
    });
    console.log('kc card', cardId, '→ Не цільовий');
  } catch (e) {
    console.log('kc card fail', cardId, String(e));
  }

  try {
    await salesdrive.updateRequest(sdId, { status: sdCancel });
    console.log('sd', sdId, '→', sdCancel);
  } catch (e) {
    console.log('sd fail', sdId, String(e));
  }

  if (orderId) {
    for (const name of ['Скасоване', 'Скасовано', 'Відмова', 'Скасоване замовлення']) {
      const sid = resolveOrderStatusId(name);
      if (sid == null) continue;
      try {
        await keycrm.updateOrder(orderId, { status_id: sid });
        console.log('order', orderId, '→', name, sid);
        break;
      } catch (e) {
        console.log('order try', name, String(e));
      }
    }
  }

  db.prepare('DELETE FROM links WHERE salesdrive_request_id = ?').run(sdId);
}

for (const id of cardIds) {
  db.prepare(`DELETE FROM sync_events WHERE entity_id = ? OR detail LIKE ?`).run(id, `%${id}%`);
}
const sdIds = links.map((l) => l.salesdrive_request_id);
for (const sdId of sdIds) {
  db.prepare(`DELETE FROM sync_events WHERE entity_id = ? OR detail LIKE ?`).run(sdId, `%${sdId}%`);
}

console.log('DB cleaned; KC cards without DELETE API — moved to Не цільовий + title prefix');
console.log('remaining links', db.prepare('SELECT COUNT(*) AS c FROM links').get());