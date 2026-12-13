import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('/var/www/keycrm-sd-bridge/data/bridge.db');
try {
  console.log('reasons', db.prepare('select count(*) as c from salesdrive_rejection_reasons').get());
  console.log('sample', db.prepare('select id, name from salesdrive_rejection_reasons limit 5').all());
} catch (e) {
  console.log('reasons table error', e.message);
}
console.log('statuses', db.prepare('select count(*) as c from salesdrive_statuses').get());
console.log(
  'last status refreshes',
  db
    .prepare(
      "select created_at, detail from sync_events where entity='statuses' order by id desc limit 5",
    )
    .all(),
);
