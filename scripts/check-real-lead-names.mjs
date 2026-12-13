import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/var/www/keycrm-sd-bridge/data/bridge.db');
const a = db.prepare('SELECT * FROM accounts WHERE id=1').get();
const API = a.keycrm_base_url;
const KEY = a.keycrm_api_key;
const SD = String(a.salesdrive_base_url).replace(/\/$/, '');
const SDKEY = a.salesdrive_api_key;
const formId = Number(a.salesdrive_form_id) || a.salesdrive_form_id;

function splitPersonName(full) {
  const parts = String(full || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return { fName: '', lName: '' };
  if (parts.length === 1) return { fName: parts[0], lName: '' };
  return { fName: parts[0], lName: parts.slice(1).join(' ') };
}

const links = db
  .prepare(
    `SELECT keycrm_pipeline_card_id AS card, salesdrive_request_id AS sd, updated_at
     FROM links
     WHERE tenant_id=1 AND keycrm_pipeline_card_id IS NOT NULL AND salesdrive_request_id IS NOT NULL
     ORDER BY id DESC
     LIMIT 25`,
  )
  .all();

console.log('links', links.length);

for (const l of links) {
  const res = await fetch(
    `${API}/pipelines/cards/${l.card}?include=contact,contact.client`,
    { headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json' } },
  );
  const card = await res.json();
  const c = card.contact || {};
  const full = String(c.full_name || '').trim();
  const split = splitPersonName(full);
  const isDummy = /dummy data|test lead/i.test(full) || /^test$/i.test(split.fName);
  const row = {
    card: l.card,
    sd: l.sd,
    source_id: card.source_id,
    kc_full: full || null,
    phone: c.phone || null,
    bridge_fName: split.fName || null,
    bridge_lName: split.lName || null,
    dummy: isDummy,
  };

  // Try SD get order/request
  try {
    const sdRes = await fetch(`${SD}/api/order/get/`, {
      method: 'POST',
      headers: {
        'X-Api-Key': SDKEY,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ formId, id: Number(l.sd) || l.sd }),
    });
    const text = await sdRes.text();
    let sdJson;
    try {
      sdJson = JSON.parse(text);
    } catch {
      sdJson = { raw: text.slice(0, 200) };
    }
    const data = sdJson?.data || sdJson?.order || sdJson;
    row.sd_fName = data?.fName ?? data?.data?.fName ?? null;
    row.sd_lName = data?.lName ?? data?.data?.lName ?? null;
    row.sd_status = sdRes.status;
  } catch (e) {
    row.sd_err = String(e.message || e);
  }

  console.log(JSON.stringify(row));
}
