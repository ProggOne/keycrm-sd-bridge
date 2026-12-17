import 'dotenv/config';
import { cfg } from '../src/config.ts';

const base = 'https://sirencall-bridge.sinomarket.com.ua';
const h = await fetch(`${base}/health`);
console.log('health', h.status, await h.text());

const sd = await fetch(
  `${base}/hooks/salesdrive?secret=${encodeURIComponent(cfg.webhookSecret)}`,
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 999999, statusName: 'test' }),
  },
);
console.log('sd-public', sd.status, await sd.text());