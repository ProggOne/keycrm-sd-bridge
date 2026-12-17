/**
 * One live application: create lead, walk all mapped pipeline + order statuses.
 * Run on prod: cd /var/www/sirencall-bridge && node --import tsx scripts/status-walk-test.mjs
 */
import { initDb, getDb, getSetting } from '../src/db.ts';
import { runWithAccountAsync } from '../src/account-context.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import {
  resolvePipelineStatusId,
  resolveOrderStatusId,
  refreshKeycrmStatusIds,
} from '../src/services/status-catalog.ts';

const T = 1;
const BASE = process.env.BRIDGE_PUBLIC_URL || 'https://sirencall-bridge.sinomarket.com.ua';
const stamp = Date.now();
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pass(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 400) });
  console.log(ok ? 'PASS' : 'FAIL', name, detail || '');
}

function norm(s) {
  return String(s || '')
    .replace(/^✅\s*/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function softMatch(got, expect) {
  const g = norm(got);
  const e = norm(expect);
  if (!e) return true;
  if (!g) return false;
  return g === e || g.includes(e) || e.includes(g);
}

initDb();
const a = getDb().prepare('SELECT * FROM accounts WHERE id=?').get(T);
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
  const j = await r.json().catch(() => ({}));
  return { http: r.status, ...j };
}

async function sdHook(body) {
  const r = await fetch(
    `${BASE}/hooks/salesdrive/${T}?secret=${encodeURIComponent(creds.webhookSecret)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  const j = await r.json().catch(() => ({}));
  return { http: r.status, ...j };
}

function linkByCard(cardId) {
  return getDb()
    .prepare('SELECT * FROM links WHERE tenant_id=? AND keycrm_pipeline_card_id=?')
    .get(T, String(cardId));
}

async function sdStatusName(sdId) {
  const row = await salesdrive.getRequest(sdId);
  if (!row) return { name: null, raw: null };
  const sid = row.statusId ?? row.status_id ?? row.status;
  if (typeof sid === 'number' || (typeof sid === 'string' && /^\d+$/.test(sid))) {
    const name = await salesdrive.resolveStatusNameById(Number(sid));
    return { name: name || String(sid), raw: row };
  }
  if (typeof sid === 'string') return { name: sid, raw: row };
  if (sid && typeof sid === 'object' && sid.text) return { name: String(sid.text), raw: row };
  return { name: null, raw: row };
}

async function main() {
  await runWithAccountAsync(creds, async () => {
    await refreshKeycrmStatusIds(T);

    const pipeMaps = getDb()
      .prepare(
        `SELECT keycrm_status, salesdrive_status FROM status_map_pipeline
         WHERE tenant_id=? AND salesdrive_reason IS NULL OR (tenant_id=? AND (salesdrive_reason='' OR salesdrive_reason IS NULL))
         ORDER BY keycrm_status`,
      )
      .all(T, T);

    // Prefer non-reject pipeline walk (no rejectionReason needed)
    const pipelineWalk = [
      ['Нові задачі', 'Новий'],
      ['Думає', 'В роботі 📞 (Особисті передзвони)'],
      ['Консультація', 'Необхідне уточнення'],
      ['Недозв (Спроба 1)', 'Не додзвонилися (таймер)'],
      ['Очікуємо оплату', 'Очікує рахунок-фактуру'],
      ['Оформлення замовлення', 'Підтверджено'],
    ];

    const orderWalk = [
      ['Новый', 'Очікує на збірку'],
      ['Очікування оплати', 'Очікування оплати'],
      ['Сплачено', 'Повідомили про оплату'],
      ['Ремонт', 'Виробництво(ремонт)'],
      ['Переробка', 'Виробництво(Переробка)'],
      ['Передано на встановлення', 'Виробництво(Передано на встановлення)'],
      ['Передан в Доставку', 'Укомплектовано'],
      ['В дорозі (Нова Пошта)', 'Відправлено'],
      ['На відділенні', 'Прибув на відділення'],
      ['Выполнен', 'Успішний продаж'],
    ];

    const pipeId = Number(getSetting(T, 'keycrm_pipeline_id', '24') || 24);
    const statusNew = resolvePipelineStatusId(T, 'Нові задачі') ?? 309;
    const phone = `38066${String(stamp).slice(-7)}`;

    console.log('--- create KC card ---');
    const card = await keycrm.createPipelineCard({
      title: `SW ${stamp}`,
      pipeline_id: pipeId,
      status_id: statusNew,
      source_id: 19,
      contact: { full_name: 'Status Walk Тест', phone },
      products: [
        {
          name: 'Зарядна станція AUTOSTAR NRJ AUTO',
          sku: 'AS-PWR-003-V1',
          price: 21000,
          quantity: 1,
        },
      ],
    });
    const cardId = card.id;
    pass('create KC card', !!cardId, `card=${cardId}`);

    console.log('--- KC→SD create ---');
    let r = await kcHook({
      event: 'lead.change_lead_status',
      context: { id: cardId, status_id: statusNew, pipeline_id: pipeId },
    });
    await sleep(1500);
    let link = linkByCard(cardId);
    pass(
      'create SD lead',
      !!link?.salesdrive_request_id,
      `${JSON.stringify(r)} sd=${link?.salesdrive_request_id}`,
    );
    if (!link?.salesdrive_request_id) {
      console.log(JSON.stringify(results, null, 2));
      process.exit(1);
    }
    const sdId = link.salesdrive_request_id;

    {
      const { name } = await sdStatusName(sdId);
      pass('SD after create ~Новий', softMatch(name, 'Новий'), `sd=${name}`);
    }

    for (const [kcStatus, sdExpect] of pipelineWalk.slice(1)) {
      const sid = resolvePipelineStatusId(T, kcStatus);
      console.log(`--- pipeline ${kcStatus} (id=${sid}) → ${sdExpect} ---`);
      if (sid == null) {
        pass(`resolve pipeline ${kcStatus}`, false, 'status id not found');
        continue;
      }
      try {
        await keycrm.updatePipelineCard(cardId, { status_id: sid });
      } catch (e) {
        pass(`KC set ${kcStatus}`, false, e.message || e);
        continue;
      }
      r = await kcHook({
        event: 'lead.change_lead_status',
        context: { id: cardId, status_id: sid, pipeline_id: pipeId },
      });
      // SD list API lags; trust bridge detail, then poll briefly for confirmation.
      let name = null;
      for (let i = 0; i < 4; i++) {
        await sleep(800);
        name = (await sdStatusName(sdId)).name;
        if (softMatch(name, sdExpect)) break;
      }
      const hookOk =
        r.ok !== false &&
        !/unmapped|skipped|no source/i.test(String(r.detail || '')) &&
        r.http === 200 &&
        softMatch(r.detail, sdExpect);
      pass(
        `KC→SD pipeline ${kcStatus}→${sdExpect}`,
        hookOk,
        `hook=${JSON.stringify(r)} sd=${name}`,
      );
    }

    console.log('--- SD confirm → KC order ---');
    r = await sdHook({
      id: sdId,
      statusName: getSetting(T, 'confirm_sd_status', 'Підтверджено'),
      data: {
        id: Number(sdId) || sdId,
        fName: 'Status',
        lName: 'Walk',
        phone,
        shipping_method: 'novaposhta',
        city: 'Київ',
        branch: 'Відділення №1',
        products: [
          {
            name: 'Зарядна станція AUTOSTAR NRJ AUTO',
            sku: 'AS-PWR-003-V1',
            costPerItem: 21000,
            amount: 1,
          },
        ],
      },
    });
    await sleep(2000);
    link = linkByCard(cardId);
    pass(
      'SD confirm creates order',
      !!link?.keycrm_order_id,
      `${JSON.stringify(r)} order=${link?.keycrm_order_id}`,
    );
    const orderId = link?.keycrm_order_id;

    if (orderId) {
      for (const [kcStatus, sdExpect] of orderWalk) {
        const sid = resolveOrderStatusId(T, kcStatus);
        console.log(`--- order ${kcStatus} (id=${sid}) → ${sdExpect} ---`);
        if (sid == null) {
          pass(`resolve order ${kcStatus}`, false, 'status id not found');
          continue;
        }
        try {
          await keycrm.updateOrder(orderId, { status_id: sid });
        } catch (e) {
          pass(`KC set order ${kcStatus}`, false, e.message || e);
          continue;
        }
        r = await kcHook({
          event: 'order.change_order_status',
          entity: 'order',
          order_id: orderId,
          context: { id: Number(orderId) || orderId, status_id: sid },
        });
        let name = null;
        for (let i = 0; i < 3; i++) {
          await sleep(700);
          name = (await sdStatusName(sdId)).name;
          if (softMatch(name, sdExpect)) break;
        }
        const hookOk =
          r.ok !== false &&
          !/unmapped|skipped/i.test(String(r.detail || '')) &&
          r.http === 200 &&
          softMatch(r.detail, sdExpect);
        pass(
          `KC→SD order ${kcStatus}→${sdExpect}`,
          hookOk,
          `hook=${JSON.stringify(r)} sd=${name}`,
        );
      }

      // SD→KC reverse sample (Повернення)
      console.log('--- SD→KC Повернення ---');
      r = await sdHook({
        id: sdId,
        statusName: 'Повернення',
        data: { id: Number(sdId) || sdId, rejectionReason: 'Повернення' },
      });
      await sleep(1000);
      pass(
        'SD→KC Повернення',
        r.ok !== false && !/unmapped/i.test(String(r.detail || '')),
        JSON.stringify(r),
      );
    }

    console.log('--- cleanup ---');
    try {
      if (orderId) {
        const cancelId = resolveOrderStatusId(T, 'canceled');
        if (cancelId != null) await keycrm.updateOrder(orderId, { status_id: cancelId });
        await kcHook({
          event: 'order.change_order_status',
          order_id: orderId,
          status_name: 'canceled',
          reject_reason: 'canceled',
          context: { id: Number(orderId) || orderId },
        });
      }
    } catch (e) {
      console.log('cleanup order', e.message || e);
    }
    try {
      const rej = resolvePipelineStatusId(T, 'Не цільовий');
      if (rej != null) {
        await keycrm.updatePipelineCard(cardId, {
          status_id: rej,
          title: `[TEST] SW ${stamp}`,
        });
      }
    } catch (e) {
      console.log('cleanup card', e.message || e);
    }
    try {
      await salesdrive.updateRequest(sdId, {
        status: 'Скасоване замовлення',
        rejectionReason: 'Відміна через менеджера',
      });
    } catch (e) {
      console.log('cleanup sd', e.message || e);
    }

    const failed = results.filter((x) => !x.ok);
    console.log('\n=== SUMMARY ===');
    console.log(
      JSON.stringify(
        {
          cardId,
          sdId,
          orderId,
          pass: results.length - failed.length,
          fail: failed.length,
          failed: failed.map((f) => f.name),
        },
        null,
        2,
      ),
    );
    for (const f of failed) console.log('FAIL', f.name, f.detail);
    process.exit(failed.length ? 1 : 0);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
