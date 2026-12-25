// bun w-live.ts <LIVE tree root> <dump dir> : every snapshot a round-W home left, read by the LIVE tree's own kernel config code (createConfigFiles over an in-memory disk) with LIVE's own WARDEN_CONFIG and LOGINS_CONFIG.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [root, dir] = [process.argv[2] as string, process.argv[3] as string];
const imp = (p: string) => import(join(root, p)) as Promise<any>;
const { createConfigFiles } = await imp('packages/core/kernel/host/config/service.ts');
const { createMemoryHostFs } = await imp('packages/core/kernel/host/state/memory-fs.ts');
const sup = await imp('packages/core/kernel/tests/unit/host-config/support.ts');
const { WARDEN_CONFIG } = await imp('packages/plugins/warden/contract/state.ts');
const { LOGINS_CONFIG } = await imp('packages/plugins/logins/contract/index.ts');
const wire = await imp('packages/plugins/warden/contract/wire.ts');
const HOME = '/home/fy';
const eff = (v: unknown) => { const c = wire.effectiveWardenConfig((v ?? {}) as object); return `autoMove.enabled=${c.autoMove.enabled} waitMinutes=${c.autoMove.waitMinutes} layers.llm=${c.layers.llm} caps=${JSON.stringify(c.caps)}`; };
for (const name of readdirSync(dir).filter(n => n.endsWith('.json')).sort()) {
  const snap = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { fs: Record<string, string> };
  for (const variant of ['whole home (config + state, with accepted copies)', 'config/ only (no copy: way back with the files alone)']) {
    const fs = createMemoryHostFs();
    for (const [k, v] of Object.entries(snap.fs)) if (variant.startsWith('whole') || k.startsWith(HOME + '/config/')) fs.seed(k, v);
    const files = createConfigFiles({ home: HOME, fs, clock: sup.manualClock(), log: sup.captureLog(), binary: 'fy', defs: [{ plugin: 'warden', def: WARDEN_CONFIG }, { plugin: 'logins', def: LOGINS_CONFIG }], judge: () => true, etagKey: sup.TEST_ETAG_KEY });
    await files.reload();
    const w = files.port('warden'), l = files.port('logins');
    const st = w.fileState(WARDEN_CONFIG); const v = w.file(WARDEN_CONFIG);
    const col = l.collection(LOGINS_CONFIG) as Map<string, any>;
    const logins = ['alpha', 'beta'].map(id => `${id}:${col.has(id) ? 'read, allowAutoMove=' + col.get(id)?.allowAutoMove : 'NOT READ'}`).join('; ');
    console.log(`[LIVE] ${name.replace('.json', '').padEnd(24)} ${variant.startsWith('whole') ? 'WHOLE' : 'CONFIG-ONLY'}: warden.yaml state=${JSON.stringify(st).slice(0, 110)} | in effect: ${v === undefined ? 'NOTHING (defaults)' : 'a file'} -> ${eff(v)} | logins ${logins}`);
    const s = JSON.stringify(files.status()); if (/refus|issue|held|unreadable|error|retired/i.test(s)) console.log(`        status: ${s.slice(0, 700)}`);
  }
}
