import { afterAll, describe, expect, test } from 'bun:test';
import {
  PASS_SAFETY_LINE,
  passedFerret,
  passKey,
  passRequestId,
  passTitle,
  passWords,
} from '../../../../daemon/lib/pass-to-owner.ts';
import { MAX_TITLE, MAX_WHY } from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/** Ferretry's own ONE item for a ferret that works by itself. Made-up ferret: `tess`, a helper whose job is task F12. */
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
const LABEL = { name: 'tess', job: 'task F12' } as const;

describe('the words of the item', () => {
  test('the first question is the words; a later one joins under it; a question already there is not said twice', () => {
    expect(passWords(undefined, ' May I delete the old build? ')).toBe('May I delete the old build?');
    expect(passWords('first', 'second')).toBe('first\n\nsecond');
    expect(passWords('first\n\nsecond', 'first')).toBe('first\n\nsecond');
  });

  test('when the room runs out the oldest words give way, so the newest question is whole', () => {
    const joined = passWords('x'.repeat(MAX_WHY - 3), 'newest question');
    expect(joined.length).toBe(MAX_WHY);
    expect(joined.endsWith('newest question')).toBe(true);
    expect(passWords(undefined, 'y'.repeat(MAX_WHY + 50)).length).toBeLessThanOrEqual(MAX_WHY);
  });

  test('the title names the ferret, and its job when it has one, and is never too long', () => {
    expect(passTitle('tess', undefined)).toBe('tess works by itself and needs you');
    expect(passTitle('tess', 'task F12')).toBe('tess needs you, for task F12');
    expect(passTitle('t'.repeat(1000), undefined).length).toBeLessThanOrEqual(MAX_TITLE);
  });

  test('the key is per ferret, and the request id per ferret and words', () => {
    expect(passKey('tess')).toBe('autonomous:tess');
    expect(passRequestId('tess', 'a')).toBe(passRequestId('tess', 'a'));
    expect(passRequestId('tess', 'a')).not.toBe(passRequestId('tess', 'b'));
    expect(passRequestId('tess', 'a')).not.toBe(passRequestId('bo', 'a'));
  });
});

describe('AsksService.passToOwner', () => {
  test('raises ONE open item by Ferretry itself (the ferret named in it), with the question and the job in view', async () => {
    const rig = await fresh();
    const out = await rig.service().passToOwner('tess', 'May I delete the old build?', LABEL);
    expect(out.joined).toBe(false);
    const shown = await rig.service().view('agenda').show(out.ref);
    expect(shown).toMatchObject({ state: 'open', type: 'task', raisedBy: 'daemon' });
    expect(shown?.title).toBe('tess needs you, for task F12');
    expect(shown?.why).toBe('May I delete the old build?');
  });

  test('the item says never to type a password or code, and is a plain task with no input ask to answer', async () => {
    const rig = await fresh();
    const out = await rig.service().passToOwner('tess', 'May I delete the old build?', LABEL);
    const shown = await rig.service().view('agenda').show(out.ref);
    expect(PASS_SAFETY_LINE).toBe('Never type a password or code here: this answer goes to the ferret as text.');
    expect(shown?.howToResolve).toBe(PASS_SAFETY_LINE);
    // a question in words: a task, no fields, no options, never an input ask (a value goes to its place, not to the ferret)
    expect(shown).toMatchObject({ type: 'task' });
    expect(shown).not.toHaveProperty('fields');
    expect(shown).not.toHaveProperty('options');
  });

  test('a second question while it is open JOINS the same item: one id, both questions, joined true', async () => {
    const rig = await fresh();
    const first = await rig.service().passToOwner('tess', 'First question?', LABEL);
    const second = await rig.service().passToOwner('tess', 'Second question?', LABEL);
    expect(second).toEqual({ ref: first.ref, joined: true });
    const shown = await rig.service().view('agenda').show(first.ref);
    expect(shown?.why).toBe('First question?\n\nSecond question?');
    // the same question twice is a replay, not a third line
    await rig.service().passToOwner('tess', 'Second question?', LABEL);
    expect((await rig.service().view('agenda').show(first.ref))?.why).toBe('First question?\n\nSecond question?');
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

describe('only the one item types into a ferret', () => {
  test('the ferret is read from the key autonomous:<ferret> of a Ferretry (daemon) row, and from nothing else', () => {
    expect(passedFerret('daemon', 'autonomous:tess')).toBe('tess');
    expect(passedFerret('daemon', 'autonomous:')).toBeNull();
    expect(passedFerret('daemon', 'loop:tess')).toBeNull();
    expect(passedFerret('daemon', null)).toBeNull();
    // a ferret or an owner cannot make a program item type into somebody by borrowing the key
    expect(passedFerret('agent', 'autonomous:tess')).toBeNull();
    expect(passedFerret('owner', 'autonomous:tess')).toBeNull();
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
    expect((await rig.service().view('agenda').show(next.ref))?.why).toBe('And again?');
  });
});
