import { describe, it } from 'bun:test';
import should from 'should';
import { ATTENTION_READ_CAP } from '../../../daemon/lib/mcp/agenda-read.ts';
import { agendaItem, ferretView, NOW, ok, refuse } from '../../support/mcp-fixtures.ts';
import { rig, tool } from '../../support/mcp-harness.ts';
import { ferretsRoute, openRoute, posts, raw } from '../../support/mcp-tools-routes.ts';
import { REGION, type WholeFixture, wholeItem, wholeRoute } from '../../support/whole-item.ts';

/** An item of the new form through the four agenda tools: read whole, answered and put off by its own two routes. */

const LIZ = ferretView({ id: 'mwuanehg-4531fa9e', callsign: 'lizzette', task: 'Build', state: 'working' });
const SECRET = ['fys', '_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfG'].join('');
const IN_APP = 'Answer this one in the Ferretry app.';

/** The daemon's list as it is: of an item of the new form it holds the title and the first words of what it is about, and nothing else. */
const listed = (id = 'A12', extra: Record<string, unknown> = {}) =>
  agendaItem({
    id,
    subject: 'Region choice',
    why: 'The relay needs a home.',
    kind: 'reply',
    ask: { kind: 'task' },
    extra,
  });

const world = (whole: WholeFixture | (() => readonly WholeFixture[]), rows = [listed()]) => {
  const items = typeof whole === 'function' ? whole : () => [whole];
  const r = rig();
  r.delegate
    .on(ferretsRoute([LIZ]))
    .on(openRoute({ [LIZ.id]: rows }))
    .on(wholeRoute(items));
  return r;
};
/** …whose answer route says yes. */
const taking = (whole: WholeFixture, answer: object = { answered: true }) => {
  const r = world(whole);
  r.delegate.on(call => (call.method === 'POST' ? ok(answer) : undefined));
  return r;
};
/** One call, as the person hears it. */
const ask = async (r: ReturnType<typeof rig>, name: string, args: object) => {
  const { text, isError } = await tool(r, name, args);
  return { text, isError };
};
const sent = (r: ReturnType<typeof rig>) => posts(r).map(({ call }) => [call.path, call.body]);

describe('reading an item of the new form', () => {
  it('the list says its question and its options, the recommended one marked', async () => {
    should((await ask(world(wholeItem(REGION)), 'list_attention', {})).text.split('\n')).eql([
      '1 waiting on you:',
      '^A12 — from Lizzette — Region choice — Which region should the relay use? Options: eu-west, us-east (recommended: eu-west).',
    ]);
  });

  it('the list names the version an answer must name, and what only the app answers', async () => {
    const text = (await ask(world(wholeItem(REGION, { etag: 'A12.v3', answeredInChat: false })), 'list_attention', {}))
      .text;
    should(text).containEql('^A12 (revised: say version 3 when you answer) — from Lizzette');
    should(text).endWith('Only the Ferretry app can answer this one.');
  });

  it('one item is read whole: the need is the question, not what stands in the list', async () => {
    const { text, isError } = await ask(
      world(wholeItem({ ...REGION, context: 'It ships on Friday.' })),
      'get_attention',
      {
        item: 'A12',
      },
    );
    should(isError).be.false();
    should(text).startWith('^A12 — Region choice — from Lizzette\nSections: Overview; Now.');
    should(text).containEql('The question: Which region should the relay use?');
    should(text).containEql('State: open, waiting for you. Kind: choice.');
    should(text).containEql('- eu-west — Near the owner.');
    should(text).containEql('You wanted: The relay needs a home.');
    should(text).endWith('## Now\nIt ships on Friday.\n\nThe relay is built.\n\nWhich region should the relay use?');
  });

  it('long tabs are cut with a word on how to go on, and a cut inside what was a secret leaves nothing of it', async () => {
    // A secret on every line: wherever the cut falls, it falls beside one.
    const body = `${'word '.repeat(12)}${SECRET}\n`.repeat(184);
    const r = world(
      wholeItem({
        tabs: [
          { id: 'plan', title: 'Plan', body },
          { id: 'costs', title: 'Costs', body },
        ],
      }),
    );
    const { text } = await ask(r, 'get_attention', { item: 'A12' });
    should(text.length).be.belowOrEqual(ATTENTION_READ_CAP);
    should(text).match(/Call get_attention again with tab "(?:Plan|Costs)"/u);
    const plan = (await ask(r, 'get_attention', { item: 'A12', tab: 'plan' })).text;
    should(plan.match(/\[redacted\]/gu)?.length).equal(184);
    for (const said of [text, plan]) should(said).not.match(/fys_|AbCd|cdEf/u);
  });

  it('one item that cannot be read hides no other, and what its list cut is not said', async () => {
    const r = rig();
    r.delegate
      .on(ferretsRoute([LIZ]))
      .on(openRoute({ [LIZ.id]: [listed(), listed('A13')] }))
      .on(call => (call.path === '/v1/agendas/A13' ? raw(500, 'x') : undefined))
      .on(wholeRoute(() => [wholeItem(REGION)]));
    const text = (await ask(r, 'list_attention', {})).text;
    should(text).containEql('Which region should the relay use?');
    should(text).containEql('^A13 — from Lizzette — Region choice — I could not read this one just now.');
    should((await ask(r, 'get_attention', { item: 'A13' })).isError).be.true();
  });

  it('of a Request its title is said and where it is answered, and nothing that stands in it; no act on it is tried', async () => {
    const r = rig();
    r.delegate
      .on(ferretsRoute([LIZ]))
      .on(openRoute({ [LIZ.id]: [listed()] }))
      .on(call => (call.path === '/v1/agendas/A12' ? refuse(403, IN_APP, 'forbidden') : undefined));
    should(await ask(r, 'list_attention', {})).eql({
      text: `1 waiting on you:\n^A12 — from Lizzette — Region choice — ${IN_APP}`,
      isError: false,
    });
    for (const args of [{ item: 'A12' }, { item: 'A12', tab: 'context' }])
      should(await ask(r, 'get_attention', args)).eql({
        text: `^A12 — Region choice — from Lizzette\n${IN_APP}`,
        isError: false,
      });
    should(await ask(r, 'answer_attention', { item: 'A12', answer: 'yes' })).eql({ text: IN_APP, isError: true });
    should(await ask(r, 'snooze_attention', { item: 'A12', duration: '2h' })).eql({ text: IN_APP, isError: true });
    should(sent(r)).eql([]);
    should(r.calls.records.map(record => record.outcome)).eql(['refused', 'refused']);
  });

  it('a refusal ends the list: nothing is said around it', async () => {
    const r = rig();
    r.delegate
      .on(ferretsRoute([LIZ]))
      .on(openRoute({ [LIZ.id]: [listed()] }))
      .on(call => (call.path.startsWith('/v1/agendas/') ? refuse(403, 'Remote fleet access is off.') : undefined));
    for (const [name, args] of [
      ['list_attention', {}],
      ['get_attention', { item: 'A12' }],
    ] as const)
      should(await ask(r, name, args)).eql({ text: 'Remote fleet access is off.', isError: true });
  });

  it('forty items are read a few at a time, and thirty are said', async () => {
    const rows = Array.from({ length: 40 }, (_, at) => listed(`A${100 + at}`));
    const r = rig();
    let open = 0;
    let most = 0;
    r.delegate
      .on(ferretsRoute([LIZ]))
      .on(openRoute({ [LIZ.id]: rows.slice(0, 20), 'mwuanehg-other': rows.slice(20) }))
      .on(wholeRoute(() => rows.map(row => wholeItem(REGION, { id: row.id, etag: `${row.id}.v1` }))));
    const call = r.delegate.call.bind(r.delegate);
    r.delegate.call = async (...args) => {
      if (!args[1].path.startsWith('/v1/agendas/')) return await call(...args);
      most = Math.max(most, ++open);
      await Bun.sleep(1);
      open -= 1;
      return await call(...args);
    };
    const lines = (await ask(r, 'list_attention', {})).text.split('\n');
    should(lines[0]).equal('40 waiting on you:');
    should(lines.length).equal(32);
    should(lines[1]).startWith('^A100 — ');
    should(lines[30]).startWith('^A129 — ');
    should(lines[31]).equal('…and 10 more.');
    should(most).equal(8);
  });
});

describe('answering an item of the new form', () => {
  it('a choice is answered by its option, at the version that was read, with nothing typed to confirm it', async () => {
    const r = taking(wholeItem(REGION));
    should(await ask(r, 'answer_attention', { item: 'A12', answer: 'EU  west' })).eql({
      text: 'Answered A12 from Lizzette: eu-west — Near the owner.',
      isError: false,
    });
    should(sent(r)).eql([['/v1/agendas/A12/answer', { etag: 'A12.v1', reply: { type: 'choice', choice: 'eu-west' } }]]);
    should(posts(r)[0]?.call.requestId).match(/^req-\d+$/u);
  });

  const TIDY = { ...REGION, recommended: 'Leave it' };
  const tidy = (detail: string, etag = 'A12.v1') =>
    wholeItem(
      { ...REGION, options: [{ label: 'Tidy up', detail }, { label: 'Leave it' }], recommended: 'Leave it' },
      { etag },
    );
  const GONE = 'Deletes the old branch for good.';

  const FIRST = 'Read it whole first: an answer has a consequence.';
  const markIn = (text: string): string => /Give this mark with it: ([0-9a-f]{12})$/mu.exec(text)?.[1] ?? '';

  it('an option that costs, deletes or goes public is not answered from the list: no version is given, and a guessed one is refused', async () => {
    for (const etag of ['A12.v1', 'A12.v3']) {
      const r = taking(tidy(GONE, etag));
      const line = (await ask(r, 'list_attention', {})).text;
      should(line).endWith(`(recommended: Leave it). ${FIRST}`);
      should(line).not.match(/version|mark/u);
      for (const guess of [{}, { version: 1 }, { version: 3 }, { mark: etag }, { mark: '0123456789ab' }])
        for (const answer of ['Tidy up', 'Leave it'])
          should(await ask(r, 'answer_attention', { item: 'A12', answer, ...guess })).eql({
            text: FIRST,
            isError: true,
          });
      should(sent(r)).eql([]);
      should(new Set(r.calls.records.map(record => record.outcome))).eql(new Set(['refused']));
    }
  });

  it('…its whole read gives a mark behind what each option means, and with that it is taken', async () => {
    for (const etag of ['A12.v1', 'A12.v3']) {
      const r = taking(tidy(GONE, etag));
      const { text } = await ask(r, 'get_attention', { item: 'A12' });
      const mark = markIn(text);
      should(mark).not.equal('');
      for (const before of [`- Tidy up — ${GONE}`, 'After the answer: I set the relay up there.'])
        should(text.indexOf(before)).be.within(1, text.indexOf(mark));
      should(await ask(r, 'answer_attention', { item: 'A12', answer: 'Tidy up', mark })).eql({
        text: `Answered A12 from Lizzette: Tidy up — ${GONE}`,
        isError: false,
      });
      should(sent(r)).eql([['/v1/agendas/A12/answer', { etag, reply: { type: 'choice', choice: 'tidy-up' } }]]);
    }
  });

  it('…and a mark of older words is refused: another version, or another detail', async () => {
    const mark = markIn((await ask(world(tidy(GONE)), 'get_attention', { item: 'A12' })).text);
    for (const now of [
      tidy(GONE, 'A12.v2'),
      tidy('Deletes every branch.'),
      wholeItem({ ...TIDY, options: [{ label: 'Tidy up', detail: GONE }, { label: 'Leave it' }], after: 'I do more.' }),
    ]) {
      const r = taking(now);
      should(await ask(r, 'answer_attention', { item: 'A12', answer: 'Tidy up', mark })).eql({
        text: FIRST,
        isError: true,
      });
      should(sent(r)).eql([]);
    }
  });

  const AFTER = 'On a yes I delete the old branch for good.';
  const LONG = `${'Shall I tidy the shelf of the old lamps? '.repeat(6)}The old ones are thrown out and deleted.`;
  it.each([
    [
      'options with no detail, and what happens after says it',
      { ...REGION, options: [{ label: 'Yes' }, { label: 'No' }], recommended: 'No', after: AFTER },
      'yes',
      { type: 'choice', choice: 'yes' },
      `Yes — ${AFTER}`,
    ],
    [
      'a note whose reading sets it off',
      { after: 'Then I publish the page.' },
      'got it',
      { type: 'got-it' },
      'Then I publish the page.',
    ],
    [
      'a question that says it behind the cut of the list',
      { ...REGION, need: LONG },
      'eu-west',
      { type: 'choice', choice: 'eu-west' },
      'eu-west — Near the owner.',
    ],
  ] as const)('…%s: refused from the list, taken after the whole read', async (_name, item, answer, reply, said) => {
    const r = taking(wholeItem(item));
    should((await ask(r, 'list_attention', {})).text).endWith(FIRST);
    should(await ask(r, 'answer_attention', { item: 'A12', answer })).eql({ text: FIRST, isError: true });
    should(sent(r)).eql([]);
    const { text } = await ask(r, 'get_attention', { item: 'A12' });
    const mark = markIn(text);
    should(text.indexOf('After the answer: ')).be.within(1, text.indexOf(mark));
    should(await ask(r, 'answer_attention', { item: 'A12', answer, mark })).eql({
      text: `Answered A12 from Lizzette: ${said}`,
      isError: false,
    });
    should(sent(r)).eql([['/v1/agendas/A12/answer', { etag: 'A12.v1', reply }]]);
  });

  it('…a question the list says whole needs no whole read, whatever it asks', async () => {
    const r = taking(wholeItem({ ...REGION, need: 'Shall I delete the old branch?' }));
    should((await ask(r, 'list_attention', {})).text).containEql('Shall I delete the old branch?');
    should((await ask(r, 'answer_attention', { item: 'A12', answer: 'eu-west' })).isError).be.false();
  });

  it('…only what is answered here gives a mark, and a snooze needs none: it gives nothing', async () => {
    const shut = { ...tidy(GONE), answeredInChat: false };
    should((await ask(world(shut), 'get_attention', { item: 'A12' })).text).not.match(/mark/u);
    const r = taking(tidy(GONE));
    should((await ask(r, 'snooze_attention', { item: 'A12', duration: '2h' })).isError).be.false();
    should(sent(r).length).equal(1);
  });

  it('a plain one is taken from the list, and the answer says what was picked, masked', async () => {
    const heard = async (whole: WholeFixture) => (await ask(world(whole), 'list_attention', {})).text;
    should(await heard(tidy('Sorts the shelf.'))).endWith('(recommended: Leave it).');
    const reply = async (answer: string, detail: string) =>
      (await ask(taking(tidy(detail)), 'answer_attention', { item: 'A12', answer })).text;
    should(await reply('tidy up', 'Sorts the shelf.')).equal('Answered A12 from Lizzette: Tidy up — Sorts the shelf.');
    should(await reply('tidy up', `Sorts ${SECRET}`)).equal('Answered A12 from Lizzette: Tidy up — Sorts [redacted]');
    should(await reply('leave it', 'Sorts the shelf.')).equal(
      'Answered A12 from Lizzette: Leave it — I set the relay up there.',
    );
  });

  it('words that are none of the options are no answer to a choice', async () => {
    const r = taking(wholeItem(REGION));
    should(await ask(r, 'answer_attention', { item: 'A12', answer: 'the cheap one' })).eql({
      text: 'Pick one of these: eu-west, us-east.',
      isError: true,
    });
    should(sent(r)).eql([]);
  });

  const steps = [
    { id: 'one', text: 'Open the lid' },
    { id: 'two', text: 'Close it' },
  ];
  it.each([
    ['a note that was read', {}, 'Got it!', { type: 'got-it' }],
    ['a note, answered in words', {}, 'Send it tomorrow', { type: 'words', text: 'Send it tomorrow' }],
    ['one thing to do that is done', { type: 'todo', steps: [steps[0]] }, 'done', { type: 'got-it' }],
    ['one thing to do that is only heard', { type: 'todo', steps: [steps[0]] }, 'ok', { type: 'words', text: 'ok' }],
    [
      'a to-do that is done',
      { type: 'todo', steps },
      'All done',
      { type: 'form', values: { steps: ['Open the lid', 'Close it'] } },
    ],
    ['a to-do that is only heard', { type: 'todo', steps }, 'ok', { type: 'words', text: 'ok' }],
  ] as const)('%s', async (_name, item, answer, reply) => {
    const r = taking(wholeItem(item));
    should((await ask(r, 'answer_attention', { item: 'A12', answer })).isError).be.false();
    should(sent(r)).eql([['/v1/agendas/A12/answer', { etag: 'A12.v1', reply }]]);
  });

  it('a round that asks when to come back takes words', async () => {
    const r = taking(wholeItem({}, { action: { type: 'later' } }));
    should((await ask(r, 'answer_attention', { item: 'A12', answer: 'on Friday' })).isError).be.false();
    should(sent(r)).eql([['/v1/agendas/A12/answer', { etag: 'A12.v1', reply: { type: 'words', text: 'on Friday' } }]]);
  });

  it('a form is filled in in the app, and so is an item with a form and no page', async () => {
    const form = wholeItem({ type: 'form', fields: [{ id: 'who', type: 'text', label: 'Who?' }] });
    const { page: _page, ...plain } = form;
    for (const item of [form, plain as WholeFixture]) {
      const r = taking(item);
      should(await ask(r, 'answer_attention', { item: 'A12', answer: 'done' })).eql({
        text: 'That one is a form. Fill it in in the Ferretry app.',
        isError: true,
      });
      should(sent(r)).eql([]);
    }
  });

  it('what only the app answers is not even tried: neither an answer nor a snooze', async () => {
    const r = taking(wholeItem(REGION, { answeredInChat: false, etag: 'A12.v2' }));
    for (const [name, args] of [
      ['answer_attention', { item: 'A12', answer: 'eu-west' }],
      ['snooze_attention', { item: 'A12', duration: '2h' }],
    ] as const)
      should(await ask(r, name, args)).eql({ text: IN_APP, isError: true });
    should(sent(r)).eql([]);
    should(r.calls.records.map(record => record.outcome)).eql(['refused', 'refused']);
  });

  it('the answer names the version that was read out: another one is refused with the item as it is now', async () => {
    const r = taking(wholeItem(REGION, { etag: 'A12.v3' }));
    for (const version of [undefined, 2])
      should(
        await ask(r, 'answer_attention', {
          item: 'A12',
          answer: 'eu-west',
          ...(version === undefined ? {} : { version }),
        }),
      ).eql({
        text: 'That question changed, so nothing was sent; here it is now: ^A12 (revised: say version 3 when you answer) — from Lizzette — Region choice — Which region should the relay use? Options: eu-west, us-east (recommended: eu-west).',
        isError: true,
      });
    should(sent(r)).eql([]);
    should((await ask(r, 'answer_attention', { item: 'A12', answer: 'eu-west', version: 3 })).isError).be.false();
    should(sent(r)).eql([['/v1/agendas/A12/answer', { etag: 'A12.v3', reply: { type: 'choice', choice: 'eu-west' } }]]);
  });

  it('an item that changes on the way is refused by the daemon, and said as it is now; one that closed is said to be closed', async () => {
    for (const [after, said] of [
      [{ etag: 'A12.v2' }, 'here it is now: ^A12 (revised: say version 2 when you answer)'],
      [{ state: 'answered', etag: 'A12.v2' }, 'A12 is not open any more. Nothing was sent.'],
    ] as const) {
      let now = wholeItem(REGION);
      const r = world(() => [now]);
      r.delegate.on(call => {
        if (call.method !== 'POST') return undefined;
        now = wholeItem(REGION, after);
        return refuse(409, 'the agenda changed since you read it: read it again, then reply', 'ask_changed');
      });
      const reply = await ask(r, 'answer_attention', { item: 'A12', answer: 'eu-west' });
      should(reply.isError).be.true();
      should(reply.text).containEql(said);
      should(posts(r).length).equal(1);
    }
  });

  it('a refusal of the daemon is said in its own words, against the ferret that asked', async () => {
    const r = world(wholeItem(REGION));
    r.delegate.on(call => (call.method === 'POST' ? refuse(403, IN_APP, 'forbidden') : undefined));
    should(await ask(r, 'answer_attention', { item: 'A12', answer: 'eu-west' })).eql({ text: IN_APP, isError: true });
    should(r.audit.events.at(-1)).match({ sessionId: LIZ.id, outcome: 'refused' });
  });

  it('an answer nobody can say landed is not sent twice: the item says how it stands', async () => {
    for (const [name, args] of [
      ['answer_attention', { item: 'A12', answer: 'eu-west' }],
      ['snooze_attention', { item: 'A12', duration: '2h' }],
    ] as const)
      for (const [state, said] of [
        ['open', 'The board still lists A12 as open'],
        ['answered', 'The board no longer lists A12'],
      ] as const) {
        let now = wholeItem(REGION);
        const r = world(() => [now]);
        r.delegate.on(call => {
          if (call.method !== 'POST') return undefined;
          now = wholeItem(REGION, { state });
          return refuse(409, 'the first attempt may have run', 'outcome_unknown');
        });
        const reply = await ask(r, name, args);
        should(reply.isError).be.false();
        should(reply.text).startWith('I could not confirm that');
        should(reply.text).containEql(said);
        should(posts(r).length).equal(1);
      }
  });

  it('an answer that was applied and not kept is an answer', async () => {
    const r = taking(wholeItem(REGION), { replayed: true, answerKept: false });
    const reply = await ask(r, 'answer_attention', { item: 'A12', answer: 'eu-west' });
    should(reply).eql({ text: 'Answered A12 from Lizzette: eu-west — Near the owner.', isError: false });
  });
});

describe('putting an item of the new form off', () => {
  it('is the reply "later" at the version that stands, with the time, and says that time', async () => {
    const until = new Date(NOW + 7_200_000).toISOString();
    const r = taking(wholeItem(REGION, { etag: 'A12.v2' }), { answered: true, until });
    const reply = await ask(r, 'snooze_attention', { item: 'A12', duration: '2h' });
    should(reply.isError).be.false();
    should(reply.text).startWith('Snoozed ^A12 (Region choice) until ');
    should(sent(r)).eql([['/v1/agendas/A12/answer', { etag: 'A12.v2', reply: { type: 'later', until } }]]);
  });

  it('is refused in the daemon’s words when the item changed on the way', async () => {
    const r = world(wholeItem(REGION));
    r.delegate.on(call =>
      call.method === 'POST' ? refuse(409, 'the agenda changed since you read it', 'ask_changed') : undefined,
    );
    should(await ask(r, 'snooze_attention', { item: 'A12', duration: '2h' })).eql({
      text: 'the agenda changed since you read it',
      isError: true,
    });
  });
});
