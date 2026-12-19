import { describe, it } from 'bun:test';
import should from 'should';
import { tokenVerbs } from '../../../cli/token.ts';

const URL_ANSWER = 'https://claude.com/cai/oauth/authorize?code=true&state=abc';
const CODE = 'a-secret-code#state';

function world(
  options: { readonly typed?: string | undefined; readonly answer?: unknown; readonly hidden?: boolean } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: { key: string; init: unknown }[] = [];
  const ctx = {
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
    client: {
      call: async (key: string, init: unknown) => {
        calls.push({ key, init });
        return key.endsWith('/token/start') ? { url: URL_ANSWER } : (options.answer ?? { ok: true });
      },
    },
    ...(options.hidden === false ? {} : { promptHidden: async () => ('typed' in options ? options.typed : CODE) }),
  };
  const run = (args: readonly string[]) => tokenVerbs(ctx as never)['login token claude']({ args, options: {} });
  return { run, out, err, calls };
}

describe('fy login token claude <id>', () => {
  it('should print the link, take the code hidden, post it in a body and say done without echoing the code', async () => {
    const w = world();
    should(await w.run(['work'])).equal(0);
    should(w.out.join('')).containEql(URL_ANSWER);
    should(w.calls.map(call => call.key)).eql([
      'POST /v1/logins/:loginId/token/start',
      'POST /v1/logins/:loginId/token/code',
    ]);
    should(w.calls[1]?.init).eql({ params: { loginId: 'work' }, body: { code: CODE } });
    should([...w.out, ...w.err].join('').includes(CODE)).be.false();
  });

  it('should exit 1 with the daemon’s sentence when the code is refused', async () => {
    const w = world({ answer: { ok: false, reason: 'Claude did not accept that code' } });
    should(await w.run(['work'])).equal(1);
    should(w.err.join('')).containEql('did not accept');
  });

  it('should refuse to run with no id, no terminal or no code, and change nothing', async () => {
    should(await world().run([])).equal(1);
    const noTerminal = world({ hidden: false });
    should(await noTerminal.run(['work'])).equal(1);
    should(noTerminal.calls).eql([]);
    const empty = world({ typed: '  ' });
    should(await empty.run(['work'])).equal(1);
    should(empty.calls.length).equal(1);
  });
});
