import fs from 'node:fs';

const raw = fs.readFileSync('.env');
console.log('bom', raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf);
const text = raw.toString('utf8');
const line = text.split(/\r?\n/).find((l) => l.startsWith('SALESDRIVE_API_KEY='));
if (!line) {
  console.log('missing');
  process.exit(0);
}
const v = line.slice('SALESDRIVE_API_KEY='.length);
console.log('len', v.length);
console.log(
  'quoted',
  (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")),
);
console.log('hasSpace', /\s/.test(v));
console.log('trimDelta', v.length - v.trim().length);
console.log('charsetOk', /^[A-Za-z0-9._-]+$/.test(v.trim()));
