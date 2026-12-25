// bun v-probe.ts <treeRoot> : the three V files (board loops.json, warden stuck-work.json, warden stops.json) through the tree's own stores; and warden state.json with the new optional idleAlone key.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2] as string;
const { MemoryStateFolder } = (await import(join(root, 'packages/core/kernel/testing/index.ts'))) as any;
const board = ((await import(join(root, 'packages/plugins/board/manifest.ts'))) as any).default;
const warden = ((await import(join(root, 'packages/plugins/warden/manifest.ts'))) as any).default;
const stateOf = (m: any, n: string) => (m.data?.state ?? []).find((s: any) => s.name === n);
const LOOPS = stateOf(board, 'loops'), STUCK = stateOf(warden, 'stuck-work'), STOPS = stateOf(warden, 'stops'), WSTATE = stateOf(warden, 'state');
console.log('declared here: loops', !!LOOPS, '| stuck-work', !!STUCK, '| stops', !!STOPS);
const said: string[] = []; const diag = { warn: (m: string) => said.push(m) };
const iso = '2026-12-20T10:00:00.000Z';
const cut = (s: string) => s.slice(0, Math.floor(s.length / 2));
const scen = (good: string): Array<[string, string | undefined]> => [['missing', undefined], ['valid', good], ['half written (cut)', cut(good)], ['not json', '{ not json'], ['wrong shape (extra key)', JSON.stringify({ ...JSON.parse(good), surprise: 1 })], ['format 2', JSON.stringify({ ...JSON.parse(good), format: 2 })]];
if (LOOPS && existsSync(join(root, 'packages/plugins/board/daemon/adapters/store/loop-decisions.ts'))) {
  const { KernelLoopDecisions } = (await import(join(root, 'packages/plugins/board/daemon/adapters/store/loop-decisions.ts'))) as any;
  const good = JSON.stringify({ format: 1, tasks: { F7: { loop: 'yes', why: 'made up reason', by: 'ferret', at: iso } } });
  for (const [label, planted] of scen(good)) {
    const f = new MemoryStateFolder(); if (planted !== undefined) f.plant(LOOPS, planted); said.length = 0;
    const d = new KernelLoopDecisions(f.port([LOOPS]), LOOPS, () => true, diag);
    const r = await d.of('F7'); let wrote = 'ok';
    try { await d.decide('F8', { loop: 'no', why: 'made up', by: 'ferret', at: iso }); } catch (e) { wrote = 'REFUSED'; }
    console.log(`loops.json ${label.padEnd(24)} of(F7)=${typeof r === 'string' ? r : r ? r.loop : 'none'}; decide(F8) ${wrote}; file ${f.raw(LOOPS) === planted ? 'untouched' : planted === undefined ? 'created' : 'rewritten'}; said=${JSON.stringify(said).slice(0, 110)}`);
  }
} else console.log('loops.json: not declared in this tree: never read, never swept');
if (STUCK && existsSync(join(root, 'packages/plugins/warden/daemon/adapters/stuck-work.ts'))) {
  const { StateStuckWork } = (await import(join(root, 'packages/plugins/warden/daemon/adapters/stuck-work.ts'))) as any;
  const good = JSON.stringify({ format: 1, firstLook: iso, things: { 'task:F7': { since: iso, lead: iso, told: 'abc-123' } } });
  for (const [label, planted] of scen(good)) {
    const f = new MemoryStateFolder(); if (planted !== undefined) f.plant(STUCK, planted);
    const s = new StateStuckWork(f.port([STUCK])); const r = await s.read(); let wrote = 'ok';
    try { await s.write({ firstLook: iso, things: {} }); } catch { wrote = 'REFUSED'; }
    console.log(`stuck-work.json ${label.padEnd(24)} read=${r === undefined ? 'nothing (first look starts again)' : Object.keys(r.things).length + ' thing(s)'}; write ${wrote}; file ${f.raw(STUCK) === planted ? 'untouched' : planted === undefined ? 'created' : 'rewritten'}`);
  }
} else console.log('stuck-work.json: not declared in this tree: never read, never swept');
if (STOPS && existsSync(join(root, 'packages/plugins/warden/daemon/adapters/stops-store.ts'))) {
  const { StateStops } = (await import(join(root, 'packages/plugins/warden/daemon/adapters/stops-store.ts'))) as any;
  const pt = { number: 1, stop: { key: 'madeup:one', kind: 'stopped', by: 'madeup', at: iso, ferrets: [{ id: 'abc-123', name: 'madeup' }], sentence: 'made up stop', canDo: [] }, openedAt: iso, state: 'open', asked: [] };
  const good = JSON.stringify({ format: 1, next: 2, points: { '1': pt } });
  for (const [label, planted] of scen(good)) {
    const f = new MemoryStateFolder(); if (planted !== undefined) f.plant(STOPS, planted);
    const s = new StateStops(f.port([STOPS])); let r = ''; try { const v = (await s.read()) as any; r = v === undefined ? 'nothing' : `${Object.keys(v.points ?? {}).length} point(s)`; } catch (e: any) { r = 'THROWS: ' + String(e.message).slice(0, 90); }
    let wrote = 'ok'; try { await s.write({ format: 1, next: 3, points: {} } as any); } catch { wrote = 'REFUSED'; }
    console.log(`stops.json ${label.padEnd(24)} read=${r}; write ${wrote}; file ${f.raw(STOPS) === planted ? 'untouched' : planted === undefined ? 'created' : 'rewritten'}`);
  }
} else console.log('stops.json: not declared in this tree: never read, never swept');
// warden state.json with the new optional idleAlone key, by this tree's declared schema
if (WSTATE?.schema) {
  const base = { format: 1 } as any;
  for (const [label, doc] of [['plain', base], ['with idleAlone', { ...base, idleAlone: { 'abc-123': { episode: 'e1', pushedAt: iso } } }]] as Array<[string, any]>) {
    const r = WSTATE.schema.safeParse(doc);
    console.log(`warden state.json ${label}: ${r.success ? 'accepted' : 'REJECTED ' + JSON.stringify(r.error.issues).slice(0, 160)}${r.success ? ' ; keeps idleAlone: ' + ('idleAlone' in (r.data as any)) : ''}`);
  }
}
