import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '';

const formParam = formId ? `formId=${encodeURIComponent(formId)}&` : '';
const url = `${base}/api/order/list/?${formParam}page=1&limit=1`;

const r = await fetch(url, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const j = await r.json();
const opts = j?.meta?.fields?.rejectionReason?.options || [];
console.log('total', opts.length);
for (const o of opts) {
  console.log(JSON.stringify({ value: o.value, text: o.text, active: o.active }));
}
