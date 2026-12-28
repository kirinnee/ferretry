/**
 * Claude Code at a made-up company: the real program, the address of a made-up `/v1/messages` server and an invented key, no
 * sign-in. A login carries the address and the key (the way a MiniMax or GLM runtime does), a runtime stands on it.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Program } from './program.ts';

export const claude: Program = {
  id: 'claude-code',
  harness: 'claude-code',
  wire: 'messages',
  binaryName: 'claude',
  defaultBinary: () => process.env.HM_CLAUDE_BIN ?? join(process.env.HOME ?? '', 'updtest/cc/node_modules/.bin/claude'),
  profileFile: runtime => `profiles/${runtime}.yaml`,
  rulesFile: 'CLAUDE.md',
  shellFilesRead: ['.bashrc'],
  expectedVersion: '2.1.353',
  notApplicable: {},
  async prepare(world, model) {
    // The host's own made-up Claude sign-in, so the one import path has something to link.
    const cred = join(world.userHome, '.claude', '.credentials.json');
    mkdirSync(join(world.userHome, '.claude'), { recursive: true });
    if (!existsSync(cred))
      writeFileSync(
        cred,
        JSON.stringify({
          claudeAiOauth: {
            accessToken: 'made-up-access',
            refreshToken: 'made-up-refresh',
            expiresAt: Date.now() + 30 * 86_400_000,
            scopes: ['user:inference'],
          },
        }),
        { mode: 0o600 },
      );
    // a made-up skill of the host: the import hands it to Ferretry's Skills, a profile may then name it (step 11)
    mkdirSync(join(world.userHome, '.claude', 'skills', 'matrix-skill'), { recursive: true });
    writeFileSync(
      join(world.userHome, '.claude', 'skills', 'matrix-skill', 'SKILL.md'),
      '---\nname: matrix-skill\ndescription: MATRIX-SKILL-DESC use when asked about matrix words\n---\nMATRIX-SKILL-BODY: the made-up skill body.\n',
    );
    const key = `made-up-key-${crypto.randomUUID()}`;
    const steps: [string, readonly string[], string?][] = [
      ['secret set', ['secret', 'set', 'HM_MADE_UP_KEY'], key],
      ['runtime link', ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']],
      [
        'login add',
        [
          'login',
          'add',
          'claude-code',
          '--id',
          'cc-env',
          '--no-sign-in',
          '--yes',
          '--env',
          'ANTHROPIC_AUTH_TOKEN=${secret:HM_MADE_UP_KEY}',
          '--env',
          `ANTHROPIC_BASE_URL=${model.url}`,
        ],
      ],
    ];
    for (const [what, args, input] of steps) {
      const ran = world.fy(args, input === undefined ? {} : { input });
      world.log(`${what} -> ${String(ran.code)} ${(ran.out + ran.err).replace(/\s+/gu, ' ').slice(0, 160)}`);
      if (ran.code !== 0 && what !== 'runtime link')
        throw new Error(`${what} failed: ${(ran.out + ran.err).slice(0, 400)}`);
    }
    await world.api('POST', '/v1/config/confirm', {}).catch(() => undefined);
    return 'cc-env';
  },
};
