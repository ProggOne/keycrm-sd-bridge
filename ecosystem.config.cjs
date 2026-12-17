/**
 * PM2: one process = one KeyCRM+SalesDrive client.
 * Each app needs its own cwd with `.env` + `data/` (DB path is cwd/data/bridge.db).
 *
 * New client: copy dir (or rsync) → fill `.env` → uncomment/add bridgeApp below →
 * `pm2 startOrReload ecosystem.config.cjs` + nginx vhost (see deploy/ + docs/new-client.md).
 */
function bridgeApp({ name, cwd, port }) {
  return {
    name,
    cwd,
    script: 'node_modules/tsx/dist/cli.mjs',
    args: 'src/server.ts',
    interpreter: 'node',
    instances: 1,
    exec_mode: 'fork',
    env: {
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DRY_RUN: '0',
    },
    max_memory_restart: '300M',
  };
}

module.exports = {
  apps: [
    // Current sinomarket / autostargroup (CLIENT_CODE=110)
    bridgeApp({
      name: 'sirencall-bridge',
      cwd: '/var/www/sirencall-bridge',
      port: 8787,
    }),

    // --- template: second client (uncomment + set slug/port) ---
    // bridgeApp({
    //   name: 'sirencall-bridge-CLIENT',
    //   cwd: '/var/www/bridges/CLIENT',
    //   port: 8788,
    // }),
  ],
};
