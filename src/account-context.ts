import { AsyncLocalStorage } from 'node:async_hooks';

export type AccountCreds = {
  id: number;
  login: string;
  /** keycrm = Autostar path; nexus = Nexus→SD form 15 path. */
  accountType: 'keycrm' | 'nexus';
  keycrm: { apiKey: string; baseUrl: string; appBaseUrl: string };
  salesdrive: { baseUrl: string; apiKey: string; formId: string };
  nexus?: { baseUrl: string; apiToken: string };
  webhookSecret: string;
};

const als = new AsyncLocalStorage<AccountCreds>();

export function runWithAccount<T>(account: AccountCreds, fn: () => T): T {
  return als.run(account, fn);
}

export function runWithAccountAsync<T>(
  account: AccountCreds,
  fn: () => Promise<T>,
): Promise<T> {
  return als.run(account, fn);
}

export function requireAccount(): AccountCreds {
  const a = als.getStore();
  if (!a) throw new Error('account context missing');
  return a;
}

export function tryAccount(): AccountCreds | undefined {
  return als.getStore();
}
