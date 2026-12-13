import { initDb, getSetting } from '../src/db.ts';
initDb();
const keys = [
  'pipeline_kc_to_sd',
  'pipeline_sd_to_kc',
  'order_kc_to_sd',
  'order_sd_to_kc',
  'confirm_sd_status',
  'keycrm_pipeline_id',
  'pipeline_source_allowlist',
];
for (const k of keys) {
  console.log(`=== ${k} ===`);
  console.log(getSetting(1, k, ''));
  console.log('');
}
