import 'dotenv/config';

const cardId = process.argv[2] || '8750';
const statusId = process.argv[3] || '';

const body = {
  event: 'lead.change_lead_status',
  context: {
    id: Number(cardId) || cardId,
    ...(statusId ? { status_id: Number(statusId) || statusId } : {}),
  },
};

const r = await fetch('http://127.0.0.1:8787/hooks/keycrm', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const text = await r.text();
console.log('http', r.status, text);
