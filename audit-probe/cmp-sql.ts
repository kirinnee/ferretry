import { readFileSync } from 'node:fs';
const a = JSON.parse(readFileSync('/home/kirin/audit1/out/sql-old.json', 'utf8'));
const b = JSON.parse(readFileSync('/home/kirin/audit1/out/sql-tip.json', 'utf8'));
for (const k of Object.keys(a)) {
  const o = a[k], n = b[k];
  if (o.error || n.error) { console.log(k, 'ERROR', o.error, n.error); continue; }
  let i = 0;
  while (i < o.count && i < n.count && o.hashes[i] === n.hashes[i]) i++;
  const prefix = i === o.count;
  console.log(`${k}: old=${o.count} new=${n.count} firstDiff=${prefix ? 'none (old is a prefix of new)' : i} ${prefix ? 'OPENS' : 'DAMAGED'}`);
  if (!prefix) {
    console.log('--- OLD stmt', i, '\n' + o.text[i], '\n--- NEW stmt', i, '\n' + n.text[i]);
    const ol = o.text[i].split('\n'), nl = n.text[i].split('\n');
    for (let j = 0; j < Math.max(ol.length, nl.length); j++) if (ol[j] !== nl[j]) console.log(`line ${j}\n  OLD: ${ol[j]}\n  NEW: ${nl[j]}`);
    // how many statements of old are present anywhere in new?
    const set = new Set(n.hashes);
    console.log('old statements missing from new:', o.hashes.map((h: string, j: number) => (set.has(h) ? -1 : j)).filter((x: number) => x >= 0).join(','));
  } else if (n.count > o.count) {
    for (let j = o.count; j < n.count; j++) console.log(`  appended[${j}]: ${n.text[j].split('\n')[0].slice(0, 140)}`);
  }
}
