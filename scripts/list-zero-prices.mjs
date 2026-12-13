import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('data/bridge.db');
console.log(
  JSON.stringify(
    db
      .prepare('SELECT internal_sku, name, price FROM products WHERE price IS NULL OR price <= 0')
      .all(),
    null,
    2,
  ),
);
