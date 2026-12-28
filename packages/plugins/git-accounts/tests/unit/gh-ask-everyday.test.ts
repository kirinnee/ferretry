import { describe, expect, test } from 'bun:test';
import { answerTone } from '@ferretry/core-asks/contract/v2';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { ALLOW, everyday, MAIN, NEXT } from '../support/gh-ask-world.ts';

/** The everyday commands of a person who set their rows to Ask me: asked with what decides, and a yes sends exactly that, once. */

const R = ['-R', 'acme/app'] as const;

/** What is run, what is sent, the title's end and what the question says of the thing. */
const COMMANDS: readonly (readonly [readonly string[], readonly string[], string, readonly string[]])[] = [
  [
    ['pr', 'create', '-H', 'bench', '--title', 'Bench', '-b', 'Two lines\nof text', '-l', 'bug', '-l', 'garden', '-d'],
    [
      'pr',
      'create',
      ...R,
      '-H',
      'bench',
      '--title',
      'Bench',
      '-b',
      'Two lines\nof text',
      '-l',
      'bug',
      '-l',
      'garden',
      '-d',
      '--base',
      'main',
    ],
    'open a pull request',
    [
      `From branch \`bench\`, now at commit \`${NEXT}\`, into \`main\``,
      '**A draft, seen by everybody, at once.**',
      'Two lines\nof text',
    ],
  ],
  [
    ['pr', 'edit', '41', '--body', 'New words', '--add-label', 'garden'],
    ['pr', 'edit', ...R, '41', '--body', 'New words', '--add-label', 'garden'],
    'change pull request 41',
    ['Its text now: `Old words`'],
  ],
  [
    ['pr', 'edit', '41', '--title', 'Bench'],
    ['pr', 'edit', ...R, '41', '--title', 'Bench'],
    'change pull request 41',
    ['`A bench by the pond`, `open`'],
  ],
  [
    ['pr', 'comment', '41', '--body', 'Nice'],
    ['pr', 'comment', ...R, '41', '--body', 'Nice'],
    'comment on pull request 41',
    ['Pull request 41: `A bench by the pond`'],
  ],
  [
    ['pr', 'review', '41', '-a'],
    ['pr', 'review', ...R, '41', '-a'],
    'approve pull request 41',
    [`Stands at commit \`${NEXT}\``],
  ],
  [
    ['pr', 'review', '41', '-r', '-b', 'No'],
    ['pr', 'review', ...R, '41', '-r', '-b', 'No'],
    'ask for changes on pull request 41',
    [],
  ],
  [
    ['pr', 'review', '41', '-c', '-b', 'Hm'],
    ['pr', 'review', ...R, '41', '-c', '-b', 'Hm'],
    'review pull request 41',
    [],
  ],
  [
    ['pr', 'close', '41', '-d'],
    ['pr', 'close', ...R, '41', '-d'],
    'close pull request 41',
    [`Deletes the branch \`bench\` too, which stands at commit \`${NEXT}\``],
  ],
  [
    ['pr', 'close', '41', '-c', 'Later'],
    ['pr', 'close', ...R, '41', '-c', 'Later'],
    'close pull request 41',
    ['Later'],
  ],
  [['pr', 'reopen', '41'], ['pr', 'reopen', ...R, '41'], 'open again pull request 41', []],
  [
    ['pr', 'ready', '41'],
    ['pr', 'ready', ...R, '41'],
    'mark pull request 41 as ready',
    [`Stands at commit \`${NEXT}\``],
  ],
  [['pr', 'ready', '41', '--undo'], ['pr', 'ready', ...R, '41', '--undo'], 'make pull request 41 a draft', []],
  [
    ['pr', 'update-branch', '41'],
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/41/update-branch', '-f', `expected_head_sha=${NEXT}`],
    'update pull request 41',
    [`Puts \`main\` into \`bench\`, which stands at commit \`${NEXT}\``],
  ],
  [['pr', 'lock', '41', '-r', 'spam'], ['pr', 'lock', ...R, '41', '-r', 'spam'], 'lock pull request 41', []],
  [['pr', 'unlock', '41'], ['pr', 'unlock', ...R, '41'], 'unlock pull request 41', []],
  [
    ['issue', 'create', '--title', 'Rain', '--body', 'Wet'],
    ['issue', 'create', ...R, '--title', 'Rain', '--body', 'Wet'],
    'write an issue',
    ['**Seen by everybody, at once.**'],
  ],
  [
    ['issue', 'edit', '#12', '--add-assignee', 'octo'],
    ['issue', 'edit', ...R, '#12', '--add-assignee', 'octo'],
    'change issue 12',
    ['Issue 12: `It does not start`, `open`'],
  ],
  [
    ['issue', 'comment', '41', '--body', 'Hi'],
    ['issue', 'comment', ...R, '41', '--body', 'Hi'],
    'comment on pull request 41',
    [],
  ],
  [
    ['issue', 'close', '12', '-r', 'completed'],
    ['issue', 'close', ...R, '12', '-r', 'completed'],
    'close issue 12',
    [],
  ],
  [['issue', 'reopen', '12'], ['issue', 'reopen', ...R, '12'], 'open again issue 12', []],
  [['issue', 'pin', '12'], ['issue', 'pin', ...R, '12'], 'pin issue 12', []],
  [['issue', 'unpin', '12'], ['issue', 'unpin', ...R, '12'], 'unpin issue 12', []],
  [['issue', 'lock', '12'], ['issue', 'lock', ...R, '12'], 'lock issue 12', []],
  [['issue', 'unlock', '12'], ['issue', 'unlock', ...R, '12'], 'unlock issue 12', []],
  [
    ['run', 'rerun', '900', '--failed'],
    ['run', 'rerun', ...R, '900', '--failed'],
    'repeat run 900',
    [
      '**It runs at once. What it publishes or costs cannot be taken back.**',
      `Run: \`Tests\`, \`failure\`, on \`bench\` at commit \`${NEXT}\``,
    ],
  ],
  [['run', 'rerun', '-j', '77'], ['run', 'rerun', ...R, '-j', '77'], 'repeat run 900', ['Only the job `unit`']],
  [['run', 'cancel', '901'], ['run', 'cancel', ...R, '901'], 'stop run 901', ['`queued`']],
  [
    ['label', 'create', 'garden', '-c', '0a0', '-d', 'Outside'],
    ['label', 'create', ...R, 'garden', '-c', '0a0', '-d', 'Outside'],
    'make label garden',
    ['New label: `garden`'],
  ],
  [
    ['label', 'create', 'bug', '-f'],
    ['label', 'create', ...R, 'bug', '-f'],
    'make label bug',
    ['Label now: `bug`, colour `f00`, `It is broken`. It is written over'],
  ],
  [
    ['label', 'edit', 'bug', '-n', 'broken'],
    ['label', 'edit', ...R, 'bug', '-n', 'broken'],
    'change label bug',
    ['Label now: `bug`'],
  ],
];

describe('an everyday command at Ask me', () => {
  for (const [argv, final, deed, facts] of COMMANDS)
    test(`gh ${argv.join(' ').replaceAll('\n', ' ')}: asked, allowed, sent once`, async () => {
      const w = everyday();
      expect(await w.gh(argv)).toEqual({ refused: expect.stringContaining('Still waiting') });
      const ask = w.last();
      expect(ask?.title).toBe(`Willow wants to ${deed}`);
      checkNoticeWords({ title: ask?.title as string, why: ask?.why as string });
      for (const word of [...facts, ...final.slice(2)]) expect(ask?.why, word).toContain(word);
      await w.answer(ask?.id as string, ALLOW);
      expect(await w.gh(argv)).toMatchObject({ exitCode: 0 });
      expect(w.sent).toEqual([final]);
    });

  test('words that go out say first who sees them; a change without words does not; none is drawn as a danger', async () => {
    const first = async (argv: readonly string[]) => {
      const w = everyday();
      await w.gh(argv);
      const ask = w.last();
      expect(ask?.raiseKey, argv.join(' ')).toStartWith('gh-ask:');
      const tone = answerTone({ raiser: ask?.raiser, raiseKey: ask?.raiseKey }, 'Allow once');
      expect(tone, argv.join(' ')).toBeUndefined();
      return ask?.why.split('\n')[0];
    };
    for (const argv of [
      ['pr', 'comment', '41', '--body', 'x'],
      ['pr', 'review', '41', '--approve'],
      ['pr', 'close', '41', '-c', 'x'],
      ['pr', 'reopen', '41', '-c', 'x'],
      ['issue', 'close', '12', '-c', 'x'],
      ['issue', 'comment', '12', '--body', 'x'],
      ['issue', 'create', '--title', 'x', '--body', 'x'],
    ])
      expect(await first(argv), argv.join(' ')).toBe('**Seen by everybody, at once.**');
    for (const argv of [
      ['pr', 'close', '41'],
      ['issue', 'reopen', '12'],
      ['issue', 'pin', '12'],
      ['run', 'cancel', '901'],
    ])
      expect(await first(argv), argv.join(' ')).toStartWith('Allow once lets only this one command through');
  });

  test('a repository made public since the question asks anew before words go out', async () => {
    const w = everyday();
    const argv = ['issue', 'comment', '12', '--body', 'x'];
    const there = w.github['/repos/acme/app'] as Record<string, unknown>;
    w.github['/repos/acme/app'] = { ...there, private: true, visibility: 'private' };
    await w.gh(argv);
    await w.answer(w.last()?.id as string, ALLOW);
    w.github['/repos/acme/app'] = { ...there, private: false, visibility: 'public' };
    await w.gh(argv);
    expect([w.sent.length, w.store.asks.size]).toEqual([0, 2]);
  });

  test('at On they go as before, with no question', async () => {
    const w = everyday();
    w.rules = { rows: {}, damaged: false };
    for (const [argv] of COMMANDS) expect(await w.gh(argv), argv.join(' ')).toMatchObject({ exitCode: 0 });
    expect(w.store.asks.size).toBe(0);
  });

  test('one row at Ask me is enough: a label put on with an edit asks although edits are On', async () => {
    const w = everyday();
    w.rules = { rows: { label: 'ask' }, damaged: false };
    expect(await w.gh(['pr', 'edit', '41', '--title', 'x'])).toMatchObject({ exitCode: 0 });
    expect(await w.gh(['pr', 'edit', '41', '--add-label', 'bug'])).toHaveProperty('refused');
    expect(w.last()?.why).toContain('Stands at Ask me: Labels, pin and lock');
    // A project stands at Off, and a yes to the edit is not asked for it.
    expect(await w.gh(['pr', 'edit', '41', '--add-label', 'bug', '--add-project', 'Plan'])).toEqual({
      refused: expect.stringContaining('GitHub projects'),
    });
    expect(w.store.asks.size).toBe(1);
  });
});

describe('what changed since the question', () => {
  const again = async (argv: readonly string[], change: (w: ReturnType<typeof everyday>) => void) => {
    const w = everyday();
    await w.gh(argv);
    await w.answer(w.last()?.id as string, ALLOW);
    change(w);
    const answer = await w.gh(argv);
    return { answer, sent: w.sent.length, asked: w.store.asks.size };
  };
  const pull = (w: ReturnType<typeof everyday>) => w.github['/repos/acme/app/pulls/41'] as Record<string, unknown>;
  const moved = (w: ReturnType<typeof everyday>) => {
    w.github['/repos/acme/app/pulls/41'] = { ...pull(w), head: { ...(pull(w)['head'] as object), sha: MAIN } };
    w.github['/repos/acme/app/commits/heads/bench'] = { sha: MAIN };
  };

  test('a new commit asks anew where the commit decides, and not for a comment', async () => {
    for (const argv of [
      ['pr', 'create', '--head', 'bench', '--title', 'B', '--body', 'b'],
      ['pr', 'review', '41', '--approve'],
      ['pr', 'ready', '41'],
      ['pr', 'update-branch', '41'],
      ['pr', 'close', '41', '--delete-branch'],
    ])
      expect(await again(argv, moved), argv.join(' ')).toMatchObject({ sent: 0, asked: 2 });
    expect(await again(['pr', 'comment', '41', '--body', 'x'], moved)).toMatchObject({ sent: 1, asked: 1 });
    expect(await again(['pr', 'close', '41'], moved)).toMatchObject({ sent: 1, asked: 1 });
  });

  test('an update of a branch asks anew when the pull request goes into another branch', async () => {
    expect(
      await again(['pr', 'update-branch', '41'], w => {
        w.github['/repos/acme/app/pulls/41'] = { ...pull(w), base: { ...(pull(w)['base'] as object), ref: 'next' } };
      }),
    ).toMatchObject({ sent: 0, asked: 2 });
  });

  test('a text an edit would write over, a label, a run that was repeated: asked anew', async () => {
    expect(
      await again(['pr', 'edit', '41', '--body', 'x'], w => {
        w.github['/repos/acme/app/pulls/41'] = { ...pull(w), body: 'Someone wrote more' };
      }),
    ).toMatchObject({ sent: 0, asked: 2 });
    expect(
      await again(['label', 'edit', 'bug', '--color', '0a0'], w => {
        w.github['/repos/acme/app/labels/bug'] = { id: 5, name: 'bug', color: '00f', description: null };
      }),
    ).toMatchObject({ sent: 0, asked: 2 });
    expect(
      await again(['run', 'rerun', '900'], w => {
        w.github['/repos/acme/app/actions/runs/900'] = { id: 900, name: 'Tests', run_attempt: 2 };
      }),
    ).toMatchObject({ sent: 0, asked: 2 });
  });
});

describe('what the question says', () => {
  test('a branch in another repository stays, whatever --delete-branch says', async () => {
    const w = everyday();
    const PULL = '/repos/acme/app/pulls/41';
    w.github[PULL] = {
      ...(w.github[PULL] as object),
      head: { ref: 'main', sha: NEXT, repo: { full_name: 'birch/app' } },
    };
    await w.gh(['pr', 'close', '41', '-d']);
    expect(w.last()?.why).toContain('Its branch `main` is in another repository and stays there');
    expect(w.last()?.why).not.toContain('Deletes the branch');
  });

  test('a text that is only the word false is a text', async () => {
    const w = everyday();
    await w.gh(['pr', 'edit', '41', '--body', 'false']);
    expect(w.last()?.why).toContain('Its text now: `Old words`');
    await w.gh(['pr', 'close', '41', '--comment', 'false']);
    expect(w.last()?.why).toContain('Seen by everybody, at once.');
  });

  test('a label without a colour gets one by chance', async () => {
    const w = everyday();
    await w.gh(['label', 'create', 'garden']);
    expect(w.last()?.why).toContain('`gh` picks one by chance');
    await w.gh(['label', 'create', 'pond', '--color', '00ff00']);
    expect(w.last()?.why).not.toContain('by chance');
  });
});

describe('nobody is asked', () => {
  const REFUSED: readonly (readonly [readonly string[], string])[] = [
    [['pr', 'comment', 'bench', '--body', 'x'], 'Name one pull request by its number.'],
    [['pr', 'close', '41', '42'], 'Name one pull request by its number.'],
    [['issue', 'close', 'rain'], 'Name one issue by its number.'],
    [['pr', 'close', '99'], 'There is no pull request 99 here.'],
    [['issue', 'close', '99'], 'There is no issue 99 here.'],
    [['pr', 'comment', '41', '--edit-last', '--body', 'x'], 'only for a new comment'],
    [['pr', 'create', '--head', 'maple:bench', '--title', 'B', '--body', 'b'], 'only for a branch of this repository'],
    [['pr', 'create', '--head', 'gone', '--title', 'B', '--body', 'b'], 'GitHub has no branch "gone" here'],
    [['run', 'cancel', 'tests'], 'Name one run by its number.'],
    [['run', 'rerun', '900', '--job', 'unit'], 'Name the job by its number.'],
    [['run', 'rerun', '--job', '78'], 'There is no job 78 here.'],
    [['run', 'rerun', '901', '--job', '77'], 'Job 77 is not part of run 901.'],
    [['run', 'cancel', '902'], 'There is no run 902 here.'],
    [['label', 'create', 'bug', '--color', '0a0'], 'There is a label "bug" here already.'],
    [['label', 'create', 'two', 'words'], 'Name one label.'],
    [['label', 'edit', 'a', 'b', '--color', '0a0'], 'Name one label.'],
    [['label', 'edit', 'none', '--color', '0a0'], 'There is no label "none" here.'],
    [['pr', 'edit', '41', '--title', 'a', '--title', 'b'], '--title stands twice'],
    // What `gh` refuses without a terminal: the person's yes would be used up for nothing.
    [['pr', 'create', '--head', 'bench', '--title', 'B'], 'Give the title with --title and the text with --body.'],
    [['pr', 'create', '--head', 'bench', '--body', 'b'], 'Give the title with --title and the text with --body.'],
    [['issue', 'create', '--title', 'B'], 'Give the title with --title and the text with --body.'],
    [['pr', 'create', '--head', 'bench', '--title', ' ', '--body', 'b'], 'Give the title with --title'],
    [['pr', 'create', '--head', 'bench', '--title', 'B', '--body', 'b', '--dry-run'], '--dry-run makes nothing'],
    [['pr', 'create', '--head', 'bench', '--recover', 'x'], '--recover works only at a terminal'],
    [['issue', 'create', '--title', 'B', '--body', 'b', '--recover', 'x'], '--recover works only at a terminal'],
    [['pr', 'edit', '41', '--title', ''], 'A title cannot be empty.'],
    [['pr', 'close', '41', '-d=false'], 'Write -d without "="'],
    [['pr', 'comment', '41', '-b=Hello'], 'Write -b without "="'],
    [['pr', 'edit', '41'], 'Say what to change'],
    [['issue', 'edit', '12', '-R', 'acme/app'], 'Say what to change'],
    [['label', 'edit', 'bug'], 'Say what to change: --color'],
    [['pr', 'comment', '41'], 'Give the comment with --body.'],
    [['issue', 'comment', '12', '--body', ' '], 'Give the comment with --body.'],
    [['pr', 'review', '41', '--body', 'x'], 'Say which review it is'],
    [['pr', 'review', '41', '--approve', '--comment', '--body', 'x'], 'Say which review it is'],
    [['pr', 'review', '41', '--request-changes'], 'Give the words of the review with --body.'],
    [['pr', 'create', '--head', 'bench', '--title', 'B', '--body', 'b', '--draft=0'], '--draft is a switch'],
    [['pr', 'ready', '41', '--undo=F'], '--undo is a switch'],
    [['pr', 'close', '41', '-d=False'], '-d is a switch'],
    [['api', '-X', 'PATCH', 'repos/acme/app/issues/12', '-f', 'state=closed'], 'only for the plain command'],
  ];
  for (const [argv, words] of REFUSED)
    test(`gh ${argv.join(' ')}`, async () => {
      const w = everyday();
      expect(await w.gh(argv)).toEqual({ refused: expect.stringContaining(words) });
      expect(w.store.asks.size + w.sent.length).toBe(0);
    });

  test('what is locked already is not asked about; unlocking it is', async () => {
    const w = everyday();
    for (const [path, what] of [
      ['pulls/41', 'pr'],
      ['issues/12', 'issue'],
    ] as const) {
      const key = `/repos/acme/app/${path}`;
      w.github[key] = { ...(w.github[key] as object), locked: true };
      const number = path.split('/')[1] as string;
      expect(await w.gh([what, 'lock', number])).toEqual({ refused: expect.stringContaining('is locked already') });
      expect(w.store.asks.size).toBe(what === 'pr' ? 0 : 1);
      expect(await w.gh([what, 'unlock', number])).toEqual({ refused: expect.stringContaining('Still waiting') });
    }
  });

  test('a merged pull request is not closed, opened again or marked as ready; a closed one is not marked as ready', async () => {
    const PULL = '/repos/acme/app/pulls/41';
    for (const how of [{ merged: true }, { merged_at: '2026-01-02T03:04:05Z' }])
      for (const verb of ['close', 'reopen', 'ready']) {
        const w = everyday();
        w.github[PULL] = { ...(w.github[PULL] as object), state: 'closed', ...how };
        expect(await w.gh(['pr', verb, '41']), verb).toEqual({
          refused: expect.stringContaining(verb === 'ready' ? 'is not open' : 'is merged already'),
        });
        expect(w.store.asks.size).toBe(0);
      }
    const w = everyday();
    w.github[PULL] = { ...(w.github[PULL] as object), state: 'closed', merged: false, merged_at: null };
    expect(await w.gh(['pr', 'ready', '41'])).toEqual({ refused: expect.stringContaining('is not open') });
    expect(await w.gh(['pr', 'reopen', '41'])).toEqual({ refused: expect.stringContaining('Still waiting') });
  });

  test('a branch that is not there, or that has a pull request already', async () => {
    const make = ['pr', 'create', '--head', 'bench', '--title', 'B', '--body', 'b'];
    const w = everyday();
    expect(await w.gh([...make, '--base', 'nowhere'])).toEqual({
      refused: expect.stringContaining('GitHub has no branch "nowhere" here.'),
    });
    w.github['/repos/acme/app/pulls?state=open&head=acme%3Abench&base=main'] = [{ number: 41 }];
    expect(await w.gh(make)).toEqual({
      refused: expect.stringContaining('Pull request 41 is open from "bench" into "main" already.'),
    });
    expect(w.store.asks.size).toBe(0);
    expect(await w.gh([...make, '--base', 'next'])).toEqual({ refused: expect.stringContaining('Still waiting') });
  });

  test('a new issue may have no text', async () => {
    const w = everyday();
    expect(await w.gh(['issue', 'create', '--title', 'B', '--body', ''])).toEqual({
      refused: expect.stringContaining('Still waiting'),
    });
  });

  test('a pull request GitHub gives without its commit is not read', async () => {
    const w = everyday();
    w.github['/repos/acme/app/pulls/41'] = { id: 41, title: 'x', state: 'open' };
    expect(await w.gh(['pr', 'review', '41', '--approve'])).toEqual({
      refused: expect.stringContaining('did not say at which commit'),
    });
  });
});
