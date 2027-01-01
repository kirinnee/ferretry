import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { LoginBrokenNotices, loginBrokenRef } from '../../daemon/lib/login-broken-notice.ts';

const NOW = Date.parse('2026-11-06T09:00:00.000Z');
const HOUR = 60 * 60_000;

function world() {
  const raised: { ref: string; request: MachineRaise }[] = [];
  const resolved: { ref: string; note: string | undefined }[] = [];
  const machine: MachineAgendaPort = {
    raiseOrUpdate: async (ref, request) => void raised.push({ ref, request }),
    resolve: async (ref, note) => void resolved.push({ ref, note }),
  };
  return { raised, resolved, notices: new LoginBrokenNotices(machine, () => '2026-11-06T09:00:00.000Z') };
}

describe('LoginBrokenNotices: the owner\'s one item for a login a moved ferret gave no sign of life on', () => {
  it('should name the login and until when, and hang on the LOGIN (no ferret is named: it may be stopped)', async () => {
    const { raised, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);

    should(raised).have.length(1);
    should(raised[0]?.ref).equal(loginBrokenRef('claude-b-login'));
    should(raised[0]?.request.subject).equal('claude-b-wrapper did not start');
    should(raised[0]?.request.context).containEql('leaves claude-b-wrapper alone until');
    should(raised[0]?.request.notice).equal(true);
    should(raised[0]?.request.ping).equal(undefined);
  });

  it('should be the same item for the same login and another for another login, and close by its ref', async () => {
    const { raised, resolved, notices } = world();

    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + HOUR);
    await notices.raise('claude-b-login', 'claude-b-wrapper', NOW + 2 * HOUR);
    await notices.raise('claude-c-login', 'claude-c-wrapper', NOW + HOUR);
    await notices.clear('claude-b-login', 'A move there worked.');

    should(new Set(raised.map(entry => entry.ref)).size).equal(2);
    should(resolved).deepEqual([{ ref: loginBrokenRef('claude-b-login'), note: 'A move there worked.' }]);
  });
});
