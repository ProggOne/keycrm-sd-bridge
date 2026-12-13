import 'dotenv/config';

const kcBase = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const kcKey = process.env.KEYCRM_API_KEY;

for (const q of [
  '/order/1690',
  '/order/1690?include=shipping,shipping.delivery_service',
  '/order/delivery-service?limit=50',
]) {
  const r = await fetch(`${kcBase}${q}`, {
    headers: { Authorization: `Bearer ${kcKey}`, Accept: 'application/json' },
  });
  const t = await r.text();
  console.log('\n===', q, r.status);
  console.log(t.slice(0, 2000));
}
