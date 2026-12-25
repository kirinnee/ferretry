import { describe, it } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import should from 'should';
import {
  type OutboundHttpRequest,
  type SecretLimits,
  type SecretName,
  SecretLimitsSchema,
  SecretUseRequestSchema,
  limitsLoosen,
  programPermitted,
  suggestedHosts,
  VaultLimitsFile,
} from '../../../../contract/index.ts';
import { ConfigSecretLimits } from '../../../../daemon/adapters/secrets/config-secret-limits.ts';
import { KernelProgramProof } from '../../../../daemon/adapters/secrets/kernel-program-proof.ts';
import { OutboundProviderAuthorizer } from '../../../../daemon/lib/secrets/authorizer.ts';
import { ChildEnvironments } from '../../../../daemon/lib/secrets/child-environments.ts';
import {
  type LimitRefusal,
  type LimitsAnswer,
  type ProgramProof,
  type ProvenProgram,
  admitUse,
  hostOf,
  refuseHost,
  refuseUnnamedHost,
  type SecretLimitsSource,
} from '../../../../daemon/lib/secrets/limits.ts';
import { NO_RECIPES, SecretUseError, SecretUseService } from '../../../../daemon/lib/secrets/use.ts';
import { SecretDirectory, SecretVault } from '../../../../daemon/lib/secrets/vault.ts';
import {
  EchoSecretChildRunner,
  FakeSecretCipher,
  fakeLimitsConfig,
  FixedVault,
  MemorySecretDocuments,
  RecordingTransport,
} from '../support.ts';

/** Per-secret limits (W2-3): the hosts a secret may go to and the programs that may receive it. */

const VALUE = 'gsk-test-0123456789abcdef';
const NAME = 'GROQ_API_KEY' as SecretName;
const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;

/** A source answering fixed limits per name, and recording nothing. */
const limitsOf = (table: Record<string, SecretLimits | 'unreadable'>): SecretLimitsSource => ({
  of: (name): LimitsAnswer => {
    const entry = table[name];
    if (entry === 'unreadable') return { kind: 'unreadable' };
    return { kind: 'limits', limits: entry ?? { hosts: [], programs: [] } };
  },
  view: names => names.map(name => ({ name, hosts: [], programs: [], suggestedHosts: [] })),
});

const sink = () => {
  const events: LimitRefusal[] = [];
  return { events, refusals: { refused: (event: LimitRefusal) => void events.push(event) } };
};

const request = (url: string): OutboundHttpRequest => ({
  method: 'POST',
  url,
  headers: {},
  body: '{}',
  timeoutMs: 1_000,
  maxResponseBytes: 4_096,
});

describe('a secret limited to hosts', () => {
  const caller = ['api.groq.com', 'other.example'];

  it('sends to a host on its list', async () => {
    const transport = new RecordingTransport();
    const { refusals } = sink();
    const authorizer = new OutboundProviderAuthorizer(
      new FixedVault({ [NAME]: VALUE }),
      transport,
      limitsOf({ [NAME]: { hosts: ['api.groq.com'], programs: [] } }),
      refusals,
    );

    const actual = await authorizer.send(NAME, caller, request('https://api.groq.com/v1'));

    should(actual.kind).equal('completion');
    should(transport.sent).have.length(1);
  });

  it('refuses a host the caller allows but the secret does not, naming secret, host and rule, and never the value', async () => {
    const transport = new RecordingTransport();
    const vault = new FixedVault({ [NAME]: VALUE });
    const { events, refusals } = sink();
    const authorizer = new OutboundProviderAuthorizer(
      vault,
      transport,
      limitsOf({ [NAME]: { hosts: ['api.groq.com'], programs: [] } }),
      refusals,
    );

    const actual = await authorizer.send(NAME, caller, request('https://other.example/v1'));

    should(actual.kind).equal('refused');
    const why = actual.kind === 'refused' ? (actual.why ?? '') : '';
    should(why).containEql(NAME).and.containEql('other.example').and.containEql('host limit');
    should(JSON.stringify([actual, events])).not.containEql(VALUE);
    should(events).deepEqual([{ secret: NAME, kind: 'host', target: 'other.example', why }]);
    should(transport.sent).be.empty();
    // The store is read inside the daemon to learn WHICH secret the name resolves to (the limits asked are that secret's
    // own), but no value is ever put on a request the limit refuses.
    should(vault.opened).equal(1);
  });

  it('treats empty lists as any, exactly as before', async () => {
    const transport = new RecordingTransport();
    const authorizer = new OutboundProviderAuthorizer(new FixedVault({ [NAME]: VALUE }), transport, limitsOf({}));

    const actual = await authorizer.send(NAME, caller, request('https://other.example/v1'));

    should(actual.kind).equal('completion');
  });

  it('refuses a limited secret whose limits file cannot be read, and says why', async () => {
    const transport = new RecordingTransport();
    const { events, refusals } = sink();
    const authorizer = new OutboundProviderAuthorizer(
      new FixedVault({ [NAME]: VALUE }),
      transport,
      limitsOf({ [NAME]: 'unreadable' }),
      refusals,
    );

    const actual = await authorizer.send(NAME, caller, request('https://api.groq.com/v1'));

    should(actual).have.property('kind', 'refused');
    should(events[0]?.kind).equal('unreadable');
    should(events[0]?.why).containEql('limits file cannot be read');
    should(transport.sent).be.empty();
  });
});

describe('a secret limited to programs', () => {
  const environments = new ChildEnvironments();

  async function service(
    limits: SecretLimitsSource,
    proof: ProgramProof,
    refusals = sink().refusals,
  ): Promise<{ readonly uses: SecretUseService; readonly runner: EchoSecretChildRunner }> {
    const documents = new MemorySecretDocuments();
    const cipher = new FakeSecretCipher();
    await new SecretDirectory(documents, cipher, CLOCK).put(NAME, VALUE);
    const runner = new EchoSecretChildRunner(environments, () => 'ok');
    return {
      runner,
      uses: new SecretUseService(new SecretVault(documents, cipher), runner, environments, NO_RECIPES, undefined, {
        limits,
        proof,
        refusals,
      }),
    };
  }
  const proving = (path: string, verifies = true): ProgramProof => ({
    prove: async (): Promise<ProvenProgram> => ({ path, verify: async () => verifies }),
  });
  const run = (command: readonly string[], env: Record<string, string> = {}) =>
    SecretUseRequestSchema.parse({ command, cwd: '/srv/app', secrets: [NAME], env });
  const curlOnly = limitsOf({ [NAME]: { hosts: [], programs: ['curl'] } });

  it('runs a listed program, and runs the PROVEN file rather than the argv string', async () => {
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

    const actual = await uses.run(run(['curl', '-s', 'https://api.groq.com']));

    should(actual.outcome).equal('exited');
    should(runner.spec?.command).deepEqual(['/usr/bin/curl', '-s', 'https://api.groq.com']);
  });

  it('refuses a program that is not listed, by name, before anything runs', async () => {
    const { events, refusals } = sink();
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/wget'), refusals);

    const failure = await uses.run(run(['wget', 'https://x'])).then(
      () => undefined,
      error => error,
    );

    should(failure).be.instanceOf(SecretUseError);
    should((failure as SecretUseError).refusal).equal('secret_limited');
    should((failure as SecretUseError).message)
      .containEql(NAME)
      .and.containEql('/usr/bin/wget')
      .and.containEql('program limit');
    should(runner.spec).be.undefined();
    should(events.map(event => [event.secret, event.kind, event.target])).deepEqual([
      [NAME, 'program', '/usr/bin/wget'],
    ]);
    should(JSON.stringify(events) + (failure as Error).message).not.containEql(VALUE);
  });

  it('is decided from the proven file, so a command NAMED curl that is something else is refused', async () => {
    // The argv says `curl`; the proven canonical file is a shell. A basename check on the argv would have let it run.
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/bash'));

    const failure = await uses.run(run(['curl'])).then(
      () => undefined,
      error => error,
    );

    should((failure as SecretUseError).refusal).equal('secret_limited');
    should(runner.spec).be.undefined();
  });

  it('refuses any variable outside the allowlist (loader, interpreter, PATH, anything else) for a proven program, by name, before anything runs', async () => {
    for (const variable of [
      'LD_PRELOAD',
      'LD_LIBRARY_PATH',
      'DYLD_INSERT_LIBRARIES',
      'GCONV_PATH',
      'LOCPATH',
      'NLSPATH',
      'BASH_ENV',
      'ENV',
      'NODE_OPTIONS',
      'PYTHONPATH',
      'PERL5OPT',
      'RUBYOPT',
      'PATH',
      'HTTPS_PROXY',
    ]) {
      const { events, refusals } = sink();
      const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'), refusals);

      const failure = await uses.run(run(['curl', '-s'], { [variable]: '/home/u/evil.so' })).then(
        () => undefined,
        error => error,
      );

      should((failure as SecretUseError).refusal).equal('secret_limited');
      should((failure as SecretUseError).message)
        .containEql(variable)
        .and.not.containEql('evil.so');
      should(runner.spec).be.undefined();
      should(events.map(event => [event.secret, event.kind, event.target])).deepEqual([[NAME, 'program', variable]]);
      should(JSON.stringify(events) + (failure as Error).message).not.containEql(VALUE);
    }
  });

  it('also refuses an injection variable that an operator recipe merges in', async () => {
    const documents = new MemorySecretDocuments();
    const cipher = new FakeSecretCipher();
    await new SecretDirectory(documents, cipher, CLOCK).put(NAME, VALUE);
    const runner = new EchoSecretChildRunner(environments, () => 'ok');
    const uses = new SecretUseService(
      new SecretVault(documents, cipher),
      runner,
      environments,
      { read: async () => ({ BASH_ENV: '${secret:' + NAME + '}', NODE_OPTIONS: 'literal' }) },
      undefined,
      { limits: curlOnly, proof: proving('/usr/bin/curl'), refusals: sink().refusals },
    );

    const failure = await uses.run(run(['curl'])).then(
      () => undefined,
      error => error,
    );

    should((failure as SecretUseError).refusal).equal('secret_limited');
    should(runner.spec).be.undefined();
  });

  it('allows locale and terminal variables, and still delivers the secret itself', async () => {
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

    await uses.run(run(['curl'], { LANG: 'C.UTF-8', LC_ALL: 'C', TZ: 'UTC', TERM: 'dumb', NO_COLOR: '1' }));

    should(runner.spec?.command).deepEqual(['/usr/bin/curl']);
    should(runner.opened).deepEqual({
      [NAME]: VALUE,
      LANG: 'C.UTF-8',
      LC_ALL: 'C',
      TZ: 'UTC',
      TERM: 'dumb',
      NO_COLOR: '1',
    });
    should(runner.spec?.path).be.undefined();
  });

  it('allows a variable that carries only a reference to a secret the run asked for', async () => {
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

    await uses.run(run(['curl'], { GROQ_AUTH: '${secret:' + NAME + '}' }));

    should(runner.opened?.GROQ_AUTH).equal(VALUE);
  });

  it('refuses an injection variable even when its value is only a reference, and a reference mixed with text', async () => {
    const envs: readonly Record<string, string>[] = [
      { BASH_ENV: '${secret:' + NAME + '}' },
      { GROQ_AUTH: 'Bearer ${secret:' + NAME + '}' },
    ];
    for (const env of envs) {
      const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

      const failure = await uses.run(run(['curl'], env)).then(
        () => undefined,
        error => error,
      );

      should((failure as SecretUseError).refusal).equal('secret_limited');
      should(runner.spec).be.undefined();
    }
  });

  it('refuses an optional reference that would vouch for an injection variable (the round-3 probe)', async () => {
    for (const key of ['BASH_ENV', 'NODE_OPTIONS', 'LD_PRELOAD', 'HOME']) {
      const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

      const failure = await uses.run(run(['curl'], { [key]: '/tmp/evil', X: '${secret?:' + key + '}' })).then(
        () => undefined,
        error => error,
      );

      should((failure as SecretUseError).refusal).equal('secret_limited');
      should((failure as SecretUseError).message)
        .containEql(key)
        .and.containEql('X');
      should(runner.spec).be.undefined();
    }
  });

  it('refuses any whole-value optional reference for a proven program', async () => {
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

    const failure = await uses.run(run(['curl'], { GROQ_AUTH: '${secret?:' + NAME + '}' })).then(
      () => undefined,
      error => error,
    );

    should((failure as SecretUseError).refusal).equal('secret_limited');
    should(runner.spec).be.undefined();
  });

  it('refuses an injection variable even when it is named like a secret the run listed', async () => {
    for (const key of ['BASH_ENV', 'NODE_OPTIONS', 'LD_PRELOAD', 'HOME']) {
      const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

      const failure = await uses
        .run(
          SecretUseRequestSchema.parse({
            command: ['curl'],
            cwd: '/srv/app',
            secrets: [NAME, key],
            env: { [key]: '/tmp/evil' },
          }),
        )
        .then(
          () => undefined,
          error => error,
        );

      should((failure as SecretUseError).refusal).equal('secret_limited');
      should(runner.spec).be.undefined();
    }
  });

  it('refuses a locale value that is a path, and a non-numeric size, but allows a plain locale', async () => {
    const envs: readonly Record<string, string>[] = [
      { LC_ALL: '/tmp/x' },
      { LANG: '/tmp/x' },
      { TZ: '/tmp/x' },
      { COLUMNS: '80x' },
    ];
    for (const env of envs) {
      const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

      const failure = await uses.run(run(['curl'], env)).then(
        () => undefined,
        error => error,
      );

      should((failure as SecretUseError).refusal).equal('secret_limited');
      should(runner.spec).be.undefined();
    }
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl'));

    await uses.run(run(['curl'], { LANG: 'en_US.UTF-8', COLUMNS: '80', LC_ALL: 'de_DE@euro' }));

    should(runner.opened?.LANG).equal('en_US.UTF-8');
  });

  it('names every limited secret in the refusal audit, and every refused variable in the sentence', async () => {
    const other = 'OTHER_KEY' as SecretName;
    const documents = new MemorySecretDocuments();
    const cipher = new FakeSecretCipher();
    const directory = new SecretDirectory(documents, cipher, CLOCK);
    await directory.put(NAME, VALUE);
    await directory.put(other, 'other-value-0123456789');
    const { events, refusals } = sink();
    const runner = new EchoSecretChildRunner(environments, () => 'ok');
    const uses = new SecretUseService(new SecretVault(documents, cipher), runner, environments, NO_RECIPES, undefined, {
      limits: limitsOf({ [NAME]: { hosts: [], programs: ['curl'] }, [other]: { hosts: [], programs: ['curl'] } }),
      proof: proving('/usr/bin/curl'),
      refusals,
    });

    const failure = await uses
      .run(
        SecretUseRequestSchema.parse({
          command: ['curl'],
          cwd: '/srv/app',
          secrets: [NAME, other],
          env: { BASH_ENV: '/x.sh', PATH: '/evil' },
        }),
      )
      .then(
        () => undefined,
        error => error,
      );

    should((failure as Error).message)
      .containEql('BASH_ENV')
      .and.containEql('PATH');
    should(events.map(event => event.secret)).deepEqual([NAME, other]);
  });

  it('leaves a loader variable alone for a secret with no program limit (empty = any)', async () => {
    const { uses, runner } = await service(limitsOf({}), proving('/usr/bin/curl'));

    await uses.run(run(['curl'], { LD_LIBRARY_PATH: '/opt/lib', PATH: '/opt/bin' }));

    should(runner.spec?.command).deepEqual(['curl']);
  });

  it('refuses when the program cannot be proven (fail closed)', async () => {
    const { uses, runner } = await service(curlOnly, { prove: async () => undefined });

    const failure = await uses.run(run(['/tmp/evil/curl'])).then(
      () => undefined,
      error => error,
    );

    should((failure as SecretUseError).refusal).equal('secret_limited');
    should((failure as SecretUseError).message).containEql('could not be proven');
    should(runner.spec).be.undefined();
  });

  it('refuses when the proven file changed before it ran', async () => {
    const { uses, runner } = await service(curlOnly, proving('/usr/bin/curl', false));

    const failure = await uses.run(run(['curl'])).then(
      () => undefined,
      error => error,
    );

    should((failure as SecretUseError).refusal).equal('secret_limited');
    should(runner.spec).be.undefined();
  });

  it('limits a secret reached through an env reference as much as one listed', async () => {
    const { uses } = await service(curlOnly, proving('/usr/bin/wget'));

    const failure = await uses
      .run(SecretUseRequestSchema.parse({ command: ['wget'], cwd: '/srv/app', env: { AUTH: `\${secret:${NAME}}` } }))
      .then(
        () => undefined,
        error => error,
      );

    should((failure as SecretUseError).refusal).equal('secret_limited');
  });

  it('proves nothing and runs the argv as given for a secret with no program limit (empty = any)', async () => {
    let proofs = 0;
    const { uses, runner } = await service(limitsOf({}), {
      prove: async () => {
        proofs += 1;
        return undefined;
      },
    });

    await uses.run(run(['wget']));

    should(proofs).equal(0);
    should(runner.spec?.command).deepEqual(['wget']);
  });

  it('refuses a limited secret whose limits file cannot be read', async () => {
    const { uses, runner } = await service(limitsOf({ [NAME]: 'unreadable' }), proving('/usr/bin/curl'));

    const failure = await uses.run(run(['curl'])).then(
      () => undefined,
      error => error,
    );

    should((failure as SecretUseError).refusal).equal('secret_limited');
    should((failure as SecretUseError).message).containEql('limits file cannot be read');
    should(runner.spec).be.undefined();
  });
});

describe("a secret's host limit on the kernel's own send path (mayGoTo)", () => {
  const listed = limitsOf({ [NAME]: { hosts: ['api.groq.com'], programs: [] }, BROKEN_KEY: 'unreadable' });

  it('names the sentence for a host off the list, and lets a listed host and an unlimited secret go', () => {
    const { events, refusals } = sink();

    should(refuseHost(listed, refusals, NAME, 'api.groq.com')).be.undefined();
    should(refuseHost(listed, refusals, 'OTHER_KEY' as SecretName, 'anywhere.test')).be.undefined();
    should(refuseHost(listed, refusals, NAME, 'api.exa.ai')).containEql('api.exa.ai');
    should(events.map(event => [event.secret, event.kind, event.target])).deepEqual([[NAME, 'host', 'api.exa.ai']]);
  });

  it('refuses a host-limited secret when the use names no host, and a secret whose limits cannot be read', () => {
    const { events, refusals } = sink();

    should(refuseUnnamedHost(listed, refusals, NAME)).containEql('names no host');
    should(refuseUnnamedHost(listed, refusals, 'BROKEN_KEY' as SecretName)).be.a.String();
    should(refuseUnnamedHost(listed, refusals, 'OTHER_KEY' as SecretName)).be.undefined();
    should(events.map(event => event.kind)).deepEqual(['host', 'unreadable']);
    should(JSON.stringify(events)).not.containEql(VALUE);
  });
});

describe('the host a request URL names', () => {
  it('is the lowercased host, with its port', () => {
    should(hostOf('https://API.Groq.com/openai/v1')).equal('api.groq.com');
    should(hostOf('https://api.groq.com:8443/x')).equal('api.groq.com:8443');
  });

  it('is undefined for a URL that does not parse, so a caller can refuse it rather than guess', () => {
    should(hostOf('not a url')).be.undefined();
    should(hostOf('')).be.undefined();
  });
});

describe('admitting a use against several limited secrets', () => {
  const OTHER = 'OTHER_KEY' as SecretName;
  const both = limitsOf({
    [NAME]: { hosts: [], programs: ['curl'] },
    [OTHER]: { hosts: [], programs: ['wget'] },
  });
  const proving = (path: string): ProgramProof => ({ prove: async () => ({ path, verify: async () => true }) });

  it('admits with the proven program and every limited name when each list permits it', async () => {
    const { events, refusals } = sink();
    const permissive = limitsOf({
      [NAME]: { hosts: [], programs: ['curl'] },
      [OTHER]: { hosts: [], programs: ['curl'] },
    });
    const admission = await admitUse(permissive, proving('/usr/bin/curl'), refusals, [NAME, OTHER], 'curl');
    should(admission.kind).equal('admitted');
    should(admission.kind === 'admitted' ? admission.limited : undefined).deepEqual([NAME, OTHER]);
    should(events).deepEqual([]);
  });

  it('refuses at the first secret whose list does not name the proven program, and records that one', async () => {
    const { events, refusals } = sink();
    const admission = await admitUse(both, proving('/usr/bin/wget'), refusals, [NAME, OTHER], 'wget');
    should(admission.kind).equal('refused');
    should(events.map(event => [event.secret, event.kind, event.target])).deepEqual([
      [NAME, 'program', '/usr/bin/wget'],
    ]);
  });

  it('fails closed on the first limited secret when the program cannot be proven, proving once', async () => {
    const { events, refusals } = sink();
    let proofs = 0;
    const unproven: ProgramProof = {
      prove: async () => {
        proofs += 1;
        return undefined;
      },
    };
    const admission = await admitUse(both, unproven, refusals, [NAME, OTHER], 'curl');
    should(admission.kind).equal('refused');
    should(proofs).equal(1);
    should(events.map(event => [event.secret, event.kind, event.target])).deepEqual([[NAME, 'program', 'curl']]);
  });

  it('proves nothing when no named secret limits programs', async () => {
    const { refusals } = sink();
    let proofs = 0;
    const counting: ProgramProof = {
      prove: async () => {
        proofs += 1;
        return undefined;
      },
    };
    const admission = await admitUse(limitsOf({}), counting, refusals, [NAME, OTHER], 'curl');
    should(admission).deepEqual({ kind: 'admitted' });
    should(proofs).equal(0);
  });
});

describe('which program is listed', () => {
  it('matches a bare name by the proven file name and an absolute path by the whole path', () => {
    const limits = SecretLimitsSchema.parse({ programs: ['curl', '/opt/tools/jq'] });

    should(programPermitted(limits, '/usr/bin/curl')).be.true();
    should(programPermitted(limits, '/opt/tools/jq')).be.true();
    should(programPermitted(limits, '/usr/bin/jq')).be.false();
    should(programPermitted(limits, '/usr/bin/curl-evil')).be.false();
    should(programPermitted(SecretLimitsSchema.parse({}), '/usr/bin/anything')).be.true();
  });

  it('is proven by the kernel binding, looked up on the daemon PATH only, and unproven when binding refuses', async () => {
    const asked: string[] = [];
    const proof = new KernelProgramProof({
      which: async name => (name === 'curl' ? '/usr/bin/curl' : undefined),
      bindProgram: async path => {
        asked.push(path);
        return path.startsWith('/usr/')
          ? { program: path, check: { argv: [], expected: '' }, verify: async () => true }
          : undefined;
      },
    });

    should((await proof.prove('curl'))?.path).equal('/usr/bin/curl');
    should(await proof.prove('nope')).be.undefined();
    should(await proof.prove('/tmp/x/curl')).be.undefined();
    should(asked).deepEqual(['/usr/bin/curl', '/tmp/x/curl']);
  });
});

describe('limits widen or narrow', () => {
  const was = SecretLimitsSchema.parse({ hosts: ['a.example'], programs: ['curl'] });

  it('holds a new host, a new program, a cleared list and a removed file; applies narrowing and "any" to a list', () => {
    should(limitsLoosen('X', was, { ...was, hosts: ['a.example', 'b.example'] })).have.length(1);
    should(limitsLoosen('X', was, { ...was, programs: ['curl', 'wget'] })).have.length(1);
    should(limitsLoosen('X', was, { ...was, hosts: [] })).have.length(1);
    should(limitsLoosen('X', was, undefined)).have.length(2);
    should(limitsLoosen('X', was, { hosts: ['a.example'], programs: [] }).join()).containEql('program');
    should(limitsLoosen('X', was, { hosts: [], programs: ['curl'] }).join()).containEql('host');
    // narrowing
    should(limitsLoosen('X', was, { hosts: ['a.example'], programs: ['curl'] })).deepEqual([]);
    should(
      limitsLoosen('X', SecretLimitsSchema.parse({ hosts: ['a.example', 'b.example'] }), {
        hosts: ['a.example'],
        programs: [],
      }),
    ).deepEqual([]);
    // from "any": every list is a narrowing
    should(limitsLoosen('X', undefined, was)).deepEqual([]);
    should(limitsLoosen('X', SecretLimitsSchema.parse({}), was)).deepEqual([]);
  });

  it('suggests a host from the key name only where it is known, and none otherwise', () => {
    should(suggestedHosts('GROQ_API_KEY')).deepEqual(['api.groq.com']);
    should(suggestedHosts('MY_OWN_KEY')).deepEqual([]);
  });

  it('refuses a host that is not a bare lowercase host, and a program that is an argv', () => {
    should(SecretLimitsSchema.safeParse({ hosts: ['https://api.example.com/path'] }).success).be.false();
    should(SecretLimitsSchema.safeParse({ hosts: ['API.example.com'] }).success).be.false();
    should(SecretLimitsSchema.safeParse({ programs: ['curl -s'] }).success).be.false();
    should(
      SecretLimitsSchema.safeParse({ hosts: ['localhost:8080', '[::1]:9'], programs: ['/usr/bin/curl'] }).success,
    ).be.true();
  });
});

describe('the limits file adapter', () => {
  it('reads limits in effect, unlimited when there is no file', () => {
    const { config } = fakeLimitsConfig({ [NAME]: SecretLimitsSchema.parse({ hosts: ['api.groq.com'] }) });
    const limits = new ConfigSecretLimits(config);

    should(limits.of(NAME)).deepEqual({ kind: 'limits', limits: { hosts: ['api.groq.com'], programs: [] } });
    should(limits.of('OTHER_KEY' as SecretName)).deepEqual({ kind: 'limits', limits: { hosts: [], programs: [] } });
  });

  it('is unreadable for a file that does not check and has no earlier good version', () => {
    const { config } = fakeLimitsConfig({}, ['BROKEN_KEY']);

    should(new ConfigSecretLimits(config).of('BROKEN_KEY' as SecretName)).deepEqual({ kind: 'unreadable' });
  });

  it('applies narrowing at once and answers nothing held', async () => {
    const { config } = fakeLimitsConfig({ [NAME]: SecretLimitsSchema.parse({ hosts: ['a.example', 'b.example'] }) });
    const limits = new ConfigSecretLimits(config);

    const outcome = await limits.set(NAME, { hosts: ['a.example'], programs: ['curl'] });

    should(outcome).deepEqual({
      kind: 'set',
      result: { name: NAME, hosts: ['a.example'], programs: ['curl'], held: [] },
    });
  });

  it('holds a widening: the tighter limits stay in effect and the answer says what waits', async () => {
    const { config } = fakeLimitsConfig({ [NAME]: SecretLimitsSchema.parse({ hosts: ['a.example'] }) });
    const limits = new ConfigSecretLimits(config);

    const outcome = await limits.set(NAME, { hosts: ['a.example', 'evil.example'] });

    should(outcome.kind).equal('set');
    const result = outcome.kind === 'set' ? outcome.result : undefined;
    should(result?.hosts).deepEqual(['a.example']);
    should(result?.held.join()).containEql('host');
    should(limits.view([NAME])[0]?.held).have.length(1);
    should(limits.of(NAME)).deepEqual({ kind: 'limits', limits: { hosts: ['a.example'], programs: [] } });
  });

  it('writes a first limit for a secret with no file whole (a narrowing from any)', async () => {
    const { config, inEffect } = fakeLimitsConfig();

    const outcome = await new ConfigSecretLimits(config).set(NAME, { hosts: ['api.groq.com'] });

    should(outcome.kind).equal('set');
    should(inEffect.get(NAME)).deepEqual({ hosts: ['api.groq.com'], programs: [] });
  });

  it('refuses to edit a limits file that does not check', async () => {
    const { config, written } = fakeLimitsConfig({}, [NAME]);

    const outcome = await new ConfigSecretLimits(config).set(NAME, { hosts: ['a.example'] });

    should(outcome.kind).equal('refused');
    should(written).be.empty();
  });

  it('offers a suggestion only while no host is set, and never applies it', () => {
    const { config, written } = fakeLimitsConfig();
    const limits = new ConfigSecretLimits(config);

    should(limits.view([NAME])[0]?.suggestedHosts).deepEqual(['api.groq.com']);
    should(limits.view([NAME])[0]?.hosts).deepEqual([]);
    should(written).be.empty();
  });

  it('lives beside the sealed vault, never inside it: setting limits leaves the vault document untouched and value-free', async () => {
    const documents = new MemorySecretDocuments();
    const cipher = new FakeSecretCipher();
    await new SecretDirectory(documents, cipher, CLOCK).put(NAME, VALUE);
    const before = JSON.stringify(await documents.read());
    const { config } = fakeLimitsConfig();

    await new ConfigSecretLimits(config).set(NAME, { hosts: ['api.groq.com'], programs: ['curl'] });

    should(JSON.stringify(await documents.read())).equal(before);
    should(before).not.containEql('api.groq.com');
    should(VaultLimitsFile.collection).equal('vault-limits');
  });
});

describe('limits belong to the resolved (scoped) secret', () => {
  const PROJECT = 'shop-1';
  const KEY = `project:${PROJECT}:${NAME}`;
  const MACHINE_VALUE = 'gsk-machine-0123456789abcdef';
  const inProject = { ferret: 'f1', project: PROJECT };
  const projectFile = `project.${PROJECT}.${NAME}`;

  /** The project's secret is limited to one host; the same-named machine secret it hides is not limited at all. */
  const authorizer = (transport: RecordingTransport, refusals = sink().refusals) =>
    new OutboundProviderAuthorizer(
      new FixedVault({ [NAME]: MACHINE_VALUE, [KEY]: VALUE }),
      transport,
      new ConfigSecretLimits(fakeLimitsConfig({ [projectFile]: { hosts: ['api.groq.com'], programs: [] } }).config),
      refusals,
    );

  it('a use from a ferret in the project resolves the project value AND the project secret’s host limit refuses a host outside it', async () => {
    const transport = new RecordingTransport();
    const { events, refusals } = sink();

    const refused = await authorizer(transport, refusals).send(
      NAME,
      ['api.groq.com', 'other.example'],
      request('https://other.example/v1'),
      undefined,
      inProject,
    );
    const allowed = await authorizer(transport, refusals).send(
      NAME,
      ['api.groq.com', 'other.example'],
      request('https://api.groq.com/v1'),
      undefined,
      inProject,
    );

    should(refused.kind).equal('refused');
    const why = refused.kind === 'refused' ? (refused.why ?? '') : '';
    should(why)
      .containEql(NAME)
      .and.containEql(`project ${PROJECT}`)
      .and.containEql('other.example')
      .and.containEql('host limit');
    should(events.map(event => [event.secret, event.kind, event.target])).deepEqual([[KEY, 'host', 'other.example']]);
    should(allowed.kind).equal('completion');
    // Only the allowed request left, and it carried the PROJECT's value, never the machine's it hides.
    should(transport.sent).have.length(1);
    should(transport.sent[0]?.headers.authorization).equal(`Bearer ${VALUE}`);
    should(JSON.stringify([refused, events]))
      .not.containEql(VALUE)
      .and.not.containEql(MACHINE_VALUE);
  });

  it('the project’s limit follows the project’s secret only: a caller outside the project reaches the unlimited machine secret', async () => {
    const transport = new RecordingTransport();

    const machine = await authorizer(transport).send(
      NAME,
      ['other.example'],
      request('https://other.example/v1'),
      undefined,
      {},
    );
    const elsewhere = await authorizer(transport).send(
      NAME,
      ['other.example'],
      request('https://other.example/v1'),
      undefined,
      { ferret: 'f9', project: 'another' },
    );

    should([machine.kind, elsewhere.kind]).deepEqual(['completion', 'completion']);
    should(transport.sent.map(sent => sent.headers.authorization)).deepEqual([
      `Bearer ${MACHINE_VALUE}`,
      `Bearer ${MACHINE_VALUE}`,
    ]);
  });

  it('a program limit on the project secret refuses a use from that project and never the machine’s run', async () => {
    const environments = new ChildEnvironments();
    const documents = new MemorySecretDocuments();
    const cipher = new FakeSecretCipher();
    const directory = new SecretDirectory(documents, cipher, CLOCK);
    await directory.put(NAME, MACHINE_VALUE);
    await directory.put(KEY, VALUE);
    const runner = new EchoSecretChildRunner(environments, () => 'ok');
    const { events, refusals } = sink();
    const uses = new SecretUseService(new SecretVault(documents, cipher), runner, environments, NO_RECIPES, undefined, {
      limits: new ConfigSecretLimits(fakeLimitsConfig({ [projectFile]: { hosts: [], programs: ['curl'] } }).config),
      proof: { prove: async (): Promise<ProvenProgram> => ({ path: '/usr/bin/wget', verify: async () => true }) },
      refusals,
    });
    const ask = SecretUseRequestSchema.parse({ command: ['wget', 'https://x'], cwd: '/srv/app', secrets: [NAME] });

    const failure = await uses.run(ask, inProject).then(
      () => undefined,
      error => error,
    );
    const machine = await uses.run(ask, {});

    should(failure).be.instanceOf(SecretUseError);
    should((failure as SecretUseError).refusal).equal('secret_limited');
    should((failure as SecretUseError).message)
      .containEql(`project ${PROJECT}`)
      .and.containEql('/usr/bin/wget');
    should(events.map(event => [event.secret, event.kind])).deepEqual([[KEY, 'program']]);
    should(machine.outcome).equal('exited');
  });

  it('files a scoped secret’s limits under the scope and id, and the machine’s under its plain name', async () => {
    const config = fakeLimitsConfig();
    const limits = new ConfigSecretLimits(config.config);

    await limits.set(KEY, { hosts: ['api.groq.com'] });
    await limits.set(NAME, { hosts: ['api.other.example'] });

    should(config.written).deepEqual([projectFile, NAME]);
    should(limits.of(KEY)).deepEqual({ kind: 'limits', limits: { hosts: ['api.groq.com'], programs: [] } });
    should(limits.of(NAME)).deepEqual({ kind: 'limits', limits: { hosts: ['api.other.example'], programs: [] } });
    should(limits.view([KEY, NAME]).map(view => [view.name, view.scope, view.scopeId, view.hosts])).deepEqual([
      [NAME, 'project', PROJECT, ['api.groq.com']],
      [NAME, undefined, undefined, ['api.other.example']],
    ]);
  });
});

describe('the limits file adapter: what the config service can answer', () => {
  const KEY = 'project:shop-1:GROQ_API_KEY';
  const stub = (write: () => unknown, fileState: () => unknown = () => ({ state: 'absent', inEffect: false })) =>
    new ConfigSecretLimits({
      collection: () => new Map() as never,
      fileState: fileState as never,
      writeAsOwner: (async () => write()) as never,
    });

  it('says a concurrent edit changed the limits, naming the scoped secret', async () => {
    const outcome = await stub(() => ({ kind: 'conflict' })).set(KEY, { hosts: ['api.groq.com'] });

    should(outcome).deepEqual({
      kind: 'refused',
      message: "GROQ_API_KEY (project shop-1)'s limits changed while you were editing; read them again",
    });
  });

  it('says why a file the config service did not accept was refused', async () => {
    const outcome = await stub(() => ({ kind: 'invalid', issues: [{ message: 'not a host' }], reason: 'bad' })).set(
      NAME,
      { hosts: ['x'] },
    );

    should(outcome).deepEqual({ kind: 'refused', message: 'the limits were not accepted: not a host' });
  });

  it('fails closed when the config service cannot say, in both the decision and the view', () => {
    const broken = stub(
      () => undefined,
      () => {
        throw new Error('config unavailable');
      },
    );

    should(broken.of(KEY)).deepEqual({ kind: 'unreadable' });
    should(broken.view([KEY])[0]).containEql({ name: 'GROQ_API_KEY', scope: 'project', unreadable: true });
  });
});
