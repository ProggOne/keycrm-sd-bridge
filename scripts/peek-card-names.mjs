import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/var/www/keycrm-sd-bridge/data/bridge.db');
const a = db.prepare('SELECT * FROM accounts WHERE id=1').get();
const API = a.keycrm_base_url;
const KEY = a.keycrm_api_key;

async function card(id) {
  const res = await fetch(
    `${API}/pipelines/cards/${id}?include=contact,contact.client,status`,
    { headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' } },
  );
  const j = await res.json();
  const c = j.contact || {};
  console.log(
    JSON.stringify({
      id: j.id,
      title: j.title,
      source_id: j.source_id,
      full_name: c.full_name,
      phone: c.phone,
      email: c.email,
      keys: Object.keys(c),
    }),
  );
}

for (const id of process.argv.slice(2).map(Number).filter(Boolean)) {
  await card(id);
}
