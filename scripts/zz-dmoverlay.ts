// Throwaway measuring helper: puts the two durian-markdown CSS patches (as commits 06d355a, 54ddacf in a local clone) onto the installed package source.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
const root = dirname(createRequire(join(process.cwd(), 'packages/plugins/conversation/package.json')).resolve('durian-markdown/package.json'));
const edit = (f: string, from: string, to: string) => {
  const p = join(root, f); const s = readFileSync(p, 'utf8');
  if (s.split(from).length !== 2) throw new Error(`not exactly once in ${f}`);
  unlinkSync(p); writeFileSync(p, s.replace(from, to)); // new file, so a shared cache's hard link is never written through
};
edit('src/parts/kit/kit.css', '.dh-pop-slot > *, .dh-pop-slot::before, .dh-pop-ghosts > * { grid-area: 1 / 1; }',
  ':where(.dh-pop-slot) > .dh-pop-ghosts, :where(.dh-pop-slot) > .dh-pop, .dh-pop-slot::before, :where(.dh-pop-ghosts) > .dh-pop-ghost { grid-area: 1 / 1; }');
edit('src/ui/controls.css', '.pc-seg:has(> .pc-seg-b:nth-child(3)), .ck-seg:has(> .ck-seg-b:nth-child(3)) { --seg-n: 3; }',
  '.pc-seg:has(> .pc-seg-b:nth-child(3)) { --seg-n: 3; }\n.ck-seg:has(> .ck-seg-b:nth-child(3)) { --seg-n: 3; }');
edit('src/ui/controls.css', '.pc-seg:has(> .pc-seg-b:nth-child(4)), .ck-seg:has(> .ck-seg-b:nth-child(4)) { --seg-n: 4; }',
  '.pc-seg:has(> .pc-seg-b:nth-child(4)) { --seg-n: 4; }\n.ck-seg:has(> .ck-seg-b:nth-child(4)) { --seg-n: 4; }');
console.log('OVERLAY OK', root);
