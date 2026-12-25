import { collect } from './collect.ts';
const { found } = await collect(process.argv[2] as string);
let n = 0;
for (const [k, { def }] of found) { if (def.kind === 'config' && n++ < 80) console.log(k.slice(0, 60), '|', Object.keys(def).join(','), '|', def.shape, def.file ?? '', def.dir ?? def.folder ?? '', String(def.pattern ?? def.name ?? '').slice(0, 30)); }
