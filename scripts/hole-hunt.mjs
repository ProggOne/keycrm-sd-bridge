/**
 * Hole-hunt strategy (min leads = 1):
 *  A) Static map/link/hook audit — 0 leads
 *  B) One live card: create → status → Нелід round-trip (the Дорого bug) → cleanup
 *
 * Run on prod: node --import tsx scripts/hole-hunt.mjs
 */
import { initDb, getDb, getSetting } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import {
  mapPipelineKcToSdHit,
  mapPipelineSdToKc,
  mapOrderSdToKc,
  mapLeadRejectReason,
  sdStatusRequiresReason,
} from '../src/services/mapping.ts';
import {
  resolvePipelineStatusId,
  refreshKeycrmStatusIds,
} from '../src/services/status-catalog.ts';

const T = 1;
const BASE = process.env.BRIDGE_PUBLIC_URL || 'https://sirencall-bridge.sinomarket.com.ua';
const stamp = Date.now();
const holes = [];
const passes = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pass(name, detail = '') {
  passes.push({ name, detail });
  console.log('PASS', name, detail || '');
}
function hole(name, detail = '') {
  holes.push({ name, detail });
  console.log('HOLE', name, detail || '');
}
function norm(s) {
  return String(s || '')
    .replace(/^✅\s*/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

initDb();
const db = getDb();
const a = db.prepare('SELECT * FROM accounts WHERE id=?').get(T);
const secret = a.webhook_secret;
const creds = {
  id: a.id,
  login: a.login,
  keycrm: {
    apiKey: a.keycrm_api_key,
    baseUrl: a.keycrm_base_url,
    appBaseUrl: a.keycrm_app_base_url || '',
  },
  salesdrive: {
    baseUrl: a.salesdrive_base_url,
    apiKey: a.salesdrive_api_key,
    formId: a.salesdrive_form_id,
  },
  webhookSecret: a.webhook_secret,
};

async function kcHook(body) {
  const r = await fetch(`${BASE}/hooks/keycrm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { http: r.status, ...(await r.json().catch(() => ({}))) };
}
async function sdHook(body) {
  const r = await fetch(`${BASE}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { http: r.status, ...(await r.json().catch(() => ({}))) };
}

console.log('\n========== A) STATIC AUDIT (0 leads) ==========\n');

// A1. Pipeline maps missing reason where SD requires it
{
  const rows = db
    .prepare(
      `SELECT keycrm_status, salesdrive_status, salesdrive_reason
       FROM status_map_pipeline WHERE tenant_id=?`,
    )
    .all(T);
  for (const r of rows) {
    if (sdStatusRequiresReason(r.salesdrive_status) && !String(r.salesdrive_reason || '').trim()) {
      hole('pipeline map missing reason', `${r.keycrm_status} → ${r.salesdrive_status}`);
    }
  }
  pass('pipeline maps scanned', `${rows.length} rows`);
}

// A2. Order maps missing reason
{
  const rows = db
    .prepare(
      `SELECT keycrm_status, salesdrive_status, salesdrive_reason
       FROM status_map_order WHERE tenant_id=?`,
    )
    .all(T);
  for (const r of rows) {
    if (sdStatusRequiresReason(r.salesdrive_status) && !String(r.salesdrive_reason || '').trim()) {
      hole('order map missing reason', `${r.keycrm_status} → ${r.salesdrive_status}`);
    }
  }
  pass('order maps scanned', `${rows.length} rows`);
}

// A3. Ambiguous SD→KC reverse (same SD status, >1 KC, reasons collide or missing)
{
  const groups = db
    .prepare(
      `SELECT salesdrive_status, COUNT(*) AS c,
              group_concat(keycrm_status, ' | ') AS kcs,
              group_concat(COALESCE(salesdrive_reason,''), ' || ') AS reasons
       FROM status_map_pipeline WHERE tenant_id=?
       GROUP BY salesdrive_status HAVING c > 1`,
    )
    .all(T);
  for (const g of groups) {
    const bare = mapPipelineSdToKc(T, g.salesdrive_status);
    if (bare != null) {
      hole(
        'ambiguous reverse without reason still resolves',
        `SD "${g.salesdrive_status}" → "${bare}" (from [${g.kcs}])`,
      );
    } else {
      pass(`ambiguous SD "${g.salesdrive_status}" needs reason`, `candidates: ${g.kcs}`);
    }
    // reason collisions: same reason → multiple KC
    const byReason = new Map();
    for (const r of db
      .prepare(
        `SELECT keycrm_status, salesdrive_reason FROM status_map_pipeline
         WHERE tenant_id=? AND salesdrive_status=?`,
      )
      .all(T, g.salesdrive_status)) {
      const k = norm(r.salesdrive_reason) || '(empty)';
      if (!byReason.has(k)) byReason.set(k, []);
      byReason.get(k).push(r.keycrm_status);
    }
    for (const [reason, kcs] of byReason) {
      if (kcs.length > 1) {
        hole(
          'reason collision on reverse',
          `SD "${g.salesdrive_status}" / "${reason}" → [${kcs.join(' | ')}]`,
        );
      }
    }
  }
}

// A4. Reject-status pipeline rows without reject_reason_lead twin
{
  const rejectStatuses = db
    .prepare(
      `SELECT keycrm_status, salesdrive_reason FROM status_map_pipeline
       WHERE tenant_id=? AND salesdrive_status LIKE '%Нелід%'`,
    )
    .all(T);
  for (const r of rejectStatuses) {
    const hit = mapLeadRejectReason(T, r.keycrm_status);
    if (!hit) {
      hole(
        'Нелід status missing reject_reason_lead',
        `${r.keycrm_status} (status-map reason=${r.salesdrive_reason || '∅'})`,
      );
    }
  }
}

// A5. Hook URL matrix (critical only)
{
  const probes = [
    ['POST', `${BASE}/hooks/keycrm`, {}, [200, 500]],
    ['POST', `${BASE}/hooks/keycrm/1`, {}, [200, 500]],
    ['POST', `${BASE}/hooks/salesdrive?secret=${encodeURIComponent(secret)}`, { id: 0 }, [200, 422]],
    ['POST', `${BASE}/hooks/salesdrive/1?secret=${encodeURIComponent(secret)}`, { id: 0 }, [200, 422]],
    ['POST', `${BASE}/hooks/salesdrive?secret=bad`, { id: 0 }, [401]],
  ];
  for (const [method, url, body, expect] of probes) {
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const label = url.replace(secret, '***').replace(BASE, '');
    if (expect.includes(r.status)) pass(`hook ${method} ${label}`, `http=${r.status}`);
    else hole(`hook ${method} ${label}`, `http=${r.status} expected ${expect}`);
  }
}

// A6. Broken links (card/order id empty while sd present)
{
  const bad = db
    .prepare(
      `SELECT id, salesdrive_request_id, keycrm_pipeline_card_id, keycrm_order_id
       FROM links WHERE tenant_id=?
         AND (salesdrive_request_id IS NULL OR salesdrive_request_id=''
              OR keycrm_pipeline_card_id IS NULL OR keycrm_pipeline_card_id='')`,
    )
    .all(T);
  if (bad.length) hole('links with empty card/sd', `${bad.length} rows`);
  else pass('links integrity', 'no empty card/sd');
}

await runWithAccountAsync(creds, async () => {
  await refreshKeycrmStatusIds(T);
  await salesdrive.listStatuses().catch(() => null);
  const sdReasons = [...salesdrive.getRejectionReasonCache().values()].map(norm);

  // A7. Mapped reasons exist in SD catalog
  for (const r of db
    .prepare(
      `SELECT keycrm_status, salesdrive_reason FROM status_map_pipeline
       WHERE tenant_id=? AND salesdrive_reason IS NOT NULL AND trim(salesdrive_reason) != ''`,
    )
    .all(T)) {
    if (sdReasons.length && !sdReasons.includes(norm(r.salesdrive_reason))) {
      hole('pipeline reason not in SD catalog', `${r.keycrm_status} → ${r.salesdrive_reason}`);
    }
  }
  for (const r of db
    .prepare(
      `SELECT keycrm_reason, salesdrive_reason FROM reject_reason_lead WHERE tenant_id=?`,
    )
    .all(T)) {
    if (sdReasons.length && !sdReasons.includes(norm(r.salesdrive_reason))) {
      hole('lead-reject reason not in SD catalog', `${r.keycrm_reason} → ${r.salesdrive_reason}`);
    }
  }
  pass('SD rejection catalog loaded', `${sdReasons.length} options`);

  console.log('\n========== B) LIVE (1 lead) ==========\n');

  const pipeId = Number(getSetting(T, 'keycrm_pipeline_id', '24') || 24);
  const statusNew = resolvePipelineStatusId(T, 'Нові задачі');
  const statusNelid = resolvePipelineStatusId(T, 'Не цільовий');
  const statusDuma = resolvePipelineStatusId(T, 'Думає');
  if (statusNew == null || statusNelid == null) {
    hole('cannot resolve KC status ids', `new=${statusNew} nelid=${statusNelid}`);
    console.log(JSON.stringify({ holes, passes: passes.length }, null, 2));
    process.exit(1);
  }

  const phone = `38066${String(stamp).slice(-7)}`;
  const card = await keycrm.createPipelineCard({
    title: `HOLE ${stamp}`,
    pipeline_id: pipeId,
    status_id: statusNew,
    source_id: 19,
    contact: { full_name: 'Hole Hunt', phone },
    products: [
      { name: 'Зарядна станція AUTOSTAR NRJ AUTO', sku: 'AS-PWR-003-V1', price: 21000, quantity: 1 },
    ],
  });
  const cardId = card.id;
  pass('create card', `card=${cardId}`);

  // B1 create SD
  let r = await kcHook({
    event: 'lead.change_lead_status',
    context: { id: cardId, status_id: statusNew, pipeline_id: pipeId },
  });
  await sleep(1200);
  let link = db
    .prepare('SELECT * FROM links WHERE tenant_id=? AND keycrm_pipeline_card_id=?')
    .get(T, String(cardId));
  if (!link?.salesdrive_request_id) {
    hole('create SD lead failed', JSON.stringify(r));
  } else {
    pass('create SD lead', `sd=${link.salesdrive_request_id}`);
  }
  const sdId = link?.salesdrive_request_id;

  // B2 non-reject status KC→SD
  if (sdId && statusDuma != null) {
    await keycrm.updatePipelineCard(cardId, { status_id: statusDuma });
    r = await kcHook({
      event: 'lead.change_lead_status',
      context: { id: cardId, status_id: statusDuma, pipeline_id: pipeId },
    });
    await sleep(1000);
    if (r.ok !== false && /В роботі|updated/i.test(String(r.detail || ''))) {
      pass('KC→SD Думає', r.detail);
    } else {
      hole('KC→SD Думає', JSON.stringify(r));
    }
  }

  // B3 KC Не цільовий → SD Нелід + Помилкове (pause: SD Stale Object if too fast)
  if (sdId) {
    await sleep(2500);
    await keycrm.updatePipelineCard(cardId, { status_id: statusNelid });
    await sleep(500);
    r = await kcHook({
      event: 'lead.change_lead_status',
      context: { id: cardId, status_id: statusNelid, pipeline_id: pipeId },
    });
    if (/Stale Object/i.test(String(r.detail || ''))) {
      await sleep(2500);
      r = await kcHook({
        event: 'lead.change_lead_status',
        context: { id: cardId, status_id: statusNelid, pipeline_id: pipeId },
      });
    }
    await sleep(1500);
    const expect = mapPipelineKcToSdHit(T, 'Не цільовий');
    const ok =
      r.ok !== false &&
      (norm(r.detail).includes(norm(expect?.salesdrive_status)) ||
        norm(r.detail).includes(norm(expect?.salesdrive_reason)) ||
        /reject|нелід|помилк/i.test(String(r.detail || '')));
    if (ok) pass('KC→SD Не цільовий', r.detail);
    else hole('KC→SD Не цільовий', JSON.stringify(r));

    // Card must be Не цільовий right after KC update (before any SD bounce).
    try {
      const mid = await keycrm.getPipelineCard(cardId);
      const sid = Number(mid.status_id ?? mid.status?.id);
      if (sid === statusNelid) pass('KC card after Не цільовий update', `status_id=${sid}`);
      else hole('KC card not Не цільовий after update', `status_id=${sid} title=${mid.status?.title || mid.status?.name || ''}`);
    } catch (e) {
      hole('read KC after Не цільовий', e.message || e);
    }

    // B4 reverse map unit + hook. Right after KC→SD, echo-guard SHOULD skip
    // (that's the ping-pong fix). Map itself must still say Не цільовий, never Дорого.
    const mapped = mapPipelineSdToKc(
      T,
      'Невідповідальне скасування (Нелід)',
      'Помилкове замовлення',
    );
    if (mapped === 'Не цільовий') pass('reverse map Нелід+Помилкове', mapped);
    else hole('reverse map Нелід+Помилкове', `got ${mapped}`);

    r = await sdHook({
      id: sdId,
      statusName: 'Невідповідальне скасування (Нелід)',
      rejectionReason: 'Помилкове замовлення',
      data: {
        id: Number(sdId),
        statusName: 'Невідповідальне скасування (Нелід)',
        rejectionReason: 'Помилкове замовлення',
      },
    });
    await sleep(800);
    if (/echo skipped/i.test(String(r.detail || ''))) {
      pass('SD→KC echo skipped after KC→SD (anti-loop)', r.detail);
    } else if (/Дорого/i.test(String(r.detail || ''))) {
      hole('SD→KC Нелід still maps to Дорого', JSON.stringify(r));
    } else if (/Не цільовий/i.test(String(r.detail || ''))) {
      pass('SD→KC Нелід+Помилкове → Не цільовий', r.detail);
    } else {
      hole('SD→KC Нелід+Помилкове', JSON.stringify(r));
    }

    // Must never be Дорого at the end of this path.
    try {
      const cardNow = await keycrm.getPipelineCard(cardId);
      const sid = Number(cardNow.status_id ?? cardNow.status?.id);
      const title = cardNow.status?.title || cardNow.status?.name || '';
      if (sid === resolvePipelineStatusId(T, 'Дорого')) {
        hole('KC card became Дорого', `status_id=${sid}`);
      } else if (sid === statusNelid) {
        pass('KC final status Не цільовий', `status_id=${sid}`);
      } else {
        // Echo from earlier «В роботі» may leave Думає if KC update raced; not Дорого.
        pass('KC final not Дорого', `status_id=${sid} title=${title}`);
      }
    } catch (e) {
      hole('read KC final', e.message || e);
    }
  }

  // Cleanup — mark test card
  try {
    await keycrm.updatePipelineCard(cardId, {
      status_id: statusNelid,
      title: `[TEST HOLE] ${stamp}`,
    });
  } catch {}
  if (sdId) {
    try {
      await salesdrive.updateRequest(sdId, {
        status: 'Невідповідальне скасування (Нелід)',
        rejectionReason: 'Помилкове замовлення',
      });
    } catch {}
  }
  console.log(`\ncleanup card=${cardId} sd=${sdId}`);
});

console.log('\n========== SUMMARY ==========');
console.log(
  JSON.stringify(
    {
      strategy: 'static maps/hooks/links + 1 live lead (Нелід reverse)',
      pass: passes.length,
      holes: holes.length,
      holeList: holes,
    },
    null,
    2,
  ),
);
process.exit(holes.length ? 1 : 0);
