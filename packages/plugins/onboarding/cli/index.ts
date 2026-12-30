import { endpointsClient, implementCli, type TerminalIo, type VerbInvocation } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { OnboardingEndpoints } from '../contract/index.ts';
import { OnboardController } from './lib/controller.ts';
import type { OnboardOutput, OnboardPrompt } from './lib/ports.ts';
import { runDaemonSetup } from './lib/setup.ts';
import { runMcpScan } from './lib/mcp-first-run.ts';
import { type McpSetupDeps, runMcpImport, runMcpSignIn, runMcpStatus, runMcpTest } from './lib/mcp-setup.ts';
import { BIN } from './lib/words.ts';

/**
 * A question is asked only where the shell's terminal can ask one: stdin and stdout both a terminal. A secret is asked only
 * through the shell's hidden prompt (no echo); a shell that offers none leaves `askSecret` out, and it is never asked plainly.
 */
const promptOf = (
  io: TerminalIo,
  hidden?: (question: string) => Promise<string | undefined>,
): OnboardPrompt | undefined =>
  io.isTty && io.ask !== undefined
    ? {
        ask: message => (io.ask as (message: string) => Promise<string>)(message),
        ...(hidden === undefined ? {} : { askSecret: async (message: string) => (await hidden(message)) ?? '' }),
      }
    : undefined;

const outputOf = (io: TerminalIo): OnboardOutput => ({
  report: text => io.out(`${text}\n`),
  warn: text => io.err(`${text}\n`),
});

/** A switch is on for `--name`, `--name=true` and the short letter. */
const on = (invocation: VerbInvocation, ...names: readonly string[]): boolean =>
  names.some(name => invocation.options[name] === true || invocation.options[name] === 'true');

/**
 * Onboarding's CLI half: `onboard`, `onboard status`, `onboard reset` (`lib/controller.ts`) and `daemon setup` (`lib/setup.ts`). Thin.
 */
export default implementCli(manifest, {
  build: ({ client, io, promptHidden }) => {
    const api = endpointsClient(OnboardingEndpoints, client);
    const controller = (): OnboardController =>
      new OnboardController({
        api,
        check: route => client.call(route),
        prompt: promptOf(io),
        out: outputOf(io),
        bin: BIN,
      });
    const mcp = (): McpSetupDeps => ({ client, prompt: promptOf(io), out: outputOf(io), bin: BIN });
    return {
      verbs: {
        'onboard mcp import': () => runMcpImport(mcp()),
        'onboard mcp status': () => runMcpStatus(mcp()),
        'onboard mcp signin': invocation => runMcpSignIn(mcp(), invocation.args[0]),
        'onboard mcp test': invocation => runMcpTest(mcp(), invocation.args[0]),
        onboard: invocation =>
          controller().run({
            yes: on(invocation, 'yes', 'y'),
            json: on(invocation, 'json'),
            check: on(invocation, 'check'),
          }),
        'daemon setup': async invocation =>
          runDaemonSetup(
            { client, prompt: promptOf(io, promptHidden), out: outputOf(io), bin: BIN },
            { dryRun: on(invocation, 'dry-run'), json: on(invocation, 'json') },
          ),
        'onboard status': invocation => controller().status({ json: on(invocation, 'json') }),
        'onboard mcp scan': invocation =>
          runMcpScan({ scan: api.mcpScan, out: outputOf(io) }, { json: on(invocation, 'json') }),
        'onboard reset': () => controller().reset(),
      },
    };
  },
});
