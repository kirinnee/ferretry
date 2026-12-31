/** A no that is a plain answer (`{refused}`), from a door that says a person's own call would pass (docs/bypass.md): the gh and git of a pane. */
import { expect, test } from 'bun:test';
import { jsonResponse, type ApiResponse } from '../../../../contract/http.ts';
import { ALLOW, call, FERRET, world } from './world.ts';

const RUN = () => call('POST', '/v1/git-accounts/gh/run', { cwd: '/work', argv: ['gist', 'create'] });
const KEY = 'POST /v1/git-accounts/gh/run';
const OWN = call('POST', '/v1/bypass');

async function refused(yes?: object, answer?: () => ApiResponse) {
  const w = world(answer === undefined ? {} : { answer });
  const response = await w.way.offer(
    {
      request: RUN(),
      key: KEY,
      owner: 'Git accounts',
      ...(yes === undefined ? {} : { yes: { act: 'to run “gh gist create”', ...yes } }),
    },
    FERRET,
    jsonResponse({ refused: 'Refused: "Gists" is not open to ferrets.' }),
  );
  const said = JSON.parse(response.body) as { refused: string };
  return { w, said, status: response.status, code: /fy bypass ([a-z0-9]{6})/u.exec(said.refused)?.[1] };
}

test('the line stands in the sentence, and the answer keeps its shape; without the word of the door it goes as it is', async () => {
  const { said, status, code } = await refused({});
  expect(status).toBe(200);
  expect(Object.keys(said)).toEqual(['refused']);
  expect(said.refused).toStartWith('Refused: "Gists" is not open to ferrets. To ask the owner for exactly this call: ');
  expect(code).toBeDefined();
  expect((await refused()).said).toEqual({ refused: 'Refused: "Gists" is not open to ferrets.' });
});

test('an answer that is no refusal goes as it is, whatever the door said on its way', async () => {
  const done = jsonResponse({ exitCode: 0, stdout: 'ok', stderr: '' });
  const answer = await world().way.offer(
    { request: RUN(), key: KEY, owner: 'Git accounts', yes: { act: 'to run gh' } },
    FERRET,
    done,
  );
  expect(answer).toBe(done);
});

test('the card has the words of the door; Allow sends the call it named, and the ferret reads what was printed', async () => {
  const { w, code } = await refused(
    {
      words: 'It runs once, as the GitHub account of this folder.',
      instead: { method: 'POST', path: '/v1/git-accounts/gh/let', body: { cwd: '/work', argv: ['gist', 'create'] } },
    },
    () => jsonResponse({ exitCode: 0, stdout: 'made it\n', stderr: '' }),
  );
  expect(await w.way.ask({ code, why: 'To share the list.' }, FERRET, OWN)).toContain('to run “gh gist create”');
  expect(w.raised[0]?.title).toBe('Wren asks to run “gh gist create”');
  expect(w.raised[0]?.why).toContain('**It runs once, as the GitHub account of this folder.**');
  expect(w.raised[0]?.tabs?.[1]?.body).toStartWith('POST /v1/git-accounts/gh/let');
  expect(await w.press('A1', ALLOW)).toBe('applied');
  expect(w.ran.map(each => `${each.method} ${each.path}`)).toEqual(['POST /v1/git-accounts/gh/let']);
  expect(JSON.parse((await w.ran[0]?.text()) ?? '')).toEqual({ cwd: '/work', argv: ['gist', 'create'] });
  expect(w.told[0]?.text).toContain('It is done. The answer: made it');
});

test.each([
  [{ exitCode: 1, stdout: '', stderr: 'no such thing' }, 'It ended with an error (exit 1). no such thing'],
  [{ exitCode: 0, stdout: '', stderr: '' }, 'It printed nothing.'],
  [{ told: 'Run the same command again.' }, 'The answer: Run the same command again.'],
])('%j is told as a person would say it', async (answer, words) => {
  const { w, code } = await refused({}, () => jsonResponse(answer));
  await w.way.ask({ code, why: 'x' }, FERRET, OWN);
  await w.press('A1', ALLOW);
  expect(w.told[0]?.text).toContain(words);
});

test('a yes that is answered with a no of the same kind is no yes: both are told, and it does not count as done', async () => {
  const { w, code } = await refused({}, () => jsonResponse({ refused: 'That pull request is not open.' }));
  await w.way.ask({ code, why: 'x' }, FERRET, OWN);
  expect(await w.press('A1', ALLOW)).toEqual({ refused: 'Not done: That pull request is not open.' });
  expect(w.told[0]?.text).toContain('did not go through: That pull request is not open.');
});
