/**
 * `fy setting` on a setting of the computer: one key of its file, through the door of whoever runs it. The daemon here is a
 * small one that keeps a file, an etag and a state, and answers as the two real doors do.
 */
import { describe, it } from 'bun:test';
import { settingAnswersIn, settingMark } from '@ferretry/kernel/manifest';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import type { DaemonReply, SendOptions } from '../../src/lib/client.ts';
import type { DaemonRequest } from '../../src/lib/request.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, RecordingTransport } from './fakes.ts';

interface Body {
  readonly tool?: string;
  readonly path?: string;
  readonly text?: string;
  readonly etag?: string;
}

class FileDaemon extends RecordingTransport {
  version = 1;
  state = 'ok';
  /** The write that is judged to allow more than before is kept and held. */
  holds = false;
  /** Somebody else writes just before each of the next writes. */
  races = 0;
  refusal: DaemonReply | undefined;
  issues: readonly { readonly message: string }[] | undefined;

  constructor(public text: string) {
    super();
  }

  readonly etag = (): string => `e${String(this.version)}`;
  writes = (): readonly DaemonRequest[] =>
    this.sent.filter(each => each.method === 'PUT' || (each.body as Body | undefined)?.tool === 'config.write');

  #write({ text = '', etag }: Body): 'written' | 'conflict' | 'refused' {
    if (this.races > 0) {
      this.races -= 1;
      this.version += 1;
    }
    if (etag !== this.etag()) return 'conflict';
    if (this.issues !== undefined) return 'refused';
    this.text = text;
    this.version += 1;
    if (this.holds) this.state = 'pending';
    return 'written';
  }

  override async send(request: DaemonRequest, options?: SendOptions): Promise<DaemonReply> {
    this.sent.push(request);
    this.options.push(options);
    if (this.refusal !== undefined) return this.refusal;
    const body = (request.body ?? {}) as Body;
    const ok = (answer: unknown): DaemonReply => ({ status: 200, body: answer });
    if (request.path === '/v1/agent/config') {
      if (body.tool === 'config.read')
        return ok(
          body.path === undefined
            ? { summary: 'files', files: [{ path: 'packs.yaml', kind: 'packs', schema: 's', state: this.state }] }
            : { summary: 'packs.yaml (ok).', text: this.text, etag: this.etag(), issues: [] },
        );
      const outcome = this.#write(body);
      return ok({
        summary: outcome,
        ...(outcome === 'written' ? { etag: this.etag() } : outcome === 'refused' ? { issues: this.issues } : {}),
      });
    }
    if (request.method === 'GET')
      return ok({ path: 'packs.yaml', text: this.text, etag: this.etag(), state: this.state });
    const outcome = this.#write(body);
    if (outcome === 'conflict') return { status: 409, body: { error: 'changed since', code: 'config_conflict' } };
    if (outcome === 'refused') return { status: 422, body: { error: 'does not check', issues: this.issues } };
    return ok({ outcome: this.state === 'pending' ? 'pending' : 'applied', etag: this.etag() });
  }
}

const IN_CHAT = { FY_SESSION_ID: 'ferret-1' };
const inventory = {
  protocol: 'x' as never,
  plugins: [
    { id: 'kernel', on: true, contract: registry.kernel.contract },
    ...registry.plugins.map(plugin => ({ id: plugin.id, on: true, contract: plugin.contract })),
  ],
};
const run = async (daemon: FileDaemon, words: readonly string[], environment: Record<string, string> = IN_CHAT) => {
  const { world, io } = fakeWorld({ registry, environment, inventory, transport: daemon });
  const exit = await runFy(['setting', ...words], world);
  return { exit, out: io.stdout(), err: io.stderr() };
};

const FILE = '# mine\nenabled: true\nlimits:\n  # not too many\n  interactiveChildren: 5\n  maxDepth: 3\n';

describe('fy setting set, a setting of the computer', () => {
  it('should change that one key, keep comments and other keys, and give the chat the value before', async () => {
    const daemon = new FileDaemon(FILE);
    const { exit, out } = await run(daemon, ['set', 'helpers.at-once', '3']);
    should(exit).equal(0);
    should(daemon.text).equal(FILE.replace('interactiveChildren: 5', 'interactiveChildren: 3'));
    should(settingAnswersIn(out)).deepEqual([{ name: 'helpers.at-once', old: '5', value: '3' }]);
    should(out).startWith('fy-setting ').and.containEql('Helpers at once: 5 → 3');
    // A ferret has no other door: the person's is never tried from a chat.
    should(daemon.sent.every(each => each.path === '/v1/agent/config')).equal(true);
  });

  it('should say that a key was not there, and step from what the file means without it', async () => {
    const daemon = new FileDaemon('# only a comment\n');
    const { out } = await run(daemon, ['set', 'helpers.at-once', 'fewer']);
    should(settingAnswersIn(out)).deepEqual([{ name: 'helpers.at-once', old: null, value: '19' }]);
    should(daemon.text).containEql('interactiveChildren: 19').and.containEql('# only a comment');
  });

  it('should write several settings of one file in one save, and refuse two places in one command', async () => {
    const daemon = new FileDaemon(FILE);
    const { out } = await run(daemon, ['set', 'helpers.at-once=2', 'helpers.depth=1']);
    should(daemon.writes()).have.length(1);
    should(settingAnswersIn(out).map(each => each.name)).deepEqual(['helpers.at-once', 'helpers.depth']);
    const mixed = await run(daemon, ['set', 'helpers.at-once=1', 'look.mode=dark']);
    should(mixed.exit).equal(2);
    should(mixed.err).containEql('one command for each');
    should(daemon.writes()).have.length(1);
  });

  it('should keep a long text out of the line the chat reads, but not the old one', async () => {
    const daemon = new FileDaemon('routing:\n  prompt: old words\n  suggested:\n    via: x\n');
    const { out } = await run(daemon, ['set', 'helpers.routing', 'plans: A\nchores: B']);
    // The mark is all the chat needs to see later whether the file still holds this text.
    should(settingAnswersIn(out)).deepEqual([
      { name: 'helpers.routing', old: 'old words', mark: settingMark('plans: A\nchores: B') },
    ]);
    should(daemon.text).containEql('chores: B').and.not.containEql('suggested');
  });

  it('should say that what allows more waits, and never that it is done', async () => {
    const daemon = new FileDaemon(FILE);
    daemon.holds = true;
    const { exit, out } = await run(daemon, ['set', 'helpers.at-once', '50']);
    should(exit).equal(0);
    should(out).containEql('waits for the owner').and.containEql('Do not say it is done');
    should(out).not.containEql('in effect on this computer');
  });

  it('should not write over a change that waits for the owner', async () => {
    const daemon = new FileDaemon(FILE);
    daemon.state = 'pending';
    const { exit, err } = await run(daemon, ['set', 'helpers.at-once', '3']);
    should(exit).equal(1);
    should(err).containEql('already has a change that waits');
    should(daemon.writes()).deepEqual([]);
  });

  it('should read a file that moved again, once, and then give up without writing', async () => {
    const once = new FileDaemon(FILE);
    once.races = 1;
    should((await run(once, ['set', 'helpers.at-once', '3'])).exit).equal(0);
    should(once.text).containEql('interactiveChildren: 3');
    const always = new FileDaemon(FILE);
    always.races = 9;
    const { exit, err } = await run(always, ['set', 'helpers.at-once', '3']);
    should(exit).equal(1);
    should(err).containEql('somebody else');
    should(always.writes()).have.length(2);
    should(always.text).equal(FILE);
  });

  it('should pass on that the owner did not let agents change settings, and print no line for the chat', async () => {
    const daemon = new FileDaemon(FILE);
    daemon.refusal = {
      status: 403,
      body: { error: 'agents do not control Ferretry settings', code: 'agent_control_off' },
    };
    const { exit, out, err } = await run(daemon, ['set', 'helpers.at-once', '3']);
    should(exit).equal(1);
    should(out).equal('');
    should(err).containEql('agents do not control Ferretry settings');
  });

  it('should not write a file the daemon does not show, one that is broken, or a value it can not put back', async () => {
    const shown = new FileDaemon('');
    should((await run(shown, ['set', 'helpers.at-once', '3'])).exit).equal(1);
    const broken = new FileDaemon(FILE);
    broken.state = 'invalid';
    should((await run(broken, ['set', 'helpers.at-once', '3'])).err).containEql('has a problem');
    const odd = new FileDaemon('limits:\n  interactiveChildren: many\n');
    should((await run(odd, ['set', 'helpers.at-once', '3'])).err).containEql('can not put back');
    for (const daemon of [shown, broken, odd]) should(daemon.writes()).deepEqual([]);
  });

  it('should say why a value was refused, and that nothing changed', async () => {
    const daemon = new FileDaemon(FILE);
    daemon.issues = [{ message: 'no such zone' }];
    const { exit, err } = await run(daemon, ['set', 'helpers.at-once', '3']);
    should(exit).equal(1);
    should(err).containEql('nothing is changed').and.containEql('no such zone');
  });

  it('should write nothing when it is so already, also when the key is not there', async () => {
    const daemon = new FileDaemon('enabled: true\n');
    const { exit, out } = await run(daemon, ['set', 'helpers.at-once', '20']);
    should(exit).equal(0);
    should(out).containEql('it is so already');
    should(settingAnswersIn(out)).deepEqual([]);
    should(daemon.writes()).deepEqual([]);
  });

  it('should use a person’s own door in their terminal, with no line for a chat', async () => {
    const daemon = new FileDaemon(FILE);
    daemon.races = 1;
    const { exit, out } = await run(daemon, ['set', 'helpers.at-once', '3'], {});
    should(exit).equal(0);
    should(out).startWith('Changed').and.not.containEql('fy-setting');
    should(daemon.sent.some(each => each.path === '/v1/agent/config')).equal(false);
    daemon.holds = true;
    should((await run(daemon, ['set', 'helpers.at-once', '9'], {})).out).containEql('fy config confirm packs.yaml');
    daemon.state = 'ok';
    daemon.issues = [{ message: 'no such thing' }];
    should((await run(daemon, ['set', 'helpers.at-once', '3'], {})).err).containEql('no such thing');
  });
});

describe('fy setting show and find, a setting of the computer', () => {
  it('should show the value now, whole, and that a change waits', async () => {
    const daemon = new FileDaemon('routing:\n  prompt: |-\n    plans: A\n    chores: B\n');
    should((await run(daemon, ['show', 'helpers.routing'])).out).containEql('plans: A\nchores: B');
    should((await run(daemon, ['show', 'helpers.at-once'])).out).containEql('Now: 20');
    daemon.state = 'pending';
    should((await run(daemon, ['show', 'helpers.at-once'])).out).containEql('waits for the owner');
    should(daemon.writes()).deepEqual([]);
  });

  it('should find one without asking a daemon, and say where it is kept', async () => {
    const daemon = new FileDaemon(FILE);
    const { out } = await run(daemon, ['find', 'how', 'many', 'helpers']);
    should(out).containEql('helpers.at-once').and.containEql('Kept on the computer, in packs.yaml');
    should(daemon.sent).deepEqual([]);
  });
});
