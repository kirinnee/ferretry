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
import type { RunningUnit } from '../../src/lib/daemon/running-unit.ts';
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
  /** The restart throws this, the way a refused or timed-out controller does. */
  readonly throws?: Error;
  /** The unit the running daemon lives in (read from its pid); absent: none found. */
  readonly unit?: RunningUnit;
  /** The inventory read after the restart throws. */
  readonly readThrows?: Error;
  /** The environment of this `fy` (a ferret's pane, a pinned `FY_URL`). */
  readonly environment?: Readonly<Record<string, string | undefined>>;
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
  let restarted = false;
  const made = fakeWorld({
    registry,
    inventory: inventory(),
    readInventory: async () => {
      if (restarted && after.readThrows !== undefined) throw after.readThrows;
      return inventory();
    },
    transport,
    ...(after.environment === undefined ? {} : { environment: after.environment }),
  });
  const controller = {
    restart: async (options: unknown) => {
      restarts.push(JSON.stringify(options));
      if (after.throws !== undefined) throw after.throws;
      restarted = true;
      running.off = [...(after.offAfter ?? [])];
    },
  } as unknown as DaemonController;
  const wired = {
    ...made.world,
    daemon: async () => ({ controller, exitCode: () => after.code ?? 0 }),
    runningUnit: async () => after.unit,
  };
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
    should(io.stdout()).equal('Turned Agenda on.\nRestarting the daemon so Agenda starts.\nAgenda is now on.\n');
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

  it('"loops" fits two plugins, so it is answered with both and changes nothing; a ferret is told the same', async () => {
    for (const [verb, typed] of [
      ['on', 'loops'],
      ['off', 'Loops'],
      ['show', 'loops'],
    ] as const) {
      const both = world({ 'GET /v1/config/file': [FILE('work: on\n')] }, ['rounds']);
      should(await runFy(['plugin', verb, typed], both.world)).equal(1);
      should(both.io.stderr()).containEql(`"${typed}" fits two plugins; say which one:`);
      should(both.io.stderr()).containEql(`  Loops (rounds), off: fy plugin ${verb} rounds`);
      should(both.io.stderr()).containEql(`  Watches (loops), on: fy plugin ${verb} watches`);
      should(puts(both.transport)).have.length(0);
    }
    const pane = world({}, ['rounds'], { environment: { FY_SESSION_TOKEN: 'fys_example', FY_SESSION_ID: 'pane-1' } });
    should(await runFy(['plugin', 'on', 'loops'], pane.world)).equal(1);
    should(pane.io.stderr()).containEql('  Loops (rounds): fy plugin on rounds');
  });

  it('asks for a name where none is typed', async () => {
    const none = world({});
    should(await runFy(['plugin', 'on'], none.world)).equal(2);
    should(none.io.stderr()).containEql('usage: fy plugin on <id>');
  });

  it('takes the name on the screens as well as the id', async () => {
    for (const typed of ['watches', 'Watches']) {
      const shown = world({});
      should(await runFy(['plugin', 'show', typed], shown.world)).equal(0);
      should(shown.io.stdout()).startWith('Watches (loops) ');
    }
  });

  it('the watches alone: on says so and names the way to loops, off says that it ends both', async () => {
    const typed = world({ 'GET /v1/config/file': [FILE('work: on\n')] }, ['rounds']);
    should(await runFy(['plugin', 'on', 'watches'], typed.world)).equal(0);
    should(typed.io.stdout()).equal('Watches (loops) are already on.\nFor loops: fy plugin on rounds\n');
    should(puts(typed.transport)).have.length(0);
    // With loops on there is no way to show.
    const both = world({ 'GET /v1/config/file': [FILE('work: on\nplugins:\n  rounds: on\n')] });
    should(await runFy(['plugin', 'on', 'watches'], both.world)).equal(0);
    should(both.io.stdout()).equal('Watches (loops) are already on.\n');

    const files = { 'GET /v1/config/file': [FILE('work: on\n')], 'PUT /v1/config/file': [APPLIED] };
    const off = world(files, ['rounds'], { offAfter: ['loops', 'rounds'] });
    should(await runFy(['plugin', 'off', 'watches'], off.world)).equal(0);
    should(off.io.stdout()).equal(
      'This ends the watches, and loops with them.\nTurned Watches (loops) off.\nRestarting the daemon so Watches (loops) stop.\nWatches (loops) are now off.\n',
    );
    // Off and on again: the line speaks of the watches alone, and no line turns loops on.
    const again = world(
      { 'GET /v1/config/file': [FILE('work: on\nplugins:\n  loops: off\n')], 'PUT /v1/config/file': [APPLIED] },
      ['loops', 'rounds'],
      { offAfter: ['rounds'] },
    );
    should(await runFy(['plugin', 'on', 'watches'], again.world)).equal(0);
    should(putBody(again.transport).text).equal('work: on\nplugins:\n  loops: on\n');
    should(again.io.stdout()).endWith('Watches (loops) are now on.\nFor loops: fy plugin on rounds\n');
  });

  it('loops need the watches: one switched on alone is refused with the words a person knows, and the other way round', async () => {
    const on = world({}, ['loops', 'rounds']);
    should(await runFy(['plugin', 'on', 'rounds'], on.world)).equal(1);
    should(on.io.stderr()).containEql(
      'Loops (rounds) needs Watches (loops), which are off. Run `fy plugin on rounds --with-needs`',
    );
    const off = world({});
    should(await runFy(['plugin', 'off', 'watches'], off.world)).equal(1);
    should(off.io.stderr()).containEql(
      'Watches (loops) is needed by Loops (rounds); turning it off stops them too. Run `fy plugin off watches --with-dependents`',
    );
  });

  it('writes a plugin and what it needs, or what needs it, in ONE document write', async () => {
    const on = world(
      { 'GET /v1/config/file': [FILE('plugins:\n  access: off\n  registry: off\n')], 'PUT /v1/config/file': [APPLIED] },
      ['access', 'registry'],
    );
    should(await runFy(['plugin', 'on', 'registry', '--with-needs'], on.world)).equal(0);
    should(puts(on.transport)).have.length(1);
    const onText = putBody(on.transport).text;
    should(onText).containEql('access: on').and.containEql('registry: on');
    should(on.io.stdout()).equal(
      'Turned Registry and Access on.\nRestarting the daemon so Registry and Access start.\nRegistry and Access are now on.\n',
    );
    const off = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, [], {
      offAfter: ['access', 'registry'],
    });
    should(await runFy(['plugin', 'off', 'access', '--with-dependents'], off.world)).equal(0);
    should(puts(off.transport)).have.length(1);
    const offText = putBody(off.transport).text;
    should(offText).containEql('access: off').and.containEql('registry: off');
  });

  it('with --no-restart only writes, and says the command that starts it', async () => {
    const on = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['agenda', 'board']);
    should(await runFy(['plugin', 'on', 'agenda', '--no-restart'], on.world)).equal(0);
    should(on.io.stdout()).equal('Turned Agenda on.\nAgenda starts when the daemon restarts: `fy daemon restart`\n');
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
    should(io.stderr()).equal(
      'config/plugins.yaml is written (Agenda on); the daemon did not restart, so Agenda starts on its next restart.\nRestart it the way it was installed.\n',
    );
    should(io.stdout()).not.containEql('is now on');
  });

  it('says the file is written and why the restart threw, steering to no other home and no raw systemctl', async () => {
    const ownership = new Error(
      '/h/.config/systemd/user/fyd.service supervises the fyd for /home/x/.ferretry, not /home/x/.ferretry5, and there is one per host; nothing was changed. Run this again with FY_HOME=/home/x/.ferretry to manage that daemon, or uninstall it that way first',
    );
    const refused = world(
      { 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] },
      ['agenda', 'board'],
      { throws: ownership },
    );
    should(await runFy(['plugin', 'on', 'agenda'], refused.world)).equal(1);
    should(refused.io.stderr()).equal(
      'config/plugins.yaml is written (Agenda on); the daemon did not restart, so Agenda starts on its next restart.\n/h/.config/systemd/user/fyd.service supervises the fyd for /home/x/.ferretry, not /home/x/.ferretry5, and there is one per host; nothing was changed.\nRestart it the way it was installed.\n',
    );
    should(refused.io.stderr()).not.containEql('FY_HOME=').and.not.containEql('systemctl --user restart');
    should(refused.io.stdout()).not.containEql('is now on');
    const timeout = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['voice'], {
      throws: new Error('fyd did not become ready within 30s; inspect /h/log\nsecond line'),
    });
    should(await runFy(['plugin', 'on', 'voice'], timeout.world)).equal(1);
    should(timeout.io.stderr()).equal(
      'config/plugins.yaml is written (Voice on); the daemon did not come back ready, so Voice starts on its next restart.\nfyd did not become ready within 30s; inspect /h/log\nRestart it the way it was installed.\n',
    );
    const behind = world({ 'GET /v1/config/file': [FILE('work: on\n')] }, ['agenda', 'board'], {
      throws: new Error('no fyd found'),
    });
    should(await runFy(['plugin', 'on', 'agenda'], behind.world)).equal(1);
    should(behind.io.stderr()).containEql('is written (Agenda on); the daemon did not restart');
  });

  it('names the exact restart for the unit the running daemon is in, and warns when that unit would stop ferrets', async () => {
    const refusal = new Error('fyd.service supervises the fyd for /home/x/.ferretry; nothing was changed.');
    const unsafe = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['agenda', 'board'], {
      throws: refusal,
      unit: { unit: 'fy5.service', killMode: 'other', pid: 4242 },
    });
    should(await runFy(['plugin', 'on', 'agenda'], unsafe.world)).equal(1);
    should(unsafe.io.stderr()).equal(
      'config/plugins.yaml is written (Agenda on); the daemon did not restart, so Agenda starts on its next restart.\nfyd.service supervises the fyd for /home/x/.ferretry; nothing was changed.\nRestart it with `systemctl --user restart fy5.service`.\nThis unit has no KillMode=process, so restarting it stops running ferrets too.\n',
    );
    const safe = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['voice'], {
      code: 3,
      unit: { unit: 'fyd.service', killMode: 'process', pid: 4242 },
    });
    should(await runFy(['plugin', 'on', 'voice'], safe.world)).equal(3);
    should(safe.io.stderr()).equal(
      'config/plugins.yaml is written (Voice on); the daemon did not restart, so Voice starts on its next restart.\nRestart it with `systemctl --user restart fyd.service`.\n',
    );
    const unknown = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['voice'], {
      code: 3,
      unit: { unit: 'fyd.service', killMode: 'unknown', pid: 4242 },
    });
    should(await runFy(['plugin', 'on', 'voice'], unknown.world)).equal(3);
    should(unknown.io.stderr()).equal(
      'config/plugins.yaml is written (Voice on); the daemon did not restart, so Voice starts on its next restart.\nRestart it with `systemctl --user restart fyd.service`.\nCould not check its KillMode, so restarting it may stop running ferrets too.\n',
    );
  });

  it('says the restart happened but could not be checked when the inventory read after it fails', async () => {
    const { world: w, io } = world(
      { 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] },
      ['agenda', 'board'],
      { readThrows: new Error('connection refused') },
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(1);
    should(io.stderr()).equal(
      'config/plugins.yaml is written (Agenda on) and the daemon restarted, but what it runs could not be read afterwards.\nconnection refused\nCheck with `fy plugin list`.\n',
    );
  });

  it('a ferret pane asks: one call to the tool door with its reason, nothing read, written or restarted', async () => {
    const environment = { FY_SESSION_ID: 'f1', FY_SESSION_TOKEN: 'fys_x' };
    const answers = { 'POST /v1/agent/tools': [{ status: 200, body: { text: 'Asked the owner to turn Agenda on.' } }] };
    const pane = world(answers, ['agenda'], { environment });
    should(await runFy(['plugin', 'on', 'agenda', '--why', 'I keep a list for you'], pane.world)).equal(0);
    should(pane.io.stdout()).equal('Asked the owner to turn Agenda on.\n');
    should(pane.transport.sent.map(sent => [sent.method, sent.path, sent.body])).deepEqual([
      [
        'POST',
        '/v1/agent/tools',
        { tool: 'plugin_ask', input: { ids: ['agenda'], to: 'on', why: 'I keep a list for you' } },
      ],
    ]);
    should(pane.restarts).deepEqual([]);
    const refused = world(
      { 'POST /v1/agent/tools': [{ status: 403, body: { error: 'Warden cannot be asked off', code: 'not_askable' } }] },
      [],
      { environment },
    );
    should(await runFy(['plugin', 'off', 'warden', '--why', 'It wakes me'], refused.world)).equal(1);
    should(refused.io.stderr()).containEql('Warden cannot be asked off');
  });

  it('without a reason it says how to ask, in every branch, reads nothing and restarts nothing', async () => {
    const environment = { FY_SESSION_ID: 'f1', FY_SESSION_TOKEN: 'fys_x' };
    for (const [file, off] of [
      ['', ['agenda', 'board']],
      ['work: on\n', ['agenda', 'board']],
      ['work: on\n', []],
    ] as const) {
      const pane = world({ 'GET /v1/config/file': [FILE(file)], 'PUT /v1/config/file': [APPLIED] }, off, {
        environment,
      });
      should(await runFy(['plugin', 'on', 'agenda'], pane.world)).equal(2);
      should(pane.io.stderr()).containEql('Only the owner turns a plugin on. Ask for it');
      should(pane.io.stderr()).containEql('fy plugin on agenda --why "<reason>"');
      should(pane.transport.sent).have.length(0);
      should(pane.restarts).deepEqual([]);
    }
    const off = world({ 'GET /v1/config/file': [FILE('')] }, [], { environment });
    should(await runFy(['plugin', 'off', 'voice'], off.world)).equal(2);
    should(off.restarts).deepEqual([]);
  });

  it('does not restart a daemon FY_URL names; writes, then says to restart it on its own machine', async () => {
    const pinned = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['agenda', 'board'], {
      environment: { FY_URL: 'http://other:7457' },
    });
    should(await runFy(['plugin', 'on', 'agenda'], pinned.world)).equal(0);
    should(pinned.io.stdout()).equal(
      'Turned Agenda on.\nAgenda starts when that daemon restarts: FY_URL names it, so restart it on its own machine with `fy daemon restart`\n',
    );
    should(pinned.restarts).deepEqual([]);
    should(puts(pinned.transport)).have.length(1);
    const already = world({ 'GET /v1/config/file': [FILE('work: on\n')] }, ['agenda', 'board'], {
      environment: { FY_URL: 'http://other:7457' },
    });
    should(await runFy(['plugin', 'on', 'agenda'], already.world)).equal(0);
    should(already.io.stdout()).containEql('already turns Agenda on; Agenda starts when that daemon restarts');
    should(already.restarts).deepEqual([]);
  });

  it('does not restart after a write when the running daemon already matches the new file', async () => {
    const on = world({ 'GET /v1/config/file': [FILE('work: off\n')], 'PUT /v1/config/file': [APPLIED] });
    should(await runFy(['plugin', 'on', 'agenda'], on.world)).equal(0);
    should(on.io.stdout()).equal(
      'Turned Agenda on.\nThe daemon already runs Agenda that way, so it was not restarted.\n',
    );
    const off = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, ['voice']);
    should(await runFy(['plugin', 'off', 'voice'], off.world)).equal(0);
    should(off.io.stdout()).equal(
      'Turned Voice off.\nThe daemon already runs Voice that way, so it was not restarted.\n',
    );
    for (const done of [on, off]) should(done.restarts).deepEqual([]);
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
    const both = world({ 'GET /v1/config/file': [FILE('plugins:\n  access: off\n  registry: off\n')] }, [], {
      offAfter: ['access', 'registry'],
    });
    should(await runFy(['plugin', 'off', 'access', '--with-dependents'], both.world)).equal(0);
    should(both.io.stdout()).equal(
      'config/plugins.yaml already turns Access and Registry off; restarting the daemon to stop them.\nAccess and Registry are now off.\n',
    );
  });

  it('repeats the confirm hint, never "already on", while the edit is still held', async () => {
    const {
      world: w,
      io,
      restarts,
    } = world(
      {
        'GET /v1/config/file': [FILE('work: on\n', 'e1', 'pending')],
        'GET /v1/config/status': [
          {
            status: 200,
            body: {
              directory: '/h/config',
              files: [],
              issues: [],
              pending: [{ path: 'plugins.yaml', etag: 'e1', changes: ['turns work on (Agenda starts)'] }],
              checkedAt: 'x',
            },
          },
        ],
      },
      ['agenda', 'board'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(1);
    const said = io.stdout();
    should(said)
      .containEql('not in effect yet: “turns work on (Agenda starts)”')
      .and.containEql('See what waits: fy config confirm')
      .and.containEql('After you confirm it: `fy daemon restart`')
      .and.not.containEql('already on');
    // What waits is shown BEFORE the command that confirms it.
    should(said.indexOf('turns work on')).be.below(said.indexOf('config confirm'));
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
              pending: {
                path: 'plugins.yaml',
                etag: 'e2',
                changes: ['turns work on (Agenda starts)'],
              },
            },
          },
        ],
      },
      ['agenda'],
    );
    should(await runFy(['plugin', 'on', 'agenda'], w)).equal(1);
    should(io.stdout()).equal(
      'Wrote plugins.yaml, but it is not in effect yet: this change needs your confirmation: “turns work on (Agenda starts)”.\n  See what waits: fy config confirm\n  or take it out of plugins.yaml and save again\n  Once you confirm it, Agenda starts on the next daemon restart: `fy daemon restart`\n',
    );
    should(restarts).deepEqual([]);
  });

  it('while simple mode is on, says "no effect until you turn it off" and never restarts or claims success', async () => {
    const note = 'simple mode is on — this has no effect until you turn it off';
    const written = world(
      { 'GET /v1/config/file': [FILE('simple: on\nplugins:\n  voice: off\n')], 'PUT /v1/config/file': [APPLIED] },
      ['voice'],
    );
    should(await runFy(['plugin', 'on', 'voice'], written.world)).equal(0);
    should(written.io.stdout()).equal(`Turned Voice on in config/plugins.yaml, but ${note}.\n`);
    should(written.restarts).deepEqual([]);
    const already = world({ 'GET /v1/config/file': [FILE('simple: on\nplugins:\n  voice: off\n')] }, []);
    should(await runFy(['plugin', 'off', 'voice'], already.world)).equal(0);
    should(already.io.stdout()).equal(`Voice is already off in config/plugins.yaml, but ${note}.\n`);
    should(puts(already.transport)).deepEqual([]);
    const held = world(
      {
        'GET /v1/config/file': [FILE('simple: on\nplugins:\n  voice: off\n')],
        'PUT /v1/config/file': [
          {
            status: 200,
            body: {
              path: 'plugins.yaml',
              etag: 'e2',
              outcome: 'pending',
              pending: { path: 'plugins.yaml', etag: 'e2', changes: ['turns voice on'] },
            },
          },
        ],
      },
      ['voice'],
    );
    should(await runFy(['plugin', 'on', 'voice'], held.world)).equal(1);
    should(held.io.stdout()).containEql(`it is written, but ${note}.`).and.not.containEql('daemon restart');
    should(held.restarts).deepEqual([]);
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
    should(await runFy(['plugin', 'on', 'registry'], needed.world)).equal(1);
    should(needed.io.stderr()).containEql('needs access');
    should(puts(needed.transport)).have.length(0);
    const install = world({});
    should(await runFy(['plugin', 'add', './x'], install.world)).equal(69);
  });

  it('says only what starts: Board on says Board, whatever the other two lines say', async () => {
    const on = world({ 'GET /v1/config/file': [FILE('plugins:\n  topics: off\n')], 'PUT /v1/config/file': [APPLIED] }, [
      'board',
      'agenda',
    ]);
    should(await runFy(['plugin', 'on', 'board'], on.world)).equal(0);
    should(on.io.stdout()).containEql('Turned Board on.\n').and.not.containEql('together').and.not.containEql('Topics');
  });

  it('turns topics on alone (work: on, Board and Agenda off by their own lines), and off with their own line only', async () => {
    const on = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] }, [
      'board',
      'agenda',
      'topics',
    ]);
    should(await runFy(['plugin', 'on', 'topics'], on.world)).equal(0);
    should(putBody(on.transport).text).match(/^work: on$/mu);
    should(putBody(on.transport).text)
      .match(/^ {2}board: off$/mu)
      .and.match(/^ {2}agenda: off$/mu);
    should(on.io.stdout()).containEql('Turned Topics on.\n').and.not.containEql('together');
    const off = world({ 'GET /v1/config/file': [FILE('work: on\n')], 'PUT /v1/config/file': [APPLIED] }, [], {
      offAfter: ['topics'],
    });
    should(await runFy(['plugin', 'off', 'topics'], off.world)).equal(0);
    should(putBody(off.transport).text)
      .containEql('topics: off')
      .and.match(/^work: on$/mu);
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
      'work     Board and Agenda wait for you in config/plugins.yaml (see what waits: `fy config confirm`), then `fy daemon restart`',
    );
  });

  it('falls back to turn Work on when the file cannot be read, and says nothing when they are on', async () => {
    should(await status({ status: 500, body: { error: 'boom' } })).containEql('`fy plugin on agenda`');
    should(await status(FILE('work: ['))).containEql('off until you turn Work on');
    should(await status(FILE('work: on\n'), [])).not.containEql('work     ');
  });
});
