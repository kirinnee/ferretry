import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import { PERSON_ORIGIN, type RunSpec } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, fenced, ferretId, T0 } from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * A Claude 1-year token login hands its `${secret:NAME}` reference to the launch as ONE login variable, and the Claude
 * launch (`claude-code/daemon/lib/harness/launch.ts`) reads the same name from its environment (`env.names`) to know a
 * token login is in play. Security review 1, H1: the name first chosen began `FY_`, which `loginEnvAllowed` drops, so the
 * launch never saw it and no token ferret was ever signed in. This runs the launch through `FerretsService` on fakes (fake
 * Vault, fake harness, fake runner) with the name as Logins' `anthropic` kind returns it.
 *
 * The literal is spelled in Logins' `kinds.ts` and Claude Code's `launch.ts` (neither package may import the other, and
 * a package reaches another only through its contract); each pins it in its own test, this one proves what core does with it.
 */
const HANDOFF = 'CLAUDE_FY_TOKEN_HANDOFF';
// biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
const REFERENCE = '${secret:CLAUDE_TOKEN_WORK}';

class RecordingRunner extends FakeRunner {
  readonly specs: RunSpec[] = [];
  override async start(spec: RunSpec) {
    this.specs.push(spec);
    return await super.start(spec);
  }
}

function world(loginEnv: Readonly<Record<string, string>>) {
  const harness = new FakeHarness('claude-code');
  const runner = new RecordingRunner();
  const asked: Record<string, string>[] = [];
  let next = 0;
  const ports = {
    now: () => T0,
    newId: () => ferretId(`f${++next}`),
    newName: (taken: (name: string) => boolean) => {
      for (let n = 1; ; n += 1) if (!taken(`fern${n}`)) return `fern${n}`;
    },
    save: async () => {},
    saveTokens: async () => {},
    harness: (key: string) => (key === harness.key ? harness : undefined),
    harnessKeys: () => [harness.key],
    runner: () => runner,
    decide: async () => ({ allow: true }),
    launchParts: () => [{ parts: async () => [] }],
    sitrepSources: () => [],
    instructions: () => [],
    folder: (path: string) => ok(fenced(path)),
    changed: () => {},
    // What the daemon wires from Logins' kind: the launch environment of a login.
    loginLaunchEnv: async () => ok(loginEnv),
    vault: {
      // A fake Vault: names every variable it was handed, as the real child environment does.
      childEnvironment: async (_ferret: unknown, env: Readonly<Record<string, string>>) => {
        asked.push({ ...env });
        return ok(Object.freeze({ names: Object.keys(env) }) as never);
      },
    },
    asks: NO_ASKS,
  } as unknown as FerretsPorts;
  return { asked, runner, service: new FerretsService(new FerretRegistry([]), new FerretTokenDirectory(), ports) };
}

const startOn = (w: ReturnType<typeof world>) =>
  w.service.start({ folder: '/work', harness: 'claude-code', login: 'work', by: 'owner' }, PERSON_ORIGIN);

describe('the Claude token hand-off name through a launch', () => {
  test('the Vault is asked for the reference under the name, and the harness is handed an environment that names it', async () => {
    const w = world({ [HANDOFF]: REFERENCE });
    expect((await startOn(w)).ok).toBe(true);
    // The REFERENCE (never a value) reaches the Vault under the hand-off name.
    expect(w.asked[0]?.[HANDOFF]).toBe(REFERENCE);
    // The launch's environment names it: exactly the test the Claude lifecycle makes to decide `tokenLogin`.
    const env = w.runner.specs[0]?.env as unknown as { readonly names: readonly string[] };
    expect(env.names.includes(HANDOFF)).toBe(true);
  });

  test('the name first chosen (FY_-prefixed) never reached a launch: core drops it (the review’s root cause)', async () => {
    const w = world({ FY_CLAUDE_TOKEN: REFERENCE });
    expect((await startOn(w)).ok).toBe(true);
    expect(Object.keys(w.asked[0] ?? {})).not.toContain('FY_CLAUDE_TOKEN');
  });

  test('a launch with no token login names no hand-off variable', async () => {
    const w = world({});
    await startOn(w);
    const env = w.runner.specs[0]?.env as unknown as { readonly names: readonly string[] };
    expect(env.names.includes(HANDOFF)).toBe(false);
  });
});
