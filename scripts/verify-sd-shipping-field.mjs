/** Patch shipping_method on 595540 and print raw SD responses. */
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync, tryAccount } from '../src/account-context.ts';

initDb();
const account = getAccountById(4);
if (!account) throw new Error('no account 4');

await runWithAccountAsync(accountToCreds(account), async () => {
  const a = tryAccount();
  const base = a.salesdrive.baseUrl.replace(/\/$/, '');
  const formId = a.salesdrive.formId;
  const key = a.salesdrive.apiKey;
  const h = {
    'X-Api-Key': key,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  const upd = await fetch(`${base}/api/order/update/`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({
      id: 595540,
      formId: Number(formId) || formId,
      data: { shipping_method: 'Нова Пошта' },
    }),
  });
  console.log('UPDATE', upd.status, (await upd.text()).slice(0, 400));

  await new Promise((r) => setTimeout(r, 2000));

  for (const url of [
    `${base}/api/order/list/?formId=${formId}&filter[id]=595540&page=1&limit=3`,
    `${base}/api/order/list/?formId=${formId}&page=1&limit=20`,
  ]) {
    const r = await fetch(url, { headers: { 'X-Api-Key': key, Accept: 'application/json' } });
    const t = await r.text();
    console.log('GET', r.status, url.split('?')[1].slice(0, 50), t.slice(0, 500));
    if (r.status === 200) {
      try {
        const j = JSON.parse(t);
        const sm = j.meta?.fields?.shipping_method?.options || [];
        console.log(
          'OPTS',
          sm.map((o) => `${o.value}:${o.text}`).join(' | '),
        );
        const o = (j.data || []).find((x) => String(x.id) === '595540');
        if (o) {
          console.log('ORDER', {
            id: o.id,
            shipping_method: o.shipping_method,
            payment_method: o.payment_method,
          });
        }
      } catch {
        /* ignore */
      }
      break;
    }
  }
});
