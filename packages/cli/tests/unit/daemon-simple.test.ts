/**
 * `fy daemon simple [on|off]` writes the one `simple:` key of `config/plugins.yaml` through the kernel's configuration
 * routes (comments stay), says when the edit is held for the owner (turning it off), and restarts the daemon so it is
 * real. The real verb table over a fake kernel and a fake daemon controller. No real home, no network.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import type { DaemonController } from '../../src/lib/daemon/controller.ts';
import type { DaemonReply, SendOptions } from '../../src/lib/client.ts';
import type { DaemonRequest } from '../../src/lib/request.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, RecordingTransport } from './fakes.ts';

class KernelTransport extends RecordingTransport {
  constructor(private readonly answers: Record<string, DaemonReply>) {
    super();
  }
  override async send(request: DaemonRequest, options?: SendOptions): Promise<DaemonReply> {
    this.sent.push(request);
    this.options.push(options);
    return this.answers[`${request.method} ${request.path.split('?')[0] as string}`] ?? { status: 404, body: {} };
  }
}

const FILE = (text: string): DaemonReply => ({
  status: 200,
  body: { path: 'plugins.yaml', exists: true, text, etag: 'e1', state: 'ok' },
});
const APPLIED: DaemonReply = { status: 200, body: { path: 'plugins.yaml', etag: 'e2', outcome: 'applied' } };
const HELD: DaemonReply = {
  status: 200,
  body: {
    path: 'plugins.yaml',
    etag: 'e2',
    outcome: 'pending',
    pending: { path: 'plugins.yaml', etag: 'e2', changes: ['turns simple mode off (every plugin starts again)'] },
  },
};

/** The ids a daemon in simple mode keeps on: the core ids the registry holds and the chat set. */
const kept = (id: string): boolean => {
  const entry = registry.plugins.find(plugin => plugin.id === id);
  return entry === undefined || entry.facts.core || entry.facts.chatSet === true;
};

const world = (
  answers: Record<string, DaemonReply>,
  options: {
    readonly simpleRunning?: boolean;
    readonly alsoRunning?: string;
    readonly environment?: Record<string, string>;
  } = {},
) => {
  const transport = new KernelTransport(answers);
  const restarts: string[] = [];
  const made = fakeWorld({
    registry,
    inventory: {
      protocol: 'x' as never,
      plugins: [
        { id: 'kernel', on: true, contract: registry.kernel.contract },
        ...registry.plugins.map(plugin => ({
          id: plugin.id,
          on: options.simpleRunning === true ? kept(plugin.id) || plugin.id === options.alsoRunning : true,
          contract: plugin.contract,
        })),
      ],
    },
    transport,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  const controller = {
    restart: async (given: unknown) => void restarts.push(JSON.stringify(given)),
  } as unknown as DaemonController;
  return {
    ...made,
    world: { ...made.world, daemon: async () => ({ controller, exitCode: () => 0 }) },
    transport,
    restarts,
  };
};

const puts = (transport: RecordingTransport) => transport.sent.filter(request => request.method === 'PUT');

describe('the chat set is the plugins the registry marks', () => {
  it('names exactly the owner’s chat set', () => {
    should(
      registry.plugins
        .filter(plugin => plugin.facts.chatSet === true)
        .map(plugin => plugin.id)
        .sort(),
    ).eql(
      [
        'access',
        'accounts',
        'acp',
        'antigravity',
        'claude-code',
        'codex',
        'chatgpt-signin',
        'connections',
        'conversation',
        'copilot',
        'dsh',
        'ferretry-harness',
        'kiro',
        'logins',
        'opencode',
        'runtimes',
        'terminals',
        // until step 7 of the untangling: topics cannot be switched off yet, so simple mode keeps them
        'topics',
      ].sort(),
    );
  });
});

describe('fy daemon simple', () => {
  it('lists what goes off and what stays BEFORE it writes, the same list the Settings confirm shows', async () => {
    const {
      world: w,
      io,
      transport,
    } = world({
      'GET /v1/config/file': FILE('plugins: {}\n'),
      'PUT /v1/config/file': APPLIED,
    });
    should(await runFy(['daemon', 'simple', 'on', '--no-restart'], w)).equal(0);
    const out = io.stdout();
    const goesOff = registry.plugins.filter(plugin => !kept(plugin.id)).length;
    should(out).containEql(`Simple mode turns off ${String(goesOff)} running plugins: `);
    should(out).containEql('Agenda').and.containEql('Voice');
    should(out).containEql('It keeps: ').and.containEql('Terminals').and.containEql('Connections');
    should(out.indexOf('Simple mode turns off')).lessThan(out.indexOf('Simple mode is on'));
    should(puts(transport).length).equal(1);
    // Nothing running outside the set: it says none.
    const settled = world(
      { 'GET /v1/config/file': FILE('plugins: {}\n'), 'PUT /v1/config/file': APPLIED },
      { simpleRunning: true },
    );
    should(await runFy(['daemon', 'simple', 'on', '--no-restart'], settled.world)).equal(0);
    should(settled.io.stdout()).containEql('turns off 0 running plugins: none.');
    const one = world(
      { 'GET /v1/config/file': FILE('plugins: {}\n'), 'PUT /v1/config/file': APPLIED },
      { simpleRunning: true, alsoRunning: 'voice' },
    );
    should(await runFy(['daemon', 'simple', 'on', '--no-restart'], one.world)).equal(0);
    should(one.io.stdout()).containEql('turns off 1 running plugin: Voice.');
  });

  it('says off when the file says nothing, and on when it says so', async () => {
    const off = world({ 'GET /v1/config/file': FILE('plugins:\n  voice: off\n') });
    should(await runFy(['daemon', 'simple'], off.world)).equal(0);
    should(off.io.stdout()).containEql('simple mode  off').and.containEql('Every plugin you have on runs.');
    const on = world({ 'GET /v1/config/file': FILE('simple: on\n') }, { simpleRunning: true });
    should(await runFy(['daemon', 'simple'], on.world)).equal(0);
    should(on.io.stdout()).containEql('simple mode  on').and.containEql('Only the core and the chat set run.');
  });

  it('says the daemon has not restarted yet when the file is on and other plugins still run', async () => {
    const behind = world({ 'GET /v1/config/file': FILE('simple: on\n') });
    should(await runFy(['daemon', 'simple'], behind.world)).equal(0);
    should(behind.io.stdout()).containEql('the daemon has not restarted yet');
  });

  it('turns it on by writing one key, keeping comments, and restarts the daemon', async () => {
    const {
      world: w,
      io,
      transport,
      restarts,
    } = world({
      'GET /v1/config/file': FILE('# mine\nplugins:\n  voice: off # keep me\n'),
      'PUT /v1/config/file': APPLIED,
    });
    should(await runFy(['daemon', 'simple', 'on'], w)).equal(0);
    const body = (puts(transport)[0] as { body: { path: string; text: string; etag: string } }).body;
    should(body.path).equal('plugins.yaml');
    should(body.etag).equal('e1');
    should(body.text).containEql('# mine').and.containEql('voice: off # keep me').and.containEql('simple: on');
    should(io.stdout()).containEql('Simple mode is on').and.containEql('Restarting the daemon');
    should(restarts.length).equal(1);
  });

  it('--no-restart writes and says the command; a pinned FY_URL never restarts', async () => {
    const quiet = world({ 'GET /v1/config/file': FILE('plugins: {}\n'), 'PUT /v1/config/file': APPLIED });
    should(await runFy(['daemon', 'simple', 'on', '--no-restart'], quiet.world)).equal(0);
    should(quiet.io.stdout()).containEql('takes effect when the daemon restarts');
    should(quiet.restarts).eql([]);
    const pinned = world(
      { 'GET /v1/config/file': FILE('plugins: {}\n'), 'PUT /v1/config/file': APPLIED },
      { environment: { FY_URL: 'http://127.0.0.1:1' } },
    );
    should(await runFy(['daemon', 'simple', 'on'], pinned.world)).equal(0);
    should(pinned.restarts).eql([]);
  });

  it('a change already waiting in plugins.yaml is never reported as in effect, and never restarts the daemon', async () => {
    const PENDING = (text: string): DaemonReply => ({
      status: 200,
      body: { path: 'plugins.yaml', exists: true, text, etag: 'e1', state: 'pending' },
    });
    const STATUS: DaemonReply = {
      status: 200,
      body: {
        directory: '/h/config',
        files: [],
        issues: [],
        pending: [{ path: 'plugins.yaml', etag: 'e1', changes: ['turns every plugin back on'] }],
      },
    };
    const bare = world(
      { 'GET /v1/config/file': PENDING('simple: off\n'), 'GET /v1/config/status': STATUS },
      { simpleRunning: true },
    );
    should(await runFy(['daemon', 'simple'], bare.world)).equal(0);
    const bareSaid = bare.io.stdout();
    should(bareSaid)
      .containEql('waiting')
      .and.containEql('turns every plugin back on')
      .and.containEql('See what waits: fy config confirm')
      .and.not.containEql('simple mode  off')
      .and.not.containEql('config confirm plugins.yaml');
    // WHAT waits is shown before the command that lists it.
    should(bareSaid.indexOf('turns every plugin back on')).be.below(bareSaid.indexOf('config confirm'));
    const again = world(
      { 'GET /v1/config/file': PENDING('simple: off\n'), 'GET /v1/config/status': STATUS },
      { simpleRunning: true },
    );
    should(await runFy(['daemon', 'simple', 'off'], again.world)).equal(1);
    should(again.io.stdout())
      .containEql('is not in effect')
      .and.containEql('turns every plugin back on')
      .and.containEql('See what waits: fy config confirm')
      .and.not.containEql('already off');
    should(again.restarts).eql([]);
    should(puts(again.transport)).eql([]);
  });

  it('turning it off is held for the owner: it says so, names the confirm command and does not restart', async () => {
    const {
      world: w,
      io,
      transport,
      restarts,
    } = world({ 'GET /v1/config/file': FILE('simple: on\n'), 'PUT /v1/config/file': HELD }, { simpleRunning: true });
    should(await runFy(['daemon', 'simple', 'off'], w)).equal(1);
    should((puts(transport)[0] as { body: { text: string } }).body.text).containEql('simple: off');
    should(io.stdout()).containEql('needs your confirmation').and.containEql('See what waits: fy config confirm');
    should(restarts).eql([]);
  });

  it('turning it off applies at once for the host owner, and says the plugins run again', async () => {
    const {
      world: w,
      io,
      restarts,
    } = world({ 'GET /v1/config/file': FILE('simple: on\n'), 'PUT /v1/config/file': APPLIED }, { simpleRunning: true });
    should(await runFy(['daemon', 'simple', 'off'], w)).equal(0);
    should(io.stdout()).containEql('Simple mode is off: your plugins run again.');
    should(restarts.length).equal(1);
  });

  it('an already-turned-off file needs nothing; an already-on file with a stale daemon restarts it', async () => {
    const off = world({ 'GET /v1/config/file': FILE('plugins: {}\n') });
    should(await runFy(['daemon', 'simple', 'off'], off.world)).equal(0);
    should(off.io.stdout()).containEql('Simple mode is already off');
    should(puts(off.transport)).eql([]);
    const stale = world({ 'GET /v1/config/file': FILE('simple: on\n') });
    should(await runFy(['daemon', 'simple', 'on'], stale.world)).equal(0);
    should(stale.restarts.length).equal(1);
    const settled = world({ 'GET /v1/config/file': FILE('simple: on\n') }, { simpleRunning: true });
    should(await runFy(['daemon', 'simple', 'on'], settled.world)).equal(0);
    should(settled.io.stdout()).containEql('Simple mode is already on');
  });

  it('refuses a word that is not on or off, an unreadable file, and a ferret’s pane', async () => {
    const bad = world({ 'GET /v1/config/file': FILE('plugins: {}\n') });
    should(await runFy(['daemon', 'simple', 'maybe'], bad.world)).equal(2);
    const broken = world({ 'GET /v1/config/file': FILE('plugins: [unclosed\n') });
    should(await runFy(['daemon', 'simple', 'on'], broken.world)).not.equal(0);
    should(broken.io.stderr()).containEql('cannot be read as it is');
    const pane = world(
      { 'GET /v1/config/file': FILE('plugins: {}\n') },
      { environment: { FY_SESSION_ID: 'f1', FY_SESSION_TOKEN: 'fys_x' } },
    );
    should(await runFy(['daemon', 'simple', 'on'], pane.world)).not.equal(0);
    should(pane.transport.sent).eql([]);
    should(pane.io.stderr()).containEql("this is the owner's command");
  });
});
