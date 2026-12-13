/** Patch the 3 static map holes found by hole-hunt. */
import { initDb, getDb } from '../src/db.ts';
initDb();
const db = getDb();
const T = 1;

// 1) Некорректные данные should use Неправильний номер (as in reject_reason_lead),
//    not Помилкове замовлення (collides with Не цільовий).
const r1 = db
  .prepare(
    `UPDATE status_map_pipeline
     SET salesdrive_reason = 'Неправильний номер'
     WHERE tenant_id=? AND keycrm_status='Некорректные данные'
       AND salesdrive_status LIKE '%Нелід%'`,
  )
  .run(T);
console.log('patch Некорректные данные reason', r1.changes);

// 2) canceled order map needs reason (required by SD status)
const r2 = db
  .prepare(
    `UPDATE status_map_order
     SET salesdrive_reason = 'Відміна через менеджера'
     WHERE tenant_id=? AND keycrm_status='canceled'
       AND (salesdrive_reason IS NULL OR trim(salesdrive_reason)='')`,
  )
  .run(T);
console.log('patch canceled reason', r2.changes);

// 3) повернення requires a rejection reason in SD
const r3 = db
  .prepare(
    `UPDATE status_map_order
     SET salesdrive_reason = 'Передумав купувати'
     WHERE tenant_id=? AND keycrm_status='повернення'
       AND (salesdrive_reason IS NULL OR trim(salesdrive_reason)='')`,
  )
  .run(T);
console.log('patch повернення reason', r3.changes);

// verify collisions gone
import { mapPipelineSdToKc } from '../src/services/mapping.ts';
console.log(
  'Нелід+Помилкове →',
  mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', 'Помилкове замовлення'),
);
console.log(
  'Нелід+Неправильний →',
  mapPipelineSdToKc(T, 'Невідповідальне скасування (Нелід)', 'Неправильний номер'),
);
