import { describe, it } from 'bun:test';
import should from 'should';
import { AccountController } from '../../../cli/lib/account-controller.ts';
import { renderSignInWays } from '../../../cli/lib/account-render.ts';
import { ProtocolAccountGateway } from '../../../cli/lib/account-gateway.ts';
import { signInWayWords, type SignInWaysView } from '../../../contract/routes/index.ts';
import manifest from '../../../manifest.ts';
import { accountPorts } from './accounts-rig.ts';

/** The steps Ferretry keeps for sites, at a terminal: `fy account ways [--json]` and `fy account ways forget <address>`. */

const AT = '2026-12-27T10:00:00.000Z';
const WAYS: SignInWaysView = {
  v: 1,
  ways: [
    {
      start: 'https://login.example.com' as never,
      steps: [
        { origin: 'https://login.example.com' as never, kind: 'username' },
        { origin: 'https://login.example.com' as never, kind: 'password' },
        { origin: 'https://login.example.com' as never, kind: 'code', codeFrom: 'app' },
      ],
      workedAt: AT as never,
    },
  ],
};

function rig(ways?: SignInWaysView, forgot?: boolean) {
  const made = accountPorts({ ...(ways === undefined ? {} : { ways }), ...(forgot === undefined ? {} : { forgot }) });
  return { ...made, controller: new AccountController(made.ports) };
}

describe('the words of a way', () => {
  it('should say the steps as a person would, the first one capitalised', () => {
    should(signInWayWords(WAYS.ways[0]?.steps ?? [])).equal('Username, password, code from an app');
    should(
      signInWayWords([
        { origin: 'https://a.example.com' as never, kind: 'login' },
        { origin: 'https://a.example.com' as never, kind: 'code', codeFrom: 'email' },
        { origin: 'https://a.example.com' as never, kind: 'code', codeFrom: 'sms' },
        { origin: 'https://a.example.com' as never, kind: 'code' },
        { origin: 'https://a.example.com' as never, kind: 'phone' },
        { origin: 'https://a.example.com' as never, kind: 'person' },
      ]),
    ).equal(
      'Username and password, code from an email, code from a text message, code, approval on your phone, a step only you can do',
    );
  });
});

describe('AccountController ways', () => {
  it('should print each address with its steps and its last day, or the document with --json', async () => {
    const text = rig(WAYS);
    await text.controller.ways({});
    should(text.gateway.calls).eql([['signInWays']]);
    should(text.said[0]).equal(
      ['https://login.example.com', '  Username, password, code from an app', `  last worked ${AT}`].join('\n'),
    );
    const json = rig(WAYS);
    await json.controller.ways({ json: true });
    should(JSON.parse(json.said[0] ?? '')).eql(JSON.parse(JSON.stringify(WAYS)));
  });

  it('should say plainly that no site is kept, and never print a name or a password', async () => {
    const empty = rig();
    await empty.controller.ways({});
    should(empty.said[0]).equal('Ferretry keeps the steps of no site yet.');
    should(renderSignInWays(WAYS)).not.match(/password:|username:/u);
  });

  it('should forget ONE exact address at once, with no question, and say what stays', async () => {
    const { controller, gateway, said, askedHidden } = rig(WAYS);
    await controller.waysForget('https://login.example.com', {});
    should(gateway.calls).eql([['forgetSignInWay', 'https://login.example.com']]);
    should(askedHidden).eql([]);
    should(said[0]).equal(
      'Forgot the steps of https://login.example.com. Your accounts stay; the next sign-in there is asked step by step.',
    );
  });
});

describe('AccountController ways forget, other answers', () => {
  it('should say nothing was kept for an address with no steps, and change nothing', async () => {
    const { controller, said } = rig(undefined, false);
    await controller.waysForget('https://nothing.example.com', {});
    should(said[0]).equal('No steps were kept for https://nothing.example.com. Nothing changed.');
  });

  it('should print the document with --json', async () => {
    const { controller, said } = rig();
    await controller.waysForget('https://login.example.com', { json: true });
    should(JSON.parse(said[0] ?? '')).eql({ start: 'https://login.example.com', forgotten: true });
  });
});

describe('ProtocolAccountGateway ways', () => {
  const rigClient = (reply: unknown) => {
    const calls: { route: string; init: unknown }[] = [];
    const client = {
      call: async <Answer>(route: string, init?: unknown): Promise<Answer> => {
        calls.push({ route, init });
        return reply as Answer;
      },
    };
    return { calls, gateway: new ProtocolAccountGateway(client as never) };
  };

  it('should reach the declared routes, the address in the query and never in the path', async () => {
    const declared = new Set(manifest.actions.routes.map(route => route.key as string));
    const read = rigClient(WAYS);
    should(await read.gateway.signInWays()).eql(WAYS);
    const forgot = rigClient({ start: 'https://login.example.com', forgotten: false });
    should(await forgot.gateway.forgetSignInWay('https://login.example.com')).eql({
      start: 'https://login.example.com',
      forgotten: false,
    });
    should([...read.calls, ...forgot.calls].map(call => call.route)).eql([
      'GET /v1/accounts/sign-in-ways',
      'DELETE /v1/accounts/sign-in-ways',
    ]);
    should(forgot.calls[0]?.init).eql({ query: { start: 'https://login.example.com' } });
    for (const call of [...read.calls, ...forgot.calls]) should(declared.has(call.route)).be.true();
  });
});
