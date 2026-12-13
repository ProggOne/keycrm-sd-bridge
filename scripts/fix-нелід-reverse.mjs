import { initDb, getDb } from '../src/db.ts';
import { mapPipelineSdToKc } from '../src/services/mapping.ts';

initDb();
const T = 1;
const db = getDb();

// Ensure reject_reason_lead has Не цільовий (was missing on prod).
db.prepare(
  `INSERT OR IGNORE INTO reject_reason_lead (tenant_id, keycrm_reason, salesdrive_reason)
   VALUES (?, 'Не цільовий', 'Помилкове замовлення')`,
).run(T);

console.log('bare Нелід →', mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)'));
console.log(
  'Нелід + Помилкове →',
  mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', 'Помилкове замовлення'),
);
console.log(
  'Нелід + Проблеми з грошима →',
  mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', 'Проблеми з грошима'),
);
console.log(
  "Нелід + Не вдалось →",
  mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', "Не вдалось зв'язатись"),
);
