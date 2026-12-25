/** Throwaway: what the real fy says for a command of a plugin that is off (bela, hand E). Prints OFFCMD lines. */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(240_000);
const runs: { name: string; text: string; commands: string[][] }[] = [
  { name: 'agenda off', text: 'work: on\nplugins:\n  agenda: off\n', commands: [['agenda'], ['agenda', 'list'], ['agenda', 'add', '--help'], ['topic'], ['task', 'list']] },
  { name: 'board off', text: 'work: on\nplugins:\n  board: off\n', commands: [['task'], ['task', 'list'], ['task', 'new', 'x', '--kind', 'feature', '--ask', 'y', '--ask-source', 'the owner'], ['agenda'], ['agenda', 'list']] },
];
const daemons: RealDaemon[] = [];
afterAll(async () => { for (const d of daemons) await d.dispose().catch(() => undefined); });
describe('commands of a plugin that is off', () => {
  for (const run of runs) {
    it(run.name, async () => {
      const daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: run.text });
      daemons.push(daemon);
      for (const argv of run.commands) {
        const r = await daemon.fy('owner', argv);
        console.log(`OFFCMD ${run.name} | fy ${argv.join(' ')} | code=${String(r.code)} | out=${r.out.replace(/\s+/gu, ' ').slice(0, 260)} | err=${r.err.replace(/\s+/gu, ' ').slice(0, 260)}`);
      }
      expect(true).toBe(true);
    });
  }
});
