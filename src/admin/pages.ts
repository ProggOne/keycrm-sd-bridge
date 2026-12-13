import {
  accountHasApiKeys,
  getAccountById,
} from '../accounts.js';
import {
  getDb,
  getSetting,
  listAdminActions,
  setSetting,
} from '../db.js';
import type { ProductsFlash } from './session.js';
import { listOrderSources } from '../clients/keycrm.js';
import {
  isImportRunning,
  isPublishRunning,
  runProductImport,
} from '../services/products.js';
import {
  getPipelineAllowedSourceIds,
  getPipelineSourcesCatalog,
  setPipelineAllowedSourceIds,
  setPipelineSourcesCatalog,
  type PipelineSourceCatalogEntry,
} from '../services/sync.js';
import {
  displayOrderStatusName,
  listCachedOrderStatuses,
  listCachedPipelineStatuses,
  listCachedSalesdriveRejectionReasons,
  listCachedSalesdriveStatuses,
  orderStatusLookupKeys,
  refreshAllStatusCatalogs,
} from '../services/status-catalog.js';
import {
  SD_STATUS_REQUIRES_REASON,
  sdStatusRequiresReason,
} from '../services/mapping.js';

export type LayoutOpts = {
  csrf?: string;
  active?: 'maps' | 'settings' | 'products' | 'events' | 'setup' | 'accounts';
  accountLogin?: string;
  tenantId?: number;
};

function csrfField(csrf?: string): string {
  if (!csrf) return '';
  return `<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}" />`;
}

function layout(title: string, body: string, opts: LayoutOpts = {}): string {
  const { csrf, active, accountLogin, tenantId } = opts;
  const nav = (href: string, id: LayoutOpts['active'], label: string) =>
    `<a href="${href}" class="${active === id ? 'active' : ''}">${label}</a>`;
  const loginBadge = accountLogin
    ? `<span class="muted" style="font-size:12px;margin-right:.35rem">${escapeHtml(accountLogin)}</span>`
    : '';
  const account = tenantId != null ? getAccountById(tenantId) : undefined;
  const setupOnly = Boolean(account && !accountHasApiKeys(account));
  const navLinks = setupOnly
    ? nav('/admin/setup', 'setup', 'Акаунт')
    : [
        nav('/admin/maps', 'maps', 'Мапінги'),
        nav('/admin', 'settings', 'Налаштування'),
        nav('/admin/products', 'products', 'Товари'),
        nav('/admin/events', 'events', 'Журнал'),
        nav('/admin/setup', 'setup', 'Акаунт'),
        nav('/admin/accounts', 'accounts', 'Акаунти'),
      ].join('\n      ');

  return `<!doctype html>
<html lang="uk">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} · Bridge</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <style>
    :root {
      color-scheme: dark;
      /* Navy Blue + gold: #0B2249 #08337D #114F99 #D5D3C9 #ECCA3E */
      --bg: #0B2249;
      --panel: #08337D;
      --border: #114F99;
      --text: #D5D3C9;
      --muted: #A8B8CC;
      --accent: #ECCA3E;
      --accent-hover: #D5D3C9;
      --danger: #ef4444;
      --ok: #22c55e;
      --radius: 10px;
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: var(--text); line-height: 1.45;
      background: linear-gradient(165deg, #08337D 0%, #0B2249 50%, #0B2249 100%);
      background-attachment: fixed;
      min-height: 100vh;
    }
    a { color: var(--accent-hover); }
    a:hover { color: var(--text); }
    .wrap { max-width: 1100px; margin: 0 auto; padding: 1.5rem 1.25rem 2.5rem; }
    nav.top {
      position: sticky; top: 0; z-index: 10;
      width: 100%;
      margin: 0;
      background: color-mix(in srgb, #0B2249 94%, #08337D);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
    }
    nav.top .nav-inner {
      max-width: 1100px; margin: 0 auto;
      display: flex; flex-wrap: wrap; align-items: center; gap: .45rem .75rem;
      padding: .7rem 1.25rem;
      min-height: 3.25rem;
    }
    nav.top a {
      color: var(--muted); text-decoration: none; font-size: 14px; font-weight: 500;
      padding: .4rem .65rem; border-radius: 8px; line-height: 1.2;
    }
    nav.top a:hover { color: var(--text); background: color-mix(in srgb, var(--accent) 22%, transparent); }
    nav.top a.active {
      color: var(--text);
      background: color-mix(in srgb, var(--accent) 38%, transparent);
    }
    nav.top .spacer { flex: 1; min-width: .5rem; }
    nav.top .brand {
      font-weight: 650; color: var(--text); margin-right: .35rem;
      white-space: nowrap; line-height: 1.2;
    }
    nav.top form.inline { display: inline-flex; align-items: center; }
    nav.top button.ghost {
      padding: .4rem .75rem; font-size: 13px; line-height: 1.2;
      border-radius: 8px;
    }
    h1 { font-size: 1.35rem; font-weight: 650; margin: 0 0 1.15rem; }
    h2 { font-size: 1.05rem; margin: 0 0 .75rem; }
    .card {
      background: color-mix(in srgb, var(--panel) 94%, var(--bg));
      border: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
      border-radius: var(--radius); padding: 1rem 1.1rem; margin: 0 0 1rem;
      box-shadow: 0 8px 28px color-mix(in srgb, #0B2249 55%, transparent);
    }
    .card .hint { color: var(--muted); font-size: 13px; margin: 0 0 .75rem; }
    .card.import-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: .65rem 1rem;
      padding: .65rem 1rem; margin-bottom: .75rem;
    }
    .card.import-bar > p { margin: 0; font-size: 13px; line-height: 1.3; }
    .card.import-bar button { padding: .35rem .75rem; font-size: 13px; }
    .card.catalog { padding: .75rem .9rem; }
    .card.catalog > h2 { margin: 0 0 .45rem; font-size: .95rem; }
    .card.catalog table { margin: 0; }
    .card.catalog th, .card.catalog td {
      padding: .28rem .4rem; font-size: 12px; line-height: 1.25;
    }
    .card.catalog th { font-size: 10.5px; letter-spacing: .03em; }
    .card.catalog th a.sort .dir { font-size: 10px; }
    .card.catalog .pager {
      margin: .55rem 0 0; gap: .45rem .7rem; padding: .4rem .55rem; border-radius: 10px;
    }
    .card.catalog .pager-left, .card.catalog .pager-right { gap: .35rem; min-height: 1.75rem; }
    .card.catalog .pager-right { padding: .1rem; border-radius: 8px; }
    .card.catalog .pager a, .card.catalog .pager span.page {
      min-width: 1.65rem; height: 1.65rem; padding: 0 .35rem; font-size: 12px; border-radius: 6px;
    }
    .card.catalog .pager label { font-size: 11.5px; gap: .4rem; }
    .card.catalog .pager .per-wrap { height: 1.65rem; }
    .card.catalog .pager select {
      height: 1.65rem; min-width: 3.6rem; padding: 0 1.55rem 0 .55rem; font-size: 12px; border-radius: 7px;
    }
    .card.catalog .pager .per-wrap::after { right: .58rem; width: .36rem; height: .36rem; }
    .card.catalog .pager .meta {
      font-size: 11.5px; height: 1.65rem; padding: 0 .55rem;
    }
    details.card.collapsible { padding-top: .85rem; padding-bottom: .85rem; }
    details.card.collapsible > summary {
      list-style: none; cursor: pointer; user-select: none;
      display: flex; align-items: center; justify-content: space-between; gap: .75rem;
      margin: 0; padding: 0; min-height: 1.75rem; line-height: 1.35;
      color: inherit; font: inherit;
    }
    details.card.collapsible > summary::-webkit-details-marker { display: none; }
    details.card.collapsible > summary::marker { content: ''; }
    details.card.collapsible > summary .collapse-title {
      margin: 0; flex: 1; font-size: 1.05rem; font-weight: 650; line-height: 1.35;
    }
    details.card.collapsible > summary .chev {
      width: 1.7rem; height: 1.7rem; border-radius: 8px; flex: 0 0 auto;
      display: inline-flex; align-items: center; justify-content: center;
      border: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
      background: color-mix(in srgb, var(--bg) 55%, transparent);
      color: var(--accent); transition: background .15s ease, border-color .15s ease;
    }
    details.card.collapsible > summary:hover .chev {
      border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
      background: color-mix(in srgb, var(--accent) 16%, transparent);
    }
    details.card.collapsible > summary .chev svg {
      width: .9rem; height: .9rem; display: block;
      transition: transform .18s ease;
      transform: none; /* down when collapsed */
    }
    details.card.collapsible[open] > summary .chev svg { transform: rotate(180deg); /* up when open */ }
    details.card.collapsible[open] { padding-bottom: 1rem; }
    details.card.collapsible > .collapse-body { margin-top: .75rem; }
    table { border-collapse: separate; border-spacing: 0; width: 100%; margin: .5rem 0 0; }
    th, td { border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent); padding: .5rem .55rem; text-align: left; font-size: 13.5px; vertical-align: middle; }
    th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .02em; }
    th a.sort {
      color: inherit; text-decoration: none; display: inline-flex; align-items: center; gap: .3rem;
    }
    th a.sort:hover { color: var(--text); }
    th a.sort .dir { font-size: 11px; opacity: .55; }
    th a.sort.active { color: var(--text); }
    th a.sort.active .dir { opacity: 1; color: var(--accent); }
    .pager {
      display: flex; flex-wrap: wrap; align-items: center; gap: .65rem 1rem;
      margin: .85rem 0 0; justify-content: space-between;
      padding: .55rem .7rem;
      border-radius: 12px;
      background: color-mix(in srgb, var(--bg) 55%, transparent);
      border: 1px solid color-mix(in srgb, var(--border) 35%, transparent);
    }
    .pager-left, .pager-right {
      display: flex; flex-wrap: wrap; align-items: center; gap: .5rem;
      min-height: 2.25rem;
    }
    .pager-right {
      padding: .15rem;
      border-radius: 10px;
      background: color-mix(in srgb, var(--panel) 70%, transparent);
      border: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
    }
    .pager a, .pager span.page {
      display: inline-flex; align-items: center; justify-content: center;
      min-width: 2.05rem; height: 2.05rem; padding: 0 .5rem;
      border-radius: 8px; font-size: 13px; font-weight: 560; text-decoration: none;
      border: 1px solid transparent;
      color: var(--muted); background: transparent;
      transition: background .15s ease, color .15s ease, border-color .15s ease;
    }
    .pager a:hover {
      color: var(--text);
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: color-mix(in srgb, var(--accent) 35%, transparent);
    }
    .pager a.active, .pager span.page.active {
      background: linear-gradient(160deg, color-mix(in srgb, var(--accent) 92%, #fff), var(--accent));
      color: #0B2249;
      border-color: color-mix(in srgb, var(--accent) 55%, #0B2249);
      box-shadow: 0 1px 0 color-mix(in srgb, #fff 30%, transparent) inset, 0 4px 12px color-mix(in srgb, #0B2249 35%, transparent);
      font-weight: 700;
    }
    .pager a.disabled, .pager span.disabled {
      opacity: .35; pointer-events: none;
    }
    .pager label {
      color: var(--muted); font-size: 12.5px; font-weight: 560; line-height: 1;
      display: inline-flex; align-items: center; gap: .55rem; margin: 0;
    }
    .pager .per-wrap {
      position: relative; display: inline-flex; align-items: center;
      height: 2.05rem;
    }
    .pager select {
      appearance: none; -webkit-appearance: none; -moz-appearance: none;
      box-sizing: border-box;
      height: 2.05rem; line-height: 1;
      padding: 0 1.9rem 0 .75rem;
      margin: 0;
      font: inherit; font-size: 13px; font-weight: 650;
      min-width: 4.25rem;
      border-radius: 9px;
      border: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
      background: color-mix(in srgb, var(--panel) 92%, var(--bg));
      color: var(--text);
      cursor: pointer;
      vertical-align: middle;
    }
    .pager select:hover, .pager select:focus {
      border-color: color-mix(in srgb, var(--accent) 65%, var(--border));
      outline: none;
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
    }
    .pager .per-wrap::after {
      content: '';
      position: absolute; right: .72rem; top: 50%;
      width: .42rem; height: .42rem;
      border-right: 2px solid var(--accent);
      border-bottom: 2px solid var(--accent);
      transform: translateY(-70%) rotate(45deg);
      pointer-events: none;
    }
    .pager .meta {
      color: var(--muted); font-size: 12.5px; line-height: 1;
      display: inline-flex; align-items: center;
      height: 2.05rem; padding: 0 .7rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--panel) 55%, transparent);
      border: 1px solid color-mix(in srgb, var(--border) 30%, transparent);
    }
    .card.dense { padding: .7rem .85rem; margin-bottom: .75rem; }
    .card.dense > h2 { margin: 0 0 .35rem; font-size: .95rem; }
    .card.dense > .hint, .card.dense > .muted { margin: 0 0 .45rem; font-size: 12px; }
    .card.dense table { margin: 0; }
    .card.dense th, .card.dense td {
      padding: .28rem .4rem; font-size: 12px; line-height: 1.25;
    }
    .card.dense th { font-size: 10.5px; letter-spacing: .03em; }
    .card.dense .label { font-size: 12px; }
    .card.dense form.row { margin-top: .55rem; gap: .4rem; }
    .card.dense form.row input {
      padding: .3rem .55rem; font-size: 12px; border-radius: 7px;
    }
    .card.dense form.row button { padding: .3rem .7rem; font-size: 12px; }
    .card.dense .switch-text, .card.dense .check-text { font-size: 12px; min-width: 4.5rem; }
    .card.dense .switch-ui { width: 2.35rem; height: 1.25rem; }
    .card.dense .switch-ui::after { width: .95rem; height: .95rem; top: 2px; left: 2px; }
    .card.dense .switch input:checked + .switch-ui::after { transform: translateX(1.05rem); }
    .card.dense .check-ui { width: 1.05rem; height: 1.05rem; }
    .card.dense .row button, .card.dense button.ghost { padding: .3rem .7rem; font-size: 12px; }
    .maps-refresh {
      display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem;
      margin: 0 0 .75rem;
    }
    .maps-refresh button { padding: .35rem .75rem; font-size: 13px; }
    .maps-refresh .muted { font-size: 12px; }
    table.maps-table { table-layout: fixed; width: 100%; }
    table.maps-table col.col-kc { width: 22%; }
    table.maps-table col.col-id { width: 3.6rem; }
    table.maps-table col.col-sd { width: auto; }
    table.maps-table col.col-flag { width: 5.25rem; }
    table.maps-table col.col-act { width: 5.5rem; }
    table.maps-table td.map-sd { overflow: visible; vertical-align: middle; }
    table.maps-table td.map-sd > form {
      margin: 0;
      width: 100%;
      display: flex; flex-wrap: wrap; align-items: center; gap: .4rem;
    }
    table.maps-table td.map-sd select {
      display: block;
      flex: 1 1 11rem;
      width: auto;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      padding: .35rem .55rem; font-size: 12px; border-radius: 7px;
      line-height: 1.3;
      height: 2rem;
    }
    table.maps-table td.map-sd select.map-sd-reason {
      flex: 1 1 14rem;
    }
    table.maps-table td.map-sd .map-reason { margin-top: .15rem; font-size: 11px; line-height: 1.2; }
    table.maps-table td.map-sd select.map-sd-reason[hidden] { display: none; }
    table.maps-table td.map-act { text-align: right; white-space: nowrap; }
    table.maps-table td.map-act button {
      white-space: nowrap; padding: .28rem .6rem; font-size: 12px;
    }
    table.maps-table td.map-act button.danger {
      width: 1.45rem; height: 1.45rem; padding: 0; font-size: .95rem;
    }
    table.maps-table td:last-child { text-align: center; }
    tbody tr:hover td {
      background: color-mix(in srgb, var(--accent) 16%, transparent);
    }
    tbody tr:hover td:first-child { border-radius: 8px 0 0 8px; }
    tbody tr:hover td:last-child { border-radius: 0 8px 8px 0; }
    form.inline { display: inline-flex; align-items: center; margin: 0; vertical-align: middle; }
    td .danger { margin: 0 auto; }
    form.row { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; margin-top: .75rem; }
    input, select {
      font: inherit; padding: .5rem .7rem; border-radius: 9px;
      border: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
      background: color-mix(in srgb, var(--bg) 80%, var(--panel)); color: var(--text);
      transition: border-color .15s ease, box-shadow .15s ease;
    }
    input[type=checkbox] { accent-color: var(--accent); width: 1.05rem; height: 1.05rem; padding: 0; }
    /* Toggle switch */
    .switch {
      display: inline-flex; align-items: center; gap: .65rem;
      cursor: pointer; user-select: none; margin: 0;
    }
    .switch input {
      position: absolute; opacity: 0; width: 0; height: 0; pointer-events: none;
    }
    .switch-ui {
      position: relative; flex: 0 0 auto;
      width: 2.55rem; height: 1.4rem; border-radius: 999px;
      background: color-mix(in srgb, var(--bg) 70%, #08337D);
      border: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
      box-shadow: inset 0 1px 3px color-mix(in srgb, #0B2249 45%, transparent);
      transition: background .18s ease, border-color .18s ease, box-shadow .18s ease;
    }
    .switch-ui::after {
      content: ""; position: absolute; top: 2px; left: 2px;
      width: 1.05rem; height: 1.05rem; border-radius: 50%;
      background: #D5D3C9;
      box-shadow: 0 1px 3px color-mix(in srgb, #0B2249 50%, transparent);
      transition: transform .18s ease, background .18s ease;
    }
    .switch input:checked + .switch-ui {
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 75%, #D5D3C9), var(--accent));
      border-color: color-mix(in srgb, var(--accent) 80%, #D5D3C9);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent),
                  inset 0 1px 0 color-mix(in srgb, #D5D3C9 25%, transparent);
    }
    .switch input:checked + .switch-ui::after {
      transform: translateX(1.1rem);
      background: #fff;
    }
    .switch input:focus-visible + .switch-ui {
      outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
      outline-offset: 2px;
    }
    .switch-text { font-size: 13.5px; font-weight: 560; color: var(--muted); min-width: 5.5rem; }
    .switch input:checked ~ .switch-text { color: var(--text); }
    /* Fancy checkbox (sources etc.) */
    .check {
      display: inline-flex; align-items: center; gap: .6rem;
      cursor: pointer; user-select: none; margin: 0; line-height: 1;
    }
    .check input {
      position: absolute; opacity: 0; width: 0; height: 0; pointer-events: none;
    }
    .check-ui {
      position: relative; flex: 0 0 auto;
      width: 1.15rem; height: 1.15rem; border-radius: 5px;
      background: color-mix(in srgb, var(--bg) 70%, #08337D);
      border: 1.5px solid color-mix(in srgb, var(--border) 65%, transparent);
      transition: background .15s ease, border-color .15s ease, box-shadow .15s ease;
    }
    .check-ui::after {
      content: "";
      position: absolute;
      left: 50%; top: 50%;
      width: 0.28rem; height: 0.52rem;
      margin: 0;
      border: solid #0B2249;
      border-width: 0 2.5px 2.5px 0;
      transform: translate(-50%, -58%) scale(0) rotate(45deg);
      opacity: 0;
      transition: transform .12s ease, opacity .12s ease;
    }
    .check input:checked + .check-ui {
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 75%, #D5D3C9), var(--accent));
      border-color: color-mix(in srgb, var(--accent) 85%, #D5D3C9);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent);
    }
    .check input:checked + .check-ui::after {
      transform: translate(-50%, -58%) scale(1) rotate(45deg);
      opacity: 1;
    }
    .check input:focus-visible + .check-ui {
      outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
      outline-offset: 2px;
    }
    .check-text {
      font-size: 13.5px; font-weight: 560; color: var(--muted);
      line-height: 1.15rem; display: inline-flex; align-items: center;
    }
    .check input:checked ~ .check-text { color: var(--text); }
    input:focus, select:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 28%, transparent);
    }
    button {
      font: inherit; cursor: pointer;
      padding: .5rem .95rem; border-radius: 9px; border: 1px solid transparent;
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 88%, #D5D3C9) 0%, var(--accent) 100%);
      color: #0B2249; font-weight: 600; letter-spacing: .01em;
      box-shadow: 0 1px 0 color-mix(in srgb, #D5D3C9 35%, transparent) inset,
                  0 6px 16px color-mix(in srgb, #0B2249 35%, transparent);
      transition: background .15s ease, color .15s ease, border-color .15s ease,
                  box-shadow .15s ease, transform .1s ease;
    }
    button:hover {
      background: linear-gradient(180deg, #D5D3C9 0%, color-mix(in srgb, #D5D3C9 70%, var(--accent)) 100%);
      color: #0B2249;
      box-shadow: 0 1px 0 color-mix(in srgb, #ffffff 35%, transparent) inset,
                  0 8px 18px color-mix(in srgb, #0B2249 28%, transparent);
    }
    button:active { transform: translateY(1px); box-shadow: 0 2px 8px color-mix(in srgb, #0B2249 30%, transparent); }
    button.ghost {
      background: transparent; color: var(--text); font-weight: 500;
      border-color: color-mix(in srgb, var(--border) 70%, transparent);
      box-shadow: none;
    }
    button.ghost:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: var(--accent-hover); color: var(--accent-hover);
      box-shadow: none;
    }
    button.danger {
      display: inline-flex; align-items: center; justify-content: center;
      width: 1.7rem; height: 1.7rem; padding: 0; margin: 0;
      border-radius: 8px; letter-spacing: 0; line-height: 1;
      font-size: 1.05rem; font-weight: 600;
      background: color-mix(in srgb, var(--danger) 10%, transparent);
      color: #ff6b6b;
      border: 1px solid color-mix(in srgb, var(--danger) 50%, transparent);
      box-shadow: none; vertical-align: middle;
    }
    button.danger:hover {
      background: color-mix(in srgb, var(--danger) 22%, transparent);
      border-color: #ff6b6b; color: #ff8a8a;
      box-shadow: none; transform: none;
    }
    button.danger:active { transform: scale(0.96); }
    .ok { color: var(--ok); } .err { color: var(--danger); } .muted { color: var(--muted); }
    .key { font-size: 11px; color: var(--muted); font-family: ui-monospace, monospace; }
    .label { font-weight: 560; }
    .toast {
      position: fixed; right: 1.25rem; bottom: 1.25rem; z-index: 50;
      max-width: min(420px, calc(100vw - 2rem));
      background: var(--panel); border: 1px solid var(--accent);
      border-radius: var(--radius); padding: .85rem 1rem; box-shadow: 0 8px 24px color-mix(in srgb, #0B2249 60%, transparent);
      animation: toast-in .2s ease-out;
    }
    .toast strong { display: block; margin-bottom: .25rem; }
    .toast p { margin: 0; color: var(--muted); font-size: 13.5px; }
    .toast .actions { margin-top: .65rem; display: flex; gap: .5rem; flex-wrap: wrap; }
    @keyframes toast-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    .login-wrap {
      min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 1.5rem;
    }
    .login-card { width: 100%; max-width: 380px; }
    .login-card h1 { text-align: center; margin-bottom: .35rem; }
    .login-card .sub { text-align: center; color: var(--muted); margin: 0 0 1.25rem; font-size: 14px; }
    .login-card label { display: block; font-size: 13px; color: var(--muted); margin-bottom: .35rem; }
    .login-card input[type=password] { width: 100%; margin-bottom: .85rem; }
    .login-card button { width: 100%; padding: .55rem; }
    .to-nav {
      position: fixed; right: 1.35rem; bottom: 1.35rem; z-index: 40;
      display: flex; flex-direction: column; gap: .55rem;
    }
    body:has(.toast) .to-nav { bottom: 5.75rem; }
    .to-nav button {
      width: 2.75rem; height: 2.75rem; padding: 0; border-radius: 999px;
      display: inline-flex; align-items: center; justify-content: center;
      color: #0B2249;
      background:
        linear-gradient(160deg, color-mix(in srgb, var(--accent) 92%, #fff) 0%, var(--accent) 55%, color-mix(in srgb, var(--accent) 78%, #0B2249) 100%);
      border: 1px solid color-mix(in srgb, var(--accent) 55%, #0B2249);
      box-shadow:
        0 1px 0 color-mix(in srgb, #fff 35%, transparent) inset,
        0 8px 22px color-mix(in srgb, #0B2249 55%, transparent),
        0 0 0 4px color-mix(in srgb, var(--accent) 18%, transparent);
      cursor: pointer;
      opacity: 0; visibility: hidden; pointer-events: none;
      transform: translateY(10px) scale(0.9);
      transition: opacity .22s ease, transform .22s ease, visibility .22s ease, box-shadow .15s ease, background .15s ease;
    }
    .to-nav button.show {
      opacity: 1; visibility: visible; pointer-events: auto;
      transform: none;
    }
    .to-nav button:hover {
      background:
        linear-gradient(160deg, #F5E08A 0%, var(--accent) 50%, color-mix(in srgb, var(--accent) 85%, #0B2249) 100%);
      box-shadow:
        0 1px 0 color-mix(in srgb, #fff 45%, transparent) inset,
        0 10px 26px color-mix(in srgb, #0B2249 50%, transparent),
        0 0 0 5px color-mix(in srgb, var(--accent) 28%, transparent);
      transform: translateY(-1px);
    }
    .to-nav button:active {
      transform: translateY(1px) scale(0.97);
      box-shadow: 0 4px 12px color-mix(in srgb, #0B2249 45%, transparent);
    }
    .to-nav button svg { width: 1.05rem; height: 1.05rem; display: block; }
  </style>
</head>
<body>
  <nav class="top">
    <div class="nav-inner">
      <span class="brand">KeyCRM ↔ SD</span>
      ${navLinks}
      <span class="spacer"></span>
      ${loginBadge}
      <form method="post" action="/admin/logout" class="inline">
        ${csrfField(csrf)}
        <button type="submit" class="ghost">Вийти</button>
      </form>
    </div>
  </nav>
  <div class="wrap">
    <h1>${escapeHtml(title)}</h1>
    ${body}
  </div>
  <div class="to-nav" aria-label="Навігація по сторінці">
    <button type="button" id="to-top" title="Нагору" aria-label="Нагору">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 5.5v13" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M6.8 10.2 12 5.2l5.2 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>
    <button type="button" id="to-bottom" title="Вниз" aria-label="Вниз">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 18.5V5.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M6.8 13.8 12 18.8l5.2-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>
  </div>
  <script>
  (function () {
    var topBtn = document.getElementById('to-top');
    var bottomBtn = document.getElementById('to-bottom');
    if (!topBtn || !bottomBtn) return;
    var docH = function () {
      return Math.max(
        document.body.scrollHeight,
        document.documentElement.scrollHeight,
        document.body.offsetHeight,
        document.documentElement.offsetHeight
      );
    };
    var toggle = function () {
      var y = window.scrollY || window.pageYOffset || 0;
      var max = Math.max(0, docH() - window.innerHeight);
      var showTop = y > 280;
      var showBottom = max > 360 && y < max - 280;
      topBtn.classList.toggle('show', showTop);
      bottomBtn.classList.toggle('show', showBottom);
    };
    window.addEventListener('scroll', toggle, { passive: true });
    window.addEventListener('resize', toggle);
    toggle();
    topBtn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    bottomBtn.addEventListener('click', function () {
      window.scrollTo({ top: docH(), behavior: 'smooth' });
    });
  })();
  </script>
</body></html>`;
}

export function adminLoginPage(error?: string): string {
  return `<!doctype html>
<html lang="uk">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Вхід · Bridge</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <style>
    :root {
      color-scheme: dark;
      --bg: #0B2249; --panel: #08337D; --border: #114F99; --text: #D5D3C9;
      --muted: #A8B8CC; --accent: #ECCA3E; --accent-hover: #D5D3C9; --danger: #ef4444; --radius: 10px;
      font-family: "Segoe UI", system-ui, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; color: var(--text);
      background: linear-gradient(165deg, #08337D 0%, #0B2249 50%, #0B2249 100%);
      background-attachment: fixed; min-height: 100vh;
    }
    .login-wrap { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 1.5rem; }
    .card {
      width: 100%; max-width: 380px;
      background: color-mix(in srgb, var(--panel) 94%, var(--bg));
      border: 1px solid color-mix(in srgb, var(--border) 45%, transparent);
      border-radius: var(--radius); padding: 1.5rem 1.35rem;
      box-shadow: 0 12px 36px color-mix(in srgb, #0B2249 55%, transparent);
    }
    h1 { text-align: center; font-size: 1.25rem; margin: 0 0 .35rem; }
    .sub { text-align: center; color: var(--muted); margin: 0 0 1.25rem; font-size: 14px; }
    label { display: block; font-size: 13px; color: var(--muted); margin-bottom: .35rem; }
    input {
      width: 100%; font: inherit; padding: .55rem .75rem; margin-bottom: .85rem;
      border-radius: 9px; border: 1px solid color-mix(in srgb, var(--border) 50%, transparent);
      background: color-mix(in srgb, var(--bg) 80%, var(--panel)); color: var(--text);
      transition: border-color .15s ease, box-shadow .15s ease;
    }
    input:focus {
      outline: none; border-color: var(--accent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 28%, transparent);
    }
    button {
      width: 100%; font: inherit; font-weight: 600; letter-spacing: .01em;
      padding: .6rem; border: 1px solid transparent; border-radius: 9px; cursor: pointer;
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 88%, #D5D3C9) 0%, var(--accent) 100%);
      color: #0B2249;
      box-shadow: 0 1px 0 color-mix(in srgb, #D5D3C9 35%, transparent) inset,
                  0 6px 16px color-mix(in srgb, #0B2249 35%, transparent);
      transition: background .15s ease, color .15s ease, box-shadow .15s ease, transform .1s ease;
    }
    button:hover {
      background: linear-gradient(180deg, #D5D3C9 0%, color-mix(in srgb, #D5D3C9 70%, var(--accent)) 100%);
      color: #0B2249;
    }
    button:active { transform: translateY(1px); }
    .err { color: var(--danger); font-size: 14px; margin: 0 0 .75rem; text-align: center; }
  </style>
</head>
<body>
  <div class="login-wrap">
    <div class="card">
      <h1>KeyCRM ↔ SalesDrive</h1>
      <p class="sub">Один міст · вхід під акаунтом</p>
      ${error ? `<p class="err">${escapeHtml(error)}</p>` : ''}
      <form method="post" action="/admin/login">
        <label for="login">Логін</label>
        <input id="login" name="login" type="text" autocomplete="username" required autofocus />
        <label for="password">Пароль</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required />
        <button type="submit">Увійти</button>
      </form>
    </div>
  </div>
</body></html>`;
}

const SETTING_LABELS: Record<string, string> = {
  confirm_sd_status: 'Статус SD «підтверджено»',
  post_confirm_sd_status: 'Статус SD після створення замовлення',
  salesdrive_keycrm_order_field: 'Поле номера замовлення KeyCRM у SD',
  salesdrive_keycrm_order_url_field: 'Поле посилання на замовлення KeyCRM у SD',
  publish_products_to_sd: 'Публікувати товари в SD після імпорту',
  skip_pipeline_without_source: 'Не слати в SD картки без джерела',
  poll_order_products: 'Синк товарів у заявках (кожні 2 хв)',
  write_sd_status_notes: 'Службові нотатки в SD при зміні статусу',
};

/** Admin toggles stored as settings value '1' | '0'. */
export const FEATURE_TOGGLES = [
  'skip_pipeline_without_source',
  'poll_order_products',
  'publish_products_to_sd',
  'write_sd_status_notes',
] as const;

/** Defaults for toggles when setting missing (write_sd_status_notes defaults off). */
const TOGGLE_DEFAULT: Record<string, string> = {
  skip_pipeline_without_source: '1',
  poll_order_products: '1',
  publish_products_to_sd: '1',
  write_sd_status_notes: '0',
};

export function isFeatureToggle(key: string): boolean {
  return (FEATURE_TOGGLES as readonly string[]).includes(key);
}

function toggleRow(csrf: string, tenantId: number, key: string): string {
  const def = TOGGLE_DEFAULT[key] ?? '1';
  const on = getSetting(tenantId, key, def) === '1';
  const label = SETTING_LABELS[key] || key;
  const hid = `tog_${key.replace(/[^a-z0-9_]/gi, '_')}`;
  return `<tr>
    <td><div class="label">${escapeHtml(label)}</div></td>
    <td>
      <form method="post" action="/admin/settings" class="row" style="align-items:center;gap:.75rem">
        ${csrfField(csrf)}
        <input type="hidden" name="key" value="${escapeHtml(key)}" />
        <input type="hidden" name="value" id="${hid}" value="${on ? '1' : '0'}" />
        <label class="switch">
          <input type="checkbox" ${on ? 'checked' : ''}
            onchange="document.getElementById('${hid}').value=this.checked?'1':'0'; this.form.submit()" />
          <span class="switch-ui" aria-hidden="true"></span>
          <span class="switch-text">${on ? 'Увімкнено' : 'Вимкнено'}</span>
        </label>
      </form>
    </td>
  </tr>`;
}

/** Pull sources from KeyCRM; seed allowlist on first configure. */
export async function refreshPipelineSourcesFromKeycrm(tenantId: number): Promise<{
  ok: boolean;
  count: number;
  seeded: boolean;
  detail?: string;
}> {
  try {
    const sources = await listOrderSources();
    const catalog: PipelineSourceCatalogEntry[] = sources.map((s) => ({
      id: String(s.id),
      name: s.name || String(s.id),
    }));
    setPipelineSourcesCatalog(tenantId, catalog);
    const existing = getPipelineAllowedSourceIds(tenantId);
    let seeded = false;
    if (existing === null) {
      setPipelineAllowedSourceIds(tenantId, catalog.map((c) => c.id));
      seeded = true;
    }
    return { ok: true, count: catalog.length, seeded };
  } catch (e) {
    return {
      ok: false,
      count: 0,
      seeded: false,
      detail: e instanceof Error ? e.message : String(e),
    };
  }
}

export function savePipelineSourceAllowlist(tenantId: number, allowedIds: string[]): void {
  setPipelineAllowedSourceIds(tenantId, allowedIds.map(String));
}

function sourcesCard(csrf: string, tenantId: number, notice?: string | null): string {
  const catalog = getPipelineSourcesCatalog(tenantId);
  const allowed = getPipelineAllowedSourceIds(tenantId);
  const configured = allowed !== null;
  const allowedSet = new Set(allowed ?? []);

  const noticeHtml = notice
    ? `<p class="muted" style="color:var(--ok)">${escapeHtml(notice)}</p>`
    : '';

  if (!catalog.length) {
    return `<div class="card dense">
      <h2>Джерела заявок</h2>
      ${noticeHtml}
      <p class="muted">Список порожній. Оновіть з KeyCRM: увімкнені джерела підуть у SD (порожнє джерело лишається окремим перемикачем вище).</p>
      <form method="post" action="/admin/sources/refresh" class="row">
        ${csrfField(csrf)}
        <button type="submit">Оновити з KeyCRM</button>
      </form>
    </div>`;
  }

  const rows = catalog
    .map((s) => {
      // First seed marks all on; later new KC sources stay off until checked.
      const on = configured ? allowedSet.has(s.id) : true;
      return `<tr>
        <td><div class="label">${escapeHtml(s.name || s.id)}</div></td>
        <td>
          <label class="check">
            <input type="checkbox" name="allowed" value="${escapeHtml(s.id)}" ${on ? 'checked' : ''} />
            <span class="check-ui" aria-hidden="true"></span>
            <span class="check-text">${on ? 'Беремо' : 'Ні'}</span>
          </label>
        </td>
      </tr>`;
    })
    .join('');

  return `<div class="card dense">
    <h2>Джерела заявок</h2>
    ${noticeHtml}
    <p class="muted">У SD йдуть лише увімкнені джерела. Нові з KeyCRM з’являються вимкненими. Порожнє джерело: окремий перемикач вище.</p>
    <form method="post" action="/admin/sources" id="sources-form">
      ${csrfField(csrf)}
      <table><tr><th>Джерело</th><th>Брати в SD</th></tr>${rows}</table>
    </form>
    <div class="row" style="margin-top:.55rem;gap:.4rem;align-items:center">
      <button type="submit" form="sources-form">Зберегти джерела</button>
      <form method="post" action="/admin/sources/refresh" class="inline">
        ${csrfField(csrf)}
        <button type="submit" class="ghost">Оновити з KeyCRM</button>
      </form>
    </div>
  </div>`;
}

export async function adminHome(
  csrf: string,
  tenantId: number,
  opts: { notice?: string | null } = {},
): Promise<string> {
  // Auto-seed once: empty catalog → pull KC and allow all (safe first-run).
  if (!getPipelineSourcesCatalog(tenantId).length) {
    await refreshPipelineSourcesFromKeycrm(tenantId);
  }

  // Only PM-facing fields. Technical keys (SKU, pipeline ids, source_id, …) stay in DB only.
  const settings = [
    'confirm_sd_status',
    'post_confirm_sd_status',
    'salesdrive_keycrm_order_field',
    'salesdrive_keycrm_order_url_field',
  ];
  const toggleRows = FEATURE_TOGGLES.map((k) => toggleRow(csrf, tenantId, k)).join('');
  const rows = settings
    .map((k) => {
      const v = getSetting(tenantId, k, '');
      const label = SETTING_LABELS[k] || k;
      return `<tr>
        <td><div class="label">${escapeHtml(label)}</div></td>
        <td>
          <form method="post" action="/admin/settings" class="row">
            ${csrfField(csrf)}
            <input type="hidden" name="key" value="${escapeHtml(k)}" />
            <input name="value" value="${escapeHtml(v)}" size="36" />
            <button type="submit">Зберегти</button>
          </form>
        </td>
      </tr>`;
    })
    .join('');

  return layout(
    'Налаштування',
    `<p class="muted" style="margin:0 0 .75rem;font-size:12.5px">Джерело правди: KeyCRM. Замовлення в KC створюється лише після підтвердження в SD. <a href="/admin/events">Журнал</a></p>
     <div class="card dense">
       <h2>Перемикачі</h2>
       <table><tr><th>Можливість</th><th>Стан</th></tr>${toggleRows}</table>
     </div>
     ${sourcesCard(csrf, tenantId, opts.notice)}
     <div class="card dense">
       <h2>Статуси й поля</h2>
       <table><tr><th>Параметр</th><th>Значення</th></tr>${rows}</table>
     </div>`,
    { csrf, active: 'settings', accountLogin: accountLogin(tenantId), tenantId },
  );
}

/** Runs KeyCRM + SalesDrive status catalog refresh; caller redirects back to maps. */
export async function runStatusRefresh(tenantId: number): Promise<{
  ok: boolean;
  detail?: string;
  unmatched: string[];
  sdCount?: number;
}> {
  try {
    const r = await refreshAllStatusCatalogs(tenantId);
    return {
      ok: true,
      unmatched: [...r.unmatchedPipeline, ...r.unmatchedOrder],
      sdCount: r.sdCount,
    };
  } catch (e) {
    return {
      ok: false,
      detail: e instanceof Error ? e.message : String(e),
      unmatched: [],
      sdCount: 0,
    };
  }
}

function sdSelectOptions(sdStatuses: Array<{ id: number; name: string }>): string {
  return (
    `<option value="">— оберіть —</option>` +
    sdStatuses
      .map((s) => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)}</option>`)
      .join('')
  );
}

function sdReasonSelectOptions(reasons: Array<{ id: number; name: string }>): string {
  return (
    `<option value="">— причина —</option>` +
    reasons
      .map((r) => `<option value="${escapeHtml(r.name)}">${escapeHtml(r.name)}</option>`)
      .join('')
  );
}

function formatMappedSd(status: string, reason: string | null | undefined): string {
  const r = reason?.trim();
  if (!r) return escapeHtml(status);
  return `${escapeHtml(status)}<div class="muted map-reason">${escapeHtml(r)}</div>`;
}

function normStatus(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Login for the nav badge; cheap lookup, no need to pull the whole account row. */
function accountLogin(tenantId: number): string | undefined {
  const row = getDb()
    .prepare('SELECT login FROM accounts WHERE id = ?')
    .get(tenantId) as { login: string } | undefined;
  return row?.login;
}

export function adminMaps(csrf: string, tenantId: number, notice?: string | null): string {
  const pipeMaps = getDb()
    .prepare('SELECT * FROM status_map_pipeline WHERE tenant_id = ? ORDER BY id')
    .all(tenantId) as Array<{
    id: number;
    keycrm_status: string;
    salesdrive_status: string;
    salesdrive_reason?: string | null;
    creates_order: number;
    keycrm_status_id?: number | null;
  }>;
  const ordMaps = getDb()
    .prepare('SELECT * FROM status_map_order WHERE tenant_id = ? ORDER BY id')
    .all(tenantId) as Array<{
    id: number;
    keycrm_status: string;
    salesdrive_status: string;
    salesdrive_reason?: string | null;
    keycrm_status_id?: number | null;
  }>;
  const leadR = getDb()
    .prepare('SELECT * FROM reject_reason_lead WHERE tenant_id = ? ORDER BY id')
    .all(tenantId) as Array<{ id: number; keycrm_reason: string; salesdrive_reason: string }>;
  const ordR = getDb()
    .prepare('SELECT * FROM reject_reason_order WHERE tenant_id = ? ORDER BY id')
    .all(tenantId) as Array<{
    id: number;
    keycrm_reason: string;
    salesdrive_status: string;
    salesdrive_reason: string;
  }>;

  const kcPipe = listCachedPipelineStatuses(tenantId);
  const kcOrd = listCachedOrderStatuses(tenantId);
  const sdStatuses = listCachedSalesdriveStatuses(tenantId);
  const sdReasons = listCachedSalesdriveRejectionReasons(tenantId);
  const sdOpts = sdSelectOptions(sdStatuses);
  const reasonOpts = sdReasonSelectOptions(sdReasons);

  const findPipeMap = (id: number, title: string) =>
    pipeMaps.find(
      (m) =>
        m.keycrm_status_id === id ||
        normStatus(m.keycrm_status) === normStatus(title),
    );
  const findOrdMap = (id: number, name: string, alias: string | null) => {
    const keys = new Set(orderStatusLookupKeys(name, alias));
    return ordMaps.find(
      (m) => m.keycrm_status_id === id || keys.has(normStatus(m.keycrm_status)),
    );
  };

  const usedPipeMapIds = new Set<number>();
  const pipeRows = kcPipe
    .map((s) => {
      const mapped = findPipeMap(s.id, s.title);
      if (mapped) usedPipeMapIds.add(mapped.id);
      if (mapped) {
        return `<tr>
          <td><div class="label">${escapeHtml(s.title)}</div></td>
          <td>${s.id}</td>
          <td class="map-sd">${formatMappedSd(mapped.salesdrive_status, mapped.salesdrive_reason)}</td>
          <td>${mapped.creates_order}</td>
          <td class="map-act"><form class="inline" method="post" action="/admin/maps/pipeline/delete">${csrfField(csrf)}<input type="hidden" name="id" value="${mapped.id}" /><button type="submit" class="danger" title="Видалити">×</button></form></td>
        </tr>`;
      }
      const fid = `pipe-map-${s.id}`;
      return `<tr>
        <td><div class="label">${escapeHtml(s.title)}</div></td>
        <td>${s.id}</td>
        <td class="map-sd">
          <form id="${fid}" method="post" action="/admin/maps/pipeline" class="map-sd-form">
            ${csrfField(csrf)}
            <input type="hidden" name="keycrm_status" value="${escapeHtml(s.title)}" />
            <select name="salesdrive_status" class="map-sd-status" required>${sdOpts}</select>
            <select name="salesdrive_reason" class="map-sd-reason" hidden disabled>${reasonOpts}</select>
          </form>
        </td>
        <td></td>
        <td class="map-act"><button type="submit" form="${fid}">Зберегти</button></td>
      </tr>`;
    })
    .join('');

  // Mapped rows that are no longer in KC catalog (keep visible, don't auto-delete).
  const orphanPipeRows = pipeMaps
    .filter((m) => !usedPipeMapIds.has(m.id))
    .map(
      (m) => `<tr>
        <td><div class="label">${escapeHtml(m.keycrm_status)}</div> <span class="muted">(поза каталогом)</span></td>
        <td>${m.keycrm_status_id ?? '-'}</td>
        <td class="map-sd">${formatMappedSd(m.salesdrive_status, m.salesdrive_reason)}</td>
        <td>${m.creates_order}</td>
        <td><form class="inline" method="post" action="/admin/maps/pipeline/delete">${csrfField(csrf)}<input type="hidden" name="id" value="${m.id}" /><button type="submit" class="danger" title="Видалити">×</button></form></td>
      </tr>`,
    )
    .join('');

  const usedOrdMapIds = new Set<number>();
  const ordRows = kcOrd
    .map((s) => {
      const mapped = findOrdMap(s.id, s.name, s.alias);
      if (mapped) usedOrdMapIds.add(mapped.id);
      const label = displayOrderStatusName(s.name);
      if (mapped) {
        return `<tr>
          <td><div class="label">${escapeHtml(label)}</div></td>
          <td>${s.id}</td>
          <td class="map-sd">${formatMappedSd(mapped.salesdrive_status, mapped.salesdrive_reason)}</td>
          <td class="map-act"><form class="inline" method="post" action="/admin/maps/order/delete">${csrfField(csrf)}<input type="hidden" name="id" value="${mapped.id}" /><button type="submit" class="danger" title="Видалити">×</button></form></td>
        </tr>`;
      }
      const fid = `ord-map-${s.id}`;
      return `<tr>
        <td><div class="label">${escapeHtml(label)}</div></td>
        <td>${s.id}</td>
        <td class="map-sd">
          <form id="${fid}" method="post" action="/admin/maps/order" class="map-sd-form">
            ${csrfField(csrf)}
            <input type="hidden" name="keycrm_status" value="${escapeHtml(s.name)}" />
            <select name="salesdrive_status" class="map-sd-status" required>${sdOpts}</select>
            <select name="salesdrive_reason" class="map-sd-reason" hidden disabled>${reasonOpts}</select>
          </form>
        </td>
        <td class="map-act"><button type="submit" form="${fid}">Зберегти</button></td>
      </tr>`;
    })
    .join('');

  const orphanOrdRows = ordMaps
    .filter((m) => !usedOrdMapIds.has(m.id))
    .map(
      (m) => `<tr>
        <td><div class="label">${escapeHtml(displayOrderStatusName(m.keycrm_status))}</div> <span class="muted">(поза каталогом)</span></td>
        <td>${m.keycrm_status_id ?? '-'}</td>
        <td class="map-sd">${formatMappedSd(m.salesdrive_status, m.salesdrive_reason)}</td>
        <td><form class="inline" method="post" action="/admin/maps/order/delete">${csrfField(csrf)}<input type="hidden" name="id" value="${m.id}" /><button type="submit" class="danger" title="Видалити">×</button></form></td>
      </tr>`,
    )
    .join('');

  const catalogEmpty = kcPipe.length === 0 && kcOrd.length === 0;
  const sdEmpty = sdStatuses.length === 0;

  let toast = '';
  if (notice === 'saved') {
    toast = `<div class="toast" id="map-toast" role="status">
      <p>Мапінг збережено.</p>
      <div class="actions"><button type="button" class="ghost" onclick="document.getElementById('map-toast')?.remove()">Ок</button></div>
    </div>
    <script>setTimeout(() => document.getElementById('map-toast')?.remove(), 5000);</script>`;
  } else if (notice === 'deleted') {
    toast = `<div class="toast" id="map-toast" role="status">
      <p>Мапінг видалено.</p>
      <div class="actions"><button type="button" class="ghost" onclick="document.getElementById('map-toast')?.remove()">Ок</button></div>
    </div>
    <script>setTimeout(() => document.getElementById('map-toast')?.remove(), 5000);</script>`;
  } else if (notice === 'refreshed') {
    const tip = `Каталоги оновлено. KeyCRM воронка: ${kcPipe.length}, замовлення: ${kcOrd.length}, SalesDrive: ${sdStatuses.length}, причини: ${sdReasons.length}. Змаплені пари не змінювались.`;
    toast = `<div class="toast" id="map-toast" role="status">
      <p>${escapeHtml(tip)}</p>
      <div class="actions">
        <button type="button" class="ghost" onclick="document.getElementById('map-toast')?.remove()">Ок</button>
      </div>
    </div>
    <script>setTimeout(() => document.getElementById('map-toast')?.remove(), 9000);</script>`;
  } else if (notice === 'refresh-error') {
    toast = `<div class="toast" id="map-toast" role="status">
      <p>Не вдалося оновити каталоги статусів (перевірте SalesDrive). Змаплені пари не змінювались.</p>
      <div class="actions">
        <button type="button" class="ghost" onclick="document.getElementById('map-toast')?.remove()">Ок</button>
      </div>
    </div>
    <script>setTimeout(() => document.getElementById('map-toast')?.remove(), 9000);</script>`;
  } else if (notice === 'reason-required') {
    toast = `<div class="toast" id="map-toast" role="status">
      <p>Для статусів Неуспіх (Нелід, Скасоване, Відмова, Повернення) оберіть причину — без причини SD не прийме статус.</p>
      <div class="actions"><button type="button" class="ghost" onclick="document.getElementById('map-toast')?.remove()">Ок</button></div>
    </div>
    <script>setTimeout(() => document.getElementById('map-toast')?.remove(), 8000);</script>`;
  }

  const reasonsEmpty = sdReasons.length === 0;
  const emptyHint = sdEmpty
    ? `<p class="muted">Список SalesDrive порожній — натисніть «Оновити статуси з KeyCRM і SalesDrive».</p>`
    : catalogEmpty
      ? `<p class="muted">Каталог KeyCRM порожній — натисніть «Оновити статуси з KeyCRM і SalesDrive».</p>`
      : reasonsEmpty
        ? `<p class="muted">Причини відмови ще не підтягнуті — натисніть «Оновити статуси з KeyCRM і SalesDrive».</p>`
        : '';

  const requiresReasonJson = JSON.stringify([...SD_STATUS_REQUIRES_REASON]);
  // Script must be AFTER map forms (inline script runs immediately; early bind finds nothing).
  const mapsScript = `<script>
(function () {
  var KEY = 'maps-scroll-y';
  var REQUIRES = ${requiresReasonJson}.map(function (s) {
    return String(s).replace(/^\\u2705\\s*/, '').trim().toLowerCase().replace(/\\s+/g, ' ');
  });
  function needsReason(status) {
    var want = String(status || '').replace(/^\\u2705\\s*/, '').trim().toLowerCase().replace(/\\s+/g, ' ');
    return !!want && REQUIRES.indexOf(want) !== -1;
  }
  function syncReasonSelect(form) {
    if (!(form instanceof HTMLFormElement)) return;
    var status = form.querySelector('select.map-sd-status');
    var reason = form.querySelector('select.map-sd-reason');
    if (!status || !reason) return;
    var on = needsReason(status.value);
    reason.hidden = !on;
    reason.disabled = !on;
    reason.required = on;
    if (!on) reason.value = '';
  }
  function syncAll() {
    document.querySelectorAll('form.map-sd-form').forEach(syncReasonSelect);
  }
  syncAll();
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    if (!t.classList.contains('map-sd-status')) return;
    var form = t.closest('form.map-sd-form');
    if (form) syncReasonSelect(form);
  });
  try {
    var y = sessionStorage.getItem(KEY);
    if (y != null) {
      sessionStorage.removeItem(KEY);
      var top = Number(y);
      if (Number.isFinite(top)) {
        requestAnimationFrame(function () { window.scrollTo(0, top); });
      }
    }
  } catch (_) {}
  document.addEventListener('submit', function (e) {
    var t = e.target;
    if (!(t instanceof HTMLFormElement)) return;
    if (!t.action || t.action.indexOf('/admin/') === -1) return;
    try { sessionStorage.setItem(KEY, String(window.scrollY || window.pageYOffset || 0)); } catch (_) {}
  }, true);
})();
</script>`;

  return layout(
    'Мапінги статусів',
    `${toast}
     <form method="post" action="/admin/statuses/refresh" class="maps-refresh">
       ${csrfField(csrf)}
       <button type="submit">Оновити статуси з KeyCRM і SalesDrive</button>
       <span class="muted">підтягує всі колонки KC і статуси SD для дропдаунів</span>
     </form>
     ${emptyHint}

     <div class="card dense">
       <h2>Статуси воронки (до підтвердження)</h2>
       <p class="hint">Усі статуси KeyCRM. Змаплені не змінюються; для порожніх оберіть SalesDrive зі списку.</p>
       <table class="maps-table">
         <colgroup><col class="col-kc" /><col class="col-id" /><col class="col-sd" /><col class="col-flag" /><col class="col-act" /></colgroup>
         <tr><th>KeyCRM</th><th>KC id</th><th>SalesDrive</th><th>creates_order</th><th></th></tr>${pipeRows}${orphanPipeRows}
       </table>
     </div>

     <div class="card dense">
       <h2>Статуси замовлення (після підтвердження)</h2>
       <p class="hint">Усі статуси замовлення KeyCRM. Змаплені не змінюються; для порожніх оберіть SalesDrive зі списку.</p>
       <table class="maps-table">
         <colgroup><col class="col-kc" /><col class="col-id" /><col class="col-sd" /><col class="col-act" /></colgroup>
         <tr><th>KeyCRM</th><th>KC id</th><th>SalesDrive</th><th></th></tr>${ordRows}${orphanOrdRows}
       </table>
     </div>

     <div class="card dense">
       <h2>Причини відмови: лід</h2>
       <table><tr><th>KeyCRM</th><th>SalesDrive</th><th></th></tr>${leadR
         .map(
           (r) =>
             `<tr><td>${escapeHtml(r.keycrm_reason)}</td><td>${escapeHtml(r.salesdrive_reason)}</td>
              <td><form class="inline" method="post" action="/admin/maps/reject-lead/delete">${csrfField(csrf)}<input type="hidden" name="id" value="${r.id}" /><button type="submit" class="danger" title="Видалити">×</button></form></td></tr>`,
         )
         .join('')}</table>
       <form method="post" action="/admin/maps/reject-lead" class="row">
         ${csrfField(csrf)}
         <input name="keycrm_reason" placeholder="Причина KeyCRM" required />
         <input name="salesdrive_reason" placeholder="Причина SalesDrive" required />
         <button type="submit">Додати</button>
       </form>
     </div>
     <div class="card dense">
       <h2>Причини відмови: замовлення</h2>
       <table><tr><th>KeyCRM</th><th>SD статус</th><th>SD причина</th><th></th></tr>${ordR
         .map(
           (r) =>
             `<tr><td><div class="label">${escapeHtml(displayOrderStatusName(r.keycrm_reason))}</div></td><td>${escapeHtml(r.salesdrive_status)}</td><td>${escapeHtml(r.salesdrive_reason)}</td>
              <td><form class="inline" method="post" action="/admin/maps/reject-order/delete">${csrfField(csrf)}<input type="hidden" name="id" value="${r.id}" /><button type="submit" class="danger" title="Видалити">×</button></form></td></tr>`,
         )
         .join('')}</table>
       <form method="post" action="/admin/maps/reject-order" class="row">
         ${csrfField(csrf)}
         <input name="keycrm_reason" placeholder="Причина KeyCRM" required />
         <input name="salesdrive_status" placeholder="Статус SD" required />
         <input name="salesdrive_reason" placeholder="Причина SD" required />
         <button type="submit">Додати</button>
       </form>
     </div>
     ${mapsScript}`,
    { csrf, active: 'maps', accountLogin: accountLogin(tenantId), tenantId },
  );
}

function productsToast(title: string, body: string): string {
  return `<div class="toast" id="products-toast" role="status">
      <strong>${escapeHtml(title)}</strong>
      <p>${body}</p>
      <div class="actions">
        <button type="button" class="ghost" onclick="document.getElementById('products-toast')?.remove()">Ок</button>
      </div>
    </div>
    <script>setTimeout(() => document.getElementById('products-toast')?.remove(), 10000);</script>`;
}

const PRODUCT_SORTS: Record<string, string> = {
  id: 'CAST(keycrm_product_id AS INTEGER)',
  name: 'name COLLATE NOCASE',
  price: 'price',
  date: 'salesdrive_synced_at',
};

const PRODUCT_PAGE_SIZES = [25, 50, 100, 200] as const;

export function adminProducts(
  csrf: string,
  tenantId: number,
  q: Record<string, string | undefined> = {},
  flash?: ProductsFlash | null,
): string {
  const sortKey = q.sort && PRODUCT_SORTS[q.sort] ? q.sort : 'id';
  const sortDir = q.dir === 'asc' ? 'ASC' : 'DESC';
  const sortCol = PRODUCT_SORTS[sortKey];
  const perRaw = Number(q.per);
  const per = PRODUCT_PAGE_SIZES.includes(perRaw as (typeof PRODUCT_PAGE_SIZES)[number])
    ? perRaw
    : 50;
  const totalRow = getDb()
    .prepare('SELECT COUNT(*) AS c FROM products WHERE tenant_id = ?')
    .get(tenantId) as { c: number };
  const total = totalRow.c;
  const pages = Math.max(1, Math.ceil(total / per) || 1);
  const pageRaw = Number(q.page);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.min(Math.floor(pageRaw), pages) : 1;
  const offset = (page - 1) * per;
  const products = getDb()
    .prepare(
      `SELECT * FROM products WHERE tenant_id = ? ORDER BY ${sortCol} ${sortDir}, id DESC LIMIT ? OFFSET ?`,
    )
    .all(tenantId, per, offset) as Array<{
    keycrm_product_id: string;
    name: string;
    original_sku: string | null;
    internal_sku: string;
    price: number | null;
    salesdrive_synced_at: string | null;
  }>;
  const runs = getDb()
    .prepare('SELECT * FROM import_runs WHERE tenant_id = ? ORDER BY id DESC LIMIT 10')
    .all(tenantId) as Array<{
    started_at: string;
    finished_at: string | null;
    trigger: string;
    created_count: number;
    updated_count: number;
    skipped_count: number;
    error_count: number;
  }>;
  const busyParts: string[] = [];
  if (isImportRunning(tenantId)) busyParts.push('Імпорт зараз виконується');
  if (isPublishRunning(tenantId)) busyParts.push('Публікація в SD зараз виконується');
  const busy = busyParts.length
    ? `<p class="err">${busyParts.map(escapeHtml).join(' · ')}</p>`
    : '';
  let toast = '';
  // Flash cookie only (not query) — query toast survived refresh and re-showed forever.
  if (flash?.kind === 'import') {
    const pub =
      flash.pu != null
        ? `<br>У SD опубліковано ${flash.pu}${flash.pe && flash.pe !== 0 ? `, помилок ${flash.pe}` : ''}.`
        : '';
    const gone =
      flash.r ? `, прибрано відсутніх у KeyCRM ${flash.r}` : '';
    toast = productsToast(
      'Імпорт завершено',
      `Створено ${flash.c}, оновлено ${flash.u}, пропущено ${flash.s}${gone}, помилок ${flash.e}.${pub}`,
    );
  } else if (flash?.kind === 'error') {
    toast = productsToast('Не вийшло', escapeHtml(flash.msg || 'Спробуйте ще раз.'));
  }

  const lastImport = getSetting(tenantId, 'last_product_import_at', '');
  const lastImportLabel = lastImport
    ? (() => {
        const t = Date.parse(lastImport);
        return Number.isFinite(t) ? new Date(t).toLocaleString('uk-UA') : lastImport;
      })()
    : 'ще не було';

  const productsQs = (opts: {
    sort?: string;
    dir?: string;
    per?: number;
    page?: number;
  }): string => {
    const p = new URLSearchParams();
    p.set('sort', opts.sort ?? sortKey);
    p.set('dir', opts.dir ?? (sortDir === 'ASC' ? 'asc' : 'desc'));
    p.set('per', String(opts.per ?? per));
    p.set('page', String(opts.page ?? page));
    return `/admin/products?${p.toString()}`;
  };

  const sortTh = (key: string, label: string): string => {
    const active = sortKey === key;
    const nextDir = active && sortDir === 'ASC' ? 'desc' : 'asc';
    const mark = active ? (sortDir === 'ASC' ? '↑' : '↓') : '↕';
    return `<th><a class="sort${active ? ' active' : ''}" href="${productsQs({ sort: key, dir: nextDir, page: 1 })}">${escapeHtml(label)}<span class="dir">${mark}</span></a></th>`;
  };

  const pageWindow = (() => {
    const nums: number[] = [];
    const span = 2;
    let from = Math.max(1, page - span);
    let to = Math.min(pages, page + span);
    if (to - from < span * 2) {
      from = Math.max(1, to - span * 2);
      to = Math.min(pages, from + span * 2);
    }
    for (let i = from; i <= to; i++) nums.push(i);
    return nums;
  })();

  const fromN = total === 0 ? 0 : offset + 1;
  const toN = Math.min(offset + products.length, total);

  const pager = `<div class="pager">
      <div class="pager-left">
        <label>На сторінці
          <span class="per-wrap">
            <select onchange="location.href=this.value" aria-label="Кількість на сторінці">
              ${PRODUCT_PAGE_SIZES.map(
                (n) =>
                  `<option value="${productsQs({ per: n, page: 1 })}"${n === per ? ' selected' : ''}>${n}</option>`,
              ).join('')}
            </select>
          </span>
        </label>
        <span class="meta">${fromN}–${toN} з ${total}</span>
      </div>
      <div class="pager-right" role="navigation" aria-label="Сторінки">
        <a class="${page <= 1 ? 'disabled' : ''}" href="${productsQs({ page: Math.max(1, page - 1) })}" aria-label="Попередня">‹</a>
        ${pageWindow[0] > 1 ? `<a href="${productsQs({ page: 1 })}">1</a>${pageWindow[0] > 2 ? '<span class="page disabled">…</span>' : ''}` : ''}
        ${pageWindow
          .map(
            (n) =>
              `<a class="${n === page ? 'active' : ''}" href="${productsQs({ page: n })}"${n === page ? ' aria-current="page"' : ''}>${n}</a>`,
          )
          .join('')}
        ${pageWindow[pageWindow.length - 1] < pages ? `${pageWindow[pageWindow.length - 1] < pages - 1 ? '<span class="page disabled">…</span>' : ''}<a href="${productsQs({ page: pages })}">${pages}</a>` : ''}
        <a class="${page >= pages ? 'disabled' : ''}" href="${productsQs({ page: Math.min(pages, page + 1) })}" aria-label="Наступна">›</a>
      </div>
    </div>`;

  const pageScript = `<script>
(function () {
  var KEY = 'products-scroll-y';
  var RUNS_KEY = 'products-runs-open';
  try {
    var y = sessionStorage.getItem(KEY);
    if (y != null) {
      sessionStorage.removeItem(KEY);
      var top = Number(y);
      if (Number.isFinite(top)) {
        requestAnimationFrame(function () { window.scrollTo(0, top); });
      }
    }
  } catch (_) {}
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    var a = t.closest('a.sort, .pager a');
    if (!a) return;
    try { sessionStorage.setItem(KEY, String(window.scrollY || window.pageYOffset || 0)); } catch (_) {}
  }, true);
  var runs = document.getElementById('runs-card');
  if (runs) {
    try {
      if (sessionStorage.getItem(RUNS_KEY) === '1') runs.setAttribute('open', '');
    } catch (_) {}
    runs.addEventListener('toggle', function () {
      try { sessionStorage.setItem(RUNS_KEY, runs.open ? '1' : '0'); } catch (_) {}
    });
  }
})();
</script>`;

  return layout(
    'Товари',
    `${toast}${busy}
     <div class="card import-bar">
       <form method="post" action="/admin/products/import" class="inline">${csrfField(csrf)}<button type="submit">Забрати товари зараз</button></form>
       <p class="muted">Останній імпорт: ${escapeHtml(lastImportLabel)}. Артикули для SD генеруються автоматично.</p>
     </div>
     <details class="card collapsible" id="runs-card">
       <summary>
         <span class="collapse-title">Останні запуски</span>
         <span class="chev" aria-hidden="true">
           <svg viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
         </span>
       </summary>
       <div class="collapse-body">
         <table><tr><th>Старт</th><th>Джерело</th><th>Створено</th><th>Оновлено</th><th>Пропущено</th><th>Помилки</th></tr>
         ${runs
           .map(
             (r) =>
               `<tr><td>${r.started_at}</td><td>${r.trigger}</td><td>${r.created_count}</td><td>${r.updated_count}</td><td>${r.skipped_count}</td><td>${r.error_count}</td></tr>`,
           )
           .join('')}</table>
       </div>
     </details>
     <div class="card catalog">
       <h2>Каталог</h2>
       <table><tr>${sortTh('id', 'ID KeyCRM')}${sortTh('name', 'Назва')}<th>Оригінальний SKU</th><th>Внутрішній</th>${sortTh('price', 'Ціна')}${sortTh('date', 'Синхр. з SD')}</tr>
       ${products
         .map(
           (p) =>
             `<tr><td>${escapeHtml(p.keycrm_product_id)}</td><td>${escapeHtml(p.name)}</td><td>${escapeHtml(p.original_sku || '')}</td><td>${escapeHtml(p.internal_sku)}</td><td>${p.price ?? ''}</td><td>${escapeHtml(p.salesdrive_synced_at || '-')}</td></tr>`,
         )
         .join('')}</table>
       ${pager}
     </div>
     ${pageScript}`,
    { csrf, active: 'products', accountLogin: accountLogin(tenantId), tenantId },
  );
}

export function adminEvents(csrf: string, tenantId: number): string {
  const events = getDb()
    .prepare('SELECT * FROM sync_events WHERE tenant_id = ? ORDER BY id DESC LIMIT 150')
    .all(tenantId) as Array<{
    created_at: string;
    direction: string;
    entity: string;
    entity_id: string | null;
    operation: string;
    result: string;
    detail: string | null;
  }>;
  return layout(
    'Журнал',
    `<div class="card"><table><tr><th>time</th><th>dir</th><th>entity</th><th>id</th><th>op</th><th>result</th><th>detail</th></tr>
     ${events
       .map(
         (e) =>
           `<tr><td>${e.created_at}</td><td>${escapeHtml(e.direction)}</td><td>${escapeHtml(e.entity)}</td><td>${escapeHtml(e.entity_id || '')}</td><td>${escapeHtml(e.operation)}</td><td>${escapeHtml(e.result)}</td><td>${escapeHtml(e.detail || '')}</td></tr>`,
       )
       .join('')}</table></div>`,
    { csrf, active: 'events', accountLogin: accountLogin(tenantId), tenantId },
  );
}

export async function runProductImportAction(tenantId: number): Promise<
  | {
      ok: true;
      created: number;
      updated: number;
      skipped: number;
      removed: number;
      errors: number;
      pubUpserted?: number;
      pubErrors?: number;
    }
  | { ok: false; detail: string }
> {
  try {
    const r = await runProductImport(tenantId, 'manual');
    return {
      ok: true,
      created: r.created,
      updated: r.updated,
      skipped: r.skipped,
      removed: r.removed,
      errors: r.errors,
      pubUpserted: r.published?.upserted,
      pubErrors: r.published?.errors,
    };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

export function saveSetting(tenantId: number, key: string, value: string): void {
  if (isFeatureToggle(key)) {
    setSetting(tenantId, key, value === '1' ? '1' : '0');
    return;
  }
  setSetting(tenantId, key, value);
}

export function addPipelineMap(tenantId: number, keycrm: string, sd: string, reason?: string | null): void {
  const r = reason?.trim() || null;
  getDb()
    .prepare(
      'INSERT OR IGNORE INTO status_map_pipeline (tenant_id, keycrm_status, salesdrive_status, salesdrive_reason, creates_order) VALUES (?, ?, ?, ?, 0)',
    )
    .run(tenantId, keycrm, sd, r);
}

export function addOrderMap(tenantId: number, keycrm: string, sd: string, reason?: string | null): void {
  const r = reason?.trim() || null;
  getDb()
    .prepare(
      'INSERT OR IGNORE INTO status_map_order (tenant_id, keycrm_status, salesdrive_status, salesdrive_reason) VALUES (?, ?, ?, ?)',
    )
    .run(tenantId, keycrm, sd, r);
}

/** Validate map save: statuses that require rejectionReason must include one. */
export function validateStatusMapReason(
  sdStatus: string,
  reason?: string | null,
): { ok: true; reason: string | null } | { ok: false } {
  const r = reason?.trim() || null;
  if (sdStatusRequiresReason(sdStatus) && !r) return { ok: false };
  return { ok: true, reason: r };
}

export function deletePipelineMap(tenantId: number, id: number): void {
  getDb().prepare('DELETE FROM status_map_pipeline WHERE tenant_id = ? AND id = ?').run(tenantId, id);
}

export function deleteOrderMap(tenantId: number, id: number): void {
  getDb().prepare('DELETE FROM status_map_order WHERE tenant_id = ? AND id = ?').run(tenantId, id);
}

export function addRejectLeadMap(tenantId: number, keycrm: string, sd: string): void {
  getDb()
    .prepare('INSERT OR IGNORE INTO reject_reason_lead (tenant_id, keycrm_reason, salesdrive_reason) VALUES (?, ?, ?)')
    .run(tenantId, keycrm, sd);
}

export function deleteRejectLeadMap(tenantId: number, id: number): void {
  getDb().prepare('DELETE FROM reject_reason_lead WHERE tenant_id = ? AND id = ?').run(tenantId, id);
}

export function addRejectOrderMap(tenantId: number, keycrm: string, sdStatus: string, sdReason: string): void {
  getDb()
    .prepare(
      'INSERT OR IGNORE INTO reject_reason_order (tenant_id, keycrm_reason, salesdrive_status, salesdrive_reason) VALUES (?, ?, ?, ?)',
    )
    .run(tenantId, keycrm, sdStatus, sdReason);
}

export function deleteRejectOrderMap(tenantId: number, id: number): void {
  getDb().prepare('DELETE FROM reject_reason_order WHERE tenant_id = ? AND id = ?').run(tenantId, id);
}

export function adminSetupPage(
  csrf: string,
  tenantId: number,
  opts: { error?: string; notice?: string; accountLogin?: string } = {},
): string {
  const row = getDb()
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(tenantId) as {
    keycrm_api_key: string;
    keycrm_base_url: string;
    keycrm_app_base_url: string;
    salesdrive_base_url: string;
    salesdrive_api_key: string;
    salesdrive_form_id: string;
    webhook_secret: string;
  } | undefined;
  const mask = (v: string) => (v ? '••••••••' : '');
  return layout(
    'API ключі',
    `${opts.error ? `<div class="toast err"><p>${escapeHtml(opts.error)}</p></div>` : ''}
     ${opts.notice ? `<div class="toast ok"><p>${escapeHtml(opts.notice)}</p></div>` : ''}
     <details class="card collapsible">
       <summary>
         <span class="collapse-title">Де взяти ключі (інструкція)</span>
         <span class="chev" aria-hidden="true">
           <svg viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
         </span>
       </summary>
       <div class="collapse-body">
         <p class="hint" style="margin-bottom:.85rem">Кожен акаунт моста = окрема пара KeyCRM + SalesDrive. Ключі не можна змішувати між акаунтами.</p>
         <h2 style="font-size:1rem;margin:0 0 .45rem">KeyCRM</h2>
         <ol style="margin:0 0 1rem;padding-left:1.2rem;color:var(--muted);font-size:13.5px;line-height:1.45">
           <li><strong style="color:var(--text)">API key</strong> — у кабінеті KeyCRM: <em>Налаштування → API</em> (або OpenAPI / токени доступу). Створіть токен з правами на воронку, замовлення, товари, джерела.</li>
           <li><strong style="color:var(--text)">Base URL</strong> — зазвичай <code>https://openapi.keycrm.app/v1</code> (якщо у вас інший OpenAPI-хост — підставіть його).</li>
           <li><strong style="color:var(--text)">App URL</strong> — адреса вашого кабінету, наприклад <code>https://ВАШ_АКАУНТ.keycrm.app</code> (без слеша в кінці). Потрібен для посилань на замовлення в SD.</li>
         </ol>
         <h2 style="font-size:1rem;margin:0 0 .45rem">SalesDrive</h2>
         <ol style="margin:0 0 1rem;padding-left:1.2rem;color:var(--muted);font-size:13.5px;line-height:1.45">
           <li><strong style="color:var(--text)">Base URL</strong> — домен бази заявок, наприклад <code>https://ВАШ.salesdrive.me</code> (не Landing).</li>
           <li><strong style="color:var(--text)">API key</strong> — у SalesDrive створіть ключ <em>саме на рівні цієї бази заявок</em> (не на Landing). Інакше буде «X-Api-Key is invalid».</li>
           <li><strong style="color:var(--text)">formId</strong> — id форми / бази лідів у SD (у URL або в налаштуваннях форми). Для SirenCall часто <code>17</code>.</li>
         </ol>
         <h2 style="font-size:1rem;margin:0 0 .45rem">Webhook secret</h2>
         <p class="hint" style="margin:0">Довільний секрет для SalesDrive → міст. Обидва URL валідні:
           <code>/hooks/salesdrive?secret=ВАШ_СЕКРЕТ</code> (legacy Autostar)
           і <code>/hooks/salesdrive/${tenantId}?secret=ВАШ_СЕКРЕТ</code>.
           KeyCRM: <code>/hooks/keycrm</code> або <code>/hooks/keycrm/${tenantId}</code> (без secret).</p>
       </div>
     </details>
     <div class="card">
       <p class="hint">KeyCRM і SalesDrive для цього акаунта. Webhook URLs:
         <code>/hooks/keycrm</code> · <code>/hooks/keycrm/${tenantId}</code> ·
         <code>/hooks/salesdrive?secret=…</code> ·
         <code>/hooks/salesdrive/${tenantId}?secret=…</code>
       </p>
       <form method="post" action="/admin/setup">
         ${csrfField(csrf)}
         <table>
           <tr><td><div class="label">KeyCRM API key</div></td>
             <td><input name="keycrm_api_key" value="" placeholder="${escapeHtml(mask(row?.keycrm_api_key || ''))}" size="40" /></td></tr>
           <tr><td><div class="label">KeyCRM base URL</div></td>
             <td><input name="keycrm_base_url" value="${escapeHtml(row?.keycrm_base_url || '')}" size="40" /></td></tr>
           <tr><td><div class="label">KeyCRM app URL</div></td>
             <td><input name="keycrm_app_base_url" value="${escapeHtml(row?.keycrm_app_base_url || '')}" size="40" /></td></tr>
           <tr><td><div class="label">SalesDrive base URL</div></td>
             <td><input name="salesdrive_base_url" value="${escapeHtml(row?.salesdrive_base_url || '')}" size="40" /></td></tr>
           <tr><td><div class="label">SalesDrive API key</div></td>
             <td><input name="salesdrive_api_key" value="" placeholder="${escapeHtml(mask(row?.salesdrive_api_key || ''))}" size="40" /></td></tr>
           <tr><td><div class="label">SalesDrive formId</div></td>
             <td><input name="salesdrive_form_id" value="${escapeHtml(row?.salesdrive_form_id || '17')}" size="10" /></td></tr>
           <tr><td><div class="label">Webhook secret</div></td>
             <td><input name="webhook_secret" value="${escapeHtml(row?.webhook_secret || '')}" size="40" /></td></tr>
         </table>
         <p style="margin-top:.85rem"><button type="submit">Зберегти</button></p>
         <p class="hint">Порожній API key = лишити попередній.</p>
       </form>
     </div>`,
    { csrf, active: 'setup', accountLogin: opts.accountLogin ?? accountLogin(tenantId), tenantId },
  );
}

const ADMIN_ACTION_LABELS: Record<string, string> = {
  login: 'Вхід',
  logout: 'Вихід',
  'setup.save': 'Збережено API',
  'account.create': 'Створено акаунт',
  'settings.save': 'Налаштування',
  'sources.save': 'Джерела',
  'sources.refresh': 'Оновлення джерел',
  'maps.pipeline.add': 'Мапінг воронки +',
  'maps.pipeline.delete': 'Мапінг воронки −',
  'maps.order.add': 'Мапінг замовлення +',
  'maps.order.delete': 'Мапінг замовлення −',
  'maps.reject_lead.add': 'Відмова ліда +',
  'maps.reject_lead.delete': 'Відмова ліда −',
  'maps.reject_order.add': 'Відмова замовлення +',
  'maps.reject_order.delete': 'Відмова замовлення −',
  'products.import': 'Імпорт товарів',
  'statuses.refresh': 'Оновлення статусів',
};

export function adminAccountsPage(
  csrf: string,
  tenantId: number,
  opts: { error?: string; notice?: string; accountLogin?: string } = {},
): string {
  const actions = listAdminActions(200);
  const rows = actions
    .map((r) => {
      const label = ADMIN_ACTION_LABELS[r.action] || r.action;
      return `<tr>
        <td class="muted" style="white-space:nowrap">${escapeHtml(r.created_at.replace('T', ' ').replace(/\.\d+Z$/, ' UTC'))}</td>
        <td>${escapeHtml(r.actor_login)} <span class="muted">#${r.tenant_id}</span></td>
        <td>${escapeHtml(label)}</td>
        <td class="muted">${escapeHtml(r.detail || '—')}</td>
      </tr>`;
    })
    .join('');
  return layout(
    'Акаунти',
    `${opts.error ? `<div class="toast err"><p>${escapeHtml(opts.error)}</p></div>` : ''}
     ${opts.notice ? `<div class="toast ok"><p>${escapeHtml(opts.notice)}</p></div>` : ''}
     <div class="card">
       <h2>Створити акаунт</h2>
       <form method="post" action="/admin/accounts">
         ${csrfField(csrf)}
         <table>
           <tr><td><div class="label">Логін</div></td>
             <td><input name="login" required size="24" /></td></tr>
           <tr><td><div class="label">Пароль</div></td>
             <td><input name="password" type="password" required size="24" /></td></tr>
         </table>
         <p style="margin-top:.85rem"><button type="submit">Створити</button></p>
         <p class="hint">Після створення зайдіть під новим логіном і заповніть API на «Акаунт».</p>
       </form>
     </div>
     <div class="card">
       <h2>Журнал дій по акаунтах</h2>
       <p class="hint">Зміни в кабінеті: вхід, API, мапінги, налаштування, імпорт.</p>
       <div class="table-wrap"><table>
         <thead><tr><th>Час</th><th>Акаунт</th><th>Дія</th><th>Деталі</th></tr></thead>
         <tbody>${rows || '<tr><td colspan="4" class="muted">Поки порожньо</td></tr>'}</tbody>
       </table></div>
     </div>`,
    { csrf, active: 'accounts', accountLogin: opts.accountLogin ?? accountLogin(tenantId), tenantId },
  );
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
