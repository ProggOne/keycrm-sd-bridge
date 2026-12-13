import 'dotenv/config';
import { initDb } from '../src/db.ts';
import * as keycrm from '../src/clients/keycrm.ts';
import * as salesdrive from '../src/clients/salesdrive.ts';
import { ensureSdOrderProducts } from '../src/services/products.ts';
import { toSdLeadPayload } from '../src/services/sync.ts';

initDb();

const cardId = process.argv[2] || '8750';
const sdId = process.argv[3] || '581985';

const card = await keycrm.getPipelineCard(cardId);
const contact = (card.contact || {}) as Record<string, unknown>;
const client = (contact.client || {}) as Record<string, unknown>;
const first = String(contact.first_name || client.first_name || '').trim();
const last = String(contact.last_name || client.last_name || '').trim();
const contactName = String(
  contact.full_name || client.full_name || [first, last].filter(Boolean).join(' ') || '',
).trim();

const productsRaw = Array.isArray(card.products)
  ? card.products.map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      price: p.price,
      quantity: p.quantity,
    }))
  : [];

const lead = toSdLeadPayload({
  title: String(card.title || ''),
  contactName,
  contactFirstName: first,
  contactLastName: last,
  contactPhone: String(
    (Array.isArray(contact.phone) ? contact.phone[0] : contact.phone) ||
      (Array.isArray(client.phone) ? client.phone[0] : client.phone) ||
      '',
  ),
  contactEmail: String(
    (Array.isArray(contact.email) ? contact.email[0] : contact.email) ||
      (Array.isArray(client.email) ? client.email[0] : client.email) ||
      '',
  ),
  managerComment: String(card.manager_comment || '').trim(),
  utmSource: String(card.utm_source || '').trim(),
  utmMedium: String(card.utm_medium || '').trim(),
  utmCampaign: String(card.utm_campaign || '').trim(),
  utmTerm: String(card.utm_term || '').trim(),
  utmContent: String(card.utm_content || '').trim(),
});

console.log(
  'kc',
  JSON.stringify({
    id: card.id,
    title: card.title,
    manager_id: card.manager_id,
    manager_comment: card.manager_comment,
    utm_source: card.utm_source,
    contactName,
    first,
    last,
    email: lead.email,
    products: productsRaw.length,
  }),
);
console.log('lead_payload', JSON.stringify(lead));

const patch: Record<string, unknown> = { ...lead };
if (productsRaw.length) patch.products = await ensureSdOrderProducts(productsRaw);
await salesdrive.updateRequest(sdId, patch);
console.log('updated', sdId);
