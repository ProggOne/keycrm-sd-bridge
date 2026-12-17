# sirencall-bridge

Міст синхронізації **KeyCRM ↔ SalesDrive** для Autostar / SirenCall.

Один процес обслуговує кілька акаунтів (tenant). Ключі API, мапи статусів і webhook-секрет живуть у SQLite і редагуються в адмінці.

**Прод:** https://sirencall-bridge.sinomarket.com.ua/  
Поки CRM-хуки не переписані, старий хост теж живий: https://keycrm-sd-bridge.sinomarket.com.ua/

---

## Навіщо це

| Без моста | З мостом |
|-----------|----------|
| Ліди в KeyCRM і SalesDrive живуть окремо | Лід у KC ↔ заявка в SD (один `link`) |
| Статуси треба дублювати руками | Статуси мапляться в обидва боки |
| Замовлення створюють окремо | SD **«Підтверджено»** → створює order у KeyCRM |
| Каталог товарів роз’їжджається | Імпорт з KC + публікація в SD |

---

## Як працює (коротко)

```
KeyCRM (воронка / order)
    │  webhook POST /hooks/keycrm[/accountId]
    ▼
  bridge (мапи статусів, links, каталог)
    │  webhook POST /hooks/salesdrive[/accountId]?secret=…
    ▼
SalesDrive (заявка)
```

1. **KC → SD** — зміна статусу картки/замовлення → оновлення заявки в SD (+ нотатка).
2. **SD → KC** — зміна статусу в SD → оновлення картки/order у KC.
3. **Підтвердження** — SD статус **«Підтверджено»** → у KC створюється **замовлення**, картка → «Оформлення замовлення», у SD пишеться номер/посилання KC і статус «Очікує на збірку».
4. **Нелід / відмови** — кілька KC-статусів ведуть в один SD «Нелід»; reverse іде **по причині відмови** (`rejectionReason`), інакше можна помилково потрапити в «Дорого».

Telegram-сповіщення міст **не шле** — їх дає SD/KC зі своїх автоматизацій (зазвичай лише «живі» ліди з форм, не API-тести).

---

## Стек

- Node **20+** (прод — 22), TypeScript, `tsx`
- Fastify
- SQLite (`node:sqlite`) — без окремого Postgres
- pm2 + nginx на проді

---

## Швидкий старт (локально)

```bash
cp .env.example .env
# обов’язково: SESSION_SECRET
# опційно seed акаунта #1: CLIENT_CODE, ADMIN_PASSWORD, KEYCRM_*, SALESDRIVE_*, WEBHOOK_SECRET

pnpm install
pnpm test
pnpm dev
```

| URL | Що |
|-----|----|
| http://localhost:8787/health | healthcheck |
| http://localhost:8787/admin/login | адмінка (логін = `CLIENT_CODE`, пароль = `ADMIN_PASSWORD`) |

Локально без HTTPS: `SESSION_INSECURE=1` у `.env`.  
`DRY_RUN=1` — зовнішні API не викликаються.

SalesDrive API-ключ створюй **на рівні бази заявок**, не Landing. Інакше буде `X-Api-Key is invalid`.

---

## Webhook URL

Обидва варіанти валідні (legacy без id → tenant `1`):

**KeyCRM** (без secret):

- `POST /hooks/keycrm`
- `POST /hooks/keycrm/<accountId>`

**SalesDrive** (secret обов’язковий):

- `POST /hooks/salesdrive?secret=<webhook_secret>`
- `POST /hooks/salesdrive/<accountId>?secret=<webhook_secret>`

Прод-приклади:

```
https://sirencall-bridge.sinomarket.com.ua/hooks/keycrm
https://sirencall-bridge.sinomarket.com.ua/hooks/salesdrive?secret=…
```

KeyCRM automation зазвичай шле `{ "event":"lead.change_lead_status", "context":{ "id", "status_id", … } }` — міст сам резолвить назву статусу і підтягує картку через OpenAPI.

---

## Адмінка

Після логіну:

| Розділ | Для чого |
|--------|----------|
| **Мапи** | pipeline / order статуси + причини відмов KC↔SD |
| **Товари** | імпорт з KeyCRM, публікація в SD |
| **Події** | журнал sync (без телефонів/ключів) |
| **API / Setup** | ключі KC/SD, formId, webhook secret |
| **Акаунти** | нові клієнти на тому ж URL |

Чекліст нового клієнта: [docs/new-client.md](docs/new-client.md).

### Правила мапінгу (погоджені з ПМ)

1. KC → SD: статус (+ нотатка). «Оформлення замовлення» → «Підтверджено», **без** створення order з цього боку.
2. SD «Підтверджено» → KC order + картка «Оформлення замовлення».
3. Причини на кшталт «ВІДМОВА: Передумав» і «Передумав купувати» — **різні**, не синоніми.
4. Джерело правди по операційному процесу — KeyCRM.
5. Для SD-статусів «Нелід / Скасоване / Відмова / Повернення» у мапі **обов’язкова** причина відмови.

---

## Товари

- Імпорт з KeyCRM → локальний каталог.
- Внутрішній код: `CLIENT-{clientCode}-{seq6}` (для клієнта `110` → `CLIENT-110-000001…`).
- У SD публікується через `/product-handler/`; зв’язок з KC — переважно по offer/назі, не лише по артикулу.

---

## Перевірка після змін мап

На сервері (мінімум заявок: static + **1** live):

```bash
cd /var/www/sirencall-bridge
node --import tsx scripts/hole-hunt.mjs
```

Очікуємо `holes: 0`. Скрипт перевіряє:

- мапи без порожніх reason там, де вони потрібні;
- reverse «Нелід» не вгадує «Дорого» без причини;
- хуки `/hooks/keycrm` і `/hooks/salesdrive` (з/без accountId);
- один живий прогін: створення → Думає → Не цільовий → reverse.

Аудит усіх публічних URL:

```bash
node --import tsx scripts/audit-routes.mjs
```

---

## Production

| | |
|--|--|
| Хост | `devvip3` |
| Шлях | `/var/www/sirencall-bridge` |
| Процес | pm2 `sirencall-bridge` → `127.0.0.1:8787` |
| Nginx | `deploy/sinomarket.nginx.conf` |
| Публічний URL | https://sirencall-bridge.sinomarket.com.ua/ |

```bash
# деплой типовий
scp -r src … devvip3:/var/www/sirencall-bridge/
ssh devvip3 'cd /var/www/sirencall-bridge && pm2 restart sirencall-bridge --update-env'
```

Конфіг процесу: `ecosystem.config.cjs`.

---

## Корисні скрипти

| Скрипт | Призначення |
|--------|-------------|
| `scripts/hole-hunt.mjs` | дірки мап/хуків + 1 live |
| `scripts/audit-routes.mjs` | усі публічні route |
| `scripts/dump-status-tables.mjs` | дамп мап з БД |
| `scripts/e2e-live.ts` | короткий E2E create→confirm |
| `scripts/status-walk-test.mjs` | прохід по статусах на 1 заявці |

---

## Тести

```bash
pnpm test
pnpm typecheck
```

---

## Структура

```
src/
  server.ts           # HTTP + cron
  services/sync.ts    # KC↔SD логіка
  services/mapping.ts # мапи статусів / відмов
  clients/            # KeyCRM, SalesDrive
  admin/              # HTML-адмінка
  db.ts               # SQLite schema + settings
docs/
deploy/
scripts/
```
