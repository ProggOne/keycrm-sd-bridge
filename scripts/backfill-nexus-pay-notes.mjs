/**
 * One-shot: add SD «Комунікації» note for recent nexus paid|failed links.
 * Prod: cd /var/www/sirencall-bridge && npx tsx scripts/backfill-nexus-pay-notes.mjs [--dry] [--limit=10]
 */
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import * as nexus from '../src/clients/nexus.ts';
import { buildOnlinePaymentNote } from '../src/services/nexus-sync.ts';

const dry = process.argv.includes('--dry');
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = Number(limitArg?.split('=')[1] || 10) || 10;

initDb();
const db = new DatabaseSync(process.env.BRIDGE_DB || 'data/bridge.db');
const rows = db
  .prepare(
    `SELECT tenant_id, nexus_id, sd_order_id, payment_status, updated_at
     FROM nexus_links
     WHERE payment_status IN ('paid','failed','payment_failed')
     ORDER BY updated_at DESC
     LIMIT ?`,
  )
  .all(limit);

console.log(`candidates=${rows.length} dry=${dry}`);
for (const row of rows) {
  const account = getAccountById(row.tenant_id);
  if (!account) {
    console.log(`skip no account tenant=${row.tenant_id} nexus=${row.nexus_id}`);
    continue;
  }
  await runWithAccountAsync(accountToCreds(account), async () => {
    let raw;
    try {
      raw = await nexus.getOrder(row.nexus_id);
    } catch (e) {
      console.log(`fetch fail nexus=${row.nexus_id}: ${e?.message || e}`);
      return;
    }
    const order = raw?.order || raw;
    const note = buildOnlinePaymentNote(order);
    if (!note) {
      console.log(
        `skip not online pay nexus=${row.nexus_id} method=${order?.paymentMethod} status=${order?.paymentStatus}`,
      );
      return;
    }
    console.log(`note sd=${row.sd_order_id} nexus=${row.nexus_id} → ${note}`);
    if (dry) return;
    await salesdrive.addNote(row.sd_order_id, note);
    console.log('  added');
  });
}
