import { describe, it } from 'bun:test';
import should from 'should';
import { type InboxFixPorts, WardenInboxFix } from '../../daemon/lib/inbox-fix.ts';
import { defaultWardenConfig, type WatchedDialog, type WardenSessionView } from '../../daemon/lib/index.ts';

/**
 * A queue stuck behind a usage-limit menu is fixed by the move that already exists for it, or not at all (design:
 * messages.mdx, Case 2). Every refuse path leaves the screen and the login as they were.
 */

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const flag = { sessionId: 'ryu', messageId: 'm1', cause: 'dialog' as const };
const config = defaultWardenConfig;

const view = (over: { mode?: 'auto' | 'interactive'; status?: WardenSessionView['state']['status'] } = {}) =>
  ({
    config: { id: 'ryu', mode: over.mode ?? 'auto', agent: 'codex-a', harness: 'codex' },
    state: { status: over.status ?? 'running' },
    hasLiveMonitor: true,
  }) as WardenSessionView;

const watched = (kind: string): WatchedDialog => ({
  sessionId: 'ryu',
  name: 'ryu',
  harness: 'codex',
  mode: 'auto',
  dialog: { id: 'aaaaaaaaaaaaaaaa', harness: 'codex', kind },
});

class Fake {
  dialog: WatchedDialog | undefined = watched('usage-limit');
  away = true;
  throws: 'dialog' | 'move' | undefined;
  readonly calls: string[] = [];
  readonly records: { type: string; data: Readonly<Record<string, string>> }[] = [];
  readonly ports: InboxFixPorts = {
    dialog: async () => {
      this.calls.push('dialog');
      if (this.throws === 'dialog') throw new Error('unreadable');
      return this.dialog;
    },
    move: async subject => {
      this.calls.push(`move:${subject.agent}:${subject.trigger}`);
      if (this.throws === 'move') throw new Error('refused');
      return {
        away: this.away,
        action: {
          at: new Date(NOW).toISOString(),
          sessionId: 'ryu',
          action: 'failover' as const,
          outcome: 'done' as const,
          by: 'warden' as const,
          detail: 'moved',
        },
      };
    },
    record: (type, data) => this.records.push({ type, data }),
  };
  readonly fix = new WardenInboxFix(this.ports);
  outcome = (): string | undefined => this.records.at(-1)?.data.outcome;
}

describe('WardenInboxFix', () => {
  it('should move a ferret behind a usage-limit menu by the existing move, and hand back its action', async () => {
    const fake = new Fake();
    const action = await fake.fix.fix(flag, view(), config, NOW);
    should(action?.action).equal('failover');
    should(fake.calls).eql(['dialog', 'move:codex-a:rate_limited']);
    should(fake.records).eql([
      { type: 'fleet.warden_inbox_fix', data: { sessionId: 'ryu', messageId: 'm1', outcome: 'moved' } },
    ]);
  });

  it('should say a move that was refused, and hand back what the mover recorded', async () => {
    const fake = new Fake();
    fake.away = false;
    const action = await fake.fix.fix(flag, view(), config, NOW);
    should(action?.action).equal('failover');
    should(fake.outcome()).equal('refused');
  });

  it('should do nothing for a queue that waits on anything but a dialog', async () => {
    const fake = new Fake();
    await fake.fix.fix({ ...flag, cause: 'launching' }, view(), config, NOW);
    should(fake.calls).be.empty();
    should(fake.records).be.empty();
  });

  it('should do nothing for a ferret the owner drives or that is stopped', async () => {
    for (const each of [view({ mode: 'interactive' }), view({ status: 'stopped' })]) {
      const fake = new Fake();
      await fake.fix.fix(flag, each, config, NOW);
      should(fake.calls).be.empty();
      should(fake.outcome()).equal('skipped_not_live');
    }
  });

  it('should do nothing when no screen is shown, or the screen is not a usage-limit menu', async () => {
    for (const dialog of [undefined, watched('login-ended'), watched('sign-in'), watched('directory-trust')]) {
      const fake = new Fake();
      fake.dialog = dialog;
      await fake.fix.fix(flag, view(), config, NOW);
      should(fake.calls).eql(['dialog']);
      should(fake.outcome()).equal('skipped_no_known_screen');
    }
  });

  it('should not move a ferret that records no login', async () => {
    const fake = new Fake();
    const bare = view();
    await fake.fix.fix(flag, { ...bare, config: { id: 'ryu', mode: 'auto' } }, config, NOW);
    should(fake.calls).eql(['dialog']);
    should(fake.outcome()).equal('skipped_no_login');
  });

  it('should be total: a read or a move that throws is a failed try, never a throw', async () => {
    for (const throws of ['dialog', 'move'] as const) {
      const fake = new Fake();
      fake.throws = throws;
      should(await fake.fix.fix(flag, view(), config, NOW)).be.undefined();
      should(fake.outcome()).equal('failed');
    }
  });
});
