/** The two doors the kinds give the health job: the hint (`hintEnded`) and the Codex start's launch claim (`holdLaunch`). */
import { describe, it } from 'bun:test';
import should from 'should';
import { sampleLogin } from '../../../contract/testing/index.ts';
import type { LoginFile } from '../../../contract/index.ts';
import type { LaunchStore } from '../../../daemon/lib/credentials/credentials-service.ts';
import { loginKinds } from '../../../daemon/lib/kinds.ts';

const FILES = new Map<string, LoginFile>([['team', { harness: 'codex', store: 'ferretry' } as LoginFile]]);

function kindsWith(extra: { hintEnded?: (id: string) => void; holdLaunch?: (id: string) => Promise<() => void> }) {
  return loginKinds({
    launchStore: async (): Promise<LaunchStore> => ({ kind: 'none' }),
    clock: { sleep: async () => undefined },
    files: () => FILES,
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
    ...extra,
  });
}

describe('hintEnded', () => {
  it('forwards the login to the health job, and is harmless without one', () => {
    const hinted: string[] = [];
    kindsWith({ hintEnded: id => hinted.push(id) }).anthropic.hintEnded?.('work');
    should(hinted).eql(['work']);
    kindsWith({}).openai.hintEnded?.('work');
  });
});

describe('a Codex start claims the login for its duration', () => {
  it('holds the launch lease while it shares the file, and releases it whatever the answer', async () => {
    const events: string[] = [];
    const kinds = kindsWith({
      holdLaunch: async id => {
        events.push(`hold:${id}`);
        return () => events.push(`release:${id}`);
      },
    });
    const credential = kinds.openai.credential;
    should(credential).be.a.Function();
    await credential?.('team', 'codex');
    should(events).eql(['hold:team', 'release:team']);
  });

  it('a start refused by the lease is answered as unavailable with its sentence, and nothing runs', async () => {
    const kinds = kindsWith({
      holdLaunch: async () => {
        throw new Error('the login team is being renewed right now, so the ferret was not started');
      },
    });
    const answer = await kinds.openai.credential?.('team', 'codex');
    should(answer).eql({
      kind: 'unavailable',
      sentence: 'the login team is being renewed right now, so the ferret was not started',
    });
  });

  it('a wrong harness never claims it', async () => {
    const events: string[] = [];
    const kinds = kindsWith({
      holdLaunch: async id => {
        events.push(`hold:${id}`);
        return () => undefined;
      },
    });
    await kinds.openai.credential?.('team', 'claude-code');
    should(events).eql([]);
  });
});

describe('a start refused for a reason that is not an Error', () => {
  it('is answered as unavailable with the default sentence', async () => {
    const kinds = kindsWith({
      holdLaunch: async () => {
        throw 'busy';
      },
    });
    should(await kinds.openai.credential?.('team', 'codex')).eql({
      kind: 'unavailable',
      sentence: 'the login team is being renewed, so the ferret was not started',
    });
  });
});
