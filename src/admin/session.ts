import { createHmac, timingSafeEqual } from 'node:crypto';
import { cfg } from '../config.js';

export const SESSION_COOKIE = 'bridge_admin';
/** One-shot toast flash for /admin/maps (survives redirect, cleared on next GET). */
export const MAPS_FLASH_COOKIE = 'bridge_maps_flash';
/** One-shot toast flash for /admin/products (survives redirect, cleared on next GET). */
export const PRODUCTS_FLASH_COOKIE = 'bridge_products_flash';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAPS_FLASH_OK = new Set(['saved', 'deleted', 'refreshed', 'refresh-error']);

export type ProductsFlash =
  | {
      kind: 'import';
      c: number;
      u: number;
      s: number;
      r: number;
      e: number;
      pu?: number;
      pe?: number;
    }
  | { kind: 'error'; msg: string };

function b64url(buf: Buffer | string): string {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8');
  return b.toString('base64url');
}

function sign(payload: string): string {
  return createHmac('sha256', cfg.sessionSecret).update(payload).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export type SessionPayload = { exp: number; accountId: number };

/** Signed cookie value: base64url(json).sig */
export function createSessionCookie(accountId: number, now = Date.now()): string {
  if (!Number.isInteger(accountId) || accountId <= 0) {
    throw new Error('accountId required for session');
  }
  const payload: SessionPayload = { exp: now + SESSION_TTL_MS, accountId };
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

export function verifySessionCookie(
  value: string | undefined,
  now = Date.now(),
): SessionPayload | null {
  if (!value) return null;
  const i = value.lastIndexOf('.');
  if (i <= 0) return null;
  const body = value.slice(0, i);
  const sig = value.slice(i + 1);
  if (!safeEqual(sig, sign(body))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload?.exp || payload.exp < now) return null;
    if (!Number.isInteger(payload.accountId) || payload.accountId <= 0) return null;
    return payload;
  } catch {
    return null;
  }
}

export function csrfToken(sessionCookie: string): string {
  return createHmac('sha256', cfg.sessionSecret).update(`csrf:${sessionCookie}`).digest('base64url');
}

export function verifyCsrf(sessionCookie: string, token: string | undefined): boolean {
  if (!token) return false;
  return safeEqual(token, csrfToken(sessionCookie));
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sessionCookieHeader(value: string): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/admin',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (!cfg.sessionInsecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookieHeader(): string {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/admin',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (!cfg.sessionInsecure) parts.push('Secure');
  return parts.join('; ');
}

export function mapsFlashCookieHeader(value: string): string {
  const parts = [
    `${MAPS_FLASH_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/admin',
    'SameSite=Lax',
    'Max-Age=120',
  ];
  if (!cfg.sessionInsecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearMapsFlashCookieHeader(): string {
  const parts = [
    `${MAPS_FLASH_COOKIE}=`,
    'Path=/admin',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (!cfg.sessionInsecure) parts.push('Secure');
  return parts.join('; ');
}

export function readMapsFlash(cookieHeader: string | undefined): string | null {
  const raw = parseCookieHeader(cookieHeader)[MAPS_FLASH_COOKIE];
  if (!raw || !MAPS_FLASH_OK.has(raw)) return null;
  return raw;
}

export function productsFlashCookieHeader(flash: ProductsFlash): string {
  const parts = [
    `${PRODUCTS_FLASH_COOKIE}=${encodeURIComponent(b64url(JSON.stringify(flash)))}`,
    'Path=/admin',
    'SameSite=Lax',
    'Max-Age=120',
  ];
  if (!cfg.sessionInsecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearProductsFlashCookieHeader(): string {
  const parts = [
    `${PRODUCTS_FLASH_COOKIE}=`,
    'Path=/admin',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (!cfg.sessionInsecure) parts.push('Secure');
  return parts.join('; ');
}

export function readProductsFlash(
  cookieHeader: string | undefined,
): ProductsFlash | null {
  const raw = parseCookieHeader(cookieHeader)[PRODUCTS_FLASH_COOKIE];
  if (!raw) return null;
  try {
    const flash = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as ProductsFlash;
    if (flash?.kind === 'import') {
      return {
        kind: 'import',
        c: Number(flash.c) || 0,
        u: Number(flash.u) || 0,
        s: Number(flash.s) || 0,
        r: Number(flash.r) || 0,
        e: Number(flash.e) || 0,
        ...(flash.pu != null ? { pu: Number(flash.pu) || 0 } : {}),
        ...(flash.pe != null ? { pe: Number(flash.pe) || 0 } : {}),
      };
    }
    if (flash?.kind === 'error' && typeof flash.msg === 'string') {
      return { kind: 'error', msg: flash.msg.slice(0, 500) };
    }
  } catch {
    /* ignore bad cookie */
  }
  return null;
}
