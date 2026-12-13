import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const kcBase = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const kcKey = process.env.KEYCRM_API_KEY;

const list = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=100`, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const lj = await list.json();
const o = (lj.data || []).find((x) => String(x.id) === '584124');
console.log(
  'SD',
  JSON.stringify(
    {
      found: !!o,
      id: o?.id,
      fName: o?.fName,
      lName: o?.lName,
      phone: o?.phone,
      products: o?.products,
      productKeys: o ? Object.keys(o).filter((k) => /prod|sku|name|sum|amount/i.test(k)) : [],
    },
    null,
    2,
  ),
);

const kr = await fetch(`${kcBase}/pipelines/cards/8761?include=contact,contact.client,products,products.offer,status`, {
  headers: { Authorization: `Bearer ${kcKey}`, Accept: 'application/json' },
});
const kj = await kr.json();
console.log(
  'KC',
  JSON.stringify(
    {
      id: kj.id,
      title: kj.title,
      contact: kj.contact,
      products: kj.products,
    },
    null,
    2,
  ),
);
