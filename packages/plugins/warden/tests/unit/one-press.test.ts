/**
 * The one-press save (settings + login marks in one act): the order of writes, what the plan file says at every step, and what
 * a save that fails or is held reports. Red rows first: a refused file never reads as done, an unknown login writes nothing.
 */
import { describe, expect, test } from 'bun:test';
import type { OnePressPlanFile } from '../../contract/one-press.ts';
import {
  describe as sentence,
  effectOf,
  OnePressRefused,
  onePressSave,
  type OnePressDeps,
} from '../../daemon/lib/one-press.ts';

function rig(options: { marks?: Record<string, boolean>; failOn?: string; holdOn?: string } = {}) {
  const marks = new Map(Object.entries(options.marks ?? { alpha: false, beta: true, gamma: false }));
  const writes: string[] = [];
  const plans: OnePressPlanFile[] = [];
  const deps: OnePressDeps = {
    marks: async () => marks,
    setMark: async (id, allowed) => {
      writes.push(`${id}:${allowed ? 'on' : 'off'}`);
      if (options.failOn === id) throw new Error('refused by test');
      return { held: options.holdOn === id ? [`${id} waits for you`] : [] };
    },
    saveSettings: async () => {
      writes.push('settings');
      if (options.failOn === 'settings') throw new Error('refused by test');
      return { held: options.holdOn === 'settings' ? ['settings wait for you'] : [] };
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
    const { deps, writes, plans } = rig({ failOn: 'alpha' });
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
    expect(
      sentence({ startedAt: last.startedAt, files: last.steps, unfinished: true }),
    ).toBe('May be in effect: logins/alpha.yaml.');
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
