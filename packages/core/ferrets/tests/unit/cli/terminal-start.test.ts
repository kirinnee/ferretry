/** `fy` in a terminal: a start names the terminal it was typed in, and where that is a ferret's it is made again as that ferret (docs/pack-mode.md). */
import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { verbContext } from '../../../cli/verbs/context.ts';
import verbs from '../../../cli/verbs/start.verb.ts';
import manifest from '../../../manifest.ts';

interface Call {
  readonly key: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
}
const SAYS = "This terminal is kai's, a ferret: what starts here is kai's helper.";
const refusal = (status: number, code: string, extra: Readonly<Record<string, unknown>>): ApiError =>
  Object.assign(new ApiError(status, SAYS, code), { body: { error: SAYS, code, ...extra } });

const run = async (
  env: Readonly<Record<string, string>>,
  door: (call: Call) => unknown,
  options: Readonly<Record<string, unknown>> = {},
) => {
  const calls: Call[] = [];
  const said: string[] = [];
  const ctx = verbContext({
    manifest,
    env: { PWD: '/work', ...env },
    io: { out: line => said.push(line), err: line => said.push(line), isTty: false },
    client: {
      call: async (key: string, init?: Omit<Call, 'key'>) => {
        const call = { key, ...init };
        calls.push(call);
        // What follows a start that went through is a look at it, whoever asks.
        return (key === 'POST /v1/ferrets' ? door(call) : { id: 'new-1', state: 'working' }) as never;
      },
      subscribe: () => () => {},
    } as never,
  });
  const exit = await verbs
    .build(ctx)
    ['new [words...]']({ args: ['go'], options: { runtime: 'ra', ...options } } as never);
  return { exit, said: said.join(''), starts: calls.filter(each => each.key === 'POST /v1/ferrets'), calls };
};
const AS = 'x-ferretry-session-id';
const ferrets = (call: Call): unknown => {
  if (call.headers?.[AS] === undefined) throw refusal(409, 'terminal_of_ferret', { ferret: 'kai-1' });
  return { id: 'new-1' };
};

test('a start in a ferret’s terminal is said in one line and made once more as that ferret', async () => {
  const { starts, said } = await run({ FY_TERMINAL: 'kai-1/0123' }, ferrets);
  expect(starts.map(each => [each.query, each.headers?.[AS]])).toEqual([
    [{ terminal: 'kai-1/0123' }, undefined],
    [undefined, 'kai-1'],
  ]);
  expect(said.split(SAYS)).toHaveLength(2);
});

test('a person’s own terminal only names itself, and a shell with no name sends none', async () => {
  const person = () => ({ id: 'new-1' });
  const named = await run({ FY_TERMINAL: 'kai-1/0123' }, person);
  expect(named.starts.map(each => [each.query, each.headers?.[AS]])).toEqual([[{ terminal: 'kai-1/0123' }, undefined]]);
  const bare = await run({}, person);
  expect(bare.starts.map(each => [each.query, each.headers?.[AS]])).toEqual([[undefined, undefined]]);
});

test('a ferret speaks with its own credential: the terminal’s name is not sent', async () => {
  const { starts } = await run({ FY_TERMINAL: 'kai-1/0123', FY_SESSION_ID: 'wren-1' }, () => ({ id: 'new-1' }));
  expect(starts.map(each => [each.query, each.headers?.[AS]])).toEqual([[undefined, undefined]]);
});

test.each([
  ['a terminal nobody knows', 409, 'terminal_unknown'],
  ['a top-level start in a ferret’s terminal', 403, 'terminal_top_level'],
] as const)('%s starts nothing and is not tried again', async (_what, status, code) => {
  const { starts, calls, exit } = await run(
    { FY_TERMINAL: 'kai-1/0123' },
    () => {
      throw refusal(status, code, {});
    },
    { 'top-level': true, why: 'It is wanted.' },
  );
  expect(exit).not.toBe(0);
  expect(starts).toHaveLength(1);
  expect(calls).toHaveLength(1);
});
