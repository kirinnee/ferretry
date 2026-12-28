/**
 * Codex at a made-up company: the real program, a model provider in its own `config.toml` that points at a made-up
 * `/v1/responses` server, an invented key in its `auth.json`, no sign-in. The host's setup is linked as a runtime.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Program } from './program.ts';

export const codex: Program = {
  id: 'codex',
  harness: 'codex',
  wire: 'responses',
  binaryName: 'codex',
  defaultBinary: () =>
    process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex'),
  profileFile: runtime => `profiles/${runtime}.yaml`,
  rulesFile: 'AGENTS.md',
  shellFilesRead: ['.zshrc', '.bashrc'],
  expectedVersion: '0.170.0',
  notApplicable: { '11d': 'Codex has no profile item that forbids a command' },
  async prepare(world, model) {
    const home = join(world.userHome, '.codex');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(home, 'config.toml'),
      `model = "made-up-model"
model_provider = "madeup"
check_for_update_on_startup = false
[model_providers.madeup]
name = "madeup"
base_url = "${model.url}/v1"
wire_api = "responses"
[analytics]
enabled = false
[features]
plugins = false
apps = false
responses_websockets = false
responses_websockets_v2 = false
[tui]
screen_reader_detection_done = true
[projects.${JSON.stringify(world.project)}]
trust_level = "trusted"
`,
    );
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'made-up-not-a-real-key' }), {
      mode: 0o600,
    });
    mkdirSync(join(home, 'skills', 'matrix-skill'), { recursive: true });
    writeFileSync(
      join(home, 'skills', 'matrix-skill', 'SKILL.md'),
      '---\nname: matrix-skill\ndescription: MATRIX-SKILL-DESC use when asked about matrix words\n---\nMATRIX-SKILL-BODY: the made-up skill body.\n',
    );
    const linked = world.fy(['runtime', 'link', 'codex', '--yes', '--name', 'cx-host']);
    world.log(
      `runtime link codex -> ${String(linked.code)} ${(linked.out + linked.err).replace(/\s+/gu, ' ').slice(0, 160)}`,
    );
    const list = world.fy(['runtime', 'ls']);
    return /\bcx-host\b/u.test(list.out) ? 'cx-host' : (/(codex[-\w]*)/u.exec(list.out)?.[1] ?? 'cx-host');
  },
};
