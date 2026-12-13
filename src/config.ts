import { config as loadEnv } from 'dotenv';
import path from 'node:path';

loadEnv();

function env(name: string, fallback = ''): string {
  return process.env[name]?.trim() || fallback;
}

export const cfg = {
  port: Number(env('PORT', '8787')),
  /** Prefer 127.0.0.1 behind nginx; set HOST=0.0.0.0 only for bare local bind. */
  host: env('HOST', '127.0.0.1'),
  get dryRun() {
    return env('DRY_RUN', '0') === '1';
  },
  dataDir: path.resolve(process.cwd(), 'data'),
  dbPath: path.resolve(process.cwd(), 'data', 'bridge.db'),
  keycrm: {
    apiKey: env('KEYCRM_API_KEY'),
    baseUrl: env('KEYCRM_BASE_URL', 'https://openapi.keycrm.app/v1').replace(/\/$/, ''),
    appBaseUrl: env('KEYCRM_APP_BASE_URL', 'https://autostargroup.keycrm.app').replace(/\/$/, ''),
  },
  salesdrive: {
    baseUrl: env('SALESDRIVE_BASE_URL').replace(/\/$/, ''),
    apiKey: env('SALESDRIVE_API_KEY'),
    /** Lead database / form, e.g. 0110_Oleksandr → formId=17 */
    formId: env('SALESDRIVE_FORM_ID', '17'),
  },
  webhookSecret: env('WEBHOOK_SECRET', 'change-me'),
  clientCode: env('CLIENT_CODE', '110'),
  /** Shared admin password. Falls back to ADMIN_TOKEN for one-release migration. */
  adminPassword: env('ADMIN_PASSWORD') || env('ADMIN_TOKEN', 'dev-admin'),
  sessionSecret: env('SESSION_SECRET', 'dev-session-change-me'),
  /** Set SESSION_INSECURE=1 for local http:// without Secure cookie. */
  get sessionInsecure() {
    return env('SESSION_INSECURE', '0') === '1';
  },
};
