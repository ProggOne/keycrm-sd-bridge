import 'dotenv/config';
import {
  resolveRejectionReasonIdByName,
  resolveStatusIdByName,
  updateRequest,
  listStatuses,
  getRejectionReasonCache,
} from '../src/clients/salesdrive.ts';

await listStatuses();
const reasons = [...getRejectionReasonCache().entries()];
console.log(
  'reason hit',
  reasons.find(([, t]) => t.includes('Передумав')),
);
const reasonId = await resolveRejectionReasonIdByName('ВІДМОВА: Передумав');
const statusId = await resolveStatusIdByName('Відмова');
console.log({ reasonId, statusId });

const res = await updateRequest(584124, {
  status: 'Відмова',
  rejectionReason: 'ВІДМОВА: Передумав',
});
console.log('updateRequest', JSON.stringify(res));

// re-read
const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';
for (let page = 1; page <= 5; page++) {
  const r = await fetch(
    `${base}/api/order/list/?formId=${encodeURIComponent(formId)}&page=${page}&limit=100`,
    { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
  );
  const j = await r.json();
  const hit = (j.data || []).find((o) => String(o.id) === '584124');
  if (hit) {
    console.log('after', { statusId: hit.statusId, rejectionReason: hit.rejectionReason });
    break;
  }
}
