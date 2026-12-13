import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('data/bridge.db');
console.log('=== LINKS ===');
console.log(JSON.stringify(db.prepare('SELECT * FROM links ORDER BY id DESC LIMIT 10').all(), null, 2));
console.log('=== EVENTS ===');
console.log(JSON.stringify(db.prepare('SELECT * FROM sync_events ORDER BY id DESC LIMIT 20').all(), null, 2));
