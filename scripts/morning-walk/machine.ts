/**
 * WALKER A, THE MACHINE HALF: S1, S2, S3, S4, S10, S12, S13, S15 on ONE compiled build, ONE command, one table.
 *   bun scripts/morning-walk/machine.ts [--only S1,S2] [--out <dir>]
 * Claude is a STAND-IN (scripts/morning-walk/standin.ts): every result says so.
 */
import { join } from 'node:path';
import { type Machine, type Phone, type Rig, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const only = arg('--only')?.split(',');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = arg('--out') ?? process.env.MW_OUT ?? join(process.env.HOME ?? '/tmp', 'morning-walk-out', stamp);
const wanted = (id: string): boolean => only === undefined || only.includes(id);

const bodyText = async (p: Phone): Promise<string> => flat(await p.page.locator('body').innerText().catch(() => ''));

async function s1(rig: Rig, m: Machine, phone: Phone, desk: Phone): Promise<void> {
  await rig.step('S1', 'START: fresh home, pair, unlock, first-run look, Paint default', async api => {
    for (const p of [phone, desk]) {
      await sleep(1500);
      await rig.shot(p, 'S1-first-run').then(f => api.picture(f));
      const root = await p.page.evaluate(() => {
        const r = document.documentElement;
        return { style: r.getAttribute('data-style'), palette: r.getAttribute('data-palette'), mode: r.getAttribute('data-mode'), theme: r.getAttribute('data-theme') };
      });
      api.seen(`[${p.tag}] root attributes ${JSON.stringify(root)}`);
      api.check(root.style === 'paint', `[${p.tag}] the default style is Paint (data-style=${root.style})`);
      const text = await bodyText(p);
      api.seen(`[${p.tag}] first screen text: ${text.slice(0, 200)}`);
      const problems = rig.takeProblems(p);
      api.check(problems.length === 0, `[${p.tag}] no console error and no failed request while pairing and unlocking${problems.length ? `: ${problems.slice(0, 6).join(' // ')}` : ''}`);
    }
    const ferrets = await rig.ferrets(m);
    api.seen(`machine lists ${ferrets.length} ferrets at first run`);
  });
}

await runWalk({ out, machines: ['Walk'] }, async rig => {
  const m = await rig.startMachine('Walk');
  const phone = await rig.openApp(m, 'phone');
  const desk = await rig.openApp(m, 'desktop');
  if (wanted('S1')) await s1(rig, m, phone, desk);
});
