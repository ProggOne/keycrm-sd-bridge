import 'dotenv/config';

const base = process.env.SALESDRIVE_BASE_URL?.replace(/\/$/, '');
const key = process.env.SALESDRIVE_API_KEY;
const formId = process.env.SALESDRIVE_FORM_ID || '17';

async function get(url) {
  const r = await fetch(url, {
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
  });
  const j = await r.json();
  return { status: r.status, j };
}

const urls = [
  `${base}/api/order/list/?formId=${formId}&page=1&filter[id]=581985`,
  `${base}/api/order/list/?formId=${formId}&page=1&filter[id][eq]=581985`,
  `${base}/api/order/list/?formId=${formId}&page=1&id=581985`,
];

for (const u of urls) {
  const { status, j } = await get(u);
  const rows = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
  const ids = rows.slice(0, 5).map((o) => o.id);
  console.log('URL', u.replace(base, ''), 'http', status, 'ids', ids.join(','));
  const hit = rows.find((o) => String(o.id) === '581985');
  if (hit) {
    console.log(
      'HIT',
      JSON.stringify({
        id: hit.id,
        userId: hit.userId,
        fName: hit.fName || hit.primaryContact?.fName,
        lName: hit.lName || hit.primaryContact?.lName,
        email: hit.email || hit.primaryContact?.email,
        comment: hit.comment,
        utmSource: hit.utmSource,
        products: (hit.products || []).length,
        primaryContact: hit.primaryContact,
      }).slice(0, 1000),
    );
  }
}

// Scan more pages for any non-null userId
const seen = new Map();
for (let page = 1; page <= 5; page++) {
  const { j } = await get(`${base}/api/order/list/?formId=${formId}&page=${page}&limit=100`);
  const rows = Array.isArray(j?.data) ? j.data : [];
  for (const o of rows) {
    if (o.userId != null && o.userId !== '' && o.userId !== 0) {
      const k = String(o.userId);
      seen.set(k, (seen.get(k) || 0) + 1);
    }
  }
  if (!rows.length) break;
}
console.log('non_null_userIds', [...seen.entries()]);
