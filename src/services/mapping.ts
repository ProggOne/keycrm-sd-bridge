import { getDb } from '../db.js';
import { assertTenantId } from '../password.js';

/** SD statuses that require rejectionReason (SD «Неуспіх» + Причина відмови). */
export const SD_STATUS_REQUIRES_REASON = [
  'Скасоване замовлення',
  'Невідповідальне скасування (Нелід)',
  'Відмова',
  'Повернення',
] as const;

function normSdLabel(s: string): string {
  return s.replace(/^✅\s*/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function sdStatusRequiresReason(status: string): boolean {
  const want = normSdLabel(status);
  if (!want) return false;
  return SD_STATUS_REQUIRES_REASON.some((s) => normSdLabel(s) === want);
}

export type StatusMapHit = {
  salesdrive_status: string;
  salesdrive_reason: string | null;
};

export function mapPipelineKcToSdHit(
  tenantId: number,
  keycrmStatus: string,
): StatusMapHit | null {
  const tid = assertTenantId(tenantId);
  const row = getDb()
    .prepare(
      'SELECT salesdrive_status, salesdrive_reason FROM status_map_pipeline WHERE tenant_id = ? AND keycrm_status = ?',
    )
    .get(tid, keycrmStatus) as
    | { salesdrive_status: string; salesdrive_reason: string | null }
    | undefined;
  if (!row) return null;
  return {
    salesdrive_status: row.salesdrive_status,
    salesdrive_reason: row.salesdrive_reason?.trim() || null,
  };
}

export function mapPipelineKcToSd(tenantId: number, keycrmStatus: string): string | null {
  return mapPipelineKcToSdHit(tenantId, keycrmStatus)?.salesdrive_status ?? null;
}

function normReason(s: string | null | undefined): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Reverse map SD → KeyCRM.
 * Several KC reject statuses share one SD status (Нелід) and differ only by
 * salesdrive_reason — without the reason SQLite used to return an arbitrary
 * row (often «Дорого»). Prefer reason match; if still ambiguous, do not guess.
 */
export function mapPipelineSdToKc(
  tenantId: number,
  salesdriveStatus: string,
  salesdriveReason?: string | null,
): string | null {
  const tid = assertTenantId(tenantId);
  const rows = getDb()
    .prepare(
      `SELECT keycrm_status, salesdrive_reason FROM status_map_pipeline
       WHERE tenant_id = ? AND salesdrive_status = ?`,
    )
    .all(tid, salesdriveStatus) as Array<{
    keycrm_status: string;
    salesdrive_reason: string | null;
  }>;
  const want = normReason(salesdriveReason);

  const rejectByReason = (): string | null => {
    if (!want) return null;
    const byReject = getDb()
      .prepare(
        `SELECT keycrm_reason FROM reject_reason_lead
         WHERE tenant_id = ? AND lower(trim(salesdrive_reason)) = ?`,
      )
      .get(tid, want) as { keycrm_reason: string } | undefined;
    return byReject?.keycrm_reason ?? null;
  };

  if (!rows.length) return rejectByReason();
  if (rows.length === 1 && !want) return rows[0].keycrm_status;

  if (want) {
    const matched = rows.filter((r) => normReason(r.salesdrive_reason) === want);
    if (matched.length === 1) return matched[0].keycrm_status;
    if (matched.length > 1) {
      return [...matched.map((r) => r.keycrm_status)].sort((a, b) =>
        a.localeCompare(b, 'uk'),
      )[0];
    }
    const viaReject = rejectByReason();
    if (viaReject) return viaReject;
  }

  if (rows.length === 1) return rows[0].keycrm_status;
  const plain = rows.filter((r) => !normReason(r.salesdrive_reason));
  if (plain.length === 1) return plain[0].keycrm_status;
  return null;
}

export function mapOrderKcToSdHit(tenantId: number, keycrmStatus: string): StatusMapHit | null {
  const tid = assertTenantId(tenantId);
  const row = getDb()
    .prepare(
      'SELECT salesdrive_status, salesdrive_reason FROM status_map_order WHERE tenant_id = ? AND keycrm_status = ?',
    )
    .get(tid, keycrmStatus) as
    | { salesdrive_status: string; salesdrive_reason: string | null }
    | undefined;
  if (!row) return null;
  return {
    salesdrive_status: row.salesdrive_status,
    salesdrive_reason: row.salesdrive_reason?.trim() || null,
  };
}

export function mapOrderKcToSd(tenantId: number, keycrmStatus: string): string | null {
  return mapOrderKcToSdHit(tenantId, keycrmStatus)?.salesdrive_status ?? null;
}

export function mapOrderSdToKc(
  tenantId: number,
  salesdriveStatus: string,
  salesdriveReason?: string | null,
): string | null {
  const tid = assertTenantId(tenantId);
  const rows = getDb()
    .prepare(
      `SELECT keycrm_status, salesdrive_reason FROM status_map_order
       WHERE tenant_id = ? AND salesdrive_status = ?`,
    )
    .all(tid, salesdriveStatus) as Array<{
    keycrm_status: string;
    salesdrive_reason: string | null;
  }>;
  if (!rows.length) return null;
  if (rows.length === 1) return rows[0].keycrm_status;

  const want = normReason(salesdriveReason);
  if (want) {
    const matched = rows.filter((r) => normReason(r.salesdrive_reason) === want);
    if (matched.length === 1) return matched[0].keycrm_status;
    if (matched.length > 1) {
      return [...matched.map((r) => r.keycrm_status)].sort((a, b) =>
        a.localeCompare(b, 'uk'),
      )[0];
    }
    const byReject = getDb()
      .prepare(
        `SELECT keycrm_reason FROM reject_reason_order
         WHERE tenant_id = ? AND lower(trim(salesdrive_reason)) = ?`,
      )
      .get(tid, want) as { keycrm_reason: string } | undefined;
    if (byReject) return byReject.keycrm_reason;
  }

  const plain = rows.filter((r) => !normReason(r.salesdrive_reason));
  if (plain.length === 1) return plain[0].keycrm_status;
  return null;
}

function normKey(s: string): string {
  return s.trim().toLowerCase();
}

// KeyCRM order cancel/reject statuses arrive from API with English names/aliases.
const KC_ORDER_REJECT_ALIASES: Record<string, string> = {
  underbid: 'недозвон',
  not_available: 'нет в наличии',
  bought_elsewhere: 'купил в другом месте',
};

export function mapLeadRejectReason(tenantId: number, keycrmReason: string): string | null {
  const tid = assertTenantId(tenantId);
  const want = normKey(keycrmReason);
  if (!want) return null;
  const rows = getDb()
    .prepare(
      'SELECT keycrm_reason, salesdrive_reason FROM reject_reason_lead WHERE tenant_id = ?',
    )
    .all(tid) as Array<{ keycrm_reason: string; salesdrive_reason: string }>;
  return rows.find((r) => normKey(r.keycrm_reason) === want)?.salesdrive_reason ?? null;
}

export function mapOrderReject(
  tenantId: number,
  keycrmReason: string,
): {
  salesdrive_status: string;
  salesdrive_reason: string;
} | null {
  const tid = assertTenantId(tenantId);
  const raw = normKey(keycrmReason);
  if (!raw) return null;
  const want = KC_ORDER_REJECT_ALIASES[raw] ?? raw;
  const rows = getDb()
    .prepare(
      'SELECT keycrm_reason, salesdrive_status, salesdrive_reason FROM reject_reason_order WHERE tenant_id = ?',
    )
    .all(tid) as Array<{
    keycrm_reason: string;
    salesdrive_status: string;
    salesdrive_reason: string;
  }>;
  const hit = rows.find((r) => {
    const k = normKey(r.keycrm_reason);
    return k === raw || k === want;
  });
  return hit
    ? { salesdrive_status: hit.salesdrive_status, salesdrive_reason: hit.salesdrive_reason }
    : null;
}

export function isConfirmSdStatus(status: string, configured: string): boolean {
  const normalize = (s: string) => s.replace(/^✅\s*/, '').trim().toLowerCase();
  return normalize(status) === normalize(configured);
}
