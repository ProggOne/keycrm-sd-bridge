import 'dotenv/config';
import { getDb, initDb } from '../src/db.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import { refreshKeycrmStatusIds } from '../src/services/status-catalog.ts';

initDb();
await refreshKeycrmStatusIds();
const db = getDb();
console.log('links', db.prepare('SELECT * FROM links').all());

const statuses = await keycrm.listOrderStatuses();
const cancel = (statuses.data || []).filter((s) => /скас|відмов|cancel/i.test(s.name));
console.log('cancel statuses', cancel.map((s) => ({ id: s.id, name: s.name })));

for (const oid of ['1685', '1686']) {
  try {
    const o = await keycrm.getOrder(oid);
    const title = String(o.buyer?.full_name || '');
    console.log('order', oid, title, o.status_id, o.status);
    const sid = cancel[0]?.id;
    if (sid) {
      await keycrm.updateOrder(oid, { status_id: sid });
      console.log('order', oid, 'status_id →', sid, cancel[0].name);
    }
  } catch (e) {
    console.log('order fail', oid, String(e));
  }
}