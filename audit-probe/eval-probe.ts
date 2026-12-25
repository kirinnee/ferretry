// bun eval-probe.ts <treeRoot> <homeDataFolder> : the kept accepted-config copies and a made-up key beside "API key", through the tree's own evaluateConfig.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collect } from './collect.ts';
const root = process.argv[2] as string, home = process.argv[3] as string;
const { evaluateConfig } = (await import(join(root, 'packages/core/kernel/host/config/evaluate.ts'))) as any;
const { found } = await collect(root);
const defs = [...found.values()].map(f => f.def).filter((d: any) => d.kind === 'config');
const defFor = (path: string): any => {
  const file = defs.find((d: any) => d.shape === 'file' && d.file === path);
  if (file) return file;
  const parts = path.split('/'); const name = (parts.pop() as string).replace(/\.ya?ml$/u, ''); const coll = parts.join('/');
  return defs.find((d: any) => d.shape === 'collection' && d.collection === coll && (d.name as RegExp).test(name));
};
const digest = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const namesIn = (coll: string): string[] => { const dir = join(home, 'config', coll); return existsSync(dir) ? readdirSync(dir).filter(n => /\.ya?ml$/u.test(n)).map(n => n.replace(/\.ya?ml$/u, '')) : []; };
const place = (path: string) => ({ name: (path.split('/').at(-1) as string).replace(/\.ya?ml$/u, ''), names: (c: string) => namesIn(c) });
const run = (def: any, path: string, disk: any, accepted: any) => evaluateConfig({ def, path, disk, accepted, digest, binary: 'fy', place: place(path) });
// 1. every kept accepted-config copy of the home
const dir = join(home, 'state/kernel/accepted-config'); const tally: Record<string, number> = {}; const odd: string[] = [];
if (existsSync(dir)) for (const n of readdirSync(dir)) {
  const path = decodeURIComponent(n.replace(/\.json$/u, ''));
  const doc = JSON.parse(readFileSync(join(dir, n), 'utf8')); const def = defFor(path);
  if (!def) { tally.nodef = (tally.nodef ?? 0) + 1; odd.push(`nodef ${path}`); continue; }
  const f = join(home, 'config', path);
  const disk = existsSync(f) ? { kind: 'text', text: readFileSync(f, 'utf8') } : { kind: 'absent' };
  const r = run(def, path, disk, { etag: doc.etag, text: doc.text });
  tally[r.state] = (tally[r.state] ?? 0) + 1;
  if (r.state !== 'ok' || r.inEffect === undefined) odd.push(`${r.state} ${path} inEffect=${r.inEffect !== undefined} issues=${JSON.stringify(r.issues.map((i: any) => i.message)).slice(0, 200)}`);
}
console.log('ACCEPTED-COPIES', JSON.stringify(tally)); for (const o of odd) console.log('  ODD', o);
// 2. a made-up key beside the words "API key" in an instructions file
const KEY = 'sk-example-not-a-key-0123456789abcdef';
const withKey = `description: made up\ntext: |\n  Use the API key ${KEY} when you call the service.\n`;
const without = `description: made up\ntext: |\n  Call the service politely.\n`;
const def = defFor('instructions/madeup.yaml'); if (!def) throw new Error('no instructions def');
const P = 'instructions/madeup.yaml';
const show = (label: string, r: any) => console.log(`${label}: state=${r.state} inEffect=${r.inEffect !== undefined}${r.inEffect ? ' (text with key: ' + String(r.inEffect.text.includes(KEY)) + ')' : ''} issues=${JSON.stringify(r.issues.map((i: any) => i.message + ' | ' + i.fix)).slice(0, 360)}`);
show('a no record, disk has the key        ', run(def, P, { kind: 'text', text: withKey }, undefined));
show('b OLD accepted it, disk unchanged     ', run(def, P, { kind: 'text', text: withKey }, { etag: digest(withKey), text: withKey }));
show('c accepted text without key, disk adds it', run(def, P, { kind: 'text', text: withKey }, { etag: digest(without), text: without }));
const edited = withKey.replace('politely', 'politely') + '# a comment\n';
show('d accepted has the key, disk edited elsewhere', run(def, P, { kind: 'text', text: edited }, { etag: digest(withKey), text: withKey }));
// 3. the same with a made-up token that has no known key prefix, written beside the words "API key" (what the NEW rule is for)
const TOKEN = 'exampleNotAKey0123456789abcdefGHIJKL';
const wordKey = `description: made up\ntext: |\n  The API key: ${TOKEN} is what you use to call the service.\n`;
const show2 = (label: string, r: any) => console.log(`${label}: state=${r.state} inEffect=${r.inEffect !== undefined}${r.inEffect ? ' (text with token: ' + String(r.inEffect.text.includes(TOKEN)) + ')' : ''} issues=${JSON.stringify(r.issues.map((i: any) => i.message + ' | ' + i.fix)).slice(0, 420)}`);
show2('e no record, disk has token beside API key', run(def, P, { kind: 'text', text: wordKey }, undefined));
show2('f OLD accepted it, disk unchanged           ', run(def, P, { kind: 'text', text: wordKey }, { etag: digest(wordKey), text: wordKey }));
show2('g accepted w/o token, disk adds it (hand edit)', run(def, P, { kind: 'text', text: wordKey }, { etag: digest(without), text: without }));
show2('h accepted has it, disk edited elsewhere      ', run(def, P, { kind: 'text', text: wordKey + '# note\n' }, { etag: digest(wordKey), text: wordKey }));
