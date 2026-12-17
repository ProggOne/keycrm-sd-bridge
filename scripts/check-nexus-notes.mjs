/**
 * Check whether recent online nexus orders got SD notes; backfill if --fix.
 * Prod: npx tsx scripts/check-nexus-notes.mjs [--fix]
 */
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import * as nexus from '../src/clients/nexus.ts';
import { buildOnlinePaymentNote } from '../src/services/nexus-sync.ts';

const fix = process.argv.includes('--fix');
initDb();
const db = new DatabaseSync(process.env.BRIDGE_DB || 'data/bridge.db');

const events = db
  .prepare(
    `SELECT entity_id, operation, result, detail, created_at
     FROM sync_events
     WHERE tenant_id = 4 AND direction = 'nexus→sd' AND entity = 'order'
     ORDER BY id DESC LIMIT 20`,
  )
  .all();
console.log('EVENTS', JSON.stringify(events, null, 2));

const rows = db
  .prepare(
    `SELECT nexus_id, sd_order_id, payment_status, updated_at
     FROM nexus_links
     WHERE tenant_id = 4 AND payment_status IN ('paid','failed','payment_failed')
       AND updated_at >= '2026-12-16'
     ORDER BY updated_at DESC`,
  )
  .all();
console.log('ONLINE_SINCE_16', rows);

const account = getAccountById(4);
if (!account) throw new Error('no account 4');

await runWithAccountAsync(accountToCreds(account), async () => {
  for (const row of rows) {
    const raw = await nexus.getOrder(row.nexus_id);
    const order = raw?.order || raw;
    const note = buildOnlinePaymentNote(order);
    console.log({ sd: row.sd_order_id, note, pay: order?.paymentStatus, amount: order?.amount });
    if (fix && note) {
      const r = await salesdrive.addNote(row.sd_order_id, note);
      console.log('  addNote result', JSON.stringify(r).slice(0, 200));
    }
  }
});
