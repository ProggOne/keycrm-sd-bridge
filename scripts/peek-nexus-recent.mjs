/**
 * Peek recent nexus_links + SD comment/notes for tenant 4.
 * Prod: npx tsx scripts/peek-nexus-recent.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { initDb } from '../src/db.ts';
import { getAccountById, accountToCreds } from '../src/accounts.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import * as nexus from '../src/clients/nexus.ts';
import { buildSdPayloadFromNexusOrder, buildOnlinePaymentNote } from '../src/services/nexus-sync.ts';

initDb();
const db = new DatabaseSync(process.env.BRIDGE_DB || 'data/bridge.db');
const rows = db
  .prepare(
    `SELECT tenant_id, nexus_id, sd_order_id, payment_status, updated_at
     FROM nexus_links
     WHERE tenant_id = 4
     ORDER BY updated_at DESC
     LIMIT 12`,
  )
  .all();

const account = getAccountById(4);
if (!account) throw new Error('no account 4');

await runWithAccountAsync(accountToCreds(account), async () => {
  for (const row of rows) {
    let order = null;
    try {
      const raw = await nexus.getOrder(row.nexus_id);
      order = raw?.order || raw;
    } catch (e) {
      console.log('NEXUS_FAIL', row.nexus_id, e?.message || e);
    }
    let sd = null;
    try {
      sd = await salesdrive.getRequest(row.sd_order_id);
    } catch (e) {
      console.log('SD_FAIL', row.sd_order_id, e?.message || e);
    }
    const preview = order ? buildSdPayloadFromNexusOrder(order) : null;
    const note = order ? buildOnlinePaymentNote(order) : null;
    console.log(
      JSON.stringify(
        {
          sd: row.sd_order_id,
          nexus: row.nexus_id,
          linkPay: row.payment_status,
          updated: row.updated_at,
          nexusPayMethod: order?.paymentMethod,
          nexusPayStatus: order?.paymentStatus,
          nexusAmount: order?.amount,
          previewComment: preview?.comment ?? null,
          wouldNote: note,
          sdComment: sd?.comment ?? sd?.ord_comment ?? null,
          sdPaymentMethod: sd?.payment_method ?? null,
          sdPayed: sd?.payedAmount ?? null,
          sdRest: sd?.restPay ?? null,
          sdStatus: sd?.statusId ?? sd?.status ?? null,
        },
        null,
        0,
      ),
    );
  }
});
