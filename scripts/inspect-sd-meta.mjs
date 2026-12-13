import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';

const r = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=20`, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const j = await r.json();
console.log('meta keys:', Object.keys(j.meta || {}));
console.log('statusId options:', JSON.stringify(j.meta?.fields?.statusId, null, 2));
const o = (j.data || []).find((x) => String(x.id) === '582058');
console.log(
  'order 582058:',
  JSON.stringify(
    {
      id: o?.id,
      statusId: o?.statusId,
      shipping_method: o?.shipping_method,
      shipping_address: o?.shipping_address,
      ord_delivery_data: o?.ord_delivery_data,
      primaryContact: o?.primaryContact,
      products: o?.products,
    },
    null,
    2,
  ),
);
