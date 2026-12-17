/** Smoke: description scrape + one SD product upsert (BN012). */
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { fetchNexusProductDescription } from '../src/services/nexus-sync.ts';

initDb();
const account = getAccountById(4);
if (!account) throw new Error('no account 4');

await runWithAccountAsync(accountToCreds(account), async () => {
  const url = 'https://nexus-zone.site/p/bezdrotovi-navushnyky-tws-i12-chornyi-bn012';
  const desc = await fetchNexusProductDescription(url);
  console.log('DESC_LEN', desc.length, desc.slice(0, 160));
  const r = await salesdrive.upsertProducts([
    {
      id: 'BN012',
      sku: 'BN012',
      name: 'Бездротові навушники TWS i12 (Чорний)',
      costPerItem: 470,
      description: desc || undefined,
      images: [
        {
          fullsize:
            'https://smart-b2b.com.ua/image/cache/catalog/masha/tws/i12/IMG_9528-700x700.JPG',
        },
      ],
    },
  ]);
  console.log('UPSERT', JSON.stringify(r).slice(0, 500));
});
