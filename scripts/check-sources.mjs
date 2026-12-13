import { initDb, getSetting } from '../src/db.ts';
import { handleKeycrmHook } from '../src/services/sync.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import { getDb } from '../src/db.ts';

initDb();
console.log('allow', getSetting(1, 'pipeline_allowed_source_ids', '(unset)'));
console.log('catalog', getSetting(1, 'pipeline_sources_catalog', '(unset)')?.slice(0, 1000));

const replay = process.argv.includes('--replay');
const cardId = process.argv.find((a) => /^\d+$/.test(a)) || '8798';
if (!replay) process.exit(0);

const a = getDb().prepare('SELECT * FROM accounts WHERE id=1').get();
const creds = {
  id: a.id,
  keycrm: { baseUrl: a.keycrm_base_url, apiKey: a.keycrm_api_key },
  salesdrive: {
    baseUrl: a.salesdrive_base_url,
    apiKey: a.salesdrive_api_key,
    formId: a.salesdrive_form_id,
  },
};

const r = await runWithAccountAsync(creds, () =>
  handleKeycrmHook(1, {
    event: 'lead.change_lead_status',
    context: { id: Number(cardId), status_id: 309 },
  }),
);
console.log('replay', cardId, r);
