/**
 * The one-press save (settings + login marks in one act): the order of writes, what the plan file says at every step, and what
 * a save that fails or is held reports. Red rows first: a refused file never reads as done, an unknown login writes nothing.
 */
import { describe, expect, test } from 'bun:test';
import type { OnePressPlanFile } from '../../contract/one-press.ts';
import {
  describe as sentence,
  effectOf,
  NotWritten,
  OnePressRefused,
  onePressSave,
  reportOf,
  resolveAgainst,
  type OnePressDeps,
} from '../../daemon/lib/one-press.ts';

function rig(
  options: {
    marks?: Record<string, boolean>;
    failOn?: string;
    holdOn?: string;
    /** The throw comes AFTER the file was written (the daemon wrote it, then the answer was lost). */
    landsThenThrows?: boolean;
    /** The throw says nothing was written. */
    knownNotWritten?: boolean;
    /** The live marks cannot be read when the write has thrown. */
    blind?: boolean;
  } = {},
) {
  const marks = new Map(Object.entries(options.marks ?? { alpha: false, beta: true, gamma: false }));
  const writes: string[] = [];
  const plans: OnePressPlanFile[] = [];
  const deps: OnePressDeps = {
    marks: async () => marks,
    setMark: async (id, allowed) => {
      writes.push(`${id}:${allowed ? 'on' : 'off'}`);
      if (options.failOn === id) {
        if (options.landsThenThrows === true) marks.set(id, allowed);
        throw options.knownNotWritten === true ? new NotWritten('refused by test') : new Error('refused by test');
      }
      marks.set(id, allowed);
      return { held: options.holdOn === id ? [`${id} waits for you`] : [] };
    },
    saveSettings: async () => {
      writes.push('settings');
      if (options.failOn === 'settings') throw new Error('refused by test');
      return { held: options.holdOn === 'settings' ? ['settings wait for you'] : [] };
    },
    sight: async step => {
      if (options.blind === true) throw new Error('cannot read the logins');
      if (step.kind !== 'mark' || step.id === undefined) return 'unknown';
      return marks.get(step.id) === (step.allowed === true) ? 'in-effect' : 'not-in-effect';
    },
    plans: {
      read: async () => plans.at(-1),
      write: async plan => {
        plans.push(structuredClone(plan));
      },
    },
    now: () => '2026-12-25T06:00:00.000Z',
  };
  return { deps, writes, plans };
}

describe('which marks a save changes', () => {
  test('marks already in the wanted state are dropped, so a repeat save writes nothing', async () => {
    const { deps } = rig();
    expect(await effectOf(deps, { allow: ['alpha', 'beta'], stop: ['gamma', 'beta'] })).toEqual({
      allow: ['alpha'],
      stop: ['beta'],
    });
  });

  test('a login this machine does not have refuses the whole save before any write, by name', async () => {
    const { deps, writes } = rig();
    const refused = await effectOf(deps, { allow: ['alpha', 'ghost'], stop: [] }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(OnePressRefused);
    expect((refused as OnePressRefused).code).toBe('login_unknown');
    expect((refused as OnePressRefused).message).toContain('"ghost"');
    expect(writes).toEqual([]);
  });
});

describe('the order and the plan', () => {
  test('marks taken away first, then the settings, then marks given: the tighter writes come before the looser', async () => {
    const { deps, writes, plans } = rig();
    const done = await onePressSave(deps, { stop: ['beta'], allow: ['alpha'] }, true);
    expect(writes).toEqual(['beta:off', 'settings', 'alpha:on']);
    expect(done.held).toEqual([]);
    expect(done.report.unfinished).toBe(false);
    expect(done.report.files.map(file => [file.file, file.status])).toEqual([
      ['logins/beta.yaml', 'done'],
      ['warden.yaml', 'done'],
      ['logins/alpha.yaml', 'done'],
    ]);
    // Every file was listed before the first write, and each was `running` on disk BEFORE its write.
    expect(plans[0]?.steps.map(step => step.status)).toEqual(['waiting', 'waiting', 'waiting']);
    expect(plans[1]?.steps.map(step => step.status)).toEqual(['running', 'waiting', 'waiting']);
  });

  test('a save with no settings writes only the marks', async () => {
    const { deps, writes } = rig();
    await onePressSave(deps, { stop: [], allow: ['alpha', 'gamma'] }, false);
    expect(writes).toEqual(['alpha:on', 'gamma:on']);
  });
});

describe('a file that does not land', () => {
  test('a refused mark stops the rest, is not reported as done, and the sentence says what is in effect and what is not', async () => {
    const { deps, writes, plans } = rig({ failOn: 'alpha', knownNotWritten: true });
    const refused = await onePressSave(deps, { stop: ['beta'], allow: ['alpha', 'gamma'] }, true).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(OnePressRefused);
    expect(writes).toEqual(['beta:off', 'settings', 'alpha:on']);
    const report = (refused as OnePressRefused).report;
    expect(report?.files.map(file => [file.file, file.status])).toEqual([
      ['logins/beta.yaml', 'done'],
      ['warden.yaml', 'done'],
      ['logins/alpha.yaml', 'failed'],
      ['logins/gamma.yaml', 'waiting'],
    ]);
    expect(report?.unfinished).toBe(true);
    expect((refused as OnePressRefused).message).toContain('logins/alpha.yaml was not saved');
    expect((refused as OnePressRefused).message).toContain('In effect: logins/beta.yaml, warden.yaml.');
    expect((refused as OnePressRefused).message).toContain('Not saved: logins/alpha.yaml, logins/gamma.yaml.');
    expect((refused as OnePressRefused).message).toContain('logins/alpha.yaml was not saved');
    expect(plans.at(-1)?.steps.map(step => step.status)).toEqual(['done', 'done', 'failed', 'waiting']);
  });

  test('a daemon that ends inside a write leaves that file `running`: the report calls it "may be in effect", never done', async () => {
    const { deps, plans } = rig();
    const ended: OnePressDeps = {
      ...deps,
      setMark: () => new Promise<never>(() => undefined),
    };
    void onePressSave(ended, { stop: [], allow: ['alpha'] }, false);
    await new Promise(resolve => setTimeout(resolve, 10));
    const last = plans.at(-1) as OnePressPlanFile;
    expect(last.steps.map(step => step.status)).toEqual(['running']);
    expect(sentence({ startedAt: last.startedAt, files: last.steps, unfinished: true })).toBe(
      'May be in effect: logins/alpha.yaml.',
    );
  });

  test('a file the machine holds for the owner is reported held, not done, and the others still land', async () => {
    const { deps, writes } = rig({ holdOn: 'alpha' });
    const done = await onePressSave(deps, { stop: [], allow: ['alpha', 'gamma'] }, true);
    expect(writes).toEqual(['settings', 'alpha:on', 'gamma:on']);
    expect(done.held).toEqual(['alpha waits for you']);
    expect(done.report.files.map(file => file.status)).toEqual(['done', 'held', 'done']);
    expect(done.report.unfinished).toBe(false);
  });
});

describe('a write that throws is never read as "not saved" by guess (dominik, a)', () => {
  test('an error with no word on whether the file landed is looked up in the live state: the mark IS there, so it reads in effect', async () => {
    const { deps } = rig({ failOn: 'alpha', landsThenThrows: true });
    const refused = (await onePressSave(deps, { stop: [], allow: ['alpha'] }, false).catch(
      (e: unknown) => e,
    )) as OnePressRefused;
    expect(refused.report?.files.map(file => file.status)).toEqual(['done']);
    expect(refused.message).toContain('logins/alpha.yaml was saved, but the write ended with an error');
  });

  test('an error and a live state that says "not there" reads not saved', async () => {
    const { deps } = rig({ failOn: 'alpha' });
    const refused = (await onePressSave(deps, { stop: [], allow: ['alpha'] }, false).catch(
      (e: unknown) => e,
    )) as OnePressRefused;
    expect(refused.report?.files.map(file => file.status)).toEqual(['failed']);
  });

  test('an error and a live state that cannot be read leaves the file "may be in effect", never "not saved"', async () => {
    const { deps } = rig({ failOn: 'alpha', blind: true });
    const refused = (await onePressSave(deps, { stop: [], allow: ['alpha'] }, false).catch(
      (e: unknown) => e,
    )) as OnePressRefused;
    expect(refused.report?.files.map(file => file.status)).toEqual(['running']);
    expect(refused.message).toContain('may be in effect');
    expect(refused.message).not.toContain('was not saved');
    expect(refused.report?.unfinished).toBe(true);
  });

  test('a settings write that threw is "may be in effect": its file cannot be compared', async () => {
    const { deps } = rig({ failOn: 'settings' });
    const refused = (await onePressSave(deps, { stop: [], allow: ['alpha'] }, true).catch(
      (e: unknown) => e,
    )) as OnePressRefused;
    expect(refused.report?.files.map(file => [file.file, file.status])).toEqual([
      ['warden.yaml', 'running'],
      ['logins/alpha.yaml', 'waiting'],
    ]);
  });
});

describe('"unfinished" is read against the live marks (dominik, b)', () => {
  const plan = (statuses: readonly ('waiting' | 'running' | 'done' | 'held' | 'failed')[]): OnePressPlanFile => ({
    format: 1,
    startedAt: '2026-12-25T06:00:00.000Z',
    steps: [
      { file: 'warden.yaml', kind: 'settings', status: statuses[0] ?? 'done' },
      { file: 'logins/alpha.yaml', kind: 'mark', id: 'alpha', allowed: true, status: statuses[1] ?? 'waiting' },
      { file: 'logins/gamma.yaml', kind: 'mark', id: 'gamma', allowed: true, status: statuses[2] ?? 'waiting' },
    ],
  });

  test('the daemon ended between the files: warden.yaml landed, the marks never did, and the page says exactly that', async () => {
    const report = reportOf(await resolveAgainst(plan(['done', 'waiting', 'waiting']), async () => 'not-in-effect'));
    expect(report.unfinished).toBe(true);
    expect(sentence(report)).toBe('In effect: warden.yaml. Not saved: logins/alpha.yaml, logins/gamma.yaml.');
  });

  test('a mark left "running" is looked up: the live file says it is there, so it is in effect and nothing is unfinished', async () => {
    const resolved = await resolveAgainst(plan(['done', 'running', 'done']), async step =>
      step.id === 'alpha' ? 'in-effect' : 'unknown',
    );
    expect(resolved.steps.map(step => step.status)).toEqual(['done', 'done', 'done']);
    expect(reportOf(resolved).unfinished).toBe(false);
  });

  test('a mark left "running" whose live file does not carry it is not in effect; the settings file stays "may be in effect"', async () => {
    const resolved = await resolveAgainst(plan(['running', 'running', 'waiting']), async step =>
      step.kind === 'mark' ? 'not-in-effect' : 'unknown',
    );
    expect(resolved.steps.map(step => step.status)).toEqual(['running', 'failed', 'waiting']);
    expect(reportOf(resolved).unfinished).toBe(true);
  });

  test('a save of which NOTHING landed leaves nothing half done: it was answered when it failed', () => {
    expect(reportOf(plan(['failed', 'waiting', 'waiting'])).unfinished).toBe(false);
  });
});
