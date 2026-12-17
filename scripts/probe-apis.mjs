import 'dotenv/config';

const keycrmKey = process.env.KEYCRM_API_KEY;
const sdKey = process.env.SALESDRIVE_API_KEY;
const base = (process.env.SALESDRIVE_BASE_URL || '').replace(/\/$/, '');
const formId = process.env.SALESDRIVE_FORM_ID || '17';

async function hit(label, url, init) {
  const r = await fetch(url, init);
  const t = await r.text();
  console.log(label, r.status, t.slice(0, 180).replace(/\s+/g, ' '));
  return r.status;
}

await hit('keycrm', 'https://openapi.keycrm.app/v1/pipelines?limit=1', {
  headers: { Authorization: `Bearer ${keycrmKey}`, Accept: 'application/json' },
});

await hit('sd-list', `${base}/api/order/list/?page=1&limit=1`, {
  headers: { 'X-Api-Key': sdKey, Accept: 'application/json' },
});

const externalId = `bridge-probe-${Date.now()}`;
await hit('sd-handler', `${base}/handler/`, {
  method: 'POST',
  headers: { 'X-Api-Key': sdKey, 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify({
    formId: Number(formId),
    fName: 'BridgeProbe',
    phone: '380000000000',
    externalId,
    getResultData: 1,
    comment: 'probe from sirencall-bridge — can delete',
  }),
});
