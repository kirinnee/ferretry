/** Throwaway probe (never in a PR): what works on ONE port while the rules file is damaged, then mended, then moved away. Made-up words. */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import { state as hostState } from '@ferretry/kernel/host';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { RulesService, RuleRefusal } from '../../../daemon/lib/rules/service.ts';

const ME = 'f-me' as FerretId;
const home = '/probe-rules';
const path = `${home}/state/asks/rules/${ME}.json`;
const GOOD =
  '{"format":1,"last":1,"rules":[{"id":"R1","words":"write plainly please","at":"2026-12-24T20:00:00.000Z","source":"ferret-note","writtenBy":"ferret"}]}\n';
const CUT = '{"format":1,"last":3,"rules":[{"id":"R1"';

const out = (label: string, value: unknown): void => console.log(`PROBE ${label} ${JSON.stringify(value)}`);
const attempt = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    return { ok: await run() };
  } catch (error) {
    return error instanceof RuleRefusal ? { refused: error.status, message: error.message } : { threw: String(error) };
  }
};

describe('rules file damaged: what works', () => {
  for (const [label, damage] of [['cut', CUT], ['newer', '{"format":2,"last":0,"rules":[]}\n']] as const) {
    test(`${label} file, one port, no restart`, async () => {
      const disk = hostState.createMemoryHostFs();
      disk.seed(path, damage);
      const port = hostState.createStatePort({ home, pluginId: 'asks', files: [AsksRulesFile], fs: disk });
      const service = new RulesService({ state: port, now: () => new Date().toISOString() });
      out(`${label}.read`, await service.read(ME, false));
      out(`${label}.owner.drop R1`, await attempt(() => service.act(ME, 'owner', { action: 'drop', id: 'R1' })));
      out(`${label}.owner.replace R1`, await attempt(() => service.act(ME, 'owner', { action: 'replace', id: 'R1', words: 'new words please' })));
      out(`${label}.ferret.add`, await attempt(() => service.act(ME, 'ferret', { action: 'add', words: 'be brief' })));
      out(`${label}.file after refused acts is untouched`, disk.snapshot().get(path) === damage);
      // MEND: put a good file there, same port, no restart
      disk.seed(path, GOOD);
      out(`${label}.mended.read`, await service.read(ME, false));
      out(`${label}.mended.owner.replace R1`, await attempt(() => service.act(ME, 'owner', { action: 'replace', id: 'R1', words: 'new words please' })));
    });
    test(`${label} file moved away, one port, no restart`, async () => {
      const disk = hostState.createMemoryHostFs();
      disk.seed(path, damage);
      const port = hostState.createStatePort({ home, pluginId: 'asks', files: [AsksRulesFile], fs: disk });
      const service = new RulesService({ state: port, now: () => new Date().toISOString() });
      out(`${label}.away.before`, await service.read(ME, false));
      await disk.remove(path);
      out(`${label}.away.read`, await service.read(ME, false));
      out(`${label}.away.ferret.add`, await attempt(() => service.act(ME, 'ferret', { action: 'add', words: 'be brief' })));
      out(`${label}.away.read after add`, await service.read(ME, false));
      expect(true).toBe(true);
    });
  }
});
