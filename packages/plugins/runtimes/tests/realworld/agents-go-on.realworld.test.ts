import { describe, setDefaultTimeout } from 'bun:test';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { goesOn, type GoesOnAgent, MADE_UP_KEY } from '../support/goes-on.ts';

setDefaultTimeout(240_000);

/**
 * THE REAL PROGRAMS OF OTHER MAKERS GO ON WHILE FERRETRY RESTARTS (realworld): the shared rows of `goes-on.ts` with the pinned OpenCode, GitHub
 * Copilot and dsh. A harness says `runsOn` only after this ran green with its pinned release, and again after each bump of it.
 *
 * It runs only where the programs are named (`FY_REAL_OPENCODE`, `FY_REAL_COPILOT`, `FY_DSH_NODE` with `FY_DSH_ENTRY`); each is skipped
 * without. The model is made up and on loopback: no account, no key, no cost.
 */
const { FY_REAL_OPENCODE, FY_REAL_COPILOT, FY_DSH_NODE, FY_DSH_ENTRY } = process.env;
const MODEL = 'made-up';
/** A model and a provider Ferretry lists for OpenCode without a look at the network; the script in front sends that provider to the made-up model. */
const LISTED = { provider: 'zai-coding-plan', model: 'glm-5.4' } as const;

/** A script in front of the real program that says where its model is: what a person writes in that program's own settings. */
const inFront = async (file: string, lines: readonly string[], program: string): Promise<string> => {
  await writeFile(file, ['#!/bin/sh', ...lines, `exec '${program}' "$@"`, ''].join('\n'));
  await chmod(file, 0o755);
  return file;
};
/** A login whose `half` (when it has one of its own) is what the program gets; the address of its Claude half is only read, never called. */
const keyed = (
  half: string | undefined,
  env: Readonly<Record<string, string>>,
  preset = 'custom-gateway',
  address = 'http://127.0.0.1:9',
): string =>
  [
    'harness: claude-code',
    'store: environment',
    `preset: ${preset}`,
    'claude:',
    '  env:',
    `    ANTHROPIC_BASE_URL: ${address}`,
    `    ANTHROPIC_AUTH_TOKEN: \${secret:${MADE_UP_KEY}}`,
    ...(half === undefined ? [] : [`${half}:`, '  env:']),
    ...Object.entries(env).map(([name, value]) => `    ${name}: ${value}`),
    '',
  ].join('\n');

const agents: GoesOnAgent[] = [];
if (FY_REAL_OPENCODE !== undefined)
  agents.push({
    name: 'opencode',
    model: `${LISTED.provider}/${LISTED.model}`,
    protocol: true,
    asks: false,
    login: () =>
      keyed('opencode', { ZHIPU_API_KEY: `\${secret:${MADE_UP_KEY}}` }, 'zai-glm', 'https://api.z.ai/api/anthropic'),
    settings: async place => {
      const settings = JSON.stringify({
        provider: {
          [LISTED.provider]: {
            npm: '@ai-sdk/openai-compatible',
            name: 'Made up',
            options: { baseURL: `${place.model}/v1`, apiKey: 'none' },
            models: { [LISTED.model]: { name: LISTED.model } },
          },
        },
      });
      const file = path.join(place.bin, 'opencode');
      return `binary: ${await inFront(file, [`export OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_CONFIG_CONTENT='${settings}'`], FY_REAL_OPENCODE)}\n`;
    },
  });
if (FY_REAL_COPILOT !== undefined)
  agents.push({
    name: 'copilot',
    protocol: true,
    asks: true,
    login: place =>
      keyed('copilot', {
        COPILOT_PROVIDER_TYPE: 'openai',
        COPILOT_PROVIDER_BASE_URL: `${place.model}/v1`,
        COPILOT_PROVIDER_API_KEY: `\${secret:${MADE_UP_KEY}}`,
        COPILOT_MODEL: MODEL,
      }),
    settings: async () => `binary: ${FY_REAL_COPILOT}\npermissionMode: auto\n`,
  });

if (FY_DSH_NODE !== undefined && FY_DSH_ENTRY !== undefined)
  agents.push({
    name: 'dsh',
    // By dsh's own rules a command that stays in the project asks nobody.
    asks: false,
    // dsh hands its shell no variable with KEY, PASSWORD, SECRET or TOKEN in its name, so FY_SESSION_TOKEN is not there.
    speaks: false,
    // A DeepSeek login has no half of dsh's own: dsh is handed the key of the Claude half.
    login: () => keyed(undefined, {}, 'deepseek', 'https://api.deepseek.com/anthropic'),
    settings: async place => {
      // Its file name is `node`: dsh's plugin may start no other program, and it stays off the PATH in a folder of its own.
      const node = path.join(place.bin, 'dsh', 'node');
      await mkdir(path.dirname(node), { recursive: true });
      return [
        `node: ${await inFront(node, [`export DEEPSEEK_BASE_URL='${place.model}'`], FY_DSH_NODE)}`,
        `entry: ${FY_DSH_ENTRY}`,
        'permissionMode: auto',
        '',
      ].join('\n');
    },
  });

describe.skipIf(agents.length === 0)('agents of other makers, their real programs', () => goesOn(agents, [MODEL]));
