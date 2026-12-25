// bun w-home.ts <treeRoot> <mode> <snapFile> : warden.yaml of a made-up home through the tree's own createConfigFiles (kernel config code) on an in-memory disk.
// modes: save90 | savecaps | untouched | write-from-v (all write a snapshot), read (reads a snapshot, then the cure), 
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [root, mode, snapFile] = [process.argv[2] as string, process.argv[3] as string, process.argv[4] as string];
const imp = (p: string) => import(join(root, p)) as Promise<any>;
const { createConfigFiles } = await imp('packages/core/kernel/host/config/service.ts');
const { createMemoryHostFs } = await imp('packages/core/kernel/host/state/memory-fs.ts');
const sup = await imp('packages/core/kernel/tests/unit/host-config/support.ts');
const { WARDEN_CONFIG } = await imp('packages/plugins/warden/contract/state.ts');
const wire = await imp('packages/plugins/warden/contract/wire.ts');
const HOME = sup.HOME, PATH = `${HOME}/config/warden.yaml`;
const FILE = 'enabled: true\n# my own notes stay\nautoMove:\n  enabled: false\ncaps:\n  jevUsdPerDay: 0.05\n  investigationUsdPerDay: 0.1\n  maxInvestigationsPerHour: 1\n';
const mk = (fs: any) => createConfigFiles({ home: HOME, fs, clock: sup.manualClock(), log: sup.captureLog(), binary: 'fy', defs: [{ plugin: 'warden', def: WARDEN_CONFIG }], judge: () => true, etagKey: sup.TEST_ETAG_KEY });
const eff = (value: unknown) => { const c = wire.effectiveWardenConfig((value ?? {}) as object); return `autoMove.enabled=${c.autoMove.enabled} nearLimit=${c.autoMove.nearLimitPercent ?? 'n/a'} caps=${JSON.stringify(c.caps)} warden.enabled=${c.enabled}`; };
const show = (label: string, files: any, fs: any) => {
  const port = files.port('warden'); const st = port.fileState(WARDEN_CONFIG); const v = port.file(WARDEN_CONFIG);
  console.log(`[${label}] file state=${JSON.stringify(st).slice(0, 200)}; value in effect: ${v === undefined ? 'NOTHING' : 'a file'}; EFFECTIVE: ${eff(v)}`);
  const s = files.status(); console.log(`[${label}] status: ${JSON.stringify(s).slice(0, 600)}`);
};
const dump = (fs: any) => { const m: Record<string, string> = {}; for (const [k, v] of fs.snapshot()) m[k] = v; return m; };
const fs = createMemoryHostFs(); const accepted = (f: any) => [...f.snapshot()].filter(([k]: any) => k.includes('accepted-config')).map(([k, v]: any) => `${k}: ${String(v).slice(0, 400)}`);
if (mode === 'read' || mode === 'mix') {
  if (mode === 'read') for (const [k, v] of Object.entries(JSON.parse(readFileSync(snapFile, 'utf8')) as Record<string, string>)) fs.seed(k, v);
  else { const A = JSON.parse(readFileSync(snapFile, 'utf8')) as Record<string, string>, B = JSON.parse(readFileSync(process.argv[5] as string, 'utf8')) as Record<string, string>;
    for (const [k, v] of Object.entries(A)) if (k.startsWith(HOME + '/config/')) fs.seed(k, v);
    for (const [k, v] of Object.entries(B)) if (!k.startsWith(HOME + '/config/')) fs.seed(k, v); }
  console.log('disk file:\n' + String(fs.snapshot().get(PATH)));
  const files = mk(fs); await files.reload(); show('as left', files, fs);
  const text = String(fs.snapshot().get(PATH)); const cured = text.split('\n').filter(l => !/nearLimitPercent/.test(l)).join('\n');
  fs.seed(PATH, cured); await files.reload(); console.log('--- after deleting the one nearLimitPercent line from the file:'); show('cured', files, fs);
} else {
  fs.seed(PATH, FILE); const files = mk(fs); await files.reload(); show('start', files, fs);
  const before = String(fs.snapshot().get(PATH));
  const patch = (mode === 'save90' || mode === 'save90c') ? { autoMove: { nearLimitPercent: 90 } } : mode === 'save100' ? { autoMove: { nearLimitPercent: 100 } } : mode === 'savecaps' ? { caps: { jevUsdPerDay: 0.06 } } : mode === 'savemoves' ? { autoMove: { waitMinutes: 12 } } : undefined;
  if (patch) { const r = await files.writeAsOwner('warden', WARDEN_CONFIG, undefined, { patch, within: Object.keys(patch) }); console.log('write result:', JSON.stringify(r).slice(0, 300)); if (mode === 'save90c' && (r as any).kind === 'held') { console.log('owner says yes (confirm):', await files.confirm((r as any).id)); await files.reload(); } }
  const after = String(fs.snapshot().get(PATH));
  console.log(`file after: byte-for-byte same as before = ${before === after}; contains nearLimitPercent = ${/nearLimitPercent/.test(after)}\n--- warden.yaml now:\n${after}--- accepted copies:\n${accepted(fs).join('\n')}`);
  show('after', files, fs); writeFileSync(snapFile, JSON.stringify(dump(fs)));
}
