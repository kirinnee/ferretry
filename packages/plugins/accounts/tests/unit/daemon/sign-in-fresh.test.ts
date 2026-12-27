import { describe, it } from 'bun:test';
import should from 'should';
import { freshSignInUrl } from '../../../daemon/lib/sign-in-tool/fresh-url.ts';
import { CallCap } from '../../../daemon/lib/sign-in-tool/cap.ts';
import { type MachineSignInAnswer, SignInTool } from '../../../daemon/lib/sign-in-tool/service.ts';

/** `sign_in` with NO saved account: the machine's own window at the address the ferret gave, https only, or the old stop. */

function world(fresh?: (ask: { ferret: string; profile: string; url: string }) => Promise<MachineSignInAnswer>) {
  const asked: { ferret: string; profile: string; url: string }[] = [];
  const tool = new SignInTool({
    accounts: { listing: async () => ({ accounts: [], signIns: [] }) },
    links: { links: async () => [] },
    choice: { of: async () => ({}) as never },
    switchOf: () => 'ask-first',
    profileOf: async () => 'agent',
    need: async () => ({ kind: 'unavailable', message: 'x' }),
    cap: new CallCap(10, 1000, () => 0),
    machine: async () => ({ status: 'stopped', why: 'x' }),
    ...(fresh === undefined
      ? {}
      : {
          fresh: async ask => {
            asked.push(ask);
            return await fresh(ask);
          },
        }),
  });
  return { tool, asked };
}

describe('sign_in with no saved account', () => {
  it('should open the address the ferret gave, with its path, and answer waiting on the one request', async () => {
    const w = world(async () => ({ status: 'waiting', request: 'req_1' }));
    const answer = await w.tool.run('f1', { site: 'https://login.example.com/start?next=1' });
    should(answer).eql({ status: 'waiting', request: 'req_1', window: 'machine' });
    should(w.asked).eql([{ ferret: 'f1', profile: 'agent', url: 'https://login.example.com/start?next=1' }]);
  });

  it('should open the front page of a bare host', async () => {
    const w = world(async () => ({ status: 'waiting', request: 'req_1' }));
    await w.tool.run('f1', { site: 'login.example.com' });
    should(w.asked[0]?.url).equal('https://login.example.com/');
  });

  it('should pass on why the machine stopped, and never an address that is not https', async () => {
    const w = world(async () => ({ status: 'stopped', why: 'Give the login page itself.' }));
    should(await w.tool.run('f1', { site: 'login.example.com' })).match({
      status: 'stopped',
      step: 'run',
      why: 'Give the login page itself.',
    });
    const plain = world(async () => ({ status: 'waiting', request: 'req_1' }));
    should(await plain.tool.run('f1', { site: 'http://login.example.com/login' })).match({ status: 'stopped' });
    should(plain.asked).eql([]);
  });

  it('should stay stopped at account when Browsers offers no such window, as it always was', async () => {
    const w = world();
    should(await w.tool.run('f1', { site: 'login.example.com' })).match({ status: 'stopped', step: 'account' });
  });

  it('should not call it for a tool name, which has no address', async () => {
    const w = world(async () => ({ status: 'waiting', request: 'req_1' }));
    should(await w.tool.run('f1', { tool: 'sudo' })).match({ status: 'stopped', step: 'account' });
    should(w.asked).eql([]);
  });
});

describe('the address a sign-in with no saved account opens', () => {
  it('should keep the path and query of an https address and drop the fragment', () => {
    should(freshSignInUrl('https://login.example.com/a/b?x=1#frag', 'login.example.com')).equal(
      'https://login.example.com/a/b?x=1',
    );
  });

  it('should open a bare host at its front page, and say nothing for text that is no address', () => {
    should(freshSignInUrl('login.example.com', 'login.example.com')).equal('https://login.example.com/');
    should(freshSignInUrl('https://', 'login.example.com')).equal(undefined);
  });

  it('should refuse anything but https, a name and password in the address, and a host that is not the place', () => {
    should(freshSignInUrl('http://login.example.com/', 'login.example.com')).equal(undefined);
    should(freshSignInUrl('https://user:pass@login.example.com/', 'login.example.com')).equal(undefined);
    should(freshSignInUrl('https://other.example.net/login', 'login.example.com')).equal(undefined);
    should(freshSignInUrl('javascript://login.example.com/%0aalert(1)', 'login.example.com')).equal(undefined);
  });
});
