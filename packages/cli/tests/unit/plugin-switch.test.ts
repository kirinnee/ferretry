/**
 * `fy plugin on|off <id>` writes `config/plugins.yaml` through the kernel's configuration routes and then restarts the
 * daemon so the change is real: the real verb table and the real plugin graph over a fake kernel that answers
 * `GET`/`PUT /v1/config/file`, and a fake daemon controller whose restart changes what the running inventory says.
 * No real home, no network.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import type { DaemonController } from '../../src/lib/daemon/controller.ts';
import type { DaemonReply, SendOptions } from '../../src/lib/client.ts';
import type { DaemonRequest } from '../../src/lib/request.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, RecordingTransport } from './fakes.ts';

/** Answers each route from its own queue; the last answer repeats. */
class KernelTransport extends RecordingTransport {
  constructor(private readonly answers: Record<string, DaemonReply[]>) {
    super();
  }
  override async send(request: DaemonRequest, options?: SendOptions): Promise<DaemonReply> {
    this.sent.push(request);
    this.options.push(options);
    const queue = this.answers[`${request.method} ${request.path.split('?')[0] as string}`];
    const next = queue !== undefined && queue.length > 1 ? queue.shift() : queue?.[0];
    return next ?? { status: 404, body: { error: 'nothing here' } };
  }
}

const FILE = (text: string, etag = 'e1', state = 'ok'): DaemonReply => ({
  status: 200,
  body: { path: 'plugins.yaml', exists: true, text, etag, state },
});
const APPLIED: DaemonReply = { status: 200, body: { path: 'plugins.yaml', etag: 'e2', outcome: 'applied' } };

/** What the daemon does when the person's `fy` restarts it. */
interface Restarting {
  /** The plugins off in the RUNNING daemon after the restart (default: none). */
  readonly offAfter?: readonly string[];
  /** The exit code of the restart (default 0). */
  readonly code?: number;
}

const world = (answers: Record<string, DaemonReply[]>, off: readonly string[] = [], after: Restarting = {}) => {
  const running = { off: [...off] };
  const restarts: string[] = [];
  const inventory = () => ({
    protocol: 'x' as never,
    plugins: [
      { id: 'kernel', on: true, contract: registry.kernel.contract },
      ...registry.plugins.map(plugin => ({
        id: plugin.id,
        on: !running.off.includes(plugin.id),
        contract: plugin.contract,
      })),
    ],
  });
  const transport = new KernelTransport(answers);
  const made = fakeWorld({ registry, inventory: inventory(), readInventory: async () => inventory(), transport });
  const controller = {
    restart: async (options: unknown) => {
      restarts.push(JSON.stringify(options));
      running.off = [...(after.offAfter ?? [])];
    },
  } as unknown as DaemonController;
  const wired = { ...made.world, daemon: () => ({ controller, exitCode: () => after.code ?? 0 }) };
  return { ...made, world: wired, transport, restarts };
};

const puts = (transport: RecordingTransport) => transport.sent.filter(request => request.method === 'PUT');

/** The body of the first write: the file, its new text and the etag it was read at. */
const putBody = (transport: RecordingTransport): { path: string; text: string; etag: string } =>
  (puts(transport)[0] as { body: { path: string; text: string; etag: string } }).body;

describe('fy plugin on|off writes plugins.yaml and restarts the daemon', () => {
  it('turns a work plugin on by setting work: on, keeps every comment, restarts, and says it is running', async () => {
    const {
      world: w,
      io,
      transport,
      restarts,
    } = world(
      { 'GET /v1/config/file': [FILE('# mine\nplugins:\n  voice: off # keep me\n')], 'PUT /v1/config/file': [APPLIED] },
      ['agenda', 'board'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(0);
    const body = putBody(transport);
    should(body.path).equal('plugins.yaml');
    should(body.etag).equal('e1');
    should(body.text)
      .containEql('# mine')
      .and.containEql('voice: off # keep me')
      .and.match(/^work: on$/mu);
    should(io.stdout()).equal(
      'Turned Agenda on. Board and Agenda come on together.\nRestarting the daemon so Board and Agenda start.\nAgenda is now on.\n',
    );
    should(restarts).deepEqual(['{}']);
  });

  it('turns on a work plugin whose own line says off, and a plain plugin by clearing its off line', async () => {
    const work = world(
      { 'GET /v1/config/file': [FILE('work: on\nplugins:\n  agenda: off\n')], 'PUT /v1/config/file': [APPLIED] },
      ['agenda'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], work.world)).equal(0);
    should(putBody(work.transport).text).containEql('agenda: on');
    const plain = world(
      { 'GET /v1/config/file': [FILE('plugins:\n  voice: off\n')], 'PUT /v1/config/file': [APPLIED] },
      ['voice'],
    );
    should(await runFy(['plugin', 'on', 'voice'], plain.world)).equal(0);
    should(plain.io.stdout()).equal('Turned Voice on.\nRestarting the daemon so Voice starts.\nVoice is now on.\n');
  });

  it('turns a plugin off with its own line only, never touching work, and checks it is off in the running daemon', async () => {
    const {
      world: w,
      io,
      transport,
    } = world(
      {
        'GET /v1/config/file': [FILE('work: on\n')],
        'PUT /v1/config/file': [APPLIED],
      },
      [],
      { offAfter: ['agenda'] },
    );
    should(await runFy(['plugin', 'off', 'agenda'], w)).equal(0);
    const text = putBody(transport).text;
    should(text)
      .match(/^work: on$/mu)
      .and.containEql('agenda: off');
    should(io.stdout()).equal('Turned Agenda off.\nRestarting the daemon so Agenda stops.\nAgenda is now off.\n');
  });

  it('writes a plugin and what it needs, or what needs it, in ONE document write', async () => {
    const on = world(
      { 'GET /v1/config/file': [FILE('plugins:\n  access: off\n  catalogs: off\n')], 'PUT /v1/config/file': [APPLIED] },
      ['access', 'catalogs'],
    );
    should(await runFy(['plugin', 'on', 'catalogs', '--with-needs'], on.world)).equal(0);
    should(puts(on.transport)).have.length(1);
    const onText = putBody(on.transport).text;
    should(onText).containEql('access: on').and.containEql('catalogs: on');
    should(on.io.stdout()).equal(
      'Turned Catalogs and Access on.\nRestarting the daemon so Catalogs and Access start.\nCatalogs and Access are now on.\n',
    );
    const off = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, [], {
      offAfter: ['access', 'catalogs'],
    });
    should(await runFy(['plugin', 'off', 'access', '--with-dependents'], off.world)).equal(0);
    should(puts(off.transport)).have.length(1);
    const offText = putBody(off.transport).text;
    should(offText).containEql('access: off').and.containEql('catalogs: off');
  });

  it('with --no-restart only writes, and says the command that starts it', async () => {
    const on = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['agenda', 'board']);
    should(await runFy(['plugin', 'on', 'agenda', '--no-restart'], on.world)).equal(0);
    should(on.io.stdout()).equal(
      'Turned Agenda on. Board and Agenda come on together.\nBoard and Agenda start when the daemon restarts: `fy daemon restart`\n',
    );
    should(on.restarts).deepEqual([]);
    const off = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] });
    should(await runFy(['plugin', 'off', 'voice', '--no-restart'], off.world)).equal(0);
    should(off.io.stdout()).equal('Turned Voice off.\nVoice stops when the daemon restarts: `fy daemon restart`\n');
    should(off.restarts).deepEqual([]);
  });

  it('says so when the restart fails, keeps the failing exit code and does not claim the plugin is on', async () => {
    const { world: w, io } = world(
      { 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] },
      ['agenda', 'board'],
      { code: 3 },
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(3);
    should(io.stderr()).containEql('is written, but the daemon did not restart').and.containEql('fy daemon restart');
    should(io.stdout()).not.containEql('is now on');
  });

  it('fails when the restarted daemon still does not run what was asked', async () => {
    const stuck = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['agenda'], {
      offAfter: ['agenda'],
    });
    should(await runFy(['plugin', 'on', 'agenda'], stuck.world)).equal(1);
    should(stuck.io.stderr()).containEql('Agenda is still off').and.containEql('fy plugin list');
    const still = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, [], { offAfter: [] });
    should(await runFy(['plugin', 'off', 'voice'], still.world)).equal(1);
    // `off` expects the plugin OFF after the restart: this fake daemon came back with it on.
    should(still.io.stderr()).containEql('Voice is still on');
  });

  it('says so and writes nothing when the file already says it and the daemon already runs it', async () => {
    const work = world({ 'GET /v1/config/file': [FILE('work: on\n')] });
    should(await runFy(['plugin', 'on', 'agenda'], work.world)).equal(0);
    should(work.io.stdout()).equal('Agenda is already on.\n');
    const off = world({ 'GET /v1/config/file': [FILE('plugins:\n  voice: off\n')] }, ['voice']);
    should(await runFy(['plugin', 'off', 'voice'], off.world)).equal(0);
    should(off.io.stdout()).equal('Voice is already off.\n');
    const unset = world({ 'GET /v1/config/file': [FILE('')] }, ['board']);
    should(await runFy(['plugin', 'off', 'board'], unset.world)).equal(0);
    should(unset.io.stdout()).equal('Board is already off.\n');
    for (const done of [work, off, unset]) {
      should(puts(done.transport)).have.length(0);
      should(done.restarts).deepEqual([]);
    }
  });

  it('restarts when the file already turns it on but the running daemon has it off, writing nothing', async () => {
    const behind = world({ 'GET /v1/config/file': [FILE('work: on\n')] }, ['agenda', 'board']);
    should(await runFy(['plugin', 'on', 'agenda'], behind.world)).equal(0);
    should(behind.io.stdout()).equal(
      'config/plugins.yaml already turns Agenda on; restarting the daemon to start it.\nAgenda is now on.\n',
    );
    should(behind.restarts).deepEqual(['{}']);
    should(puts(behind.transport)).have.length(0);
    const same = world({ 'GET /v1/config/file': [FILE('work: on\n')] }, ['agenda']);
    should(await runFy(['plugin', 'on', 'agenda', '--no-restart'], same.world)).equal(0);
    should(same.io.stdout()).equal(
      'config/plugins.yaml already turns Agenda on; Agenda starts when the daemon restarts: `fy daemon restart`\n',
    );
    should(same.restarts).deepEqual([]);
    // Two plugins behind the file: "them".
    const both = world({ 'GET /v1/config/file': [FILE('plugins:\n  access: off\n  catalogs: off\n')] }, [], {
      offAfter: ['access', 'catalogs'],
    });
    should(await runFy(['plugin', 'off', 'access', '--with-dependents'], both.world)).equal(0);
    should(both.io.stdout()).equal(
      'config/plugins.yaml already turns Access and Catalogs off; restarting the daemon to stop them.\nAccess and Catalogs are now off.\n',
    );
  });

  it('repeats the confirm hint, never "already on", while the edit is still held', async () => {
    const {
      world: w,
      io,
      restarts,
    } = world({ 'GET /v1/config/file': [FILE('work: on\n', 'e1', 'pending')] }, ['agenda', 'board']);
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(0);
    should(io.stdout())
      .containEql('waits for your confirmation')
      .and.containEql('confirm: fy config confirm plugins.yaml')
      .and.containEql('Board and Agenda start on the next daemon restart: `fy daemon restart`')
      .and.not.containEql('already on');
    should(restarts).deepEqual([]);
  });

  it('says what a held turn-on waits for, in the words `fy config write` uses, with the confirm command and the restart', async () => {
    const {
      world: w,
      io,
      restarts,
    } = world(
      {
        'GET /v1/config/file': [FILE('')],
        'PUT /v1/config/file': [
          {
            status: 200,
            body: {
              path: 'plugins.yaml',
              etag: 'e2',
              outcome: 'pending',
              pending: { path: 'plugins.yaml', etag: 'e2', changes: ['turns work on (Board and Agenda start)'] },
            },
          },
        ],
      },
      ['agenda'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(0);
    should(io.stdout()).equal(
      'Wrote plugins.yaml; it waits for your confirmation: turns work on (Board and Agenda start).\n  confirm: fy config confirm plugins.yaml\n  Once you confirm it, Board and Agenda start on the next daemon restart: `fy daemon restart`\n',
    );
    should(restarts).deepEqual([]);
  });

  it('passes the kernel’s refusal through as it said it (an agent is refused), and prints no success', async () => {
    const {
      world: w,
      io,
      restarts,
    } = world(
      {
        'GET /v1/config/file': [FILE('')],
        'PUT /v1/config/file': [
          { status: 403, body: { error: 'only a person may change this file', code: 'person_only' } },
        ],
      },
      ['agenda'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(1);
    should(io.stderr()).containEql('only a person may change this file');
    should(io.stdout()).equal('');
    should(restarts).deepEqual([]);
  });

  it('reads the file again once on a stale etag and retries, and gives up the second time', async () => {
    const stale: DaemonReply = { status: 409, body: { error: 'plugins.yaml changed', code: 'config_conflict' } };
    const retry = world(
      { 'GET /v1/config/file': [FILE('', 'old'), FILE('', 'new')], 'PUT /v1/config/file': [stale, APPLIED] },
      ['agenda'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], retry.world)).equal(0);
    should(puts(retry.transport).map(request => (request.body as { etag: string }).etag)).deepEqual(['old', 'new']);
    const twice = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [stale] }, ['agenda']);
    should(await runFy(['plugin', 'on', 'agenda'], twice.world)).equal(1);
    should(twice.io.stderr()).containEql('changed twice').and.containEql('nothing was changed');
    should(puts(twice.transport)).have.length(2);
    should(twice.restarts).deepEqual([]);
  });

  it('refuses a plugins.yaml it cannot read, and writes nothing', async () => {
    for (const text of ['work: [', 'work: maybe\n']) {
      const { world: w, io, transport } = world({ 'GET /v1/config/file': [FILE(text)] }, ['agenda']);
      should(await runFy(['plugin', 'on', 'agenda'], w)).equal(1);
      should(io.stderr()).containEql('cannot be read as it is').and.containEql('fy config show plugins.yaml');
      should(puts(transport)).have.length(0);
    }
  });

  it('keeps the dependency and core checks, and still leaves install unwired', async () => {
    const needed = world({ 'GET /v1/config/file': [FILE('')] }, ['access']);
    should(await runFy(['plugin', 'on', 'catalogs'], needed.world)).equal(1);
    should(needed.io.stderr()).containEql('needs access');
    should(puts(needed.transport)).have.length(0);
    const install = world({});
    should(await runFy(['plugin', 'add', './x'], install.world)).equal(69);
  });
});

describe('fy daemon status says why Board and Agenda are off, from what plugins.yaml says', () => {
  const status = async (file: DaemonReply, off: readonly string[] = ['agenda', 'board']) => {
    const made = world({ 'GET /v1/config/file': [file] }, off);
    should(await runFy(['daemon', 'status'], made.world)).equal(0);
    return made.io.stdout();
  };

  it('says turn Work on, naming agenda, while work is not on in the file', async () => {
    should(await status(FILE('plugins:\n  voice: off\n'))).containEql(
      'work     Board and Agenda off until you turn Work on: `fy plugin on agenda`',
    );
    should(await status(FILE('work: off\n'))).containEql('`fy plugin on agenda`');
    // Only Board is off by the work switch here: the hint names the one that is off.
    should(await status(FILE(''), ['board'])).containEql('Board off until you turn Work on: `fy plugin on board`');
  });

  it('says restart, not turn Work on, when the file already turns them on', async () => {
    const out = await status(FILE('work: on\n'));
    should(out)
      .containEql(
        'work     Board and Agenda on in config/plugins.yaml but not started: restart the daemon with `fy daemon restart`',
      )
      .and.not.containEql('turn Work on');
  });

  it('names the plugin’s own line when work is on and only that line is off', async () => {
    const out = await status(FILE('work: on\nplugins:\n  agenda: off\n'), ['agenda']);
    should(out)
      .containEql('work     Agenda turned off in config/plugins.yaml: `fy plugin on agenda`')
      .and.not.containEql('turn Work on');
  });

  it('says confirm then restart while the file is held', async () => {
    should(await status(FILE('work: on\n', 'e1', 'pending'))).containEql(
      'work     Board and Agenda wait for you to confirm config/plugins.yaml: `fy config confirm plugins.yaml`, then `fy daemon restart`',
    );
  });

  it('falls back to turn Work on when the file cannot be read, and says nothing when they are on', async () => {
    should(await status({ status: 500, body: { error: 'boom' } })).containEql('`fy plugin on agenda`');
    should(await status(FILE('work: ['))).containEql('off until you turn Work on');
    should(await status(FILE('work: on\n'), [])).not.containEql('work     ');
  });
});
