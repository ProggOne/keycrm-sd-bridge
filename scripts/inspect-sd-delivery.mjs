import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
const kcBase = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const kcKey = process.env.KEYCRM_API_KEY;
const db = new DatabaseSync('data/bridge.db');

const links = db
  .prepare('SELECT * FROM links WHERE keycrm_order_id IS NOT NULL ORDER BY id DESC LIMIT 5')
  .all();
console.log('links', links);

const list = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=100`, {
  headers: { 'X-Api-Key': key, Accept: 'application/json' },
});
const lj = await list.json();
const rows = lj.data || [];

for (const link of links.slice(0, 3)) {
  const o = rows.find((x) => String(x.id) === String(link.salesdrive_request_id));
  console.log(
    'SD',
    JSON.stringify(
      {
        sdId: link.salesdrive_request_id,
        kcOrder: link.keycrm_order_id,
        shipping_method: o?.shipping_method,
        shipping_address: o?.shipping_address,
        city: o?.city,
        branch: o?.branch,
        warehouse: o?.warehouse,
        ord_delivery_data: o?.ord_delivery_data,
        shipKeys: o
          ? Object.keys(o).filter((k) => /ship|deliv|city|branch|ware|address|np|nova/i.test(k))
          : [],
      },
      null,
      2,
    ),
  );

  if (link.keycrm_order_id) {
    const kr = await fetch(`${kcBase}/order/${link.keycrm_order_id}`, {
      headers: { Authorization: `Bearer ${kcKey}`, Accept: 'application/json' },
    });
    const kj = await kr.json();
    console.log(
      'KC',
      JSON.stringify(
        {
          id: kj.id,
          shipping: kj.shipping,
          shipping_address_city: kj.shipping_address_city,
          shipping_receive_point: kj.shipping_receive_point,
          shipping_type: kj.shipping_type,
          keys: Object.keys(kj).filter((k) => /ship|deliv|address|city|branch/i.test(k)),
        },
        null,
        2,
      ),
    );
  }
}
