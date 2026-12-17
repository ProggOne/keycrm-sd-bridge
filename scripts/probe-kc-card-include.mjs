import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.env.BRIDGE_DB || '/var/www/sirencall-bridge/data/bridge.db');
const a = db.prepare('SELECT * FROM accounts WHERE id = 1').get();
const API = a.keycrm_base_url;
const KEY = a.keycrm_api_key;
const cardId = process.argv[2] || '8798';

async function get(q) {
  const url = `${API}/pipelines/cards/${cardId}${q ? `?${q}` : ''}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' },
  });
  const text = await res.text();
  console.log('\n===', q || '(none)', res.status, '===');
  console.log(text.slice(0, 900));
}

await get('');
await get('include=contact,contact.client,products,products.offer,status');
await get('include=contact,contact.client,products,products.offer,status,source');
await get('include=contact,contact.client,products,products.offer,status,utmSource');
