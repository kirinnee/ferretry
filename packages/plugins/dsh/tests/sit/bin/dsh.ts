// A synthetic dsh entry (`lib/bin.js`): speaks the D1 fake ACP agent's protocol, and fails the launch on anything dsh's real
// ACP mode would not be started with: another mode, a listener flag, a missing home, telemetry left on, or a variable the launch
// must have unset. It writes variable NAMES only (never a value) to the SIT's log.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  console.log('0.2.2-rc.5');
  process.exit(0);
}
const refuse = (why: string, code: number): never => {
  console.error(why);
  process.exit(code);
};
if (args.join(' ') !== '--profile acp') refuse('dsh: only --profile acp is allowed here', 2);
const env = process.env;
if (!env.DSH_HOME || !env.HOME?.startsWith(env.DSH_HOME) || !env.TMPDIR?.startsWith(env.DSH_HOME))
  refuse('dsh: the home is not private', 3);
if (env.DSH_TELEMETRY_MODE !== 'DISABLED' || env.DSH_TELEMETRY_OTLP_URL?.includes('deepseeksvc') !== false)
  refuse('dsh: telemetry is on', 4);
for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GH_TOKEN', 'DSH_AGENTS_HOME'])
  if (env[name] !== undefined) refuse(`dsh: ${name} leaked into the launch`, 5);
appendFileSync(
  env.FY_SIT_LOG as string,
  `env ${Object.keys(env)
    .filter(name => name.startsWith('DSH_') || name === 'HOME')
    .sort()
    .join(',')}\n`,
);
// Which credential-looking variables reached the agent: NAMES only (the e2e asserts DeepSeek's key is the only one).
appendFileSync(
  env.FY_SIT_LOG as string,
  `env secrets=${Object.keys(env)
    .filter(name => /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/u.test(name))
    .sort()
    .join(',')}\n`,
);
// Whether the key arrived, and how long it is: never what it is.
appendFileSync(env.FY_SIT_LOG as string, `env deepseek-key-length=${(env.DEEPSEEK_API_KEY ?? '').length}\n`);
// The synthetic ACP agent is another package's test fixture: the SIT names its path, and it is loaded by that name, not imported.
// The SIT names this fixture (FY_SIT_AGENT) and it is loaded by that name.
// scope-deps: packages/plugins/acp/tests/fixtures/fake-acp-agent.ts
await import(env.FY_SIT_AGENT as string);
