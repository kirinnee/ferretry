import { describe, it } from 'bun:test';
import should from 'should';
import { type InboxFixPorts, inboxFixFor, WardenInboxFix } from '../../daemon/lib/inbox-fix.ts';
import { defaultWardenConfig, type WatchedDialog, type WardenSessionView } from '../../daemon/lib/index.ts';

/**
 * A queue stuck behind a screen is fixed by the fix that already exists for that screen, or not at all (design:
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
  held: string | undefined;
  cleared = true;
  away = true;
  throws: 'dialog' | 'held' | 'clear' | 'move' | undefined;
  readonly calls: string[] = [];
  readonly records: { type: string; data: Readonly<Record<string, string>> }[] = [];
  readonly ports: InboxFixPorts = {
    dialog: async () => {
      this.calls.push('dialog');
      if (this.throws === 'dialog') throw new Error('unreadable');
      return this.dialog;
    },
    held: async () => {
      this.calls.push('held');
      if (this.throws === 'held') throw new Error('unreadable');
      return this.held;
    },
    clear: async () => {
      this.calls.push('clear');
      if (this.throws === 'clear') throw new Error('keys failed');
      return this.cleared;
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

describe('which fix a stuck queue gets', () => {
  it('should move for a usage limit, clear any other screen, and leave a dead login to the sweep', () => {
    should(inboxFixFor('dialog', 'usage-limit')).equal('move');
    should(inboxFixFor('dialog', 'sign-in')).equal('clear');
    should(inboxFixFor('dialog', 'directory-trust')).equal('clear');
    should(inboxFixFor('dialog', 'permission')).equal('clear');
    should(inboxFixFor('dialog', 'login-ended')).be.undefined();
    should(inboxFixFor('dialog', undefined)).be.undefined();
  });

  it('should fix nothing for a queue that waits on anything but a dialog', () => {
    for (const cause of ['draft_own', 'draft_unattributed', 'unreadable', 'launching', 'no_reason'] as const)
      should(inboxFixFor(cause, 'sign-in')).be.undefined();
  });
});

describe('WardenInboxFix', () => {
  it('should move a ferret behind a usage-limit menu by the existing move, and hand back its action', async () => {
    const fake = new Fake();
    const action = await fake.fix.fix(flag, view(), config, NOW);
    should(action?.action).equal('failover');
    should(fake.calls).eql(['dialog', 'move:codex-a:rate_limited']);
    should(fake.records).eql([
      { type: 'fleet.warden_inbox_fix', data: { sessionId: 'ryu', messageId: 'm1', outcome: 'moved', fix: 'move' } },
    ]);
  });

  it('should say a move that was refused, and hand back what the mover recorded', async () => {
    const fake = new Fake();
    fake.away = false;
    const action = await fake.fix.fix(flag, view(), config, NOW);
    should(action?.action).equal('failover');
    should(fake.outcome()).equal('refused');
  });

  it('should clear another screen by the existing dialog clear, and say whether keys went', async () => {
    const fake = new Fake();
    fake.dialog = watched('directory-trust');
    should(await fake.fix.fix(flag, view(), config, NOW)).be.undefined();
    should(fake.calls).eql(['dialog', 'held', 'clear']);
    should(fake.outcome()).equal('cleared');
    fake.cleared = false;
    await fake.fix.fix(flag, view(), config, NOW);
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

  it('should do nothing when no screen is shown, one nothing fixes, or a dead login put it up', async () => {
    for (const dialog of [undefined, watched('login-ended')]) {
      const fake = new Fake();
      fake.dialog = dialog;
      await fake.fix.fix(flag, view(), config, NOW);
      should(fake.calls).eql(['dialog']);
      should(fake.outcome()).equal('skipped_no_known_screen');
    }
  });

  it('should press nothing a person holds, or whose hold cannot be read', async () => {
    const held = new Fake();
    held.dialog = watched('directory-trust');
    held.held = 'someone has its own screen open';
    await held.fix.fix(flag, view(), config, NOW);
    should(held.calls).eql(['dialog', 'held']);
    should(held.outcome()).equal('skipped_held');
    const unread = new Fake();
    unread.dialog = watched('directory-trust');
    unread.throws = 'held';
    await unread.fix.fix(flag, view(), config, NOW);
    should(unread.calls).eql(['dialog', 'held']);
    should(unread.outcome()).equal('failed');
  });

  it('should not move a ferret that records no login', async () => {
    const fake = new Fake();
    const bare = view();
    await fake.fix.fix(flag, { ...bare, config: { id: 'ryu', mode: 'auto' } }, config, NOW);
    should(fake.calls).eql(['dialog']);
    should(fake.outcome()).equal('skipped_no_login');
  });

  it('should be total: a read, a clear or a move that throws is a failed try, never a throw', async () => {
    for (const throws of ['dialog', 'clear', 'move'] as const) {
      const fake = new Fake();
      fake.throws = throws;
      if (throws === 'clear') fake.dialog = watched('directory-trust');
      should(await fake.fix.fix(flag, view(), config, NOW)).be.undefined();
      should(fake.outcome()).equal('failed');
    }
  });
});
