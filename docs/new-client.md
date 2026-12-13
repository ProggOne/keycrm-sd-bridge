# Новий акаунт KeyCRM ↔ SalesDrive (один URL)

Один процес / один URL / одна БД. Кожен клієнт — окремий **акаунт** (логін + пароль) з власними ключами KC/SD і `tenant_id` у даних.

Legacy: окремий PM2/каталог на клієнта більше не потрібен для нових клієнтів (див. кінець файлу).

## 1. Створити акаунт

1. Увійдіть під існуючим акаунтом → **Акаунти**.
2. Логін + пароль → **Створити**.
3. Вийдіть і зайдіть під новим логіном.
4. Відкриється **API** (setup), якщо ключів ще немає.

Або з коду/скриптом: `createAccount({ login, password })` + `seedTenantDefaults(id)`.

## 2. API ключі (сторінка «API»)

Збережіть:

- KeyCRM API key, base URL, app URL
- SalesDrive base URL, API key, formId
- Webhook secret (можна згенерувати / змінити)

## 3. Вебхуки

Підставте **id акаунта** (колонка ID на сторінці «Акаунти»):

- KeyCRM → `https://<host>/hooks/keycrm/<accountId>`
- SalesDrive → `https://<host>/hooks/salesdrive/<accountId>?secret=<webhook_secret>`

## 4. Далі як раніше

Мапінги статусів, джерела, імпорт товарів — усе вже scoped на цей акаунт.

## 5. Процес / nginx

Один PM2 app (`keycrm-sd-bridge`), один vhost. Новий клієнт **не** потребує нового порту чи копії репо.

## Bootstrap (перший акаунт)

При першому старті з порожньої БД створюється акаунт з `.env`:

- login = `CLIENT_CODE` (або `admin`)
- password = `ADMIN_PASSWORD`
- KC/SD/webhook з відповідних змінних

Після міграції ключі краще тримати в БД (сторінка API); `.env` лишає HOST/PORT/`SESSION_SECRET`.

## Legacy: окремий процес на клієнта

Раніше: копія каталогу + свій `.env` + порт (див. історію `ecosystem.config.cjs` / nginx example). Для нових клієнтів використовуйте акаунти вище.
