/** The question at Ask me: what is shown, what a yes is worth, and everything that takes it away. */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import { answerTone } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { askedRows, GhAsksState, GhRunRequestSchema, rulesOnceAsked, START_RULES } from '../../contract/index.ts';
import { hashOf } from '../../daemon/features/gh-ask/book.ts';
import { AskPasses } from '../../daemon/features/gh-ask/passes.ts';
import { block, code, commandText } from '../../daemon/features/gh-ask/text.ts';
import { ACCOUNT, ALLOW, MAIN, NEXT, NO, world } from '../support/gh-ask-world.ts';

const RELEASE = ['release', 'create', 'v2', '--notes', 'New things'];
const HOUR = 3_600_000;
const MINUTE = 60_000;

describe('an item of the same ferret that waits for the owner too', () => {
  test('is named once, with the first answer, and with the number of the question', async () => {
    const w = world();
    const asked: string[] = [];
    Object.assign(w.view, {
      besideItem: async (ferret: string, request: string) => {
        asked.push(`${ferret} ${request}`);
        return 'Your item A5 waits too.';
      },
    });
    expect(await w.gh(RELEASE)).toEqual({
      refused: expect.stringMatching(/^Still waiting.* Your item A5 waits too\.$/u),
    });
    const again = (await w.gh(RELEASE)) as { refused: string };
    expect(again.refused).toStartWith('Still waiting');
    expect(again.refused).not.toContain('A5');
    expect(asked).toEqual([`willow ${w.last()?.id}`]);
  });

  test('that cannot be read is no reason for the question to fail', async () => {
    const w = world();
    Object.assign(w.view, { besideItem: async () => Promise.reject(new Error('busy')) });
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.open()).toHaveLength(1);
  });
});

describe('a yes lets exactly the command through that was shown, once', () => {
  /** Every command that can be asked, and what is sent after the yes. */
  const COMMANDS: readonly (readonly [readonly string[], readonly string[]])[] = [
    [RELEASE, ['release', 'create', '-R', 'acme/app', 'v2', '--notes', 'New things', '--target', MAIN]],
    [
      ['release', 'edit', 'v1', '--title', 'Second'],
      ['release', 'edit', '-R', 'acme/app', 'v1', '--title', 'Second'],
    ],
    [
      ['release', 'delete', 'v1', '--yes', '--cleanup-tag'],
      ['release', 'delete', '-R', 'acme/app', 'v1', '--yes', '--cleanup-tag'],
    ],
    [
      ['release', 'delete-asset', 'v1', 'app.zip', '-y'],
      ['release', 'delete-asset', '-R', 'acme/app', 'v1', 'app.zip', '-y'],
    ],
    [
      ['workflow', 'run', 'release.yml', '-f', 'kind=full', '-f', 'dry=no'],
      ['workflow', 'run', '-R', 'acme/app', 'release.yml', '-f', 'kind=full', '-f', 'dry=no', '--ref', 'main'],
    ],
    [
      ['workflow', 'enable', 'release.yml'],
      ['workflow', 'enable', '-R', 'acme/app', 'release.yml'],
    ],
    [
      ['workflow', 'disable', 'release.yml'],
      ['workflow', 'disable', '-R', 'acme/app', 'release.yml'],
    ],
    [
      ['variable', 'set', 'REGION', '--body', 'east'],
      ['variable', 'set', '-R', 'acme/app', 'REGION', '--body', 'east'],
    ],
    [
      ['variable', 'delete', 'REGION'],
      ['variable', 'delete', '-R', 'acme/app', 'REGION'],
    ],
    [
      ['secret', 'delete', 'KEY'],
      ['secret', 'delete', '-R', 'acme/app', 'KEY'],
    ],
    [
      ['label', 'delete', 'bug', '--yes'],
      ['label', 'delete', '-R', 'acme/app', 'bug', '--yes'],
    ],
    // `gh` deletes no label without it: it is added, shown and sent.
    [
      ['label', 'delete', 'bug'],
      ['label', 'delete', '-R', 'acme/app', 'bug', '--yes'],
    ],
    [
      ['issue', 'delete', '12', '--yes'],
      ['issue', 'delete', '-R', 'acme/app', '12', '--yes'],
    ],
  ];

  for (const [argv, final] of COMMANDS)
    test(`gh ${argv.slice(0, 2).join(' ')}: asked, allowed, sent once; asked again for the next`, async () => {
      const w = world();
      expect(await w.gh(argv)).toEqual({ refused: expect.stringContaining('Still waiting') });
      expect(w.sent).toEqual([]);
      const ask = w.last();
      expect(ask).toMatchObject({ type: 'choice', state: 'open', about: { kind: 'ferret', ref: 'willow' } });
      expect(ask?.title).toStartWith('Willow wants to ');
      checkNoticeWords({ title: ask?.title as string, why: ask?.why as string });
      // Shown = sent: every word of the final command stands in the question.
      for (const word of final) expect(ask?.why, word).toContain(word);
      expect(ask?.why).toContain('`@octo`');
      await w.answer(ask?.id as string, ALLOW);
      expect(await w.gh(argv)).toEqual({ exitCode: 0, stdout: 'done', stderr: '' });
      expect(w.sent).toEqual([final]);
      expect(w.audits.at(-1)).toMatchObject({
        outcome: 'succeeded',
        detail: { command: argv.slice(0, 2).join(' '), consent: 'owner-yes', consentRef: ask?.id },
      });
      expect(await w.gh(argv)).toEqual({ refused: expect.stringContaining('Still waiting') });
      expect(w.sent).toHaveLength(1);
      expect(w.last()?.id).not.toBe(ask?.id as never);
    });

  test('the row at On sends without a question, at Off it is refused, and an unknown flag is refused at each', async () => {
    const on = world({ release: 'on', workflow: 'on', variable: 'on' });
    for (const [argv] of COMMANDS.filter(([argv]) =>
      ['create', 'edit', 'run', 'enable', 'set'].includes(argv[1] as string),
    ))
      expect(await on.gh(argv), argv.join(' ')).toMatchObject({ exitCode: 0 });
    expect(on.store.asks.size).toBe(0);
    for (const acts of [{ release: 'on' }, { release: 'ask' }] as const) {
      const w = world(acts);
      for (const flag of ['--web', '--discussion', '--notes-file=x'])
        expect(await w.gh([...RELEASE, flag]), flag).toHaveProperty('refused');
      expect(w.store.asks.size + w.sent.length).toBe(0);
    }
    const off = world({ release: 'off', delete: 'off' });
    expect(await off.gh(RELEASE)).toEqual({ refused: expect.stringContaining('is not open to ferrets') });
    expect(await off.gh(['label', 'delete', 'bug'])).toHaveProperty('refused');
    expect(off.store.asks.size + off.sent.length).toBe(0);
  });

  test('the person’s own gh is asked nothing: the rows are for ferrets', async () => {
    const w = world();
    expect(await w.gh(RELEASE, null)).toHaveProperty('refused');
    expect(w.store.asks.size).toBe(0);
  });

  test('a yes that comes while the command still waits is taken in that same call, and the ferret is told nothing twice', async () => {
    const w = world();
    const running = w.gh(RELEASE);
    while (w.last() === undefined) await new Promise(next => setImmediate(next));
    await w.answer(w.last()?.id as string, ALLOW);
    expect(await running).toMatchObject({ exitCode: 0 });
    await w.settle();
    expect(w.told).toEqual([]);
    expect(w.sent).toHaveLength(1);
  });

  test('two of the same command at once: one question, and one yes sends one', async () => {
    const w = world();
    await Promise.all([w.gh(RELEASE), w.gh(RELEASE)]);
    expect(w.store.asks.size).toBe(1);
    await w.answer(w.last()?.id as string, ALLOW);
    const both = await Promise.all([w.gh(RELEASE), w.gh(RELEASE)]);
    expect(both.filter(each => 'exitCode' in each)).toHaveLength(1);
    expect(w.sent).toHaveLength(1);
  });

  test('two ferrets with the same command at once: a question each, and the yes to one lets nothing of the other through', async () => {
    const w = world();
    await Promise.all([w.gh(RELEASE), w.gh(RELEASE, 'maple')]);
    const asks = [...w.store.asks.values()].map(each => each.full);
    const ofFerret = (name: string) => asks.filter(({ about }) => about.kind === 'ferret' && about.ref === name);
    expect(['maple', 'willow'].map(name => ofFerret(name).length)).toEqual([1, 1]);
    await w.answer(ofFerret('maple')[0]?.id as string, ALLOW);
    const [willow, maple] = await Promise.all([w.gh(RELEASE), w.gh(RELEASE, 'maple')]);
    expect(willow).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(maple).toMatchObject({ exitCode: 0 });
    expect(w.sent).toHaveLength(1);
  });

  test('a send that failed is not sent again by the same yes', async () => {
    const w = world();
    await w.gh(RELEASE);
    await w.answer(w.last()?.id as string, ALLOW);
    w.exitCode = 1;
    expect(await w.gh(RELEASE)).toMatchObject({ exitCode: 1 });
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.sent).toHaveLength(1);
  });
});

describe('what cannot be taken back', () => {
  const FINAL: readonly (readonly [readonly string[], string])[] = [
    [RELEASE, 'Seen by everybody, at once.'],
    [['release', 'delete', 'v1'], 'This cannot be undone.'],
    [['release', 'delete-asset', 'v1', 'app.zip'], 'This cannot be undone.'],
    [['variable', 'delete', 'REGION'], 'This cannot be undone.'],
    [['secret', 'delete', 'KEY'], 'This cannot be undone.'],
    [['label', 'delete', 'bug'], 'This cannot be undone.'],
    [['issue', 'delete', '12'], 'This cannot be undone.'],
  ];
  const tones = (w: ReturnType<typeof world>) => {
    const ask = w.last();
    return w.raised
      .at(-1)
      ?.options?.map(option => answerTone({ raiser: ask?.raiser, raiseKey: ask?.raiseKey }, option.label));
  };

  test('stands first, right under the title, then what is sent and where; the page draws the yes as a danger', async () => {
    for (const [argv, first] of FINAL) {
      const w = world();
      await w.gh(argv);
      const why = w.last()?.why as string;
      expect(why, argv.join(' ')).toStartWith(`**${first}**\n\n- `);
      expect(why).toContain('\n- In `acme/app`, as `@octo`\n');
      expect(tones(w), argv.join(' ')).toEqual(['danger', 'calm']);
    }
  });

  test('a workflow that starts says first what it may do; its yes is drawn as every answer', async () => {
    const w = world();
    await w.gh(['workflow', 'run', 'release.yml']);
    expect(w.last()?.why).toStartWith('**It runs at once. What it publishes or costs cannot be taken back.**\n\n');
    expect(tones(w)).toEqual([undefined, undefined]);
  });

  test('what can be taken back is drawn as every answer', async () => {
    for (const argv of [
      [...RELEASE, '--draft'],
      ['release', 'edit', 'v1', '--title', 'x'],
      ['workflow', 'disable', 'release.yml'],
      ['variable', 'set', 'REGION', '--body', 'east'],
    ]) {
      const w = world();
      await w.gh(argv);
      expect(tones(w), argv.join(' ')).toEqual([undefined, undefined]);
    }
  });
});

describe('what takes a yes away', () => {
  const allowed = async (argv = RELEASE, acts = {}) => {
    const w = world(acts);
    await w.gh(argv);
    await w.answer(w.last()?.id as string, ALLOW);
    return w;
  };

  test('one letter more, another ferret, another repository: each is another question', async () => {
    const w = await allowed();
    w.repos = ['acme/app', 'acme/lib'];
    for (const key of ['', '/commits/heads/main'])
      w.github[`/repos/acme/lib${key}`] = w.github[`/repos/acme/app${key}`];
    expect(await w.gh(['release', 'create', 'v2', '--notes', 'New things!'])).toHaveProperty('refused');
    expect(await w.gh([...RELEASE, '-R', 'acme/lib'])).toHaveProperty('refused');
    expect(await w.gh(RELEASE, 'maple')).toHaveProperty('refused');
    expect(w.sent).toEqual([]);
    expect(w.open()).toHaveLength(3);
    expect(await w.gh(RELEASE)).toMatchObject({ exitCode: 0 });
  });

  test('the branch moved, the variable changed, the label was made anew: the yes is worth nothing and a new question comes', async () => {
    const moved = await allowed();
    moved.github['/repos/acme/app/commits/heads/main'] = { sha: NEXT };
    expect(await moved.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(moved.last()?.why).toContain(NEXT);
    const variable = await allowed(['variable', 'set', 'REGION', '--body', 'east']);
    variable.github['/repos/acme/app/actions/variables/REGION'] = { value: 'south', updated_at: 'later' };
    expect(await variable.gh(['variable', 'set', 'REGION', '--body', 'east'])).toHaveProperty('refused');
    const label = await allowed(['label', 'delete', 'bug']);
    label.github['/repos/acme/app/labels/bug'] = { id: 6, name: 'bug' };
    expect(await label.gh(['label', 'delete', 'bug'])).toHaveProperty('refused');
    expect([moved, variable, label].flatMap(w => w.sent)).toEqual([]);
  });

  test('it changed in the last moment, between the look and the send: refused, and the yes is not used up', async () => {
    const w = await allowed();
    let reads = 0;
    const now = w.github['/repos/acme/app/commits/heads/main'];
    Object.defineProperty(w.github, '/repos/acme/app/commits/heads/main', {
      get: () => {
        reads += 1;
        return reads > 1 ? { sha: NEXT } : now;
      },
    });
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('is not what the person was shown') });
    expect(w.sent).toEqual([]);
    const file = await w.state.read(GhAsksState, hashOf('willow'));
    expect(file.ok && file.value?.asks.map(each => each.used)).toEqual([false]);
  });

  test('Off, a damaged file, a repository taken out and a value of the Vault close it, whenever they come', async () => {
    const off = await allowed();
    off.beforeSend = () => {
      off.rules = { rows: { release: 'off' }, damaged: false };
    };
    expect(await off.gh(RELEASE)).toHaveProperty('refused');
    const damaged = await allowed();
    damaged.beforeSend = () => {
      damaged.rules = { rows: {}, damaged: true };
    };
    expect(await damaged.gh(RELEASE)).toHaveProperty('refused');
    const out = await allowed();
    out.repos = ['acme/lib'];
    expect(await out.gh([...RELEASE, '-R', 'acme/app'])).toHaveProperty('refused');
    const secret = await allowed();
    secret.secret = 'New things';
    expect(await secret.gh(RELEASE)).toEqual({ refused: expect.stringContaining('your Vault keeps secret') });
    expect([off, damaged, out, secret].flatMap(w => w.sent)).toEqual([]);
  });

  test('a yes lives 30 minutes from the press, the question 24 hours', async () => {
    const w = world();
    await w.gh(RELEASE);
    const first = w.last()?.id as string;
    await w.settle(MINUTE);
    await w.clock.advance(23 * HOUR);
    // Asked again a day later: the same question.
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining(first) });
    await w.answer(first, ALLOW);
    await w.clock.advance(29 * MINUTE);
    expect(await w.gh(RELEASE)).toMatchObject({ exitCode: 0 });

    const late = await allowed();
    await late.clock.advance(31 * MINUTE);
    expect(await late.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(late.sent).toEqual([]);

    const old = world();
    await old.gh(RELEASE);
    const id = old.last()?.id as string;
    await old.clock.advance(24 * HOUR + MINUTE);
    await old.settle(2_000);
    expect(old.open()).toEqual([]);
    await expect(old.answer(id, ALLOW)).rejects.toThrow();
  });

  test('only a paired device can allow; anybody who may answer can say no', async () => {
    const w = world();
    await w.gh(RELEASE);
    const id = w.last()?.id as string;
    await expect(w.answer(id, ALLOW, 'host')).rejects.toThrow('Ferretry app');
    await expect(w.answer(id, { effect: 'approve' }, 'host')).rejects.toThrow('Ferretry app');
    await w.answer(id, NO, 'host');
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('said no') });
    expect(w.store.asks.size).toBe(1);
    // A No holds 30 minutes, then the ferret may ask again.
    await w.clock.advance(31 * MINUTE);
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.sent).toEqual([]);
  });

  test('words beside a yes are no yes: the ferret gets the words, and the next try asks anew', async () => {
    const w = world();
    await w.gh(RELEASE);
    await w.answer(w.last()?.id as string, { ...ALLOW, text: 'yes, but name it v2.0.0' });
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('yes, but name it v2.0.0') });
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.sent).toEqual([]);
  });

  test('a pass from a request does nothing: the door takes no such field', () => {
    expect(GhRunRequestSchema.safeParse({ argv: RELEASE, cwd: '/w' }).success).toBe(true);
    expect(GhRunRequestSchema.safeParse({ argv: RELEASE, cwd: '/w', pass: {} }).success).toBe(false);
  });
});

describe('the pass', () => {
  test('opens its rows for its account and its very command, once, and only when Git accounts made it', () => {
    const passes = new AskPasses();
    const pass = passes.make(ACCOUNT as never, RELEASE, ['release']);
    expect(passes.rowsOf(pass, ACCOUNT as never, RELEASE)).toEqual(['release']);
    expect(passes.rowsOf(pass, 'github-1' as never, RELEASE)).toEqual([]);
    expect(passes.rowsOf(pass, ACCOUNT as never, [...RELEASE, '--draft'])).toEqual([]);
    // Joined with blanks these two are the same words; as lists they are not.
    expect(passes.rowsOf(pass, ACCOUNT as never, ['release', 'create', 'v2', '--notes', 'New', 'things'])).toEqual([]);
    for (const forged of [{}, { ...pass }, structuredClone(pass)])
      expect(passes.rowsOf(forged as never, ACCOUNT as never, RELEASE)).toEqual([]);
    expect(new AskPasses().rowsOf(pass, ACCOUNT as never, RELEASE)).toEqual([]);
    expect(passes.rowsOf(undefined, ACCOUNT as never, RELEASE)).toEqual([]);
    expect(passes.spend(pass, ACCOUNT as never, RELEASE)).toEqual(['release']);
    expect(passes.spend(pass, ACCOUNT as never, RELEASE)).toEqual([]);
    // Shown for another command it is used up all the same.
    const other = passes.make(ACCOUNT as never, RELEASE, ['release']);
    expect(passes.spend(other, ACCOUNT as never, ['release', 'delete', 'v1'])).toEqual([]);
    expect(passes.rowsOf(other, ACCOUNT as never, RELEASE)).toEqual([]);
  });

  test('opens a row at Ask me only: never one that is Off, one nobody asks for, or any while the file is damaged', () => {
    const rules = { rows: { release: 'off' }, damaged: false } as const;
    expect(rulesOnceAsked(rules, ['release'])).toBe(rules);
    expect(rulesOnceAsked(START_RULES, ['secret', 'repository', 'merge'])).toBe(START_RULES);
    expect(askedRows(['release'], { rows: {}, damaged: true })).toEqual([]);
    expect(rulesOnceAsked(START_RULES, ['release']).rows).toEqual({ release: 'on' });
  });
});

describe('who is not asked', () => {
  test('gh api at a row that asks names the plain command', async () => {
    const w = world();
    expect(await w.gh(['api', 'repos/acme/app/releases', '-f', 'tag_name=v2'])).toEqual({
      refused: expect.stringContaining('only for the plain command'),
    });
    expect(w.store.asks.size + w.sent.length).toBe(0);
  });

  test('rows and commands with no question stay refused at Ask me', async () => {
    const w = world({ gist: 'ask', project: 'ask' });
    for (const argv of [
      ['secret', 'set', 'KEY', '--body', 'x'],
      ['repo', 'create', 'acme/new', '--private'],
      ['gist', 'create'],
      ['project', 'create', '--title', 'x'],
      ['release', 'upload', 'v1', 'app.zip'],
      ['cache', 'delete', '--all'],
      ['gist', 'delete', 'abc'],
    ])
      expect(await w.gh(argv), argv.join(' ')).toHaveProperty('refused');
    expect(w.store.asks.size + w.sent.length).toBe(0);
  });

  test('what is refused anyway is never asked: another repository, a file beside the tag, two repositories, a flag twice', async () => {
    const w = world();
    w.repos = ['acme/app', 'acme/lib'];
    for (const argv of [
      [...RELEASE, '-R', 'acme/other'],
      [...RELEASE, 'app.zip'],
      ['release', 'create', '--notes', 'x'],
      ['issue', 'delete', 'https://github.com/acme/lib/issues/12', '-R', 'acme/app'],
      [...RELEASE, '--notes', 'other'],
      [...RELEASE, '-n', 'other'],
      ['variable', 'set', 'REGION'],
      ['variable', 'set', 'NO/NAME', '--body', 'x'],
      ['label', 'delete', 'bug', '--yes=false'],
    ])
      expect(await w.gh(argv), argv.join(' ')).toHaveProperty('refused');
    expect(await w.gh(['variable', 'set', 'REGION', '--body', ''])).toEqual({
      refused: 'An empty value cannot be asked for. Give a value, or delete the variable.',
    });
    expect(w.store.asks.size + w.sent.length).toBe(0);
  });

  test('a switch is written alone, with =true or with =false: any other word is refused, for GitHub might read it as off', async () => {
    const SWITCHES: readonly (readonly [readonly string[], readonly string[]])[] = [
      [RELEASE, ['--draft', '-d', '--prerelease', '-p', '--generate-notes', '--latest', '--verify-tag']],
      [
        ['release', 'edit', 'v1'],
        ['--draft', '--prerelease', '--latest', '--verify-tag'],
      ],
      [
        ['release', 'delete', 'v1'],
        ['--yes', '-y', '--cleanup-tag'],
      ],
      [
        ['release', 'delete-asset', 'v1', 'app.zip'],
        ['--yes', '-y'],
      ],
      [['label', 'delete', 'bug'], ['--yes']],
      [['issue', 'delete', '12'], ['--yes']],
    ];
    for (const [argv, switches] of SWITCHES)
      for (const flag of switches)
        for (const word of ['0', 'F', 'f', 'False', 'FALSE', '1', 'T', 'no', '']) {
          const w = world();
          const said = [...argv, `${flag}=${word}`];
          expect(await w.gh(said), said.join(' ')).toEqual({ refused: expect.stringContaining('is a switch') });
          expect(w.store.asks.size + w.sent.length).toBe(0);
        }
    const on = world();
    await on.gh([...RELEASE, '--draft=true']);
    expect(on.last()?.why).toContain('A draft: only who may write here sees it');
    const off = world();
    await off.gh([...RELEASE, '--draft=false']);
    expect(off.last()?.why).toContain('Seen by everybody, at once');
  });

  test('what GitHub does not have, or does not say, is no question either', async () => {
    const w = world();
    for (const argv of [
      ['release', 'edit', 'v9', '--title', 'x'],
      ['release', 'delete-asset', 'v1', 'none.zip'],
      ['release', 'create', 'v2', '--target', 'gone', '--notes', 'x'],
      ['release', 'create', 'v2', '--target', 'refs/heads/gone', '--notes', 'x'],
      ['release', 'create', 'v2', '--target', 'f'.repeat(40), '--notes', 'x'],
      ['workflow', 'run', 'none.yml'],
      ['workflow', 'run', 'Release'],
      ['workflow', 'run', 'release.yml', '--ref', NEXT],
      ['variable', 'delete', 'NONE'],
      ['secret', 'delete', 'NONE'],
      ['label', 'delete', 'none'],
      ['issue', 'delete', '99'],
      ['issue', 'delete', 'last'],
    ])
      expect(await w.gh(argv), argv.join(' ')).toHaveProperty('refused');
    w.github['/repos/acme/app/commits/tags/next'] = { sha: MAIN };
    expect(await w.gh(['workflow', 'run', 'release.yml', '--ref', 'next'])).toEqual({
      refused: expect.stringContaining('is a branch and a tag here'),
    });
    w.status = 502;
    for (const argv of [RELEASE, ['label', 'delete', 'bug'], ['issue', 'delete', '12']])
      expect(await w.gh(argv)).toEqual({ refused: expect.stringContaining('could not read on GitHub') });
    expect(w.store.asks.size + w.sent.length).toBe(0);
  });

  test('odd answers of GitHub are "not read", never a fact', async () => {
    const w = world();
    w.github['/repos/acme/app/commits/heads/main'] = { sha: 'short' };
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('could not read on GitHub') });
    w.github['/repos/acme/app'] = null;
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('could not read on GitHub') });
  });

  test('with no agenda the ferret is told so', async () => {
    const w = world();
    w.agenda = false;
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('no agenda here') });
    expect(await w.gh(['ask'])).toMatchObject({ stdout: 'You have no open question about a gh command.\n' });
  });
});

describe('what the person sees', () => {
  test('a new release: account, repository, tag, commit, who sees it, the row', async () => {
    const w = world();
    await w.gh(RELEASE);
    const ask = w.last();
    expect(ask?.title).toBe('Willow wants to make release v2');
    expect(ask?.why).toContain('- In `acme/app`, as `@octo`');
    expect(ask?.why).toContain(`- New tag: \`v2\` at commit \`${MAIN}\` (\`main\`)`);
    expect(ask?.why).toStartWith('**Seen by everybody, at once.**\n\n- New tag');
    // What nobody needs before the press stands under the buttons.
    expect(w.raised.at(-1)?.tabs).toEqual([
      {
        name: 'More about this',
        body: '- A yes lets only this one command through, within 30 minutes. **No** lets nothing through.\n- Ferret: `willow`\n- Stands at Ask me: Make or change a release',
      },
    ]);
    expect(w.raised.at(-1)?.options?.map(each => each.label)).toEqual(['Allow once', 'No']);
  });

  test('a tag that exists, a target that is named, a draft, notes GitHub writes, a private repository', async () => {
    const w = world();
    w.github['/repos/acme/app'] = { default_branch: 'main', private: true };
    await w.gh(['release', 'create', 'v1', '--generate-notes']);
    expect(w.last()?.why).toContain('which stands at commit');
    expect(w.last()?.why).toContain('GitHub writes the notes itself');
    expect(w.last()?.why).toContain('who may see this private repository');
    // Should the tag go in the moment of the send, GitHub makes it at the shown commit and nowhere else.
    expect(w.last()?.why).toContain(`--target ${MAIN}`);
    await w.gh(['release', 'create', 'v2', '--notes', 'x', '--target=next', '--draft']);
    expect(w.last()?.why).toContain(`--target=${NEXT}`);
    expect(w.last()?.why).toContain('A draft: only who may write here sees it');
    await w.gh(['release', 'create', 'v3', '--notes', 'x', '--target', NEXT]);
    expect(w.last()?.why).toContain(`- New tag: \`v3\` at commit \`${NEXT}\`\n`);
  });

  test('a release that is changed: its target and its new tag are pinned too', async () => {
    const w = world();
    await w.gh(['release', 'edit', 'v1', '--target', 'next']);
    expect(w.last()?.why).toContain(`--target ${NEXT}`);
    await w.gh(['release', 'edit', 'v1', '--tag', 'v1.1']);
    expect(w.last()?.why).toContain(`- New tag: \`v1.1\` at commit \`${MAIN}\``);
    expect(w.last()?.why).toContain(`--target ${MAIN}`);
    w.github['/repos/acme/app/commits/tags/v1.2'] = { sha: NEXT };
    await w.gh(['release', 'edit', 'v1', '--tag', 'v1.2']);
    expect(w.last()?.why).toContain(`- Tag: \`v1.2\`, which stands at commit \`${NEXT}\``);
    expect(w.last()?.why).toContain(`--target ${NEXT}`);
  });

  test('a release that is made a draft again is hidden, and the question says so first; any other change says who sees it', async () => {
    const w = world();
    await w.gh(['release', 'edit', 'v1', '--draft']);
    expect(w.last()?.why).toStartWith('**It is hidden: only who may write here sees it.**\n\n');
    for (const argv of [
      ['release', 'edit', 'v1', '--draft=false'],
      ['release', 'edit', 'v1', '--title', 'x'],
    ]) {
      await w.gh(argv);
      expect(w.last()?.why, argv.join(' ')).toStartWith('**Seen by everybody.**\n\n');
    }
  });

  const LIST = '/repos/acme/app/releases?per_page=100&page=';
  const CHANGES = [
    ['release', 'edit', 'v1', '--title', 'x'],
    ['release', 'delete', 'v1'],
    ['release', 'delete-asset', 'v1', 'app.zip'],
  ];
  const full = Array.from({ length: 100 }, (_each, id) => ({ id, tag_name: `v0.${id}`, draft: id % 2 === 0 }));

  test('a draft with the same tag, also on a later page: nobody can say which release is meant, so nobody is asked', async () => {
    const w = world();
    w.github[`${LIST}1`] = full;
    w.github[`${LIST}2`] = [{ id: 8, tag_name: 'v1', draft: true }];
    for (const argv of CHANGES)
      expect(await w.gh(argv), argv.join(' ')).toEqual({
        refused: expect.stringContaining('A draft release has the tag "v1" too'),
      });
    w.github[`${LIST}2`] = [{ id: 7, tag_name: 'v1', draft: false }];
    expect(await w.gh(CHANGES[1] as string[])).toEqual({ refused: expect.stringContaining('Still waiting') });
  });

  test('a draft made after the yes: the command is not sent', async () => {
    const w = world();
    await w.gh(['release', 'delete', 'v1']);
    await w.answer(w.last()?.id as string, ALLOW);
    w.github[`${LIST}1`] = [{ id: 8, tag_name: 'v1', draft: true }];
    expect(await w.gh(['release', 'delete', 'v1'])).toEqual({
      refused: expect.stringContaining('A draft release has'),
    });
    expect(w.sent).toEqual([]);
  });

  test('a list of releases that is not read, or has no end, is no question', async () => {
    const w = world();
    w.github[`${LIST}1`] = {};
    expect(await w.gh(['release', 'delete', 'v1'])).toEqual({
      refused: expect.stringContaining('could not read on GitHub'),
    });
    for (let page = 1; page <= 10; page++) w.github[`${LIST}${page}`] = full;
    expect(await w.gh(['release', 'delete', 'v1'])).toEqual({ refused: expect.stringContaining('too many releases') });
    expect(w.store.asks.size).toBe(0);
  });

  test('a branch or tag that can mean two things is refused; else its full name is shown and its short one sent', async () => {
    const w = world();
    // A branch that is really called "heads/main" stands beside "main".
    w.github['/repos/acme/app/commits/heads/heads/main'] = { sha: NEXT };
    for (const [ref, words] of [
      ['heads/main', 'can mean two things'],
      ['tags/v1', 'can mean two things'],
      ['refs/pull/4/head', 'Name a branch or a tag.'],
      ['refs/heads/', 'Name a branch or a tag.'],
    ] as const) {
      expect(await w.gh(['workflow', 'run', 'release.yml', '--ref', ref]), ref).toEqual({
        refused: expect.stringContaining(words),
      });
      expect(await w.gh(['release', 'create', 'v2', '--notes', 'x', '--target', ref]), ref).toHaveProperty('refused');
    }
    expect(w.store.asks.size).toBe(0);
    // By its short name GitHub might take "main" for it, or the tag for the branch.
    w.github['/repos/acme/app/commits/heads/v1'] = { sha: NEXT };
    for (const name of ['HEAD', NEXT]) w.github[`/repos/acme/app/commits/heads/${name}`] = { sha: NEXT };
    for (const ref of [
      'refs/heads/heads/main',
      'refs/tags/v1',
      'refs/heads/v1',
      'HEAD',
      'refs/heads/HEAD',
      `refs/heads/${NEXT}`,
    ])
      expect(await w.gh(['workflow', 'run', 'release.yml', '--ref', ref]), ref).toEqual({
        refused: expect.stringContaining('can mean two things here'),
      });
    expect(w.store.asks.size).toBe(0);
    w.github['/repos/acme/app/commits/heads/v1'] = undefined;
    for (const [ref, full, sent] of [
      ['next', 'refs/heads/next', 'next'],
      ['refs/heads/next', 'refs/heads/next', 'next'],
      ['v1', 'refs/tags/v1', 'v1'],
    ] as const) {
      const argv = ['workflow', 'run', 'release.yml', '--ref', ref];
      await w.gh(argv);
      expect(w.last()?.why, ref).toContain(`- Runs on \`${full}\`, now at commit`);
      await w.answer(w.last()?.id as string, ALLOW);
      await w.gh(argv);
      expect(w.sent.at(-1), ref).toEqual(['workflow', 'run', '-R', 'acme/app', 'release.yml', '--ref', sent]);
    }
  });

  test('a text that looks like a flag is never taken for it: the real target is the one that is pinned', async () => {
    const w = world();
    await w.gh(['release', 'create', 'v2', '--notes', '--target=main', '--target', 'next']);
    await w.answer(w.last()?.id as string, ALLOW);
    await w.gh(['release', 'create', 'v2', '--notes', '--target=main', '--target', 'next']);
    expect(w.sent).toEqual([
      ['release', 'create', '-R', 'acme/app', 'v2', '--notes', '--target=main', '--target', NEXT],
    ]);
  });

  test('a workflow on another branch says when that branch has another version of it', async () => {
    const w = world();
    await w.gh(['workflow', 'run', 'release.yml', '-r', 'next']);
    expect(w.last()?.why).toContain('**This branch has another version of the workflow than `main`.**');
    expect(w.last()?.why).toContain(`now at commit \`${NEXT}\``);
    const same = world();
    await same.gh(['workflow', 'run', 'release.yml', '--ref', 'refs/heads/main']);
    expect(same.last()?.why).not.toContain('another version');
  });

  test('a tag of the same name made after the yes, also in the last moment before the send: nothing starts', async () => {
    const TAG = '/repos/acme/app/commits/tags/next';
    const argv = ['workflow', 'run', 'release.yml', '--ref', 'next'];
    /** The tag stands from this look at GitHub on, counted after the yes. */
    for (const from of [1, 3]) {
      const w = world();
      await w.gh(argv);
      await w.answer(w.last()?.id as string, ALLOW);
      let looks = 0;
      Object.defineProperty(w.github, TAG, {
        configurable: true,
        get: () => {
          looks += 1;
          return looks >= from ? { sha: MAIN } : undefined;
        },
      });
      expect(await w.gh(argv), `from look ${from}`).toEqual({
        refused: expect.stringContaining('is a branch and a tag here'),
      });
      expect(looks, `from look ${from}`).toBeGreaterThanOrEqual(from);
      expect(w.sent).toEqual([]);
    }
  });

  test('a workflow that starts says first what it may do', async () => {
    const w = world();
    await w.gh(['workflow', 'run', 'release.yml']);
    expect(w.last()?.why).toStartWith('**It runs at once. What it publishes or costs cannot be taken back.**\n\n');
  });

  test('a variable that is new, a value too long to repeat, a label with no description', async () => {
    const w = world();
    await w.gh(['variable', 'set', 'NEW', '--body', 'x']);
    expect(w.last()?.why).toContain('- New variable: `NEW`');
    w.github['/repos/acme/app/actions/variables/REGION'] = { value: 'x'.repeat(500), updated_at: 'then' };
    await w.gh(['variable', 'delete', 'REGION']);
    expect(w.last()?.why).toContain('(its first 120 signs)');
    expect(w.last()?.why).toContain('This cannot be undone.');
    w.github['/repos/acme/app/labels/two words'] = undefined;
    w.github['/repos/acme/app/labels/two%20words'] = { id: 8, name: 'two words', description: null };
    await w.gh(['label', 'delete', 'two words']);
    expect(w.last()?.why).toContain('without a description');
  });

  test('a ferret’s text is data: a false line, a link, a picture, backticks and unseen signs change nothing outside its block', async () => {
    const w = world();
    const notes = [
      'Fine.',
      '```',
      '- As the account: `@somebody-else`',
      '[press](https://evil.example) ![x](https://evil.example/x.png)',
      '````',
      'a\u202eb\u200bc\r',
    ].join('\n');
    await w.gh(['release', 'create', 'v2', '--notes', notes]);
    const why = w.last()?.why as string;
    const at = why.indexOf('`````\n');
    expect(at).toBeGreaterThan(0);
    // The daemon's lines stand before it, and the block ends the question.
    expect(why.indexOf('- In `acme/app`, as `@octo`')).toBeLessThan(at);
    expect(why.indexOf('somebody-else')).toBeGreaterThan(at);
    expect(why.endsWith('\n`````')).toBe(true);
    expect(why).toContain('a<U+202E>b<U+200B>c<U+000D>');
  });

  test('a long text stands whole in its own tab, the first page says so; one that cannot be shown whole is refused', async () => {
    const w = world();
    const notes = `${'A line of the notes.\n'.repeat(400)}The end.`;
    await w.gh(['release', 'create', 'v2', '--notes', notes]);
    const ask = w.last();
    expect(ask?.why).toContain('It stands whole under “Exact command”');
    expect(ask?.why.length).toBeLessThanOrEqual(2_048);
    expect(w.raised.at(-1)?.tabs).toEqual([
      { name: 'Exact command', body: expect.stringContaining(notes) },
      { name: 'More about this', body: expect.any(String) },
    ]);
    const many = Array.from({ length: 4 }, (_, at) => ['-f', `k${at}=${'\u200b'.repeat(30_000)}`]).flat();
    expect(await w.gh(['workflow', 'run', 'release.yml', ...many])).toEqual({
      refused: expect.stringContaining('too long to be shown'),
    });
    expect(w.store.asks.size).toBe(1);
  });

  test('code and blocks hold what is put in them', () => {
    expect(code('plain')).toBe('`plain`');
    expect(code('a`b``c')).toBe('```a`b``c```');
    expect(code('`x')).toBe('`` `x ``');
    expect(code('')).toBe('(empty)');
    expect(code('  ')).toBe('(2 spaces)');
    expect(code('a\nb\u00a0c')).toBe('`a<U+000A>b<U+00A0>c`');
    expect(block('x\n````\ny')).toBe('`````\nx\n````\ny\n`````');
    const text = commandText(['label', 'delete', 'two words', '--body=a\nb', '--yes'], () => false);
    expect(text).toContain('  "two words"\n  --body=(the text below)\n  --yes');
    expect(text).toContain('`--body`, the whole text:\n\n```\na\nb\n```');
  });
});

/** The sentences as they are really sent, and what the chat makes of each: its own rows read this same file, so another wording here is seen there. */
const LINES = JSON.parse(
  readFileSync(new URL('../../../conversation/tests/support/told-lines.json', import.meta.url), 'utf8'),
) as Record<string, { readonly message: string }>;

describe('the ferret: told, at most three, taking one back, ending', () => {
  test('is told once at a yes, a no and words, and runs the command itself', async () => {
    const w = world();
    await w.gh(RELEASE);
    await w.answer(w.last()?.id as string, ALLOW);
    await w.settle();
    expect(w.told).toEqual([{ ferret: 'willow', text: expect.stringContaining('Run the same command again') }]);
    expect(w.sent).toEqual([]);
    expect(await w.gh(RELEASE)).toMatchObject({ exitCode: 0 });
    await w.gh(['label', 'delete', 'bug']);
    await w.answer(w.last()?.id as string, { ...NO, text: 'we need it' });
    await w.settle();
    expect(w.told.at(-1)?.text).toBe(LINES['a no to a GitHub question']?.message);
    await w.gh(['issue', 'delete', '12']);
    await w.answer(w.last()?.id as string, { ...ALLOW, text: 'only the comments' });
    await w.settle();
    expect(w.told.at(-1)?.text).toBe(LINES['words to a GitHub question']?.message);
    expect(w.told).toHaveLength(3);
  });

  test('a fourth open question is refused, also from two commands at once; one answered or taken back makes room', async () => {
    const w = world();
    const names = ['A', 'B', 'C', 'D', 'E'];
    const set = (name: string) => w.gh(['variable', 'set', name, '--body', 'x']);
    const all = await Promise.all(names.map(set));
    expect(w.open()).toHaveLength(3);
    expect(all.filter(each => 'refused' in each && each.refused.includes('already have 3 open'))).toHaveLength(2);
    const listed = JSON.stringify(await w.gh(['ask']));
    for (const id of w.open()) expect(listed).toContain(`^${id}`);
    const [first] = w.open();
    expect(await w.gh(['ask', 'back', `^${first}`])).toMatchObject({ stdout: `^${first} is taken back.\n` });
    expect(w.open()).toHaveLength(2);
    expect(await set('F')).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.open()).toHaveLength(3);
    expect(await w.gh(['ask', 'forward'])).toMatchObject({ stdout: expect.stringContaining('Use: gh ask') });
  });

  test('takes back only its own, and another ferret has its own three', async () => {
    const w = world();
    await w.gh(RELEASE);
    const id = w.last()?.id as string;
    expect(await w.gh(['ask', 'back', id], 'maple')).toMatchObject({
      stdout: expect.stringContaining('no question of yours'),
    });
    expect(w.open()).toEqual([id as never]);
    expect(await w.gh(['ask'], 'maple')).toMatchObject({ stdout: expect.stringContaining('no open question') });
  });

  test('its end closes its questions, and a yes given before is worth nothing after', async () => {
    const w = world();
    await w.gh(RELEASE);
    await w.answer(w.last()?.id as string, ALLOW);
    await w.gh(['label', 'delete', 'bug']);
    await w.gh(['issue', 'delete', '12'], 'maple');
    await w.ended('willow');
    await w.ended('nobody');
    expect(w.open()).toHaveLength(1);
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.sent).toEqual([]);
  });
});

describe('a restart, and a file that cannot be read', () => {
  test('the same question is found again, a yes given before the restart counts, and one given while it was off is told', async () => {
    const w = world();
    await w.gh(RELEASE);
    const id = w.last()?.id as string;
    await w.restart();
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining(id) });
    await w.answer(id, ALLOW);
    // Down before the ferret was told.
    await w.restart();
    await w.settle();
    expect(w.told).toHaveLength(1);
    expect(await w.gh(RELEASE)).toMatchObject({ exitCode: 0 });
    await w.restart();
    await w.settle();
    expect(w.told).toHaveLength(1);
  });

  test('after a restart the 24 hours still end by themselves', async () => {
    const w = world();
    await w.gh(RELEASE);
    await w.restart();
    await w.clock.advance(24 * HOUR);
    await w.settle(2_000);
    expect(w.open()).toEqual([]);
  });

  test('a damaged file is no question: never a yes, asked anew, and the next command works', async () => {
    const w = world();
    await w.gh(RELEASE);
    await w.answer(w.last()?.id as string, ALLOW);
    const path = [...w.disk.files.keys()].find(each => each.includes('gh-asks')) as string;
    w.disk.files.set(path, '{ not json');
    expect(await w.gh(RELEASE)).toEqual({ refused: expect.stringContaining('Still waiting') });
    expect(w.sent).toEqual([]);
    await w.answer(w.last()?.id as string, ALLOW);
    expect(await w.gh(RELEASE)).toMatchObject({ exitCode: 0 });
  });
});
