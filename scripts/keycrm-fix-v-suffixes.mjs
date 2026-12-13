/**
 * Fix mistaken V1/V2/V3 product split:
 * - UPDATED * V1 → strip " V1", restore base AS-* sku (single product)
 * - CREATED variants / extra V2+ → rename to "ZZZ_ВИДАЛИТИ …" (API has no DELETE)
 * - CREATED genuine new * V1 → strip V1 like updates
 *
 * Dry-run by default. Pass --apply to write.
 */
import fs from 'node:fs';
import path from 'node:path';

const API = process.env.KEYCRM_BASE_URL || 'https://openapi.keycrm.app/v1';
const KEY = process.env.KEYCRM_API_KEY || '';
const APPLY = process.argv.includes('--apply');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!KEY) {
  console.error('KEYCRM_API_KEY required');
  process.exit(1);
}

async function kc(method, urlPath, body) {
  const res = await fetch(`${API}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${KEY}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} → ${res.status}: ${text.slice(0, 400)}`);
  }
  return json;
}

const backupDir = path.resolve('data/backups');
const resultFiles = fs
  .readdirSync(backupDir)
  .filter((f) => f.startsWith('keycrm-sync-result-'))
  .sort();
if (!resultFiles.length) {
  console.error('no sync result file');
  process.exit(1);
}
const latest = path.join(backupDir, resultFiles[resultFiles.length - 1]);
const { results } = JSON.parse(fs.readFileSync(latest, 'utf8'));
console.log('using', latest, 'mode', APPLY ? 'APPLY' : 'DRY-RUN');

function stripV1(name) {
  return String(name).replace(/\s+V1\s*$/i, '').trim();
}
function baseSku(sku) {
  return String(sku || '').replace(/-V1$/i, '');
}

const plan = [];

for (const r of results) {
  if (!r.ok) continue;
  if (r.action === 'update') {
    const name = stripV1(r.toName);
    const sku = baseSku(r.sku);
    if (name !== r.toName || sku !== r.sku) {
      plan.push({
        kind: 'fix-primary',
        id: r.crmId,
        fromName: r.toName,
        toName: name,
        fromSku: r.sku,
        toSku: sku,
        price: r.price,
      });
    }
  } else if (r.action === 'create') {
    const isVariant =
      String(r.reason || '').includes('variant') ||
      /-V[23]$/i.test(r.sku || '') ||
      /\sV[23]\s*$/i.test(r.toName || '');
    const isNewV1 =
      String(r.reason || '').includes('new from price') &&
      (/-V1$/i.test(r.sku || '') || /\sV1\s*$/i.test(r.toName || ''));
    const isNewPlain =
      String(r.reason || '').includes('new from price') && !isVariant && !isNewV1;

    if (isVariant || (String(r.reason || '').includes('new from price') && /-V[23]$/i.test(r.sku || ''))) {
      plan.push({
        kind: 'mark-delete',
        id: r.id,
        fromName: r.toName,
        toName: `ZZZ_ВИДАЛИТИ ${r.toName}`,
        fromSku: r.sku,
        toSku: `DEL-${r.sku}`,
      });
    } else if (isNewV1) {
      plan.push({
        kind: 'fix-primary',
        id: r.id,
        fromName: r.toName,
        toName: stripV1(r.toName),
        fromSku: r.sku,
        toSku: baseSku(r.sku),
        price: r.price,
      });
    } else if (isNewPlain) {
      // keep as-is (AS-PWR-008 etc.)
    }
  }
}

console.log(
  'plan',
  JSON.stringify({
    fixPrimary: plan.filter((p) => p.kind === 'fix-primary').length,
    markDelete: plan.filter((p) => p.kind === 'mark-delete').length,
  }),
);
for (const p of plan) console.log(JSON.stringify(p));

if (!APPLY) {
  console.log('DRY-RUN only. Re-run with --apply');
  process.exit(0);
}

let fail = 0;
for (const step of plan) {
  try {
    const body = { name: step.toName, sku: step.toSku };
    if (step.kind === 'fix-primary' && step.price != null) body.price = step.price;
    await kc('PUT', `/products/${step.id}`, body);
    console.log('OK', step.kind, step.id, step.toName, step.toSku);
  } catch (e) {
    fail += 1;
    console.error('FAIL', step.id, e.message || e);
  }
  await sleep(3500);
}
process.exit(fail ? 1 : 0);
