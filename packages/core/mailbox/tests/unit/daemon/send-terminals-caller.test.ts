import { describe, it } from 'bun:test';
import should from 'should';
import { sendApi } from '../../../daemon/mailbox-api.ts';
import type { MailboxCaller } from '../../../contract/index.ts';

const ID = 'f-hadi';

/** The send half reduced to what `send` reads: it records what the Mailbox hands to `submit`. */
function world() {
  const submitted: Record<string, unknown>[] = [];
  const send = {
    keptSend: async () => undefined,
    mayGo: () => undefined,
    deliverAttachments: async () => [],
    prepared: async (_ferret: string, text: string) => text,
    submit: async (_ferret: string, request: Record<string, unknown>) => {
      submitted.push(request);
      return { ferret: ID, disposition: 'queued', sendId: request.sendId, fate: 'queued' };
    },
  };
  const kernel = { clock: { nowMs: () => 0 }, ids: { mint: () => 'minted' }, log: { info: () => undefined } };
  const api = sendApi({ kernel, send, queue: {}, ledger: {} } as never);
  const go = async (caller: MailboxCaller) =>
    await api.send(ID as never, caller, { sendId: 's-1', message: 'The owner closed your terminal dev.' } as never);
  return { go, submitted };
}

describe('the terminals plugin speaking through the Mailbox', () => {
  it("should be handed over as the daemon's own notice, never as a person or a ferret", async () => {
    const { go, submitted } = world();

    const sent = await go({ kind: 'terminals' });

    should(sent.ok).be.true();
    should(submitted).have.length(1);
    should(submitted[0]).containEql({ notice: true, terminals: true, origin: { kind: 'agent' } });
    should(submitted[0]).not.have.property('by');
    should(submitted[0]).not.have.property('senderSessionId');
    should(submitted[0]).not.have.property('warden');
    should(submitted[0]).not.have.property('agenda');
    should(submitted[0]).not.have.property('loops');
  });

  it('should hand Git accounts’ notice over the same way, under its own chip and with its words as they are', async () => {
    const { go, submitted } = world();

    should((await go({ kind: 'git-accounts' })).ok).be.true();

    should(submitted[0]).containEql({ notice: true, gitAccounts: true, origin: { kind: 'agent' } });
    for (const other of ['terminals', 'by', 'senderSessionId', 'warden', 'agenda', 'loops', 'board'])
      should(submitted[0]).not.have.property(other);
  });

  it('should leave every other caller without a notice or a chip', async () => {
    for (const caller of [{ kind: 'owner' }, { kind: 'warden' }, { kind: 'agenda' }, { kind: 'loops' }] as const) {
      const { go, submitted } = world();

      await go(caller);

      should(submitted[0]).not.have.property('notice');
      should(submitted[0]).not.have.property('terminals');
      should(submitted[0]).not.have.property('gitAccounts');
      should(submitted[0]).not.have.property('by');
    }
  });
});
