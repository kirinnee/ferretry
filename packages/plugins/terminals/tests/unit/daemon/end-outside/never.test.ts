import { describe, it } from 'bun:test';
import should from 'should';
import {
  agentScopeName,
  BROWSER_SLICE,
  FLEET_SLICE,
  ferretSliceName,
  VOICE_SLICE,
} from '../../../../daemon/lib/cgroups/scope.ts';
import { productName } from '../../../../daemon/lib/cgroups/product.ts';
import { neverSet, neverVerdictOf, type NeverContext } from '../../../../daemon/lib/end-outside/never.ts';
import { readProcTable } from '../../../../daemon/lib/end-outside/proc-facts.ts';
import { fakeSource, type FakeProc, SELF_UID } from './fixture.ts';

const SELF = 3000;
const slice = (id: string) =>
  `/user.slice/user-4001.slice/user@4001.service/app.slice/${FLEET_SLICE}/${ferretSliceName(id)}`;
const MANAGER = '/user.slice/user-4001.slice/user@4001.service/init.scope';

/** The shared base of every case: init, this daemon (a child of the service manager's service), a login session. */
const base: readonly FakeProc[] = [
  { pid: 1, ppid: 0, comm: 'init', cgroup: '/init.scope', uid: 0, exe: '/sbin/init' },
  { pid: 90, ppid: 1, comm: 'sd-mgr', cgroup: MANAGER, exe: '/lib/manager' },
  {
    pid: SELF,
    ppid: 90,
    comm: 'daemon',
    cgroup: `/user.slice/user-4001.slice/user@4001.service/app.slice/${productName}.service`,
    exe: '/opt/x/bin/fyd',
  },
];

async function judge(extra: readonly FakeProc[], context: Partial<NeverContext> = {}) {
  const table = await readProcTable(fakeSource([...base, ...extra]));
  const full: NeverContext = {
    selfUid: SELF_UID,
    self: [
      { pid: SELF, start: `${SELF}000` },
      { pid: 90, start: '90000' },
    ],
    ...context,
  };
  const set = neverSet(table, full);
  return (pid: number) => {
    const facts = table.get(pid);
    if (facts === undefined) return 'gone';
    const verdict = neverVerdictOf({ pid, start: facts.start }, table, set, full);
    return verdict.kind === 'never' ? verdict.reason : verdict.kind === 'free' ? undefined : 'reread';
  };
}

describe('never-list: by what a process IS', () => {
  it('init, and any process of another user', async () => {
    const reason = await judge([{ pid: 700, cgroup: '/user.slice/a.scope', uid: 0 }]);
    should(reason(1)).equal('init');
    should(reason(700)).equal('not-yours');
  });

  it("this daemon by number and start; a number that is the daemon's with ANOTHER start is not", async () => {
    const reason = await judge([], { self: [{ pid: SELF, start: 'not-this-start' }] });
    // Its program file and unit still mark it a Ferretry daemon, so it stays refused for THAT reason.
    should(reason(SELF)).equal('daemon');
    const plain = await judge([{ pid: 701, cgroup: '/user.slice/a.scope', exe: '/usr/bin/sleep' }], {
      self: [{ pid: 701, start: 'other' }],
    });
    should(plain(701)).be.undefined();
  });

  it('every parent of the daemon up to but not including 1', async () => {
    const reason = await judge([
      { pid: 800, ppid: 801, comm: 'fyd', cgroup: '/user.slice/p.scope', exe: '/opt/p/bin/fyd' },
      { pid: 801, ppid: 802, comm: 'sh', cgroup: '/user.slice/q.scope', exe: '/bin/sh' },
      { pid: 802, ppid: 1, comm: 'sh', cgroup: '/user.slice/q.scope', exe: '/bin/sh' },
      { pid: 803, ppid: 802, comm: 'sleep', cgroup: '/user.slice/q.scope', exe: '/usr/bin/sleep' },
    ]);
    should(reason(800)).equal('daemon');
    should(reason(801)).equal('ancestor');
    should(reason(802)).equal('ancestor');
    // a sibling of the daemon under the same parent is NOT protected: only the parents are
    should(reason(803)).be.undefined();
    should(reason(90)).equal('user-manager');
    should(reason(1)).equal('init');
  });

  it('a daemon of another version, a preview or another home: by program file, wherever it runs', async () => {
    const reason = await judge([
      { pid: 710, ppid: 90, comm: 'fyd', cgroup: '/user.slice/x.scope', exe: '/nix/store/h1-fyd-4.2.0/bin/fyd' },
      { pid: 711, ppid: 90, comm: 'preview', cgroup: '/user.slice/y.scope', exe: '/home/x/bin/fyd (deleted)' },
    ]);
    should(reason(710)).equal('daemon');
    should(reason(711)).equal('daemon');
  });

  it("a daemon by its UNIT, but a ferret's own slice and scope are never read as the product's unit", async () => {
    const reason = await judge([
      { pid: 720, ppid: 90, cgroup: `/user.slice/user@4001.service/app.slice/${productName}5.service`, exe: '/x/y' },
      { pid: 721, ppid: 90, cgroup: `/user.slice/user@4001.service/app.slice/fy5.service`, exe: '/x/y' },
      // left over in a ferret's slice and scope: ordinary work, endable
      {
        pid: 722,
        ppid: 90,
        cgroup: `${slice('gone-ferret')}/${agentScopeName('gone-ferret', 'n1')}`,
        exe: '/usr/bin/sleep',
      },
      { pid: 723, ppid: 90, cgroup: slice('gone-ferret'), exe: '/usr/bin/sleep' },
    ]);
    should(reason(720)).equal('daemon');
    should(reason(721)).equal('daemon');
    should(reason(722)).be.undefined();
    should(reason(723)).be.undefined();
  });

  it("the user's service manager by what it IS: a program NAMED systemd elsewhere is endable, the manager under another name is not", async () => {
    const reason = await judge([
      { pid: 730, ppid: 90, comm: 'systemd', cgroup: '/user.slice/other.scope', exe: '/home/x/systemd' },
      { pid: 731, ppid: 1, comm: 'x', cgroup: MANAGER, exe: '/opt/renamed' },
    ]);
    should(reason(730)).not.equal('user-manager');
    should(reason(731)).equal('user-manager');
    should(reason(90)).equal('user-manager');
  });

  it('a left-over CHILD of the manager is endable; its parent never (the 12:44 case)', async () => {
    const reason = await judge([
      { pid: 740, ppid: 90, comm: 'sleep', cgroup: slice('gone-ferret'), exe: '/usr/bin/sleep' },
    ]);
    should(reason(740)).be.undefined();
    should(reason(90)).equal('user-manager');
  });

  it('a login session: its leader is never, a program run in it is not', async () => {
    const group = '/user.slice/user-4001.slice/session-5.scope';
    const reason = await judge([
      { pid: 750, ppid: 1, comm: 'sshd', cgroup: group, exe: '/usr/sbin/sshd' },
      { pid: 751, ppid: 750, comm: 'bash', cgroup: group, exe: '/bin/bash' },
      { pid: 752, ppid: 751, comm: 'make', cgroup: group, exe: '/usr/bin/make' },
    ]);
    should(reason(750)).equal('login-session');
    should(reason(751)).be.undefined();
    should(reason(752)).be.undefined();
  });

  it('a login session with its leader named by the login manager', async () => {
    const group = '/user.slice/user-4001.slice/session-6.scope';
    const reason = await judge(
      [
        { pid: 760, ppid: 1, comm: 'a', cgroup: group, exe: '/x/a' },
        { pid: 761, ppid: 760, comm: 'b', cgroup: group, exe: '/x/b' },
      ],
      { sessionLeaders: [761] },
    );
    should(reason(761)).equal('login-session');
    should(reason(760)).equal('ancestor');
  });

  it('tmux by program, and everything in the group of a tmux program outside a ferret slice', async () => {
    const reason = await judge([
      { pid: 770, ppid: 1, comm: 'tmux: server', cgroup: '/user.slice/keeper.scope', exe: '/usr/bin/tmux' },
      { pid: 771, ppid: 770, comm: 'sh', cgroup: '/user.slice/keeper.scope', exe: '/bin/sh' },
      { pid: 772, ppid: 1, comm: 'tmux', cgroup: slice('b2'), exe: '/usr/bin/tmux' },
      { pid: 773, ppid: 1, comm: 'sh', cgroup: slice('b2'), exe: '/bin/sh' },
    ]);
    should(reason(770)).equal('tmux');
    should(reason(771)).equal('tmux-group');
    should(reason(772)).equal('tmux');
    // a pane's tmux client in a ferret's slice does not make the whole slice protected
    should(reason(773)).be.undefined();
  });

  it('shared Chrome, the speech worker and the tunnel', async () => {
    const reason = await judge([
      { pid: 780, ppid: 90, cgroup: `/user.slice/${BROWSER_SLICE}/chrome.scope`, exe: '/opt/chrome/chrome' },
      { pid: 781, ppid: 90, cgroup: `/user.slice/${VOICE_SLICE}`, exe: '/opt/voice/worker' },
      { pid: 782, ppid: 90, cgroup: '/user.slice/t.scope', exe: '/usr/bin/cloudflared' },
    ]);
    should(reason(780)).equal('shared-service');
    should(reason(781)).equal('shared-service');
    should(reason(782)).equal('shared-service');
  });

  it("the SHARED browser's main process stays never ('ancestor'): its children stand in the shared slice; a ferret's own test browser main is free", async () => {
    const APP = '/user.slice/user-4001.slice/user@4001.service/app.slice/app-chrome-4242.scope';
    const reason = await judge([
      { pid: 800, ppid: 90, cgroup: APP, exe: '/opt/chrome/chrome' },
      { pid: 801, ppid: 800, cgroup: `/user.slice/${BROWSER_SLICE}/chrome.scope`, exe: '/opt/chrome/chrome' },
      { pid: 810, ppid: 90, cgroup: APP.replace('4242', '4243'), exe: '/opt/chrome/chrome' },
      { pid: 811, ppid: 810, cgroup: slice('gone-ferret'), exe: '/opt/chrome/chrome' },
    ]);
    should(reason(801)).equal('shared-service');
    should(reason(800)).equal('ancestor');
    should(reason(810)).be.undefined();
    should(reason(811)).be.undefined();
  });

  it('a plain program of a ferret or of the person is not on the list', async () => {
    const reason = await judge([
      { pid: 790, ppid: 90, cgroup: slice('b2'), exe: '/usr/bin/node' },
      { pid: 792, ppid: 1, cgroup: '/user.slice/user-4001.slice/session-2.scope', exe: '/usr/sbin/sshd' },
      { pid: 791, ppid: 792, cgroup: '/user.slice/user-4001.slice/session-2.scope', exe: '/usr/bin/vim' },
    ]);
    should(reason(790)).be.undefined();
    should(reason(791)).be.undefined();
  });

  it('is judged again on a fresh table: a process that BECAME protected between card and yes is refused', async () => {
    const before = await judge([{ pid: 795, ppid: 90, cgroup: '/user.slice/a.scope', exe: '/usr/bin/sleep' }]);
    const after = await judge([{ pid: 795, ppid: 90, cgroup: '/user.slice/a.scope', exe: '/opt/new/bin/fyd' }]);
    should(before(795)).be.undefined();
    should(after(795)).equal('daemon');
  });

  it('knows nothing of a process that is gone, and says so', async () => {
    const reason = await judge([]);
    should(reason(99999)).equal('gone');
  });
});

describe('never-list: the installs seen on a real machine, and what cannot be proved', () => {
  it('a daemon run by a Nix wrapper (.fyd-wrapped) or a plain file (fyd), in no unit at all', async () => {
    const reason = await judge([
      {
        pid: 810,
        ppid: 90,
        comm: '.fyd-wrapped',
        cgroup: '/user.slice/loose.scope',
        exe: '/nix/store/h2-fyd-4.9.0/bin/.fyd-wrapped',
      },
      { pid: 811, ppid: 90, comm: 'fyd', cgroup: '/user.slice/loose2.scope', exe: '/home/x/.local/bin/fyd' },
      {
        pid: 812,
        ppid: 90,
        comm: 'tmux',
        cgroup: '/user.slice/loose3.scope',
        exe: '/nix/store/h3-tmux/bin/.tmux-wrapped',
      },
      {
        pid: 813,
        ppid: 90,
        comm: 'cloudflared',
        cgroup: '/user.slice/loose4.scope',
        exe: '/nix/store/h4-c/bin/.cloudflared-wrapped',
      },
    ]);
    should(reason(810)).equal('daemon');
    should(reason(811)).equal('daemon');
    should(reason(812)).equal('tmux');
    should(reason(813)).equal('shared-service');
  });

  it("any program in fyd.service, and in a fyd_ slice with its run scope; a ferret slice is still not the product's unit", async () => {
    const reason = await judge([
      { pid: 820, ppid: 90, cgroup: '/user.slice/user@4001.service/app.slice/fyd.service', exe: '/usr/bin/sleep' },
      {
        pid: 821,
        ppid: 90,
        cgroup: '/user.slice/user@4001.service/app.slice/fyd_tails.slice/run-r1.scope',
        exe: '/usr/bin/sleep',
      },
      { pid: 822, ppid: 90, cgroup: slice('gone-ferret'), exe: '/usr/bin/sleep' },
    ]);
    should(reason(820)).equal('daemon');
    should(reason(821)).equal('daemon');
    should(reason(822)).be.undefined();
  });

  it("a process of ours whose program file cannot be read is never ended: the person's own SSH login in a session scope", async () => {
    const group = '/user.slice/user-4001.slice/session-7.scope';
    const reason = await judge([
      { pid: 830, ppid: 1, uid: 0, comm: 'sshd', cgroup: group, exe: '/usr/sbin/sshd' },
      { pid: 831, ppid: 830, comm: 'sshd', cgroup: group, exe: undefined },
      { pid: 832, ppid: 831, comm: 'bash', cgroup: group, exe: '/bin/bash' },
      { pid: 833, ppid: 832, comm: 'sleep', cgroup: group, exe: '/usr/bin/sleep' },
    ]);
    should(reason(830)).equal('not-yours');
    should(reason(831)).equal('unreadable');
    // the shell under it is readable and stays endable, one by one; the ones above it are never
    should(reason(832)).be.undefined();
    should(reason(833)).be.undefined();
  });

  it('fails closed: a number the table does not hold is read again, never free', async () => {
    const table = await readProcTable(fakeSource([...base]));
    const context: NeverContext = { selfUid: SELF_UID, self: [] };
    const set = neverSet(table, context);
    should(neverVerdictOf({ pid: 424242, start: '1' }, table, set, context)).eql({ kind: 'reread' });
  });

  it('fails closed: the same number with ANOTHER start does not get the old answer', async () => {
    const table = await readProcTable(
      fakeSource([...base, { pid: 840, ppid: 90, cgroup: '/user.slice/a.scope', exe: '/usr/bin/sleep', start: '555' }]),
    );
    const context: NeverContext = { selfUid: SELF_UID, self: [] };
    const set = neverSet(table, context);
    should(neverVerdictOf({ pid: 840, start: '555' }, table, set, context)).eql({ kind: 'free' });
    should(neverVerdictOf({ pid: 840, start: '556' }, table, set, context)).eql({ kind: 'reread' });
  });
});

describe('never-list: the desktop, doubly wrapped programs, groups that cannot be read, a tunnel left behind', () => {
  const SESSION_SLICE = '/user.slice/user-4001.slice/user@4001.service/session.slice';

  it("the session bus and the desktop shell stand in the user manager's session.slice: never, as the login they keep alive", async () => {
    const reason = await judge([
      { pid: 850, ppid: 90, comm: 'dbus-daemon', cgroup: `${SESSION_SLICE}/dbus.service`, exe: '/usr/bin/dbus-daemon' },
      {
        pid: 851,
        ppid: 90,
        comm: 'gnome-shell',
        cgroup: `${SESSION_SLICE}/gnome-shell.service`,
        exe: '/usr/bin/gnome-shell',
      },
    ]);
    should(reason(850)).equal('login-session');
    should(reason(851)).equal('login-session');
  });

  it('a program in an ordinary app slice of the same manager is not session.slice', async () => {
    const reason = await judge([
      {
        pid: 852,
        ppid: 90,
        comm: 'vim',
        cgroup: '/user.slice/user-4001.slice/user@4001.service/app.slice/vim.scope',
        exe: '/usr/bin/vim',
      },
    ]);
    should(reason(852)).be.undefined();
  });

  it("a program Nix wrapped twice ('.tmux-wrapped_') is still tmux, '.cloudflared-wrapped_' the tunnel", async () => {
    const reason = await judge([
      { pid: 860, ppid: 90, cgroup: '/user.slice/w1.scope', exe: '/nix/store/h-tmux/bin/.tmux-wrapped_' },
      { pid: 861, ppid: 90, cgroup: '/user.slice/w2.scope', exe: '/nix/store/h-c/bin/.cloudflared-wrapped_' },
    ]);
    should(reason(860)).equal('tmux');
    should(reason(861)).equal('shared-service');
  });

  it('a tunnel a ferret left behind in its own slice is an ordinary program; the real one outside any ferret slice is never', async () => {
    const reason = await judge([
      { pid: 870, ppid: 90, cgroup: slice('gone-ferret'), exe: '/usr/bin/cloudflared' },
      {
        pid: 871,
        ppid: 90,
        cgroup: '/user.slice/user@4001.service/app.slice/tunnel.service',
        exe: '/usr/bin/cloudflared',
      },
    ]);
    should(reason(870)).be.undefined();
    should(reason(871)).equal('shared-service');
  });

  it('on a computer that has groups, a process of ours whose group cannot be read is unreadable (never)', async () => {
    const reason = await judge([{ pid: 880, ppid: 90, cgroup: undefined, exe: '/usr/bin/sleep' }]);
    should(reason(880)).equal('unreadable');
  });

  it('on a computer with no groups at all (a Mac) no such rule fires: nothing is flagged for the missing group', async () => {
    const table = await readProcTable(
      fakeSource([
        { pid: 1, ppid: 0, uid: 0, exe: '/sbin/launchd' },
        { pid: 881, ppid: 1, exe: '/usr/bin/sleep' },
      ]),
    );
    const context: NeverContext = { selfUid: SELF_UID, self: [] };
    should(neverVerdictOf({ pid: 881, start: '881000' }, table, neverSet(table, context), context)).eql({
      kind: 'free',
    });
  });

  it('an EMPTY list of session leaders means "none could be read": the fallback that finds them from the groups stays on', async () => {
    const group = '/user.slice/user-4001.slice/session-8.scope';
    const reason = await judge([{ pid: 890, ppid: 1, comm: 'sshd', cgroup: group, exe: '/usr/sbin/sshd' }], {
      sessionLeaders: [],
    });
    should(reason(890)).equal('login-session');
  });
});

describe('never-list: the tunnel of a daemon a ferret started by hand', () => {
  it('a cloudflared in a ferret slice with a Ferretry daemon among its parents stays never; one with no daemon above it is ordinary', async () => {
    const reason = await judge([
      { pid: 900, ppid: 90, comm: 'fyd', cgroup: slice('gone-ferret'), exe: '/opt/h/bin/.fyd-wrapped' },
      { pid: 901, ppid: 900, comm: 'sh', cgroup: slice('gone-ferret'), exe: '/bin/sh' },
      { pid: 902, ppid: 901, comm: 'cloudflared', cgroup: slice('gone-ferret'), exe: '/usr/bin/cloudflared' },
      { pid: 903, ppid: 90, comm: 'cloudflared', cgroup: slice('gone-ferret'), exe: '/usr/bin/cloudflared' },
    ]);
    should(reason(900)).equal('daemon');
    should(reason(902)).equal('shared-service');
    should(reason(903)).be.undefined();
  });
});
