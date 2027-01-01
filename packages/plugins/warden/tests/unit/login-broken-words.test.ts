import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { MachineAgendaPort, MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { LoginBrokenNotices } from '../../daemon/lib/login-broken-notice.ts';

/**
 * The words of the owner's item for a login whose new program ended at its start (`login-broken-notice.ts`) through the checker the stub of
 * Asks runs on every daemon raise (`checkNoticeWords`): the worst input is the longest login name a runtime may have (64 characters), and a
 * longer one than any runtime can hold (90), beside an ordinary name.
 */
const NOW = Date.parse('2026-11-06T09:00:00.000Z');
const WORST = 'a-login-name-as-long-as-a-runtime-may-hold-that-keeps-going-on-and-on-and'.slice(0, 64);
const LONGER = `${WORST}-and-a-little-more-than-any-runtime-could-ever-be-named`.slice(0, 90);

const raised = async (name: string): Promise<MachineRaise> => {
  const seen: MachineRaise[] = [];
  const machine: MachineAgendaPort = {
    raiseOrUpdate: async (_ref, request) => void seen.push(request),
    resolve: async () => undefined,
  };
  await new LoginBrokenNotices(machine, () => '2026-11-06T09:00:00.000Z').raise('login-id', name, NOW + 60 * 60_000);
  return seen[0] as MachineRaise;
};

describe('the words of the owner’s item for a login that did not start', () => {
  for (const [what, name] of [
    ['an ordinary name', 'work-login'],
    ['the longest name a runtime may have (64 characters)', WORST],
    ['a name longer than that (90 characters)', LONGER],
  ] as const)
    it(`should pass the checker with ${what}, keep the whole name in the lines below and end the title as it did`, async () => {
      // Act
      const request = await raised(name);

      // Assert: nothing the checker refuses (a title of more than 50, a machine time, a word of ours), the whole name still said below
      const title = request.title ?? '';
      checkNoticeWords({
        title,
        why: request.why,
        context: request.context ?? '',
        howToResolve: request.howToResolve ?? '',
      });
      should(title.endsWith(' did not start')).equal(true);
      should(`${request.why}${request.context}${request.howToResolve}`.includes(name)).equal(true);
      if (name.length < 36) should(title).equal(`${name} did not start`);
    });
});
