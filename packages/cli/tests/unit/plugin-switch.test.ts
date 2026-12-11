/**
 * `fy plugin on|off <id>` writes `config/plugins.yaml` through the kernel's configuration routes: the real verb table
 * and the real plugin graph over a fake kernel that answers `GET`/`PUT /v1/config/file`. No real home, no network.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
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

const FILE = (text: string, etag = 'e1'): DaemonReply => ({
  status: 200,
  body: { path: 'plugins.yaml', exists: true, text, etag },
});
const APPLIED: DaemonReply = { status: 200, body: { path: 'plugins.yaml', etag: 'e2', outcome: 'applied' } };

const world = (answers: Record<string, DaemonReply[]>, off: readonly string[] = []) => {
  const transport = new KernelTransport(answers);
  const made = fakeWorld({
    registry,
    inventory: {
      protocol: 'x' as never,
      plugins: [
        { id: 'kernel', on: true, contract: registry.kernel.contract },
        ...registry.plugins.map(plugin => ({ id: plugin.id, on: !off.includes(plugin.id), contract: plugin.contract })),
      ],
    },
    transport,
  });
  return { ...made, transport };
};

const puts = (transport: RecordingTransport) => transport.sent.filter(request => request.method === 'PUT');

/** The body of the first write: the file, its new text and the etag it was read at. */
const putBody = (transport: RecordingTransport): { path: string; text: string; etag: string } =>
  (puts(transport)[0] as { body: { path: string; text: string; etag: string } }).body;

describe('fy plugin on|off writes plugins.yaml', () => {
  it('turns a work plugin on by setting work: on, keeping every comment, and says Board and Agenda come together', async () => {
    const {
      world: w,
      io,
      transport,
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
    should(io.stdout()).equal('Turned Agenda on. Board and Agenda come on together.\n');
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
    should(plain.io.stdout()).equal('Turned Voice on.\n');
  });

  it('turns a plugin off with its own line only, never touching work', async () => {
    const {
      world: w,
      io,
      transport,
    } = world({
      'GET /v1/config/file': [FILE('work: on\n')],
      'PUT /v1/config/file': [APPLIED],
    });
    should(await runFy(['plugin', 'off', 'agenda'], w)).equal(0);
    const text = putBody(transport).text;
    should(text)
      .match(/^work: on$/mu)
      .and.containEql('agenda: off');
    should(io.stdout()).equal('Turned Agenda off.\n');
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
    should(on.io.stdout()).equal('Turned Catalogs and Access on.\n');
    const off = world({ 'GET /v1/config/file': [FILE('')], 'PUT /v1/config/file': [APPLIED] });
    should(await runFy(['plugin', 'off', 'access', '--with-dependents'], off.world)).equal(0);
    should(puts(off.transport)).have.length(1);
    const offText = putBody(off.transport).text;
    should(offText).containEql('access: off').and.containEql('catalogs: off');
  });

  it('says so and writes nothing when the file already says it', async () => {
    const work = world({ 'GET /v1/config/file': [FILE('work: on\n')] });
    should(await runFy(['plugin', 'on', 'agenda'], work.world)).equal(0);
    should(work.io.stdout()).equal('Agenda is already on.\n');
    const off = world({ 'GET /v1/config/file': [FILE('plugins:\n  voice: off\n')] });
    should(await runFy(['plugin', 'off', 'voice'], off.world)).equal(0);
    should(off.io.stdout()).equal('Voice is already off.\n');
    const unset = world({ 'GET /v1/config/file': [FILE('')] });
    should(await runFy(['plugin', 'off', 'board'], unset.world)).equal(0);
    should(unset.io.stdout()).equal('Board is already off.\n');
    for (const done of [work, off, unset]) should(puts(done.transport)).have.length(0);
  });

  it('says what a held turn-on waits for, in the words `fy config write` uses, with the confirm command', async () => {
    const { world: w, io } = world(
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
      'Wrote plugins.yaml; it waits for your confirmation: turns work on (Board and Agenda start).\n  confirm: fy config confirm plugins.yaml\n',
    );
  });

  it('passes the kernel’s refusal through as it said it (an agent is refused), and prints no success', async () => {
    const { world: w, io } = world(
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
