import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';

async function find(id) {
  const r = await fetch(`${base}/api/order/list/?formId=${formId}&page=1&limit=100`, {
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
  });
  const j = await r.json();
  const rows = j.data || [];
  const hit = rows.find((x) => String(x.id) === String(id));
  const byPhone = rows.filter((x) =>
    JSON.stringify(x.primaryContact?.phone || []).includes('0669325740'),
  );
  const nelid = rows.filter((x) => x.statusId === 605).slice(0, 10);
  return { http: r.status, total: rows.length, hit, byPhone, nelidCount: nelid.length, nelid };
}

const page1 = await find(582238);
console.log(
  JSON.stringify(
    {
      totalOnPage1: page1.total,
      hit582238: page1.hit
        ? {
            id: page1.hit.id,
            statusId: page1.hit.statusId,
            fName: page1.hit.primaryContact?.fName,
            phone: page1.hit.primaryContact?.phone,
            rejectionReason: page1.hit.rejectionReason,
          }
        : null,
      phoneMatches: page1.byPhone.map((o) => ({
        id: o.id,
        statusId: o.statusId,
        fName: o.primaryContact?.fName,
      })),
      nelidOnPage1: page1.nelid.map((o) => ({
        id: o.id,
        fName: o.primaryContact?.fName,
        phone: o.primaryContact?.phone,
      })),
    },
    null,
    2,
  ),
);

// deep search a few pages for 582238 / status 605
let found = null;
const allNelid = [];
for (let page = 1; page <= 10; page++) {
  const r = await fetch(`${base}/api/order/list/?formId=${formId}&page=${page}&limit=100`, {
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
  });
  const j = await r.json();
  const rows = j.data || [];
  if (!rows.length) break;
  for (const o of rows) {
    if (String(o.id) === '582238') found = o;
    if (o.statusId === 605) allNelid.push(o.id);
  }
}
console.log('found582238', found && { id: found.id, statusId: found.statusId });
console.log('nelidIds', allNelid.slice(0, 20));
console.log(
  'OPEN',
  `https://sircrm.salesdrive.me/orders/?id=${found?.id || 582238}`,
);
