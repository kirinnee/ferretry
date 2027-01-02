import { describe, it } from 'bun:test';
import should from 'should';
import {
  askedAlready,
  askedSentence,
  likeOpen,
  type NearCandidate,
  nearlySame,
  openTwin,
  sameTitled,
} from '../../../daemon/lib/near.ts';

const open = (id: string, title: string, over: Partial<NearCandidate> = {}): NearCandidate => ({
  id,
  title,
  ask: '',
  ...over,
});
const made = (title: string, ask = '') => ({ title, ask });

describe('the same question in nearly the same words', () => {
  const gate = made('Which colour for the garden gate?', 'The green tin and the white tin are both here.');
  it('is the same with its words turned round, or one light word more', () => {
    should(nearlySame(gate, made('The garden gate: which colour?', gate.ask))).be.true();
    should(
      nearlySame(gate, made('Which colour should the garden gate have?', 'The green and the white tin are here.')),
    ).be.true();
  });
  const others: readonly [string, ReturnType<typeof made>, ReturnType<typeof made>][] = [
    ['another thing', gate, made('Which colour for the kitchen door?', gate.ask)],
    [
      'another thing that both asks name',
      made('Paint the door?', 'The door and the window.'),
      made('Paint the window?', 'The door and the window.'),
    ],
    ['another act', made('Merge the login fix?', 'The login fix.'), made('Release the login fix?', 'The login fix.')],
    [
      'another number in the ask',
      made('Pay the hosting bill?', 'It is 5 dollars.'),
      made('Pay the hosting bill?', 'It is 9 dollars.'),
    ],
    [
      'another pull request in the ask',
      made('Merge the gate work?', 'pull/12 is green.'),
      made('Merge the gate work?', 'pull/13 is green.'),
    ],
    [
      'another ask under the same title',
      made('Go on with the gate?', 'The hinges are rusty.'),
      made('Go on with the gate?', 'A neighbour complained about noise.'),
    ],
    ['one word only', made('Merge?', ''), made('Merge it?', '')],
  ];
  for (const [name, one, other] of others)
    it(`another question is another one: ${name}`, () => {
      should(nearlySame(one, other)).be.false();
      should(nearlySame(other, one)).be.false();
    });
  it('the ferret reads what was said, when, and the one way on', () => {
    const item = open('A7', gate.title, { answered: true, answeredAt: '2026-12-28T20:01:00.000Z' });
    const line = askedSentence(item, 'fy', 'You chose White.');
    for (const part of ['on 2026-12-28 20:01 UTC', '^A7', '«You chose White.»', '--new --reason'])
      should(line).containEql(part);
    should(askedSentence(item)).not.containEql('They said');
  });
});

describe('the very same question that is open', () => {
  const plan = open('A1', 'Pick the relay plan', { ask: 'Which one is right for the phone?' });
  it('is the open one, word for word; capitals, spaces and signs do not count', () => {
    should(openTwin(made('Pick the relay plan', 'Which one is right for the phone?'), [plan])?.id).equal('A1');
    should(openTwin(made('pick  the relay plan?', 'Which one is right for the phone'), [plan])?.id).equal('A1');
  });
  const others: readonly [string, ReturnType<typeof made>][] = [
    ['other words', made('Which relay plan should we pick?', plan.ask)],
    ['the same words in another order', made('The relay plan: pick', plan.ask)],
    ['the same title over another ask', made('Pick the relay plan', 'The old one ends in May.')],
    ['another number', made('Pick the relay plan 2', plan.ask)],
    ['no words at all', made('?', plan.ask)],
  ];
  for (const [name, one] of others)
    it(`another question is another one: ${name}`, () => {
      should(openTwin(one, [plan])).be.undefined();
    });
  it('one the owner answered is not open, and a notice is compared as a question is', () => {
    const same = made(plan.title, plan.ask);
    should(openTwin(same, [{ ...plan, answered: true }])).be.undefined();
    const notice = { ...same, tells: true };
    should(openTwin(notice, [{ ...plan, tells: true }])?.id).equal('A1');
    should(openTwin(notice, [{ ...plan, tells: true, answered: true }])).be.undefined();
  });
  it('a topic is found by its name alone', () => {
    should(sameTitled('garden Fence', [open('A4', 'Garden fence', { ask: 'x' })])?.id).equal('A4');
    should(sameTitled('Garden fences', [open('A4', 'Garden fence')])).be.undefined();
    should(sameTitled('?!', [open('A4', '…')])).be.undefined();
  });
});

describe('the very same question that the owner answered', () => {
  const answered = (title: string, more: Partial<NearCandidate> = {}) =>
    open('A12', title, { answered: true, ...more });
  const passes: readonly [string, string, string, string?, string?][] = [
    ['the next pull request', 'Merge PR 5143?', 'Merge PR 5144?'],
    ['the plan of another task', 'Approve the plan for &F12', 'Approve the plan for &F13'],
    ['the next version', 'Release 4.1.2?', 'Release 4.1.3?'],
    ['one word more', 'Delete the backup', 'Delete the old backup'],
    ['another name in backticks', 'Delete the branch `fix/a`', 'Delete the branch `fix/b`'],
    ['another name in other letters', 'Delete the file für', 'Delete the file früh'],
    ['the same title about another task', 'Approve the plan', 'Approve the plan', 'It is &F12.', 'It is &F13.'],
    ['a title with no word of its own', 'What is it?', 'What is it?'],
    ['another question that shares its words', 'Approve the release date', 'Approve the release notes'],
  ];
  for (const [name, old, fresh, oldAsk, freshAsk] of passes)
    it(`a new question passes: ${name}`, () => {
      const item = answered(old, oldAsk === undefined ? {} : { ask: oldAsk });
      should(askedAlready(made(fresh, freshAsk), [item])).deepEqual([]);
    });
  const caught: readonly [string, string, string, string?, string?][] = [
    ['the same number', 'Merge PR 5143?', 'Merge PR 5143?'],
    ['the same number, written with a mark', 'Merge PR 5143?', 'Should we merge PR #5143?'],
    ['the same title, only one says which task', 'Approve the plan', 'Approve the plan', 'It is &F12.', 'Ready.'],
    [
      'the same pull request, once as a link',
      'Merge it now?',
      'Merge it now?',
      'See #51.',
      'See https://x.test/pull/51',
    ],
  ];
  for (const [name, old, fresh, oldAsk, freshAsk] of caught)
    it(`the same question does not: ${name}`, () => {
      const item = answered(old, oldAsk === undefined ? {} : { ask: oldAsk });
      should(askedAlready(made(fresh, freshAsk), [item])).deepEqual([item]);
    });

  it('one that is open is none, and what only tells asks nothing', () => {
    should(askedAlready(made('Merge PR 5143?'), [open('A1', 'Merge PR 5143?')])).deepEqual([]);
    should(askedAlready({ ...made('Merge PR 5143?'), tells: true }, [answered('Merge PR 5143?')])).deepEqual([]);
  });

  it('one put away counts also when the new one says nothing new', () => {
    const title = 'Garden fence posts for spring';
    const away = answered(title, { ask: 'Which wood do we buy for the posts?', putAway: true });
    should(askedAlready(made('Garden fence posts'), [answered(title)])).deepEqual([]);
    should(askedAlready(made('Garden fence posts'), [away])).deepEqual([away]);
    should(askedAlready(made('Garden fence posts again'), [away])).deepEqual([]);
    should(askedAlready(made('Garden fence posts', 'Now?'), [away])).deepEqual([]);
  });

  it('the refusal says where the answer is, where what came of it goes, and how to ask another question', () => {
    should(askedSentence(answered('Merge PR 5143?', { page: true }))).equal(
      'The owner answered ^A12 «Merge PR 5143?»: fy agenda show A12. What came of it goes on it: fy agenda done A12 --result "<what came out>". If yours is another question: add it with --new.',
    );
    const away = askedSentence(answered('Merge PR 5143?', { putAway: true }));
    should(away).containEql('put ^A12 «Merge PR 5143?» away as not needed: fy agenda doc show A12');
    should(away).not.containEql('agenda done');
  });
});

describe('one that only looks alike', () => {
  const wood = made('New wood for the garden fence', 'The old boards are rotten.');
  it('is the likeliest of the open ones; nothing alike is nothing', () => {
    const fence = open('A3', 'Garden fence posts', { ask: 'Which wood do we buy for the posts?' });
    should(likeOpen(wood, [open('A6', 'Compost heap'), fence])?.id).equal('A3');
    should(likeOpen(wood, [fence, open('A2', 'Wood for the new garden fence')])?.id).equal('A2');
    should(likeOpen(made('Paint for the shed'), [fence])).be.undefined();
    should(likeOpen(wood, [])).be.undefined();
  });
});
