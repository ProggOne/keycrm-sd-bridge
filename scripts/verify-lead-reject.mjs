import 'dotenv/config';

const body = {
  event: 'lead.change_lead_status',
  context: { id: 8750 },
  status_name: 'Не цільовий',
};

const r = await fetch('http://127.0.0.1:8787/hooks/keycrm', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
console.log('hook', r.status, await r.text());

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const list = await fetch(
  `${base}/api/order/list/?formId=${formId}&page=1&filter[id]=581985`,
  { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
);
const j = await list.json();
const o = (j.data || []).find((x) => String(x.id) === '581985');
console.log(
  'sd',
  JSON.stringify({
    id: o?.id,
    statusId: o?.statusId,
    rejectionReason: o?.rejectionReason,
  }),
);
