import { describe, expect, test } from 'bun:test';
import { state as hostState } from '@ferretry/kernel/host';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { OwnerReach } from '../../../contract/v2/index.ts';
import { AsksRulesFile, RULES_ENDED_KEPT, RULES_IN_FORCE_MAX } from '../../../contract/rules.ts';
import type { RuleNotices } from '../../../daemon/lib/rules/notices.ts';
import { RuleRefusal, RulesService } from '../../../daemon/lib/rules/service.ts';

/** One ferret's rules over the kernel's in-memory state port; the clock moves only when a row moves it. */
const FERRET = 'lead';
const world = (
  over: {
    folder?: MemoryStateFolder;
    notices?: RuleNotices;
    holdsSecret?: (words: string) => Promise<boolean>;
    ownerSaid?: () => ((ferret: string) => Promise<readonly string[]>) | undefined;
    ownerReach?: (ferret: string) => Promise<OwnerReach>;
  } = {},
) => {
  const clock = { now: '2026-12-24T20:00:00.000Z' };
  const warned: string[] = [];
  const folder = over.folder ?? new MemoryStateFolder();
  const service = new RulesService({
    state: folder.port([AsksRulesFile]),
    now: () => clock.now,
    warn: message => void warned.push(message),
    ...(over.notices === undefined ? {} : { notices: over.notices }),
    ...(over.holdsSecret === undefined ? {} : { holdsSecret: over.holdsSecret }),
    ...(over.ownerSaid === undefined ? {} : { ownerSaid: over.ownerSaid }),
    ...(over.ownerReach === undefined ? {} : { ownerReach: over.ownerReach }),
  });
  return { service, clock, warned, folder };
};
const add = (words: string) => ({ action: 'add' as const, words });
const refused = async (run: Promise<unknown>): Promise<RuleRefusal> => {
  const error = await run.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(RuleRefusal);
  return error as RuleRefusal;
};

describe('a ferret’s own rules', () => {
  test('a rule is written, read back, and the same words again (spaces and capitals ignored) make nothing new', async () => {
    const { service } = world();
    expect((await service.read(FERRET, false)).inForce).toEqual([]);
    const first = await service.act(FERRET, 'ferret', add('Stop asking me before small fixes'));
    expect(first.rule).toMatchObject({ id: 'R1', writtenBy: 'ferret', source: 'ferret-note' });
    const again = await service.act(FERRET, 'ferret', add('  stop   ASKING me before small fixes '));
    expect(again).toMatchObject({ same: true, rule: { id: 'R1' } });
    expect((await service.read(FERRET, false)).inForce).toHaveLength(1);
  });

  test('words are cleaned to one line with no double quote; empty, too long, hidden and secret words are refused', async () => {
    const { service } = world({ holdsSecret: async words => words.includes('sk-made-up') });
    const done = await service.act(FERRET, 'ferret', add('say "hello"   twice'));
    expect(done.rule?.words).toBe("say 'hello' twice");
    expect((await refused(service.act(FERRET, 'ferret', add('   ')))).status).toBe(400);
    expect((await refused(service.act(FERRET, 'ferret', add('x'.repeat(2_000))))).message).toContain('one sentence');
    for (const words of ['two\nlines', 'zero\u200Bwidth', 'braille\u2800blank', 'no\u00A0break'])
      expect((await refused(service.act(FERRET, 'ferret', add(words)))).status).toBe(400);
    const secret = await refused(service.act(FERRET, 'ferret', add('use sk-made-up-1 always')));
    expect(secret.message).toContain('a rule cannot hold a key or secret');
    expect(secret.message).not.toContain('sk-made-up');
  });

  test('a secret check that fails refuses the rule and says so in the log', async () => {
    const { service, warned } = world({
      holdsSecret: async () => {
        throw new Error('the vault is locked');
      },
    });
    expect((await refused(service.act(FERRET, 'ferret', add('write plainly')))).status).toBe(400);
    expect(warned.join('')).toContain('the secret check failed');
  });

  test('replace ends the old rule and puts the new one in force; drop ends one without a successor; the ended are kept', async () => {
    const { service, clock } = world();
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    clock.now = '2026-12-24T20:05:00.000Z';
    const replaced = await service.act(FERRET, 'ferret', { action: 'replace', id: 'R1', words: 'ship on friday' });
    expect(replaced.rule).toMatchObject({ id: 'R2', words: 'ship on friday' });
    const dropped = await service.act(FERRET, 'ferret', { action: 'drop', id: 'R2' });
    expect(dropped.rule).toMatchObject({ id: 'R2', dropped: true, endedBy: 'ferret' });
    expect(dropped.inForce).toEqual([]);
    const all = await service.read(FERRET, true);
    expect(all.ended?.map(rule => [rule.id, rule.replacedBy, rule.dropped])).toEqual([
      ['R1', 'R2', undefined],
      ['R2', undefined, true],
    ]);
  });

  test('an id that is not in force is a 404; the 21st rule is a 409', async () => {
    const { service } = world();
    expect((await refused(service.act(FERRET, 'ferret', { action: 'drop', id: 'R9' }))).status).toBe(404);
    for (let at = 1; at <= RULES_IN_FORCE_MAX; at++)
      await service.act(FERRET, 'ferret', add(`rule number ${String(at)}`));
    const full = await refused(service.act(FERRET, 'ferret', add('one rule too many')));
    expect(full.status).toBe(409);
    expect(full.message).toContain(`${String(RULES_IN_FORCE_MAX)} rules are in force`);
  });

  test('a ferret in a loop is stopped at 20 changes in an hour (429), and may change again an hour later', async () => {
    const { service, clock } = world();
    for (let at = 1; at <= 20; at++) {
      await service.act(FERRET, 'ferret', add(`note number ${String(at)}`));
      await service.act(FERRET, 'ferret', { action: 'drop', id: `R${String(at)}` }).catch(() => undefined);
      if (at === 10) break;
    }
    const limited = await refused(service.act(FERRET, 'ferret', add('one more note')));
    expect(limited.status).toBe(429);
    expect(limited.message).toContain('20 times an hour');
    clock.now = '2026-12-24T21:30:00.000Z';
    expect((await service.act(FERRET, 'ferret', add('one more note'))).rule?.words).toBe('one more note');
  });

  test('only the newest ended rules are kept, every one in force stays', async () => {
    const { service, clock } = world();
    await service.act(FERRET, 'ferret', add('first words here'));
    let id = 'R1';
    for (let at = 0; at < RULES_ENDED_KEPT + 5; at++) {
      clock.now = new Date(Date.parse('2026-12-24T20:00:00.000Z') + (at + 1) * 3_700_000).toISOString();
      const done = await service.act(FERRET, 'ferret', {
        action: 'replace',
        id,
        words: `words number ${String(at)} now`,
      });
      id = done.rule?.id ?? id;
    }
    const all = await service.read(FERRET, true);
    expect(all.inForce).toHaveLength(1);
    expect(all.ended).toHaveLength(RULES_ENDED_KEPT);
  });
});

describe('where a rule’s words come from', () => {
  const said =
    (...messages: string[]) =>
    () =>
    async () =>
      messages;

  test('words that stand whole in a message the owner sent are the owner’s; others stay the ferret’s own note', async () => {
    const { service } = world({ ownerSaid: said('Stop asking me before small fixes.') });
    expect((await service.act(FERRET, 'ferret', add('stop asking me before small fixes'))).rule?.source).toBe(
      'owner-message',
    );
    expect((await service.act(FERRET, 'ferret', add('never delete anything'))).rule?.source).toBe('ferret-note');
  });

  test('no reader, a reader not there yet, or a reader that fails: nothing is confirmed (the failure is logged)', async () => {
    expect((await world().service.act(FERRET, 'ferret', add('stop asking me before small fixes'))).rule?.source).toBe(
      'ferret-note',
    );
    expect(
      (
        await world({ ownerSaid: () => undefined }).service.act(
          FERRET,
          'ferret',
          add('stop asking me before small fixes'),
        )
      ).rule?.source,
    ).toBe('ferret-note');
    const failing = world({
      ownerSaid: () => async () => {
        throw new Error('the queue is unreadable');
      },
    });
    expect((await failing.service.act(FERRET, 'ferret', add('stop asking me before small fixes'))).rule?.source).toBe(
      'ferret-note',
    );
    expect(failing.warned.join('')).toContain('could not be read');
  });

  test('a note the ferret wrote is raised to the owner’s word when the owner then says it: same id, nothing new', async () => {
    let heard: string[] = [];
    const { service } = world({ ownerSaid: () => async () => heard });
    const note = await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    expect(note.rule?.source).toBe('ferret-note');
    heard = ['Stop asking me before small fixes.'];
    const raised = await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    expect(raised).toMatchObject({ same: true, rule: { id: 'R1', source: 'owner-message' } });
    expect((await service.read(FERRET, false)).inForce[0]?.source).toBe('owner-message');
  });

  test('a rule in the owner’s words is replaced by a ferret only with newer words of the owner’s (409), and a ferret never touches the owner’s own rule (403)', async () => {
    let heard = ['Stop asking me before small fixes.'];
    const { service } = world({ ownerSaid: () => async () => heard });
    await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    const blocked = await refused(
      service.act(FERRET, 'ferret', { action: 'replace', id: 'R1', words: 'ask me about everything' }),
    );
    expect(blocked.status).toBe(409);
    heard = ['Stop asking me before small fixes.', 'Ask me about everything.'];
    const replaced = await service.act(FERRET, 'ferret', {
      action: 'replace',
      id: 'R1',
      words: 'ask me about everything',
    });
    expect(replaced.rule).toMatchObject({ id: 'R2', source: 'owner-message' });
    // the owner's change makes a rule the owner's: the ferret may not drop or replace it
    await service.act(FERRET, 'owner', {
      action: 'replace',
      id: 'R2',
      words: 'ask me before anything that costs money',
    });
    const forbidden = await refused(service.act(FERRET, 'ferret', { action: 'drop', id: 'R3' }));
    expect(forbidden.status).toBe(403);
    expect(forbidden.message).toContain('was set by the owner');
  });

  test('the owner adds nothing from here (403) but removes or changes a rule, and a changed rule is the owner’s word', async () => {
    const { service } = world();
    expect((await refused(service.act(FERRET, 'owner', add('not from here')))).status).toBe(403);
    await service.act(FERRET, 'ferret', add('write plainly'));
    const changed = await service.act(FERRET, 'owner', { action: 'replace', id: 'R1', words: 'write very plainly' });
    expect(changed.rule).toMatchObject({ id: 'R2', writtenBy: 'owner', source: 'owner-message' });
    const removed = await service.act(FERRET, 'owner', { action: 'drop', id: 'R2' });
    expect(removed.inForce).toEqual([]);
  });
});

describe('a ferret that works by itself writes its notes without a notice to the owner', () => {
  const alone: OwnerReach = { allowed: false, sentence: 'You work by yourself.', interactiveAbove: false };
  const sets = (reach: (ferret: string) => Promise<OwnerReach>, said: readonly string[] = []) => ({
    ownerReach: reach,
    ownerSaid: () => async () => said,
  });
  const recorded = () => {
    const toOwner: string[] = [];
    const notices: RuleNotices = {
      toFerret: async () => undefined,
      toOwner: async notice => void toOwner.push(notice.title),
    };
    return { notices, toOwner };
  };

  test('an Auto ferret that writes, replaces and drops its own note sends no notice; the change stands in its rules', async () => {
    const seen = recorded();
    const { service, clock } = world({ notices: seen.notices, ...sets(async () => alone) });
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    clock.now = '2026-12-24T20:01:00.000Z';
    await service.act(FERRET, 'ferret', { action: 'replace', id: 'R1', words: 'ship on friday' });
    clock.now = '2026-12-24T20:02:00.000Z';
    expect((await service.read(FERRET, false)).inForce.map(rule => rule.words)).toEqual(['ship on friday']);
    await service.act(FERRET, 'ferret', { action: 'drop', id: 'R2' });
    expect(seen.toOwner).toEqual([]);
    expect((await service.read(FERRET, true)).ended).toHaveLength(2);
  });

  test('an Auto ferret that drops a rule in the owner’s own words gives one notice (Ferretry tells the owner about HIS words)', async () => {
    const seen = recorded();
    const { service, clock } = world({
      notices: seen.notices,
      ...sets(async () => alone, ['Stop asking me before small fixes.']),
    });
    // an ADD is never told, whatever its source (its first message counts as the owner's words)
    await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    expect(seen.toOwner).toEqual([]);
    clock.now = '2026-12-24T20:01:00.000Z';
    await service.act(FERRET, 'ferret', { action: 'drop', id: 'R1' });
    expect(seen.toOwner).toEqual(['A ferret dropped a rule']);
  });

  test('an Auto ferret that replaces a rule in the owner’s own words gives one notice', async () => {
    const seen = recorded();
    const { service, clock } = world({
      notices: seen.notices,
      ...sets(async () => alone, ['Stop asking me before small fixes.', 'Ask me only before spending.']),
    });
    await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    clock.now = '2026-12-24T20:01:00.000Z';
    await service.act(FERRET, 'ferret', { action: 'replace', id: 'R1', words: 'ask me only before spending' });
    expect(seen.toOwner).toEqual(['A ferret changed a rule']);
  });

  test('an Interactive ferret that writes a note gives one notice, as before', async () => {
    const seen = recorded();
    const { service } = world({ notices: seen.notices, ...sets(async () => ({ allowed: true })) });
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    expect(seen.toOwner).toEqual(['A ferret wrote down a rule']);
  });

  test('a ferret that cannot be read, or whose reading throws, gives the notice: one too many hides nothing', async () => {
    for (const reach of [
      async (): Promise<OwnerReach> => ({ ...alone, unreadable: true }),
      async (): Promise<OwnerReach> => {
        throw new Error('the directory is down');
      },
    ]) {
      const seen = recorded();
      const { service, warned } = world({ notices: seen.notices, ownerReach: reach });
      await service.act(FERRET, 'ferret', add('ship on thursday'));
      expect(seen.toOwner).toEqual(['A ferret wrote down a rule']);
      expect(warned.length).toBeLessThanOrEqual(1);
    }
  });
});

describe('who is told', () => {
  const recorder = (fail = false) => {
    const toFerret: { text: string; sendId: string }[] = [];
    const toOwner: { title: string; body: string; key: string }[] = [];
    const notices: RuleNotices = {
      toFerret: async (_ferret, text, sendId) => {
        if (fail) throw new Error('the delivery is down');
        toFerret.push({ text, sendId });
      },
      toOwner: async notice => {
        if (fail) throw new Error('the agenda is down');
        toOwner.push({ title: notice.title, body: notice.body, key: notice.key });
      },
    };
    return { notices, toFerret, toOwner };
  };

  test('the owner gets one quiet notice of each change a ferret makes: added, replaced, dropped; the same words again tell nobody', async () => {
    const seen = recorder();
    const { service, clock } = world({ notices: seen.notices });
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    clock.now = '2026-12-24T20:01:00.000Z';
    await service.act(FERRET, 'ferret', { action: 'replace', id: 'R1', words: 'ship on friday' });
    clock.now = '2026-12-24T20:02:00.000Z';
    await service.act(FERRET, 'ferret', { action: 'drop', id: 'R2' });
    expect(seen.toOwner.map(notice => notice.title)).toEqual([
      'A ferret wrote down a rule',
      'A ferret changed a rule',
      'A ferret dropped a rule',
    ]);
    expect(new Set(seen.toOwner.map(notice => notice.key)).size).toBe(3);
    expect(seen.toFerret).toEqual([]);
  });

  test('the ferret is told at once when the owner removes or changes a rule, once per change', async () => {
    const seen = recorder();
    const { service } = world({ notices: seen.notices });
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    await service.act(FERRET, 'owner', { action: 'replace', id: 'R1', words: 'ship on friday' });
    await service.act(FERRET, 'owner', { action: 'drop', id: 'R2' });
    expect(seen.toFerret.map(sent => sent.text)).toEqual([
      'The owner changed your rule R1: "ship on thursday" is now R2: "ship on friday".',
      'The owner removed your rule R2: "ship on friday". It no longer holds.',
    ]);
    expect(seen.toFerret[0]?.sendId).toContain('rule:lead:R1:replace:');
  });

  test('a notice that fails is logged and the change stands', async () => {
    const seen = recorder(true);
    const { service, warned } = world({ notices: seen.notices });
    const done = await service.act(FERRET, 'ferret', add('ship on thursday'));
    expect(done.rule?.id).toBe('R1');
    expect(warned.join('')).toContain('a rule notice could not be delivered');
    expect((await service.read(FERRET, false)).inForce).toHaveLength(1);
  });
});

describe('a damaged or newer rules file, on the real kernel state port', () => {
  const home = '/fixture-rules';
  const path = `${home}/state/asks/rules/${FERRET}.json`;
  const real = (text?: string) => {
    const disk = hostState.createMemoryHostFs();
    if (text !== undefined) disk.seed(path, text);
    const port = hostState.createStatePort({ home, pluginId: 'asks', files: [AsksRulesFile], fs: disk });
    return new RulesService({ state: port, now: () => '2026-12-24T20:00:00.000Z' });
  };

  test('a cut file and a file of format 2 are said as damaged, never taken for no rules', async () => {
    for (const text of ['{"format":1,"last":3,"rules":[{"id":"R1"', '{"format":2,"last":0,"rules":[]}\n'])
      expect((await real(text).read(FERRET, false)).damaged).toContain('could not be read');
  });

  test('a file that is not there is no rules, and a good one is read', async () => {
    expect(await real().read(FERRET, false)).toEqual({ inForce: [] });
    const good =
      '{"format":1,"last":1,"rules":[{"id":"R1","words":"write plainly please","at":"2026-12-24T20:00:00.000Z","source":"ferret-note","writtenBy":"ferret"}]}\n';
    expect((await real(good).read(FERRET, false)).inForce).toHaveLength(1);
  });

  test('a change on a state port that refuses is a 503 with its sentence', async () => {
    const service = new RulesService({
      state: {
        read: async () => ({ ok: true, value: undefined }),
        version: async () => undefined,
        update: async () => ({ ok: false, error: { sentence: 'the disk is full' } }),
      } as never,
      now: () => '2026-12-24T20:00:00.000Z',
    });
    const failed = await refused(service.act(FERRET, 'ferret', add('write plainly')));
    expect(failed.status).toBe(503);
    expect(failed.message).toBe('the disk is full');
  });

  test('a state port that cannot say whether the file is there, and gives no value, reads as damaged', async () => {
    const service = new RulesService({
      state: {
        read: async () => ({ ok: true, value: undefined }),
        version: async () => {
          throw new Error('unreadable');
        },
        update: async () => ({ ok: true }),
      } as never,
      now: () => '2026-12-24T20:00:00.000Z',
    });
    expect((await service.read(FERRET, false)).damaged).toContain('could not be read');
  });
});
