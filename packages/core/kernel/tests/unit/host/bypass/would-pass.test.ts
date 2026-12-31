/** A no that is a plain answer (`{refused}`), from a door that says a person's own call would pass (docs/bypass.md): the gh and git of a pane. */
import { expect, test } from 'bun:test';
import { jsonResponse, type ApiResponse } from '../../../../contract/http.ts';
import type { PersonWouldPass } from '../../../../contract/route.ts';
import { ALLOW, call, FERRET, world } from './world.ts';

const RUN = () => call('POST', '/v1/git-accounts/gh/run', { cwd: '/work', argv: ['gist', 'create'] });
const KEY = 'POST /v1/git-accounts/gh/run';
const OWN = call('POST', '/v1/bypass');
const NO = 'Refused: "Gists" is not open to ferrets.';

const wouldPass = (answer: () => ApiResponse, more: Partial<PersonWouldPass> = {}): PersonWouldPass => ({
  act: 'to run “gh gist create”',
  capability: { capability: 'secrets' as never, axis: 'configure' },
  longest: 1_000,
  run: async () => answer(),
  ...more,
});

async function refused(yes?: PersonWouldPass, sentence = NO) {
  const w = world();
  const response = await w.way.offer(
    { request: RUN(), key: KEY, owner: 'Git accounts', ...(yes === undefined ? {} : { yes }) },
    FERRET,
    jsonResponse({ refused: sentence }),
  );
  const said = JSON.parse(response.body) as { refused: string };
  return { w, said, status: response.status, code: /fy bypass ([a-z0-9]{6})/u.exec(said.refused)?.[1] };
}
const printed = (stdout = 'made it\n') => wouldPass(() => jsonResponse({ exitCode: 0, stdout, stderr: '' }));

test('the line stands in the sentence, and the answer keeps its shape; without the word of the door it goes as it is', async () => {
  const { said, status, code } = await refused(printed());
  expect(status).toBe(200);
  expect(Object.keys(said)).toEqual(['refused']);
  expect(said.refused).toStartWith(`${NO} To ask the owner for exactly this call: `);
  expect(code).toBeDefined();
  expect((await refused()).said).toEqual({ refused: NO });
});

test.each([1_000, 2_000])(
  'a refusal of %p letters gives way at a word; the line that asks stays whole',
  async longest => {
    const words = 'word '.repeat(longest / 5).trimEnd();
    const { said, code } = await refused(
      wouldPass(() => jsonResponse({}), { longest }),
      `${words}.`,
    );
    expect(said.refused.length).toBeLessThanOrEqual(longest);
    expect(said.refused.length).toBeGreaterThan(longest - 10);
    expect(said.refused).toContain('word… To ask the owner');
    expect(said.refused).toContain(`fy bypass ${String(code)} --why "<one sentence>"`);
    expect(said.refused).toEndWith('you are told what came of it.');
  },
);

test('an answer that is no refusal goes as it is, whatever the door said on its way', async () => {
  const done = jsonResponse({ exitCode: 0, stdout: 'ok', stderr: '' });
  const answer = await world().way.offer(
    { request: RUN(), key: KEY, owner: 'Git accounts', yes: printed() },
    FERRET,
    done,
  );
  expect(answer).toBe(done);
});

test('the card has the words of the door and the very command; Allow runs what the door gave, and the ferret reads what was printed', async () => {
  const { w, code } = await refused({
    ...printed(),
    words: 'It runs once, as the GitHub account of this folder.',
  });
  expect(await w.way.ask({ code, why: 'To share the list.' }, FERRET, OWN)).toContain('to run “gh gist create”');
  expect(w.raised[0]?.title).toBe('Wren asks to run “gh gist create”');
  expect(w.raised[0]?.why).toContain('**It runs once, as the GitHub account of this folder.**');
  expect(w.raised[0]?.tabs?.[1]?.body).toStartWith('POST /v1/git-accounts/gh/run');
  expect(await w.press('A1', ALLOW)).toBe('applied');
  expect(w.ran.map(each => `${each.method} ${each.path}`)).toEqual([KEY]);
  // The session is the presser's: the ferret's own is not on it.
  expect(w.ran[0]?.headers.get('x-device')).toBe('phone');
  expect(w.told[0]?.text).toContain('It is done.\n\nThe answer: made it');
});

test.each([
  [{ exitCode: 1, stdout: '', stderr: 'no such thing' }, 'It ended with an error (exit 1). no such thing'],
  [{ exitCode: 0, stdout: '', stderr: '' }, 'It printed nothing.'],
])('%j is told as a person would say it', async (answer, words) => {
  const { w, code } = await refused(wouldPass(() => jsonResponse(answer)));
  await w.way.ask({ code, why: 'x' }, FERRET, OWN);
  await w.press('A1', ALLOW);
  expect(w.told[0]?.text).toContain(words);
});

test('a yes that leaves the act to the ferret does not say that it is done', async () => {
  const { w, code } = await refused(wouldPass(() => jsonResponse({ told: 'Run the same command again.' })));
  await w.way.ask({ code, why: 'x' }, FERRET, OWN);
  await w.press('A1', ALLOW);
  expect(w.told[0]?.text).toBe('[ferretry] The owner allowed “run gh gist create”. Run the same command again.');
});

test('a yes that is answered with a no of the same kind is no yes: both are told, and it does not count as done', async () => {
  const { w, code } = await refused(wouldPass(() => jsonResponse({ refused: 'That pull request is not open.' })));
  await w.way.ask({ code, why: 'x' }, FERRET, OWN);
  expect(await w.press('A1', ALLOW)).toEqual({ refused: 'Not done: That pull request is not open.' });
  expect(w.told[0]?.text).toContain('did not go through: That pull request is not open.');
});
