import 'dotenv/config';
import { getDb, getSetting, initDb } from '../src/db.ts';

initDb();
console.log('salesdrive_user_id=' + JSON.stringify(getSetting('salesdrive_user_id', 'MISSING')));
const link = getDb()
  .prepare('SELECT * FROM links WHERE keycrm_pipeline_card_id=? OR salesdrive_request_id=?')
  .get('8750', '581985');
console.log('link=' + JSON.stringify(link));

const cardId = process.argv[2] || '8750';
const body = {
  event: 'lead.change_lead_status',
  context: { id: Number(cardId) || cardId },
};
const r = await fetch('http://127.0.0.1:8787/hooks/keycrm', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
console.log('hook_http', r.status, await r.text());
