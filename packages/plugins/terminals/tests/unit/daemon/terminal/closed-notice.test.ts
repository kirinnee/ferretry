import { describe, it } from 'bun:test';
import should from 'should';
import type { SurfaceOpener } from '../../../../contract/index.ts';
import {
  type ClosedNoticePorts,
  ClosedNotices,
  closedNoticeText,
  type ClosingTerminal,
  terminalClosedBy,
} from '../../../../daemon/lib/terminal/closed-notice.ts';

const AGENT: SurfaceOpener = { by: 'agent', sessionId: 'f-hadi' };
const OWNER = { by: 'owner' } as const;

describe('who closed a terminal', () => {
  const caller = { warden: false, ferret: undefined, agent: false, terminalOwner: 'f-hadi' };

  it('should read the Warden, a ferret, a stand-in agent and a person from the standing, in that order', () => {
    should(terminalClosedBy({ ...caller, warden: true, ferret: 'f-other', agent: true })).deepEqual({ by: 'warden' });
    should(terminalClosedBy({ ...caller, ferret: 'f-other', agent: true })).deepEqual({
      by: 'ferret',
      sessionId: 'f-other',
    });
    should(terminalClosedBy({ ...caller, agent: true })).deepEqual({ by: 'ferret', sessionId: 'f-hadi' });
    should(terminalClosedBy(caller)).deepEqual(OWNER);
  });

  it('should word the notice as one plain sentence naming the terminal', () => {
    should(closedNoticeText('dev')).equal('The owner closed your terminal dev.');
  });
});

/** A world of terminals and the ferret's mailbox, with every call recorded. */
function world(
  options: {
    readonly terminals?: Readonly<Record<string, ClosingTerminal>>;
    readonly live?: boolean;
    readonly tellFails?: boolean;
    readonly lookFails?: boolean;
  } = {},
) {
  const terminals = new Map(
    Object.entries(options.terminals ?? { t1: { name: 'dev', title: 'bash', openedBy: AGENT } }),
  );
  const told: { ferret: string; sendId: string; message: string }[] = [];
  const closed: string[] = [];
  const ports: ClosedNoticePorts = {
    terminal: async (_ferret, id) => {
      const found = terminals.get(id);
      if (options.lookFails === true || found === undefined) throw new Error('no such terminal');
      return found;
    },
    live: async () => options.live ?? true,
    tell: async (ferret, sendId, message) => {
      if (options.tellFails === true) throw new Error('mailbox is down');
      told.push({ ferret, sendId, message });
    },
  };
  const close = (id: string) => async () => {
    if (!terminals.delete(id)) throw new Error('no such terminal');
    closed.push(id);
  };
  return { notices: new ClosedNotices(ports), told, closed, close };
}

describe('the "The owner closed your terminal" notice', () => {
  it('should tell the ferret once when the owner closes a terminal that ferret opened', async () => {
    const { notices, told, closed, close } = world();

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));

    should(closed).deepEqual(['t1']);
    should(told).deepEqual([
      { ferret: 'f-hadi', sendId: 'terminal-closed-f-hadi-t1', message: 'The owner closed your terminal dev.' },
    ]);
  });

  it('should name a terminal by its title when it has no name', async () => {
    const { notices, told, close } = world({ terminals: { t1: { title: 'bash', openedBy: AGENT } } });

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));

    should(told.map(one => one.message)).deepEqual(['The owner closed your terminal bash.']);
  });

  it('should say nothing when the ferret closes its own terminal, or the Warden does', async () => {
    for (const closedBy of [{ by: 'ferret', sessionId: 'f-hadi' }, { by: 'warden' }, undefined] as const) {
      const { notices, told, closed, close } = world();

      await notices.closing('f-hadi', 't1', closedBy, close('t1'));

      should(closed).deepEqual(['t1']);
      should(told).be.empty();
    }
  });

  it('should say nothing when the owner closes a terminal the owner opened, or nobody recorded', async () => {
    for (const openedBy of [{ by: 'human', deviceId: 'device-1' }, { by: 'local' }, undefined] as const) {
      const { notices, told, closed, close } = world({ terminals: { t1: { title: 'bash', openedBy } } });

      await notices.closing('f-hadi', 't1', OWNER, close('t1'));

      should(closed).deepEqual(['t1']);
      should(told).be.empty();
    }
  });

  it('should tell only once however many times the owner closes it', async () => {
    const { notices, told, closed, close } = world();

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));
    await should(notices.closing('f-hadi', 't1', OWNER, close('t1'))).be.rejectedWith('no such terminal');
    await should(notices.closing('f-hadi', 't1', OWNER, close('t1'))).be.rejectedWith('no such terminal');

    should(closed).deepEqual(['t1']);
    should(told).have.length(1);
  });

  it('should tell only once when two owner closes overlap', async () => {
    const { notices, told } = world();
    let release: () => void = () => undefined;
    let begun: () => void = () => undefined;
    const started = new Promise<void>(resolve => (begun = resolve));
    const held = new Promise<void>(resolve => (release = resolve));

    const first = notices.closing('f-hadi', 't1', OWNER, async () => {
      begun();
      await held;
    });
    await started;
    await notices.closing('f-hadi', 't1', OWNER, async () => undefined);
    release();
    await first;

    should(told).have.length(1);
  });

  it('should say nothing when the close races the terminal ending on its own', async () => {
    const { notices, told, close } = world({ terminals: {} });

    await should(notices.closing('f-hadi', 't1', OWNER, close('t1'))).be.rejectedWith('no such terminal');

    should(told).be.empty();
  });

  it('should say nothing and still close when the terminal cannot be looked up', async () => {
    const { notices, told, closed, close } = world({ lookFails: true });

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));

    should(closed).deepEqual(['t1']);
    should(told).be.empty();
  });

  it('should not tell a ferret that has stopped, so the notice never revives it', async () => {
    const { notices, told, closed, close } = world({ live: false });

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));

    should(closed).deepEqual(['t1']);
    should(told).be.empty();
  });

  it('should tell nothing and rethrow when the close itself fails, and let a later close tell', async () => {
    const { notices, told, close } = world();

    await should(
      notices.closing('f-hadi', 't1', OWNER, async () => {
        throw new Error('tmux would not answer');
      }),
    ).be.rejectedWith('tmux would not answer');
    should(told).be.empty();

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));
    should(told).have.length(1);
  });

  it("should keep the owner's close a success when the ferret cannot be told", async () => {
    const { notices, told, closed, close } = world({ tellFails: true });

    await notices.closing('f-hadi', 't1', OWNER, close('t1'));

    should(closed).deepEqual(['t1']);
    should(told).be.empty();
  });
});
