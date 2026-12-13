import 'dotenv/config';

const sdKey = process.env.SALESDRIVE_API_KEY;
const base = (process.env.SALESDRIVE_BASE_URL || '').replace(/\/$/, '');
const formId = Number(process.env.SALESDRIVE_FORM_ID || '17');

console.log('keyLen', sdKey?.length, 'formId', formId, 'base', base);

async function hit(label, url, init) {
  const r = await fetch(url, init);
  const t = await r.text();
  console.log(label, r.status, t.slice(0, 200).replace(/\s+/g, ' '));
}

const body = {
  formId,
  fName: 'BridgeProbe',
  phone: '380000000000',
  externalId: `bridge-probe-${Date.now()}`,
  getResultData: 1,
  comment: 'probe',
};

await hit('header-x', `${base}/handler/`, {
  method: 'POST',
  headers: { 'X-Api-Key': sdKey, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

await hit('body-formApiKey', `${base}/handler/`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ...body, formApiKey: sdKey }),
});

await hit('query-key', `${base}/handler/?formApiKey=${encodeURIComponent(sdKey)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

await hit('list-x', `${base}/api/order/list/?page=1&limit=1`, {
  headers: { 'X-Api-Key': sdKey, Accept: 'application/json' },
});

await hit('list-form-header', `${base}/api/order/list/?page=1&limit=1`, {
  headers: { FormApiKey: sdKey, Accept: 'application/json' },
});
