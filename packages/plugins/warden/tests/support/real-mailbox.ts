import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type { FerretHarness, FerretId, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { ConversationPort, type ConversationApi } from '@ferretry/plugin-conversation/contract';
import conversationDaemon from '@ferretry/plugin-conversation/daemon';
import type { Instant } from '@ferretry/std';
import { err } from '@ferretry/std';
import mailboxDaemon from '../../../../core/mailbox/daemon/index.ts';
import { wardenStandIn } from '../../../conversation/tests/support/warden-plugin.ts';

/**
 * THE REAL MAILBOX before a lead at work whose screen never shows what was typed into it: the letter is typed once and nothing proves it,
 * until its transcript does (`shows`). What the Warden is answered here is Mailbox's own word, not a stand-in's.
 */
export async function realMailbox(start: string) {
  const boss = ferretId('boss');
  const typed: string[] = [];
  let transcript: TranscriptEntry[] = [];
  class AtWork extends FakeFerrets {
    override async harness(ferret: FerretId): Promise<FerretHarness | undefined> {
      if ((await this.get(ferret)) === undefined) return undefined;
      return {
        deliver: async delivery => {
          typed.push(delivery.text);
          return err({ unconfirmed: true as const, stranded: false });
        },
        queue: async text => {
          typed.push(text);
          return err({ unconfirmed: true as const, stranded: false });
        },
        interrupt: () => {
          throw new Error('unused');
        },
        transcript: {
          read: async () => transcript,
          follow: () => {
            throw new Error('unused');
          },
          find: async () => undefined,
        },
      };
    }
  }
  const ferrets = new AtWork();
  ferrets.add({ id: boss, state: 'working', mode: 'interactive' });
  const clock = fixedClock(start);
  const host = await testHost({
    plugins: [mailboxDaemon, conversationDaemon, wardenStandIn],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock,
  });
  const answers: string[] = [];
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 25; round += 1) await Bun.sleep(0);
  };
  await settle();
  const send: ConversationApi['send'] = async (...asked) => {
    const sent = await host.provided(ConversationPort, 'warden').send(...asked);
    answers.push(sent.ok ? String(sent.value.fate) : sent.error.code);
    return sent;
  };
  return {
    typed,
    /** What each ask was answered: the fate of the letter, or the code of the refusal. */
    answers,
    send,
    /** The lead's transcript shows the letter after all. */
    shows: (): void => {
      transcript = typed.map((text, at) => ({
        id: `u-${String(at)}`,
        role: 'user' as const,
        text,
        at: new Date(clock.nowMs()).toISOString() as Instant,
      }));
    },
    advance: async (ms: number): Promise<void> => {
      await clock.advance(ms);
      await settle();
    },
  };
}
