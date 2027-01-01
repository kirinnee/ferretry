import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { state as hostState } from '@ferretry/kernel/host';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  AsksRulesFile,
  RULE_MAX_CHARACTERS,
  RULE_MOVED_CODE,
  RULES_ENDED_KEPT,
  RULES_IN_FORCE_MAX,
} from '../../../contract/rules.ts';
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
  });
  return { service, clock, warned, folder };
};
const add = (words: string) => ({ action: 'add' as const, words });
const approve = (...ids: string[]) => ({ action: 'approve' as const, ids });
const replace = (id: string, words: string) => ({ action: 'replace' as const, id, words });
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
    expect(await service.read(FERRET, false)).toEqual({ inForce: [], waiting: [] });
    const first = await service.act(FERRET, 'ferret', add('Stop asking me before small fixes'));
    expect(first.rule).toMatchObject({ id: 'R1', writtenBy: 'ferret', source: 'ferret-note' });
    const again = await service.act(FERRET, 'ferret', add('  stop   ASKING me before small fixes '));
    expect(again).toMatchObject({ same: true, rule: { id: 'R1' } });
    expect((await service.read(FERRET, false)).waiting).toHaveLength(1);
  });

  test('words are cleaned to one line with no double quote; empty, too long, hidden and secret words are refused', async () => {
    const { service } = world({ holdsSecret: async words => words.includes('sk-made-up') });
    const done = await service.act(FERRET, 'ferret', add('say "hello"   twice'));
    expect(done.rule?.words).toBe("say 'hello' twice");
    expect((await refused(service.act(FERRET, 'ferret', add('   ')))).status).toBe(400);
    expect((await refused(service.act(FERRET, 'ferret', add('x'.repeat(RULE_MAX_CHARACTERS + 1))))).message).toContain(
      'one plain line',
    );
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

  test('replace ends a rule that waits at once; drop ends one without a successor; the ended are kept', async () => {
    const { service, clock } = world();
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    clock.now = '2026-12-24T20:05:00.000Z';
    const replaced = await service.act(FERRET, 'ferret', { action: 'replace', id: 'R1', words: 'ship on friday' });
    expect(replaced.rule).toMatchObject({ id: 'R2', words: 'ship on friday' });
    const dropped = await service.act(FERRET, 'ferret', { action: 'drop', id: 'R2' });
    expect(dropped.rule).toMatchObject({ id: 'R2', dropped: true, endedBy: 'ferret' });
    expect([dropped.inForce, dropped.waiting]).toEqual([[], []]);
    const all = await service.read(FERRET, true);
    expect(all.ended?.map(rule => [rule.id, rule.replacedBy, rule.dropped])).toEqual([
      ['R1', 'R2', undefined],
      ['R2', undefined, true],
    ]);
  });

  test('an id that is not there is a 404; the 201st rule is a 409, also as a change that would stand beside the rule in force', async () => {
    const { service } = world();
    expect((await refused(service.act(FERRET, 'ferret', { action: 'drop', id: 'R9' }))).status).toBe(404);
    for (let at = 1; at <= RULES_IN_FORCE_MAX; at++)
      await service.act(FERRET, 'ferret', add(`rule number ${String(at)}`));
    const full = await refused(service.act(FERRET, 'ferret', add('one rule too many')));
    expect(full.status).toBe(409);
    expect(full.message).toContain(`${String(RULES_IN_FORCE_MAX)} rules are kept already`);
    expect((await service.act(FERRET, 'ferret', replace('R2', 'one that waits changes its words'))).rule?.id).toBe(
      'R201',
    );
    await service.act(FERRET, 'owner', approve('R1'));
    expect((await refused(service.act(FERRET, 'ferret', replace('R1', 'one beside it')))).status).toBe(409);
  });

  test('no count of changes in an hour stops a ferret: sixty changes in the same minute all stand', async () => {
    const { service } = world();
    for (let at = 1; at <= 30; at++) {
      await service.act(FERRET, 'ferret', add(`note number ${String(at)}`));
      await service.act(FERRET, 'ferret', { action: 'drop', id: `R${String(at)}` });
    }
    expect((await service.act(FERRET, 'ferret', add('one more note'))).rule?.words).toBe('one more note');
    const all = await service.read(FERRET, true);
    expect(all.waiting.map(rule => rule.words)).toEqual(['one more note']);
    expect(all.ended).toHaveLength(30);
  });

  test('a rule of 2,000 characters is kept whole, one of 2,001 is refused with the sentence that names the number', async () => {
    const { service } = world();
    const whole = await service.act(FERRET, 'ferret', add('x'.repeat(RULE_MAX_CHARACTERS)));
    expect(whole.rule?.words).toHaveLength(2000);
    const long = await refused(service.act(FERRET, 'ferret', add('x'.repeat(RULE_MAX_CHARACTERS + 1))));
    expect(long.status).toBe(400);
    expect(long.message).toContain('2000 characters at most');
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
    expect(all.waiting).toHaveLength(1);
    expect(all.ended).toHaveLength(RULES_ENDED_KEPT);
  });
});

describe('the owner’s yes', () => {
  const ids = (rules: readonly { id: string }[]) => rules.map(rule => rule.id);
  const now = async (service: RulesService) => {
    const read = await service.read(FERRET, false);
    return { inForce: ids(read.inForce), waiting: ids(read.waiting) };
  };

  test('what a ferret writes down waits, also in the owner’s own words; only the owner says yes, and then it holds', async () => {
    const { service, clock } = world({ ownerSaid: () => async () => ['Stop asking me before small fixes.'] });
    const said = await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    expect(said.rule).toMatchObject({ id: 'R1', source: 'owner-message' });
    expect(said.rule?.approvedAt).toBeUndefined();
    expect(await now(service)).toEqual({ inForce: [], waiting: ['R1'] });
    const own = await refused(service.act(FERRET, 'ferret', approve('R1')));
    expect([own.status, own.message]).toEqual([403, 'only the owner says yes to a rule']);
    clock.now = '2026-12-24T21:00:00.000Z';
    const done = await service.act(FERRET, 'owner', approve('R1'));
    expect(done.inForce[0]).toMatchObject({ id: 'R1', approvedAt: '2026-12-24T21:00:00.000Z', writtenBy: 'ferret' });
    expect(done.waiting).toEqual([]);
  });

  test('a yes to several is a yes to all of them or to none; the same yes again changes nothing', async () => {
    const { service } = world();
    for (const words of ['one rule here', 'two rules here', 'three rules here'])
      await service.act(FERRET, 'ferret', add(words));
    await service.act(FERRET, 'ferret', replace('R2', 'two rules, in other words'));
    const moved = await refused(service.act(FERRET, 'owner', approve('R1', 'R2')));
    expect([moved.status, moved.code]).toEqual([409, RULE_MOVED_CODE]);
    expect(await now(service)).toEqual({ inForce: [], waiting: ['R1', 'R3', 'R4'] });
    await service.act(FERRET, 'owner', approve('R1', 'R4'));
    expect(await now(service)).toEqual({ inForce: ['R1', 'R4'], waiting: ['R3'] });
    expect((await service.act(FERRET, 'owner', approve('R4', 'R1'))).same).toBe(true);
    expect((await refused(world().service.act(FERRET, 'owner', approve('R1')))).status).toBe(409);
  });

  test('a ferret’s new words for a rule in force wait beside it, the newest only, and take its place with the yes', async () => {
    const { service } = world();
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    await service.act(FERRET, 'owner', approve('R1'));
    await service.act(FERRET, 'ferret', replace('R1', 'ship on friday'));
    const newer = await service.act(FERRET, 'ferret', replace('R1', 'ship on monday'));
    expect(newer.rule).toMatchObject({ id: 'R3', replaces: 'R1' });
    expect(await now(service)).toEqual({ inForce: ['R1'], waiting: ['R3'] });
    const reworded = await service.act(FERRET, 'ferret', replace('R3', 'ship on a monday'));
    expect(reworded.rule).toMatchObject({ id: 'R4', replaces: 'R1' });
    await service.act(FERRET, 'owner', approve('R4'));
    expect(await now(service)).toEqual({ inForce: ['R4'], waiting: [] });
    const old = (await service.read(FERRET, true)).ended?.find(rule => rule.id === 'R1');
    expect(old).toMatchObject({ replacedBy: 'R4', endedBy: 'owner' });
  });

  test('a ferret may put new words to a rule the owner set: they wait, and the owner’s rule holds', async () => {
    const { service } = world();
    await service.act(FERRET, 'ferret', add('write plainly'));
    await service.act(FERRET, 'owner', replace('R1', 'write very plainly'));
    await service.act(FERRET, 'ferret', replace('R2', 'write plainly and short'));
    expect(await now(service)).toEqual({ inForce: ['R2'], waiting: ['R3'] });
  });

  test('the owner’s own words hold at once: over a rule that waits and the one it would replace, and over one a ferret asks to change', async () => {
    const { service } = world();
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    await service.act(FERRET, 'owner', approve('R1'));
    await service.act(FERRET, 'ferret', replace('R1', 'ship on friday'));
    await service.act(FERRET, 'owner', replace('R2', 'ship on a friday morning'));
    expect(await now(service)).toEqual({ inForce: ['R3'], waiting: [] });
    await service.act(FERRET, 'ferret', replace('R3', 'ship on sunday'));
    const changed = await service.act(FERRET, 'owner', replace('R3', 'ship on a friday at noon'));
    expect(changed.waiting).toMatchObject([{ id: 'R4', replaces: 'R5' }]);
    await service.act(FERRET, 'owner', approve('R4'));
    expect(await now(service)).toEqual({ inForce: ['R4'], waiting: [] });
  });

  test('a yes that cannot be written is a 503 with its sentence', async () => {
    const answers: unknown[] = [{ ok: false, error: { sentence: 'the disk is full' } }, { ok: true }];
    const service = new RulesService({
      state: { update: async () => answers.shift() } as never,
      now: () => '2026-12-24T20:00:00.000Z',
    });
    const full = await refused(service.act(FERRET, 'owner', approve('R1')));
    expect([full.status, full.message]).toEqual([503, 'the disk is full']);
    expect((await refused(service.act(FERRET, 'owner', approve('R1')))).status).toBe(503);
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

  test('a note the ferret wrote says that the owner said it once they do: same id, nothing new, and it still waits', async () => {
    let heard: string[] = [];
    const { service } = world({ ownerSaid: () => async () => heard });
    const note = await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    expect(note.rule?.source).toBe('ferret-note');
    heard = ['Stop asking me before small fixes.'];
    const raised = await service.act(FERRET, 'ferret', add('stop asking me before small fixes'));
    expect(raised).toMatchObject({ same: true, rule: { id: 'R1', source: 'owner-message' } });
    expect((await service.read(FERRET, false)).waiting[0]?.source).toBe('owner-message');
  });

  test('a ferret never drops a rule the owner set (403)', async () => {
    const { service } = world();
    await service.act(FERRET, 'ferret', add('ask me about everything'));
    await service.act(FERRET, 'owner', replace('R1', 'ask me before anything that costs money'));
    const forbidden = await refused(service.act(FERRET, 'ferret', { action: 'drop', id: 'R2' }));
    expect(forbidden.status).toBe(403);
    expect(forbidden.message).toContain('was set by the owner');
  });

  test('the owner adds nothing from here (403) but removes or changes a rule, and a changed rule is the owner’s word', async () => {
    const { service } = world();
    expect((await refused(service.act(FERRET, 'owner', add('not from here')))).status).toBe(403);
    await service.act(FERRET, 'ferret', add('write plainly'));
    const changed = await service.act(FERRET, 'owner', { action: 'replace', id: 'R1', words: 'write very plainly' });
    expect(changed.rule).toMatchObject({ id: 'R2', writtenBy: 'owner', source: 'owner-message' });
    expect(changed.inForce.map(rule => rule.id)).toEqual(['R2']);
    const removed = await service.act(FERRET, 'owner', { action: 'drop', id: 'R2' });
    expect(removed.inForce).toEqual([]);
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

  test('the ferret is told once of the owner’s yes, and a yes that changed nothing tells nobody', async () => {
    const seen = recorder();
    const { service, warned } = world({ notices: seen.notices });
    await service.act(FERRET, 'ferret', add('ship on thursday'));
    await service.act(FERRET, 'owner', approve('R1'));
    await service.act(FERRET, 'owner', approve('R1'));
    expect(seen.toFerret).toEqual([
      {
        text: 'The owner approved your rule R1: "ship on thursday". It holds from now on.',
        sendId: 'rule:lead:R1:approve:2026-12-24T20:00:00.000Z',
      },
    ]);
    expect(warned).toEqual([]);
  });

  test('a notice that fails is logged and the change stands', async () => {
    const seen = recorder(true);
    const { service, warned } = world({ notices: seen.notices });
    const done = await service.act(FERRET, 'ferret', add('ship on thursday'));
    expect(done.rule?.id).toBe('R1');
    expect(warned.join('')).toContain('a rule notice could not be delivered');
    expect((await service.act(FERRET, 'owner', approve('R1'))).inForce).toHaveLength(1);
    expect(warned).toHaveLength(2);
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

  test('a cut file, one of a newer format and one two formats old are said as damaged, never taken for no rules', async () => {
    for (const text of [
      '{"format":2,"last":3,"rules":[{"id":"R1"',
      '{"format":4,"last":0,"rules":[]}\n',
      '{"format":1,"last":0,"rules":[]}\n',
    ])
      expect((await real(text).read(FERRET, false)).damaged).toContain('could not be read');
  });

  test('a file that is not there is no rules, and a good one is read', async () => {
    expect(await real().read(FERRET, false)).toEqual({ inForce: [], waiting: [] });
    const good =
      '{"format":2,"last":1,"rules":[{"id":"R1","words":"write plainly please","at":"2026-12-24T20:00:00.000Z","source":"ferret-note","writtenBy":"ferret"}]}\n';
    // A file a format 2 release wrote is stepped to format 3 on its first read, and one of format 3 is read as it is.
    expect((await real(good).read(FERRET, false)).waiting).toHaveLength(1);
    expect((await real(good.replace('"format":2', '"format":3')).read(FERRET, false)).waiting).toHaveLength(1);
  });

  test('the bytes a format 2 release wrote (tests/fixtures/upgrade/rules.v2.json) open through the step with the rule in force and the one it replaced', async () => {
    const bytes = readFileSync(new URL('../../fixtures/upgrade/rules.v2.json', import.meta.url), 'utf8');
    const read = await real(bytes).read(FERRET, true);
    expect(read.inForce.map(rule => rule.id)).toEqual(['R2']);
    expect(read.ended?.map(rule => rule.id)).toEqual(['R1']);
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
