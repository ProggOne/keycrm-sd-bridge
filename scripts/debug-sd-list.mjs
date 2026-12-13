import 'dotenv/config';
const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
console.log({ base, formId, keyLen: (key || '').length });
const r = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=5`, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const text = await r.text();
console.log('http', r.status, text.slice(0, 800));
