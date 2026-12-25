// bun w-cases.ts <treeRoot> : the five cases of "warden.yaml cannot be read" through the tree's own kernel config code and its ConfigWardenConfigStore.
import { join } from 'node:path';
const root = process.argv[2] as string;
const imp = (p: string) => import(join(root, p)) as Promise<any>;
const { createConfigFiles } = await imp('packages/core/kernel/host/config/service.ts');
const { createMemoryHostFs } = await imp('packages/core/kernel/host/state/memory-fs.ts');
const sup = await imp('packages/core/kernel/tests/unit/host-config/support.ts');
const { WARDEN_CONFIG } = await imp('packages/plugins/warden/contract/state.ts');
const { ConfigWardenConfigStore } = await imp('packages/plugins/warden/daemon/adapters/config-store.ts');
const cfg = await imp('packages/plugins/warden/daemon/lib/config.ts');
const HOME = sup.HOME, PATH = `${HOME}/config/warden.yaml`, ACC = `${HOME}/state/kernel/accepted-config/warden.yaml.json`;
const GOOD = 'enabled: true\nautoMove:\n  enabled: false\ncaps:\n  jevUsdPerDay: 0.05\n  investigationUsdPerDay: 0.1\n  maxInvestigationsPerHour: 1\n';
const BAD = GOOD.replace('  enabled: false\n', '  enabled: false\n  madeupKey: 3\n');
const mkfs = (disk: string | undefined, copy: string | undefined) => { const fs = createMemoryHostFs(); if (disk !== undefined) fs.seed(PATH, disk); if (copy !== undefined) fs.seed(ACC, JSON.stringify({ format: 1, etag: 'x', text: copy, plugin: 'warden' })); return fs; };
const mk = (fs: any) => createConfigFiles({ home: HOME, fs, clock: sup.manualClock(), log: sup.captureLog(), binary: 'fy', defs: [{ plugin: 'warden', def: WARDEN_CONFIG }], judge: () => false, etagKey: sup.TEST_ETAG_KEY });
const sum = (c: any) => `moves(autoMove.enabled)=${c.autoMove.enabled} revive=${c.revive.enabled} layers(jev,llm)=${c.layers.jev},${c.layers.llm} caps(jev,inv,perHour)=${c.caps.jevUsdPerDay},${c.caps.investigationUsdPerDay},${c.caps.maxInvestigationsPerHour} mayActAlone=${Object.entries(c.mayActAlone).filter(([, v]) => v).map(([k]) => k).join('+') || 'none'} warden.enabled=${c.enabled}`;
const look = async (label: string, files: any) => {
  const port = files.port('warden'); const store = new ConfigWardenConfigStore(port);
  const raw = await store.read(); const stored = cfg.parseStoredWardenConfig(raw);
  const unread = store.unread(); const st = port.fileState(WARDEN_CONFIG);
  const status = files.status();
  console.log(`[${label}] file state=${st.state} inEffect=${st.inEffect}; EFFECTIVE: ${sum(stored.config)}`);
  console.log(`[${label}] settings-answer warnings (unread sentence first): ${JSON.stringify([...(unread === undefined ? [] : [unread]), ...stored.warnings]).slice(0, 420)}`);
  console.log(`[${label}] kernel status: issues=${JSON.stringify(status.issues.map((i: any) => i.message)).slice(0, 200)} held=${JSON.stringify(status.held.map((h: any) => h.sentences)).slice(0, 200)}`);
};
console.log('DEFAULTS for reference:', sum(cfg.defaultWardenConfig)); console.log('UNREADABLE config :', sum(cfg.unreadableWardenConfig));
{ const f = mk(mkfs(BAD, BAD)); await f.reload(); await look('1 file broken + copy broken', f); }
{ const f = mk(mkfs(BAD, GOOD)); await f.reload(); await look('2 file broken + good copy', f); }
{ const f = mk(mkfs(undefined, undefined)); await f.reload(); await look('3 no file', f); }
{ const fs = mkfs(BAD, BAD); const f = mk(fs); await f.reload(); fs.seed(PATH, GOOD); await f.reload(); await look('4 file put right again', f); }
const L1 = GOOD.replace('jevUsdPerDay: 0.05', 'jevUsdPerDay: 5');
{ const f = mk(mkfs(L1, undefined)); await f.reload(); await look('5a waits: one looser value (jev 5/day), no copy; others tighter than defaults', f); }
const L2 = 'enabled: true\ncaps:\n  jevUsdPerDay: 5\n'; { const f = mk(mkfs(L2, undefined)); await f.reload(); await look('5b waits: ONLY the looser value, no copy', f); }
{ const f = mk(mkfs(L1, GOOD)); await f.reload(); await look('5c same waiting file WITH the good copy (for contrast)', f); }
