import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export function assertTenantId(tenantId: unknown): number {
  const n = typeof tenantId === 'number' ? tenantId : Number(tenantId);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`tenantId required (got ${String(tenantId)})`);
  }
  return n;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const i = stored.indexOf(':');
  if (i <= 0) return false;
  const salt = stored.slice(0, i);
  const hash = stored.slice(i + 1);
  if (!salt || !hash) return false;
  try {
    const got = scryptSync(password, salt, 64);
    const want = Buffer.from(hash, 'hex');
    if (got.length !== want.length) return false;
    return timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

export function randomSecret(): string {
  return randomBytes(16).toString('hex');
}
