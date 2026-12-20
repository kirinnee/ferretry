import { describe, expect, it } from 'bun:test';
import type { CliContext, PluginClient, TerminalIo } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

/**
 * `fy secret limits` through the real half: the verb the manifest declares, driven end to end through the command
 * shell, the controller, the route gateway and the renderer, over a fake transport that answers what the daemon's
 * `GET /v1/secrets` and `PUT /v1/secrets/:name/limits` answer. Nothing here holds a secret VALUE: limits are names,
 * hosts and programs.
 */
const AT = '2026-08-05T10:00:00.000Z';

type Answer = (route: string, init: unknown) => unknown;
type Options = Record<string, string | boolean | readonly string[]>;

interface Rig {
  readonly verb: (args: readonly string[], options?: Options) => Promise<number>;
  readonly calls: { route: string; init: unknown }[];
  readonly out: string[];
  readonly err: string[];
}

function rig(answer: Answer): Rig {
  const calls: { route: string; init: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      return answer(route, init);
    },
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const ctx: CliContext<typeof manifest> = { manifest, client, io };
  const handler = cli.build?.(ctx)?.verbs['secret limits'];
  if (handler === undefined) throw new Error('the vault cli half answers no `secret limits`');
  return {
    verb: async (args, options = {}) => await handler({ args, options } as Parameters<typeof handler>[0]),
    calls,
    out,
    err,
  };
}

const listing = (limits: readonly object[] | undefined): object => ({
  v: 1,
  health: 'ready',
  secrets: [{ name: 'GROQ_API_KEY', createdAt: AT, updatedAt: AT }],
  references: [],
  ...(limits === undefined ? {} : { limits }),
});

const view = (more: object = {}): object => ({
  name: 'GROQ_API_KEY',
  hosts: [],
  programs: [],
  suggestedHosts: [],
  ...more,
});

describe('fy secret limits: showing', () => {
  it('reads the listing and prints the secret’s hosts and programs as sentences', async () => {
    const r = rig(() => listing([view({ hosts: ['api.groq.com', 'api2.groq.com'], programs: ['curl'] })]));
    expect(await r.verb(['GROQ_API_KEY'])).toBe(0);
    expect(r.calls).toEqual([{ route: 'GET /v1/secrets', init: undefined }]);
    expect(r.out.join('')).toBe(
      'GROQ_API_KEY may be sent to: api.groq.com, api2.groq.com\nGROQ_API_KEY may be given to programs: curl\n',
    );
  });

  it('says "any" for an empty list and offers a suggested host without applying it', async () => {
    const r = rig(() => listing([view({ suggestedHosts: ['api.groq.com'] })]));
    expect(await r.verb(['GROQ_API_KEY'])).toBe(0);
    expect(r.out.join('')).toBe(
      [
        'GROQ_API_KEY may be sent to: any',
        'GROQ_API_KEY may be given to programs: any',
        'Suggested host: api.groq.com (set it with --host; nothing is applied unless you do).',
        '',
      ].join('\n'),
    );
    expect(r.calls.map(call => call.route)).toEqual(['GET /v1/secrets']);
  });

  it('prints what is waiting for the owner, and how to confirm it', async () => {
    const r = rig(() =>
      listing([view({ hosts: ['api.groq.com'], held: ['hosts: add other.example', 'programs: any'] })]),
    );
    expect(await r.verb(['GROQ_API_KEY'])).toBe(0);
    expect(r.out.join('')).toContain(
      'Waiting for the owner (the tighter limits above stay in effect): hosts: add other.example; programs: any. ' +
        'Confirm with `fy config confirm vault-limits/GROQ_API_KEY.yaml` or in Settings › Secrets.',
    );
  });

  it('says an unreadable limits file refuses the secret, and where the file is', async () => {
    const r = rig(() => listing([view({ unreadable: true })]));
    expect(await r.verb(['GROQ_API_KEY'])).toBe(0);
    expect(r.out.join('')).toContain(
      'The limits file for GROQ_API_KEY cannot be read, so GROQ_API_KEY is refused until it is fixed (config/vault-limits/GROQ_API_KEY.yaml).',
    );
  });

  it('prints the entry as JSON with --json', async () => {
    const entry = view({ hosts: ['api.groq.com'] });
    const r = rig(() => listing([entry]));
    expect(await r.verb(['GROQ_API_KEY'], { json: true })).toBe(0);
    expect(JSON.parse(r.out.join(''))).toEqual(entry);
  });

  it('refuses a name the listing does not hold', async () => {
    const r = rig(() => listing([view({ name: 'OTHER_KEY' })]));
    expect(await r.verb(['GROQ_API_KEY'])).toBe(1);
    expect(r.err.join('')).toBe('error: no secret named GROQ_API_KEY\n');
  });

  it('reads an answer with no limits at all (an older daemon, or an empty one) as "no secret named"', async () => {
    for (const answer of [listing(undefined), listing([])]) {
      const r = rig(() => answer);
      expect(await r.verb(['GROQ_API_KEY'])).toBe(1);
      expect(r.err.join('')).toBe('error: no secret named GROQ_API_KEY\n');
    }
  });

  it('refuses an answer that is not a listing, naming nothing it did not parse', async () => {
    const r = rig(() => ({ error: 'not a listing' }));
    expect(await r.verb(['GROQ_API_KEY'])).toBe(1);
    expect(r.out).toEqual([]);
    expect(r.err.join('')).toStartWith('error: ');
  });

  it('refuses a name a shell could not export before it asks the daemon anything', async () => {
    const r = rig(() => listing([view()]));
    expect(await r.verb(['not-a-name'])).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.err.join('')).toContain('is not a usable secret name');
  });
});

describe('fy secret limits: setting', () => {
  const result = (more: object = {}): object => ({ name: 'GROQ_API_KEY', hosts: [], programs: [], held: [], ...more });

  it('sends a narrowing as the lists given, and prints the limits now in effect', async () => {
    const r = rig(() => result({ hosts: ['api.groq.com'], programs: ['curl', 'node'] }));
    const code = await r.verb(['GROQ_API_KEY'], { host: ['api.groq.com'], program: ['curl', 'node'] });
    expect(code).toBe(0);
    expect(r.calls).toEqual([
      {
        route: 'PUT /v1/secrets/:name/limits',
        init: {
          params: { name: 'GROQ_API_KEY' },
          body: { hosts: ['api.groq.com'], programs: ['curl', 'node'] },
        },
      },
    ]);
    expect(r.out.join('')).toBe('GROQ_API_KEY may now be sent to: api.groq.com; programs: curl, node\n');
  });

  it('takes a single --host given as one word, and leaves the list it did not name out of the body', async () => {
    const r = rig(() => result({ hosts: ['api.groq.com'] }));
    expect(await r.verb(['GROQ_API_KEY'], { host: 'api.groq.com' })).toBe(0);
    expect((r.calls[0] as { init: { body: unknown } }).init.body).toEqual({ hosts: ['api.groq.com'] });
  });

  it('sends --any-host and --any-program as empty lists, which win over a list given beside them', async () => {
    const r = rig(() => result({ held: ['hosts: any'] }));
    expect(await r.verb(['GROQ_API_KEY'], { 'any-host': true, host: ['api.groq.com'], 'any-program': true })).toBe(0);
    expect((r.calls[0] as { init: { body: unknown } }).init.body).toEqual({ hosts: [], programs: [] });
  });

  it('renders a widening that is HELD for the owner, with the limits that stay in effect', async () => {
    const r = rig(() => result({ hosts: ['api.groq.com'], held: ['hosts: any'] }));
    expect(await r.verb(['GROQ_API_KEY'], { 'any-host': true })).toBe(0);
    expect(r.out.join('')).toBe(
      [
        'GROQ_API_KEY may now be sent to: api.groq.com; programs: any',
        'Waiting for the owner (the tighter limits above stay in effect): hosts: any. ' +
          'Confirm with `fy config confirm vault-limits/GROQ_API_KEY.yaml` or in Settings › Secrets.',
        '',
      ].join('\n'),
    );
  });

  it('prints the result as JSON with --json', async () => {
    const answered = result({ hosts: ['api.groq.com'], held: ['programs: any'] });
    const r = rig(() => answered);
    expect(await r.verb(['GROQ_API_KEY'], { host: ['api.groq.com'], json: true })).toBe(0);
    expect(JSON.parse(r.out.join(''))).toEqual(answered);
  });

  it('prints the daemon’s refusal and exits 1', async () => {
    const r = rig(() => {
      throw new Error('"https://x" is not a bare host');
    });
    expect(await r.verb(['GROQ_API_KEY'], { host: ['https://x'] })).toBe(1);
    expect(r.err.join('')).toBe('error: "https://x" is not a bare host\n');
  });

  it('refuses an answer that is not a limits result', async () => {
    const r = rig(() => ({ name: 'GROQ_API_KEY' }));
    expect(await r.verb(['GROQ_API_KEY'], { host: ['api.groq.com'] })).toBe(1);
    expect(r.out).toEqual([]);
    expect(r.err.join('')).toStartWith('error: ');
  });

  it('refuses an option it does not declare, before anything runs', async () => {
    const r = rig(() => result());
    expect(await r.verb(['GROQ_API_KEY'], { value: 'x' })).toBe(1);
    expect(r.calls).toEqual([]);
    expect(r.err.join('')).toContain("unknown option '--value'");
  });
});

describe('fy secret limits: a project’s or a ferret’s own secret', () => {
  const PROJECT = 'shop-1';
  const KEY = `project:${PROJECT}:GROQ_API_KEY`;

  it('shows the limits of the row the scope names, and says which one it is', async () => {
    const r = rig(() =>
      listing([
        view({ hosts: ['machine.example'] }),
        view({ scope: 'project', scopeId: PROJECT, hosts: ['api.groq.com'], held: ['hosts: any'] }),
      ]),
    );

    expect(await r.verb(['GROQ_API_KEY'], { project: PROJECT })).toBe(0);

    const text = r.out.join('');
    expect(text).toContain(`GROQ_API_KEY (project ${PROJECT}) may be sent to: api.groq.com`);
    expect(text).not.toContain('machine.example');
    expect(text).toContain(`fy config confirm vault-limits/project.${PROJECT}.GROQ_API_KEY.yaml`);
  });

  it('sets the limits of the scoped secret by its stored key, never the machine’s of the same name', async () => {
    const r = rig(() => ({
      name: 'GROQ_API_KEY',
      scope: 'project',
      scopeId: PROJECT,
      hosts: ['api.groq.com'],
      programs: [],
      held: [],
    }));

    expect(await r.verb(['GROQ_API_KEY'], { project: PROJECT, host: ['api.groq.com'] })).toBe(0);

    expect(r.calls).toEqual([
      { route: 'PUT /v1/secrets/:name/limits', init: { params: { name: KEY }, body: { hosts: ['api.groq.com'] } } },
    ]);
    expect(r.out.join('')).toContain(`GROQ_API_KEY (project ${PROJECT}) may now be sent to: api.groq.com`);
  });

  it('names a scoped secret the listing does not hold, and refuses two scopes at once', async () => {
    const r = rig(() => listing([view()]));

    expect(await r.verb(['GROQ_API_KEY'], { ferret: 'mx1' })).toBe(1);
    expect(r.err.join('')).toContain('no secret named GROQ_API_KEY (ferret mx1)');
    expect(await r.verb(['GROQ_API_KEY'], { ferret: 'mx1', project: PROJECT })).toBe(1);
    expect(r.err.join('')).toContain('name one scope');
  });

  it('shows an unreadable limits file by the scoped file name', async () => {
    const r = rig(() => listing([view({ scope: 'ferret', scopeId: 'mx1', unreadable: true })]));

    expect(await r.verb(['GROQ_API_KEY'], { ferret: 'mx1' })).toBe(0);

    expect(r.out.join('')).toContain('config/vault-limits/ferret.mx1.GROQ_API_KEY.yaml');
  });
});
