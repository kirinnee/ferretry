import { describe, it } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { LoginBrokenNotices } from '../../daemon/lib/login-broken-notice.ts';

/**
 * The words of the owner's item for a login whose new program ended at its start (`login-broken-notice.ts`) through the checker the stub of
 * Asks runs on every daemon raise (`checkNoticeWords`): the worst input is the longest login name the owner could have typed.
 */
const LONGEST = 'a-login-name-that-is-as-long-as-a-person-could-ever-type-into-a-runtime-name-field';
const NOW = Date.parse('2026-11-06T09:00:00.000Z');

describe('the words of the owner’s item for a login that did not start', () => {
  it('should pass the checker with the longest login name', async () => {
    // Arrange
    const raised: MachineRaise[] = [];
    const machine: MachineAgendaPort = {
      raiseOrUpdate: async (_ref, request) => void raised.push(request),
      resolve: async () => undefined,
    };

    // Act
    await new LoginBrokenNotices(machine, () => '2026-11-06T09:00:00.000Z').raise(
      'login-id',
      LONGEST,
      NOW + 60 * 60_000,
    );

    // Assert: nothing the checker refuses (a title that holds an id or is too long, a machine time, a word of ours)
    const request = raised[0] as MachineRaise;
    checkNoticeWords({
      title: request.title,
      why: request.why,
      context: request.context ?? '',
      howToResolve: request.howToResolve ?? '',
    });
  });
});
