import 'dotenv/config';

const base = process.env.BRIDGE_PUBLIC_URL || 'https://keycrm-sd-bridge.sinomarket.com.ua';
const secret = process.env.WEBHOOK_SECRET || '';

const r = await fetch(`${base}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    id: '584124',
    statusName: 'Підтверджено',
    data: {
      id: 584124,
      phone: '380669325740',
      fName: 'Станіслав',
      products: [],
    },
  }),
});
const j = await r.json();
console.log(j);
process.exit(j.ok ? 0 : 1);
