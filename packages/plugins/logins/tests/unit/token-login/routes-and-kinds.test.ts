import { describe, it } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import should from 'should';
import { LOGINS_AUDIT, type LoginFile } from '../../../contract/index.ts';
import { ptyArgv } from '../../../daemon/adapters/token-login/pty-child.ts';
import { CLAUDE_TOKEN_HANDOFF_ENV, kindOf, loginKinds } from '../../../daemon/lib/kinds.ts';
import { tokenRoutes } from '../../../daemon/lib/token-login/routes.ts';
import { TokenLoginRefusal } from '../../../daemon/lib/token-login/service.ts';
import { sampleLogin } from '../../../contract/testing/index.ts';
import { call } from '../../support/call-route.ts';

const bodyOf = (response: unknown): unknown => JSON.parse(String((response as { body: unknown }).body));
const URL_ANSWER = 'https://claude.com/cai/oauth/authorize?code=true&state=abc';
const CODE = 'a-secret-code#state';

describe('the two token routes', () => {
  const calls: string[] = [];
  const routes = tokenRoutes({
    start: async id => {
      calls.push(`start ${id}`);
      if (id === 'taken') throw new TokenLoginRefusal('the login taken already exists', 'login_exists');
      return { url: URL_ANSWER as never };
    },
    submitCode: async (id, code) => {
      calls.push(`code ${id} ${code === CODE}`);
      return code === CODE ? { ok: true } : { ok: false, reason: 'nope' };
    },
  });

  it('should answer a start with the link and nothing else', async () => {
    should(
      bodyOf(
        await call(routes, 'POST /v1/logins/:loginId/token/start', { path: '/v1/logins/work/token/start', body: {} }),
      ),
    ).eql({ url: URL_ANSWER });
  });

  it('should take the code from the BODY and answer ok without echoing it', async () => {
    const response = await call(routes, 'POST /v1/logins/:loginId/token/code', {
      path: '/v1/logins/work/token/code',
      body: { code: CODE },
    });
    should(bodyOf(response)).eql({ ok: true });
    should(JSON.stringify(response).includes(CODE)).be.false();
    should(calls).containEql('code work true');
  });

  it('should refuse an extra field, an empty code and an oversized one', async () => {
    for (const body of [{ code: CODE, extra: 1 }, { code: '' }, { code: 'x'.repeat(5_000) }]) {
      const error = await call(routes, 'POST /v1/logins/:loginId/token/code', {
        path: '/v1/logins/work/token/code',
        body,
      }).catch(caught => caught);
      should(error).be.instanceOf(ApiError);
      should((error as ApiError).status).equal(400);
    }
  });

  it('should turn a refusal into a 409 branched on its code, in the same words', async () => {
    const error = (await call(routes, 'POST /v1/logins/:loginId/token/start', {
      path: '/v1/logins/taken/token/start',
      body: {},
    }).catch(caught => caught)) as ApiError;
    should(error.status).equal(409);
    should(error.code).equal('token_login_login_exists');
    should(error.message).equal('the login taken already exists');
  });

  it('should let an error that is no refusal through as it is', async () => {
    const broken = tokenRoutes({
      start: async () => {
        throw new Error('the pty broke');
      },
      submitCode: async () => ({ ok: true }),
    });
    const error = await call(broken, 'POST /v1/logins/:loginId/token/start', {
      path: '/v1/logins/work/token/start',
      body: {},
    }).catch(caught => caught);
    should(error).not.be.instanceOf(ApiError);
    should((error as Error).message).equal('the pty broke');
  });

  it('should name its two audit words, with no value in either', () => {
    should(LOGINS_AUDIT.tokenStart).equal('fleet.configured:token-start');
    should(LOGINS_AUDIT.tokenCode).equal('fleet.configured:token-code');
  });
});

describe('a Claude token login in the kinds', () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
  const REFERENCE = '${secret:CLAUDE_TOKEN_WORK}';
  const files = new Map<string, LoginFile>([
    [
      'work',
      {
        harness: 'claude-code',
        store: 'environment',
        provider: 'anthropic',
        token: REFERENCE,
        tokenIssuedAt: '2026-12-08T00:00:00Z',
      } as LoginFile,
    ],
    ['plain', { harness: 'claude-code', store: 'environment', provider: 'anthropic' } as LoginFile],
  ]);
  const kinds = loginKinds({
    clock: { sleep: async () => undefined },
    launchStore: async () => ({ kind: 'none' }),
    files: () => files,
    view: async id => sampleLogin(id),
    check: async id => sampleLogin(id),
    startSignIn: async () => {
      throw new Error('not used');
    },
    signInStatus: async () => {
      throw new Error('not used');
    },
    credentialProblem: async () => undefined,
    shareCredential: async () => undefined,
  });

  it('should be an Anthropic subscription login, and a plain environment login should not', () => {
    should(kindOf(files.get('work') as LoginFile)).equal('anthropic');
    should(kindOf(files.get('plain') as LoginFile)).not.equal('anthropic');
  });

  it('should hand the launch the REFERENCE under the one handoff name, never a value', async () => {
    const answer = await kinds.anthropic.launchEnvironment?.('work', 'claude-code');
    should(answer).eql({ ok: true, value: { [CLAUDE_TOKEN_HANDOFF_ENV]: REFERENCE } });
  });

  it('should pin the handoff name the Claude launch reads', () => {
    should(CLAUDE_TOKEN_HANDOFF_ENV).equal('CLAUDE_FY_TOKEN_HANDOFF');
  });
});

describe('the pty command', () => {
  it('should run setup-token on util-linux script with a wide pty', () => {
    const argv = ptyArgv('/fy/downloads/claude-code/1/package/claude');
    should(argv[0]).equal('-qefc');
    should(argv[1]).containEql('stty cols 300');
    should(argv[1]).endWith('exec /fy/downloads/claude-code/1/package/claude setup-token');
    should(argv[2]).equal('/dev/null');
    // A path a shell would split or expand is one word, whatever is in it.
    should(ptyArgv("/home/a b/it's $HOME/claude")[1]).endWith(`exec '/home/a b/it'\\''s $HOME/claude' setup-token`);
  });
});
