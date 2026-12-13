/** Client-scoped SKU: CLIENT-{code}-{seq6} → e.g. CLIENT-110-000001 */
export function formatInternalSku(clientCode: string | number, sequence: number): string {
  const client = String(clientCode).replace(/\D/g, '');
  if (!client) throw new Error('clientCode required');
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 999999) {
    throw new Error('sequence must be 1..999999');
  }
  return `CLIENT-${client}-${String(sequence).padStart(6, '0')}`;
}

export function parseInternalSku(
  sku: string,
): { clientCode: number; sequence: number; format: 'client' | 'legacy' } | null {
  const s = sku.trim();
  const client = /^CLIENT-(\d+)-(\d{6})$/i.exec(s);
  if (client) {
    return {
      clientCode: Number(client[1]),
      sequence: Number(client[2]),
      format: 'client',
    };
  }
  // legacy numeric 1 + client(4) + seq(4)
  const legacy = /^1(\d{4})(\d{4})$/.exec(s);
  if (legacy) {
    return {
      clientCode: Number(legacy[1]),
      sequence: Number(legacy[2]),
      format: 'legacy',
    };
  }
  return null;
}
