import { cfg } from '../config.js';

export async function jsonFetch<T>(
  url: string,
  init: RequestInit & { dryLabel?: string } = {},
): Promise<T> {
  if (cfg.dryRun) {
    return {
      ok: true,
      dryRun: true,
      url,
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      label: init.dryLabel,
    } as T;
  }

  const res = await fetch(url, init);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 500)}`);
    (err as Error & { status?: number; data?: unknown }).status = res.status;
    (err as Error & { status?: number; data?: unknown }).data = data;
    throw err;
  }
  return data as T;
}
