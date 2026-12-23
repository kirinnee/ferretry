import { describe, it } from 'bun:test';
import should from 'should';
import { findAll } from '../../daemon/ask-reads.ts';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { StateLeadTold } from '../../daemon/adapters/state-store.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The lead hears what became of a ferret that died, through the real subsystem: one message through Conversation to the
 * live autonomous lead, a quiet notice for the owner when nobody leads the ferret, and never more than one per death.
 */

const DIED_AT = Date.parse('2026-11-07T11:59:00.000Z');

function world(
  options: {
    /** `false`: the machine's Auto-resume is off, so the dead ferret is left (and its lead says why). */
    readonly autoResume?: boolean;
    readonly parent?: { readonly state?: FerretSummary['state']; readonly mode?: 'auto' | 'interactive' };
    /** The dead ferret's own parent id; absent: it is a top-level ferret. */
    readonly orphan?: boolean;
    readonly refusedResume?: boolean;
    readonly grandparent?: boolean;
    readonly held?: boolean;
    readonly sentinel?: string;
    readonly unconfirmed?: boolean;
  } = {},
) {
  const fake = fakeKernel({ config: wardenConfig(), start: '2026-11-07T12:00:00.000Z' });
  const ferrets = new FakeFerrets();
  if (options.refusedResume)
    ferrets.resume = async () => ({
      ok: false,
      error: { code: 'failed', reason: options.sentinel ?? 'its folder is gone' },
    });
  const conversation = fakeConversation();
  if (options.unconfirmed)
    conversation.send = async (ferret, _caller, request) => ({
      ok: true,
      value: { ferret, disposition: 'sent', fate: 'accepted', sendId: request.sendId },
    });
  const { store, asks } = wardenAsks();
  if (options.parent !== undefined)
    ferrets.add({
      id: ferretId('boss'),
      mode: options.parent.mode ?? 'auto',
      state: options.parent.state ?? 'working',
      ...(options.grandparent ? { parent: ferretId('top') } : {}),
    });
  if (options.grandparent) ferrets.add({ id: ferretId('top'), mode: 'auto', state: 'working' });
  ferrets.add({
    id: ferretId('dead'),
    mode: 'auto',
    state: 'stopped',
    stateAt: instantFromEpochMs(DIED_AT),
    cause: { kind: 'terminal_gone' },
    ...(options.parent === undefined ? {} : { parent: ferretId('boss') }),
  });
  ferrets.setBootId('current-boot');
  ferrets.setCauses(ferretId('dead'), {
    kind: 'read',
    causes: [
      {
        at: instantFromEpochMs(DIED_AT - 60_000),
        act: 'start',
        actor: { kind: 'owner' },
        bootId: 'current-boot',
      },
    ],
  });
  const runtimes = fakeRuntimes();
  runtimes.setAutoResume(options.autoResume ?? true);
  const subsystem = createWardenSubsystem({
    kernel: {
      ...fake.kernel,
      redaction: {
        read: async work =>
          await fake.kernel.redaction.read(
            async scope =>
              await work({
                ...scope,
                text: text =>
                  scope.text(options.sentinel === undefined ? text : text.replaceAll(options.sentinel, '[masked]')),
              }),
          ),
      },
    },
    accounts: () => ({ ownerHold: () => options.held ?? false }) as never,
    ferrets,
    conversation,
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => runtimes,
  });
  return {
    ...fake,
    ferrets,
    asks,
    store,
    sweep: async () => {
      const result = await subsystem.run(false);
      await new Promise(resolve => setTimeout(resolve, 10));
      return result;
    },
    /** What was typed to a ferret, as its messages. */
    typedTo: async (ferret: string) => (await conversation.sends(ferretId(ferret))).sends.map(send => send.message),
    /** The quiet notices on the owner's list that tell of a death. */
    notices: async () =>
      (
        await Promise.all(
          (
            await findAll(asks, { state: ['open'] })
          ).map(async ask => ({
            title: ask.title,
            key: String((await asks.show(ask.id))?.raiseKey),
          })),
        )
      ).filter(ask => ask.key.includes('warden-lead-report')),
  };
}

describe('a ferret that died, and its lead', () => {
  it('should not mark a reserved or uncertain send as told and should fall back quietly', async () => {
    const w = world({ autoResume: false, parent: {}, unconfirmed: true });
    await w.sweep();
    should(await w.notices()).have.length(1);
    should(
      Object.values((await new StateLeadTold(w.kernel.state).read()) as Record<string, { to: string }>)[0]?.to,
    ).equal('owner');
  });
  it('should mask provider refusal secrets through the existing Warden redactor for lead and owner reports', async () => {
    const sentinel = 'SENTINEL_PRIVATE_PROVIDER_VALUE';
    for (const parent of [undefined, {}]) {
      const w = world({ refusedResume: true, sentinel, ...(parent === undefined ? {} : { parent }) });
      await w.sweep();
      const texts =
        parent === undefined
          ? await Promise.all((await findAll(w.asks, { state: ['open'] })).map(async row => await w.asks.show(row.id)))
          : await w.typedTo('boss');
      should(JSON.stringify(texts)).not.containEql(sentinel);
      should(JSON.stringify(texts)).containEql('[masked]');
      should(JSON.stringify(await new StateLeadTold(w.kernel.state).read())).not.containEql(sentinel);
    }
  });
  it('should hand a normal refused revival to the next lead without retrying the revival', async () => {
    const w = world({ refusedResume: true, parent: {}, grandparent: true });
    await w.sweep();
    should(await w.typedTo('boss')).have.length(1);
    await w.ferrets.stop(ferretId('boss'), 'polite', 'done');
    await w.sweep();
    await w.sweep();
    should(await w.typedTo('top')).have.length(1);
    should((await w.typedTo('top'))[0]).containEql('its folder is gone');
  });

  it('should leave an owner-held lead surface alone and fall back quietly', async () => {
    const w = world({ autoResume: false, parent: {}, held: true });
    await w.sweep();
    should(await w.typedTo('boss')).have.length(0);
    should(await w.notices()).have.length(1);
  });
  it('should tell its live autonomous lead once, with the real reason and the commands, however many sweeps see it', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });

    // Act
    await w.sweep();
    await w.sweep();
    await w.sweep();

    // Assert
    const typed = await w.typedTo('boss');
    should(typed).have.length(1);
    should(typed[0]).containEql('Warden notice about your ferret dead (dead)');
    should(typed[0]).containEql('Auto-resume after restart is switched off');
    should(typed[0]).containEql('`fy resume dead`');
    should(typed[0]).containEql('`fy ferret move dead -a <runtime>`');
    should(await w.notices()).eql([]);
    should(await w.typedTo('dead')).eql([]);
  });

  it('should give the owner one quiet notice when nobody leads the ferret, and type into no ferret', async () => {
    // Arrange
    const w = world({ autoResume: false });

    // Act
    await w.sweep();
    await w.sweep();

    // Assert
    const notices = await w.notices();
    should(notices).have.length(1);
    should(notices[0]?.title).containEql('ferret');
    should(await w.typedTo('dead')).eql([]);
  });

  it('should never type into an interactive lead: its lead is the owner, who is told quietly', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: { mode: 'interactive' } });

    // Act
    await w.sweep();

    // Assert
    should(await w.typedTo('boss')).eql([]);
    should(await w.notices()).have.length(1);
  });

  it('should tell the lead once when the Warden did revive the ferret, and the owner nothing', async () => {
    // Arrange
    const w = world({ parent: {} });

    // Act
    await w.sweep();
    await w.sweep();

    // Assert
    should(w.ferrets.resumes.map(entry => entry.ferret)).eql([ferretId('dead')]);
    const typed = await w.typedTo('boss');
    should(typed).have.length(1);
    should(typed[0]).containEql('The Warden has started it again');
    should(await w.notices()).eql([]);
  });

  it('should tell the owner quietly when a top-level ferret was revived', async () => {
    // Arrange
    const w = world();

    // Act
    await w.sweep();

    // Assert
    should(w.ferrets.resumes).have.length(1);
    should(await w.notices()).have.length(1);
  });

  it('should ask Mailbox whether the lead read its notice, and tell no one again when that cannot be known', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });
    await w.sweep();

    // Act: the notice sits for more than 30 minutes, and Conversation has no way to say whether it was read.
    await w.clock.advance(31 * 60_000);
    await w.sweep();
    await w.sweep();

    // Assert
    should(await w.typedTo('boss')).have.length(1);
    should(await w.notices()).eql([]);
  });

  it('should tell the owner quietly, once, when the lead it told has finished', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });
    await w.sweep();

    // Act: the lead finishes, and the same death is seen again.
    await w.ferrets.stop(ferretId('boss'), 'polite', 'done');
    await w.sweep();
    await w.sweep();

    // Assert
    should(await w.typedTo('boss')).have.length(1);
    should(await w.notices()).have.length(1);
  });
});

describe('the memory of what was told', () => {
  it('should be kept beside the sweep’s memory and never read as part of it', async () => {
    // Arrange
    const w = world({ autoResume: false, parent: {} });

    // Act
    await w.sweep();

    // Assert
    const told = (await new StateLeadTold(w.kernel.state).read()) as Record<string, { to: string; lead?: string }>;
    should(Object.keys(told)).eql([`dead:died:dead@${new Date(DIED_AT).toISOString()}`]);
    should(Object.values(told)[0]).containEql({ to: 'lead', lead: 'boss' });
  });
});
