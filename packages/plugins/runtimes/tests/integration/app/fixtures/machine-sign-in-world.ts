import { HarnessKeySchema, type HarnessRuntimeDescriptor } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { fakeLogins, fakeLoginChanges, fakeLoginEnvImport } from '@ferretry/plugin-logins/contract/testing';
import { runtimesDaemon } from '../../../../daemon/index.ts';
import { RUNTIME_ITEMS, PROFILE_ITEMS } from '../../../../contract/index.ts';

/**
 * The real Runtimes daemon over a machine with NO login record and one registered tool whose own CLI holds the machine's
 * sign-in (`signIn: 'machine'`, the Antigravity shape). Synthetic installation facts and models only; nothing is run.
 */
export async function machineSignInWorld() {
  const key = HarnessKeySchema.parse('antigravity');
  const logins = fakeLogins([]);
  const loginChanges = fakeLoginChanges();
  class Registered extends FakeFerrets {
    override harnesses() {
      return ['claude-code', 'codex', key];
    }
    override harnessFacts(id: string) {
      return id === key
        ? {
            displayName: 'Antigravity',
            instructionFile: 'GEMINI.md',
            skillsDir: 'skills',
            mcp: { format: 'json' as const, file: 'mcp_config.json' },
            transcriptFormat: 'antigravity',
            catalogHalf: 'antigravity',
          }
        : super.harnessFacts(id);
    }
    harnessRuntime(id: string): HarnessRuntimeDescriptor | undefined {
      return id === key
        ? {
            binary: 'agy',
            signIn: 'machine',
            homeEnv: {},
            detect: async () => ({ found: true, binary: '/fixture/bin/agy', version: '1.5.7' }),
            models: async () => ({
              choices: [
                { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
                { id: 'gemini-3.8-pro', label: 'Gemini 3.8 Pro' },
              ],
              default: 'gemini-3.8-flash',
            }),
          }
        : undefined;
    }
  }
  let kernel: KernelPorts | undefined;
  const daemon = runtimesDaemon();
  const host = await testHost({
    gate: Object.assign(new StandInAdmission(() => ownerStanding()), { judgeConfigWrite: () => 'apply' as const }),
    plugins: [
      {
        ...daemon,
        build: ctx => {
          kernel = ctx.kernel;
          return daemon.build!(ctx as never);
        },
      },
    ],
    fakes: {
      ferrets: new Registered(),
      logins,
      loginChanges,
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    config: {},
    spawn: () => ({ exitCode: 0, signal: null, stdout: 'Linux\n', stderr: '' }),
  });
  const call = async (
    route: string,
    init?: { readonly params?: Readonly<Record<string, string>>; readonly body?: unknown },
  ) => {
    if (route === 'GET /v1/logins') return await logins.list();
    if (route === 'GET /v1/ferrets') return [];
    if (route === 'GET /v1/usage')
      throw Object.assign(new Error('Usage is off in this fixture'), { code: 'plugin_paused', status: 503 });
    const [method, template] = route.split(' ');
    if (template === undefined) throw new Error('a fixture route needs a method and path');
    const path = template.replace(/:(\w+)/gu, (_, name: string) => encodeURIComponent(init?.params?.[name] ?? name));
    const answer = await host.request(method as 'GET' | 'POST', path, { body: init?.body });
    if (answer.status >= 400) {
      const body = answer.json<{ error?: { message?: string; code?: string } }>();
      throw Object.assign(new Error(body.error?.message ?? JSON.stringify(body)), {
        code: body.error?.code,
        status: answer.status,
        body,
      });
    }
    return answer.json();
  };
  return {
    call,
    close: () => host.stop(),
    state: () => ({
      loginChanges: [...loginChanges.staged],
      runtimes: [...(kernel?.config.collection(RUNTIME_ITEMS as never).keys() ?? [])],
      profiles: [...(kernel?.config.collection(PROFILE_ITEMS as never).keys() ?? [])],
    }),
  };
}
