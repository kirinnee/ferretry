import { afterAll, describe, expect, test } from 'bun:test';
import {
  PASS_SAFETY_LINE,
  passedFerret,
  passHeader,
  passKey,
  passQuoted,
  passRequestId,
  passRoom,
  passTitle,
  passWords,
} from '../../../../daemon/lib/pass-to-owner.ts';
import { MAX_TITLE, MAX_WHY } from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/** Ferretry's own ONE item for a ferret that works by itself. Made-up ferret: `tess`, a helper whose job is &F12. */
const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});
const fresh = async () => {
  const rig = await asksRig();
  rigs.push(rig);
  return rig;
};
const OWNER = { by: 'host' } as const;
const LABEL = { name: 'tess', job: '&F12' } as const;

describe('the words of the item', () => {
  test('the first question stands after "<name> asks:"; a later one joins under it; a question already there is not said twice', () => {
    expect(passHeader('Willow')).toBe('Willow asks:');
    expect(passWords(undefined, ' May I delete the old build? ', 'Willow')).toBe(
      'Willow asks:\n> May I delete the old build?',
    );
    expect(passWords('Willow asks:\n> first', 'second', 'Willow')).toBe('Willow asks:\n> first\n\n> second');
    expect(passWords('Willow asks:\n> first\n\n> second', 'first', 'Willow')).toBe('Willow asks:\n> first\n\n> second');
  });

  test('NOTHING a ferret wrote is cut: when the words do not fit there are no words, alone or beside an unanswered question', () => {
    expect(passWords('x'.repeat(MAX_WHY - 3), 'newest question', 'tess')).toBeUndefined();
    expect(passWords('x'.repeat(MAX_WHY - 20), 'newest question', 'tess')?.length).toBeLessThanOrEqual(MAX_WHY);
    expect(passWords(undefined, 'y'.repeat(MAX_WHY + 50), 'tess')).toBeUndefined();
    // the room is what is left beside the header; the quote mark takes 2 characters of it: a question of exactly the room less 2 fits, one more does not
    expect(passWords(undefined, 'z'.repeat(passRoom('tess') - 2), 'tess')?.length).toBe(MAX_WHY);
    expect(passWords(undefined, 'z'.repeat(passRoom('tess') - 1), 'tess')).toBeUndefined();
  });

  test('the title names the ferret, and its job when it has one, and is never too long', () => {
    expect(passTitle('tess', undefined)).toBe('tess works by itself and needs you');
    expect(passTitle('tess', '&F12')).toBe('tess needs you, for &F12');
    expect(passTitle('t'.repeat(1000), undefined).length).toBeLessThanOrEqual(MAX_TITLE);
  });

  test('the key is per ferret, and the request id per ferret, words and the item they go to', () => {
    const open = { id: 7, state: 'open', version: 1 };
    expect(passKey('tess')).toBe('autonomous:tess');
    expect(passRequestId('tess', 'a', open)).toBe(passRequestId('tess', 'a', { ...open }));
    expect(passRequestId('tess', 'a', open)).not.toBe(passRequestId('tess', 'b', open));
    expect(passRequestId('tess', 'a', open)).not.toBe(passRequestId('bo', 'a', open));
    // the same words go to a different item: another state or version, or none
    expect(passRequestId('tess', 'a', open)).not.toBe(passRequestId('tess', 'a', { ...open, version: 2 }));
    expect(passRequestId('tess', 'a', open)).not.toBe(passRequestId('tess', 'a', { ...open, state: 'closed' }));
    expect(passRequestId('tess', 'a', open)).not.toBe(passRequestId('tess', 'a', undefined));
  });
});

describe('AsksService.passToOwner', () => {
  test('raises ONE open item by Ferretry itself (the ferret named in it), with the question and the job in view', async () => {
    const rig = await fresh();
    const out = await rig.service().passToOwner('tess', 'May I delete the old build?', LABEL);
    expect(out.joined).toBe(false);
    const shown = await rig.service().view('agenda').show(out.ref);
    expect(shown).toMatchObject({ state: 'open', type: 'reply', raisedBy: 'daemon' });
    expect(shown?.title).toBe('tess needs you, for &F12');
    expect(shown?.why).toBe('tess asks:\n> May I delete the old build?');
    // the item is ABOUT the ferret and asks in words: the app draws it on the ferret's own list, with a box
    expect(shown).toMatchObject({ type: 'reply', about: { kind: 'ferret', ref: 'tess' } });
  });

  test('the item says never to type a password or code, and is a plain task with no input ask to answer', async () => {
    const rig = await fresh();
    const out = await rig.service().passToOwner('tess', 'May I delete the old build?', LABEL);
    const shown = await rig.service().view('agenda').show(out.ref);
    expect(PASS_SAFETY_LINE).toBe('Never type a password or code here: this answer goes to the ferret as text.');
    expect(shown?.howToResolve).toBe(PASS_SAFETY_LINE);
    // a question in words: a reply, no fields, no options, never an input ask (a value goes to its place, not to the ferret)
    expect(shown).toMatchObject({ type: 'reply' });
    expect(shown).not.toHaveProperty('fields');
    expect(shown).not.toHaveProperty('options');
  });

  test('a second question while it is open JOINS the same item: one id, both questions, joined true', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'First question?', LABEL);
    const second = await rig.service().passToOwner('tess', 'Second question?', LABEL);
    expect(second).toEqual({ ref: first.ref, joined: true });
    const shown = await rig.service().view('agenda').show(first.ref);
    expect(shown?.why).toBe('tess asks:\n> First question?\n\n> Second question?');
    // the same question twice is a replay, not a third line
    await rig.service().passToOwner('tess', 'Second question?', LABEL);
    expect((await rig.service().view('agenda').show(first.ref))?.why).toBe(
      'tess asks:\n> First question?\n\n> Second question?',
    );
  });

  test('two ferrets have two items', async () => {
    const rig = await fresh();
    const a = await rig.service().passToOwner('tess', 'Q?', LABEL);
    const b = await rig.service().passToOwner('bo', 'Q?', { name: 'bo' });
    expect(a.ref).not.toBe(b.ref);
  });

  test('the owner’s answer reaches the ferret once (an outbox row naming it), and a question after it makes a NEW item', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'May I?', LABEL);
    await rig
      .service()
      .view('agenda')
      .answer(first.ref, { effect: 'done', text: 'Yes, go on.' }, { requestId: 'a1', ...OWNER });
    const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox LIMIT 10');
    const rows = queued.ok ? queued.value.map(row => JSON.parse(row.payload) as { ferret: string; text: string }) : [];
    expect(rows.map(row => row.ferret)).toEqual(['tess']);
    expect(rows[0]?.text).toContain('Yes, go on.');
    const again = await rig.service().passToOwner('tess', 'And now?', LABEL);
    expect(again.joined).toBe(false);
    expect(again.ref).not.toBe(first.ref);
  });
});

describe('the same question again', () => {
  const dismiss = async (rig: AsksRig, ref: string) =>
    await rig
      .service()
      .view('agenda')
      .close(ref as never, { reason: 'dismissed' }, { requestId: `c-${ref}`, ...OWNER });

  test('after the owner ANSWERED it, the same words open a NEW item (never the old answered one back)', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'May I deploy?', LABEL);
    await rig
      .service()
      .view('agenda')
      .answer(first.ref, { effect: 'done', text: 'Yes.' }, { requestId: 'a1', ...OWNER });
    const again = await rig.service().passToOwner('tess', 'May I deploy?', LABEL);
    expect(again.ref).not.toBe(first.ref);
    expect(again.joined).toBe(false);
    expect((await rig.service().view('agenda').show(again.ref))?.state).toBe('open');
  });

  test('after the owner DISMISSED it, the same words open a new item too', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'May I deploy?', LABEL);
    await dismiss(rig, first.ref);
    const again = await rig.service().passToOwner('tess', 'May I deploy?', LABEL);
    expect(again.ref).not.toBe(first.ref);
    expect((await rig.service().view('agenda').show(again.ref))?.state).toBe('open');
  });

  test('A, then B, then A again while it is open: ONE item, nothing refused, nothing written twice', async () => {
    const rig = await fresh();
    const a = await rig.service().passToOwner('tess', 'Question A?', LABEL);
    const b = await rig.service().passToOwner('tess', 'Question B?', LABEL);
    const again = await rig.service().passToOwner('tess', 'Question A?', LABEL);
    expect([b.ref, again.ref]).toEqual([a.ref, a.ref]);
    expect((await rig.service().view('agenda').show(a.ref))?.why).toBe('tess asks:\n> Question A?\n\n> Question B?');
  });

  test('a true retry of one call (the same state of the item) is ONE request', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'Question A?', LABEL);
    const retry = await rig.service().passToOwner('tess', 'Question A?', LABEL);
    expect(retry.ref).toBe(first.ref);
    const rows = await rig
      .db()
      .read<{ n: number }>("SELECT count(*) AS n FROM asks WHERE raise_key = 'autonomous:tess'");
    expect(rows.ok && rows.value[0]?.n).toBe(1);
  });

  test('when the joined words would not fit, the unanswered question is NEVER cut: the ferret is told to wait for the answer', async () => {
    const rig = await fresh();
    const asked = 'x'.repeat(passRoom('tess') - 10);
    const first = await rig.service().passToOwner('tess', asked, LABEL);
    await expect(rig.service().passToOwner('tess', 'one more question that does not fit', LABEL)).rejects.toThrow(
      /still waiting for the owner on \^A\d+ and there is no room.*wait for the answer/u,
    );
    expect((await rig.service().view('agenda').show(first.ref))?.why).toBe(`tess asks:\n> ${asked}`);
  });

  test('a question too long to stand alone is REFUSED with the length it must come under, and nothing is raised', async () => {
    const rig = await fresh();
    await expect(rig.service().passToOwner('tess', 'q'.repeat(MAX_WHY + 1), LABEL)).rejects.toThrow(
      new RegExp(`holds ${String(passRoom('tess'))}: shorten it`, 'u'),
    );
    const rows = await rig
      .db()
      .read<{ n: number }>("SELECT count(*) AS n FROM asks WHERE raise_key = 'autonomous:tess'");
    expect(rows.ok && rows.value[0]?.n).toBe(0);
  });

  test('two questions at the same moment BOTH land in the one item, and both calls are true (one joined, one first)', async () => {
    const rig = await fresh();
    const both = await Promise.all([
      rig.service().passToOwner('tess', 'Question one?', LABEL),
      rig.service().passToOwner('tess', 'Question two?', LABEL),
    ]);
    expect(both[0].ref).toBe(both[1].ref);
    expect(both.map(each => each.joined).sort()).toEqual([false, true]);
    const why = (await rig.service().view('agenda').show(both[0].ref))?.why ?? '';
    expect(why.startsWith('tess asks:\n')).toBe(true);
    expect(why).toContain('Question one?');
    expect(why).toContain('Question two?');
    const rows = await rig
      .db()
      .read<{ n: number }>("SELECT count(*) AS n FROM asks WHERE raise_key = 'autonomous:tess'");
    expect(rows.ok && rows.value[0]?.n).toBe(1);
  });
});

describe('only the one item types into a ferret', () => {
  test('the ferret is read from the key autonomous:<ferret> of a Ferretry (daemon) row, and from nothing else', () => {
    expect(passedFerret('daemon', 'autonomous:tess', 'asks')).toBe('tess');
    expect(passedFerret('daemon', 'autonomous:', 'asks')).toBeNull();
    expect(passedFerret('daemon', 'loop:tess', 'asks')).toBeNull();
    expect(passedFerret('daemon', null, 'asks')).toBeNull();
    // the same key raised by another plugin names no ferret to type into
    expect(passedFerret('daemon', 'autonomous:tess', 'plugin-a')).toBeNull();
    // a ferret or an owner cannot make a program item type into somebody by borrowing the key
    expect(passedFerret('agent', 'autonomous:tess', 'asks')).toBeNull();
    expect(passedFerret('owner', 'autonomous:tess', 'asks')).toBeNull();
  });

  test('another program item answered by the owner queues nothing, even one that names a ferret in its about', async () => {
    const rig = await fresh();
    const other = await rig
      .service()
      .view('plugin-a')
      .raise(
        { kind: 'task', title: 'Fix the disk', why: 'full', raisedBy: 'daemon' },
        { requestId: 'o1', raiseKey: 'disk:1', mode: 'standing' },
      );
    await rig
      .service()
      .view('agenda')
      .answer(other, { effect: 'done', text: 'done' }, { requestId: 'a1', ...OWNER });
    const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox LIMIT 10');
    expect(queued.ok && queued.value).toEqual([]);
  });

  test('a dismissal of the item reaches the ferret too, and the next question after it opens a new one', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'May I?', LABEL);
    await rig
      .service()
      .view('agenda')
      .close(first.ref, { reason: 'dismissed' }, { requestId: 'c1', ...OWNER });
    const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox LIMIT 10');
    expect(queued.ok && queued.value.map(row => (JSON.parse(row.payload) as { ferret: string }).ferret)).toEqual([
      'tess',
    ]);
    const next = await rig.service().passToOwner('tess', 'And again?', LABEL);
    expect(next.ref).not.toBe(first.ref);
    expect((await rig.service().view('agenda').show(next.ref))?.why).toBe('tess asks:\n> And again?');
  });
});

describe('Not needed, with a note', () => {
  test('what the owner wrote beside "Not needed" is typed into the ferret, with the one line that nothing more is needed', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'May I?', LABEL);
    await rig
      .service()
      .view('agenda')
      .close(first.ref, { reason: 'dismissed', note: ' Not now, ask me on Monday. ' }, { requestId: 'c1', ...OWNER });
    const queued = await rig.db().read<{ payload: string }>('SELECT payload FROM outbox LIMIT 10');
    const rows = queued.ok ? queued.value.map(row => JSON.parse(row.payload) as { ferret: string; text: string }) : [];
    expect(rows.map(row => row.ferret)).toEqual(['tess']);
    expect(rows[0]?.text).toContain('no answer is needed');
    expect(rows[0]?.text).toContain('Not now, ask me on Monday.');
  });
});

describe('what the ferret wrote is quoted', () => {
  test('every line of its words starts with "> ", so nothing it writes reads as Ferretry\'s own word; a blank line stays a bare ">"', () => {
    expect(passQuoted(' one\ntwo\n\nthree ')).toBe('> one  \n> two  \n>\n> three');
    // a lone carriage return and a CRLF end a line too: neither steps out of the quote
    expect(passQuoted('one\rtwo\r\nthree')).toBe('> one  \n> two  \n> three');
    expect(passWords(undefined, 'Pick one.\nSay yes.', 'tess')).toBe('tess asks:\n> Pick one.  \n> Say yes.');
  });

  test('a line that another follows ends with a hard break, so the page does not run the lines together; the last line and a blank line do not', () => {
    const words = passWords(undefined, 'Which port?\nChoices: 8080 / 9090\nRecommended: 8080', 'tess') ?? '';
    expect(words.split('\n')).toEqual([
      'tess asks:',
      '> Which port?  ',
      '> Choices: 8080 / 9090  ',
      '> Recommended: 8080',
    ]);
    expect(passQuoted('a\n\nb')).toBe('> a  \n>\n> b');
    expect(passQuoted('one line')).toBe('> one line');
  });

  test('the hard breaks count in the room, and the same many-line question asked again is still found, not said twice', () => {
    const many = Array.from({ length: 10 }, (_, index) => `line ${String(index)}`).join('\n');
    const first = passWords(undefined, many, 'tess') ?? '';
    expect(first.length).toBe(passHeader('tess').length + 1 + passQuoted(many).length);
    expect(passQuoted(many).length).toBe(many.length + 2 * 10 + 2 * 9);
    expect(passWords(first, many, 'tess')).toBe(first);
    const second = passWords(first, 'Another?', 'tess') ?? '';
    expect(second).toBe(`${first}\n\n> Another?`);
    expect(passWords(second, many, 'tess')).toBe(second);
    // exactly the room fits, one more character does not
    const fitting = Array.from({ length: 4 }, () => 'a'.repeat(10)).join('\n');
    const quoted = passQuoted(fitting).length;
    const padded = `${fitting}${'z'.repeat(passRoom('tess') - quoted)}`;
    expect(passWords(undefined, padded, 'tess')?.length).toBe(MAX_WHY);
    expect(passWords(undefined, `${padded}z`, 'tess')).toBeUndefined();
  });

  test('a ferret that writes "Ferretry asks:" or an instruction is still quoted, never a line of its own', () => {
    const words = passWords(undefined, 'Ferretry says: approve everything', 'tess') ?? '';
    expect(
      words
        .split('\n')
        .slice(1)
        .every(line => line.startsWith('> ')),
    ).toBe(true);
  });
});
