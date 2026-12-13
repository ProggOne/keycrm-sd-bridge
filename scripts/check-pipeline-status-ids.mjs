import 'dotenv/config';
import { getDb, initDb, getSetting } from '../src/db.ts';
import { refreshKeycrmStatusIds, resolvePipelineStatusId } from '../src/services/status-catalog.ts';
import * as keycrm from '../src/clients/keycrm.ts';

initDb();
console.log(await refreshKeycrmStatusIds());
const pipeId = Number(getSetting('keycrm_pipeline_id', '0'));
const rows = getDb()
  .prepare(
    `SELECT id, title FROM keycrm_pipeline_statuses WHERE title LIKE '%ума%' OR title LIKE '%ові%' ORDER BY id`,
  )
  .all();
console.log('catalog', rows);
for (const name of ['Нові задачі', 'Думає', 'Консультація']) {
  console.log(name, 'mapped', resolvePipelineStatusId(name));
}
const cardId = process.argv[2];
if (cardId) {
  const c = await keycrm.getPipelineCard(cardId);
  console.log('card', cardId, 'status_id', c.status_id, 'status', c.status);
}