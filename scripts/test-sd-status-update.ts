import 'dotenv/config';
import { resolveStatusIdByName, updateRequest } from '../src/clients/salesdrive.ts';

const id = await resolveStatusIdByName('Очікує на збірку');
console.log('resolved statusId for Очікує на збірку:', id);
const res = await updateRequest('582058', { status: 'Очікує на збірку' });
console.log('updateRequest result:', JSON.stringify(res));
