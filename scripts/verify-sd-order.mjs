import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const id = process.argv[2] || '580331';

const db = new DatabaseSync('data/bridge.db');
console.log(
  'events',
  db
    .prepare(
      `SELECT id, operation, result, detail FROM sync_events
       WHERE entity_id IN (?, ?) OR detail LIKE ? OR detail LIKE ?
       ORDER BY id`,
    )
    .all(id, '1683', `%${id}%`, '%1683%'),
);

const url = `${base}/api/order/list/?formId=${formId}&page=1&filter[id]=${id}`;
const r = await fetch(url, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const j = await r.json();
const rows = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
const row = rows[0] || j;
console.log(
  JSON.stringify(
    {
      http: r.status,
      id: row?.id,
      statusId: row?.statusId,
      statusName: row?.statusName || row?.status,
      nomerZamovlennaKeyCRM: row?.nomerZamovlennaKeyCRM,
      posilannaKeyCRM: row?.posilannaKeyCRM,
      sampleKeys: row && typeof row === 'object' ? Object.keys(row).slice(0, 50) : [],
      rawPreview: JSON.stringify(j).slice(0, 500),
    },
    null,
    2,
  ),
);
