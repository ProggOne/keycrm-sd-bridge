import 'dotenv/config';
import { initDb } from '../src/db.ts';
import { refreshSalesdriveStatuses, listCachedSalesdriveRejectionReasons } from '../src/services/status-catalog.ts';

initDb();
const r = await refreshSalesdriveStatuses();
const cached = listCachedSalesdriveRejectionReasons();
console.log('refresh', r);
console.log('cached reasons', cached.length, cached.slice(0, 5));
