import 'dotenv/config';
import { cfg } from '../src/config.ts';

const bad = await fetch('http://127.0.0.1:8787/hooks/salesdrive?secret=bad', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 999999, statusName: 'test' }),
});
console.log('bad', bad.status, await bad.text());

const ok = await fetch(`http://127.0.0.1:8787/hooks/salesdrive?secret=${encodeURIComponent(cfg.webhookSecret)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 999999, statusName: 'test' }),
});
console.log('cfg-secret', ok.status, await ok.text());
console.log('secret_len', cfg.webhookSecret.length);