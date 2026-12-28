import { describe, expect, test } from 'bun:test';
import {
  type LoginFile,
  restingHalfSentence,
  restingHalves,
  withoutRestingHalves,
  withRestingKeysTakenOut,
} from '../../contract/index.ts';
import { sampleLogin } from '../../contract/testing/index.ts';
import { deriveLoginChange, LoginChangeRefusal } from '../../daemon/lib/changes/derive.ts';
import { kindOf, loginKinds } from '../../daemon/lib/kinds.ts';
import { builtInPresets } from '../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset, halvesLeftOut } from '../../daemon/lib/presets/login.ts';
import { environmentTemplates } from '../../daemon/lib/profile-templates.ts';
import { planProvider, plannable } from '../../daemon/lib/provider-plan/index.ts';
import { harnessKey } from '../../daemon/lib/shared/harness.ts';
import { filledEnv } from '../support/preset-env.ts';

/**
 * THE HALF NOBODY TYPED: a login's Claude, Codex or Copilot half that still stands at the maker (or at its tool's own default) while
 * another address was typed for one tool. It is not started and gets no key; a key of its own is the way out; the file never changes.
 * Invented keys and addresses; nothing is started.
 */
const GATEWAY = 'https://gateway.example.com/anthropic';
type File = Record<string, any>;

const presetOf = (id: string) => {
  const preset = builtInPresets().find(entry => entry.id === id);
  if (preset === undefined) throw new Error(`no preset ${id}`);
  return preset;
};
/** The login Add login makes, as its file. */
const made = (id: string): File => {
  const login = credentialFromPreset(presetOf(id), { env: filledEnv(presetOf(id)) });
  return { ...structuredClone(login), harness: harnessKey(login.harness) };
};
const claudeAt = (file: File, address: string): File => ({
  ...file,
  claude: { ...file.claude, env: { ...file.claude.env, ANTHROPIC_BASE_URL: address } },
});
const codexAt = (file: File, address: string): File => ({
  ...file,
  codex: { ...file.codex, codexProvider: { ...file.codex.codexProvider, baseUrl: address } },
});
const resting = (file: File): readonly string[] => restingHalves(file);

const launchEnv = async (file: File, tool: string): Promise<Readonly<Record<string, string>>> => {
  const refuse = async (): Promise<never> => {
    throw new Error('must not sign in');
  };
  const kinds = loginKinds({
    files: () => new Map([['x', file as LoginFile]]),
    clock: { sleep: async () => undefined },
    view: async id => sampleLogin(id),
    check: async id => sampleLogin(id),
    launchStore: async () => ({ kind: 'none' }),
    shareCredential: async () => undefined,
    credentialProblem: async () => undefined,
    startSignIn: refuse,
    signInStatus: refuse,
  });
  const kind = (['api-key', 'proxy', 'endpoint'] as const).find(key => kindOf(file as LoginFile) === key);
  if (kind === undefined) throw new Error('not a key login');
  return await kinds[kind].env('x', tool);
};

/** The makers whose login has a Claude and a Codex half. */
const TWO = ['deepseek', 'kimi', 'minimax', 'openrouter'] as const;
const MAKER = { deepseek: 'DeepSeek', kimi: 'Kimi', minimax: 'MiniMax', openrouter: 'OpenRouter' } as const;

describe('which half rests', () => {
  test('none of any built-in login as Add login makes it', () => {
    for (const preset of builtInPresets()) {
      if (preset.unavailable !== undefined) continue;
      expect(resting(made(preset.id)), preset.id).toEqual([]);
    }
  });

  for (const id of TWO)
    test(`${id}: another address for one tool rests the other tools, whatever the address looks like`, () => {
      for (const address of [
        GATEWAY,
        '${secret:WHERE}',
        'https://name:word@gateway.example.com',
        'http://127.0.0.1:8080',
      ]) {
        expect(resting(claudeAt(made(id), address)), address).toEqual(['codex']);
        expect(resting(codexAt(made(id), address)), address).toEqual(['claude']);
      }
      // Both typed: both start, as before.
      expect(resting(codexAt(claudeAt(made(id), GATEWAY), 'https://gateway.example.com/v1'))).toEqual([]);
    });

  test('the maker’s other own host is at home', () => {
    expect(resting(claudeAt(made('kimi'), 'https://api.moonshot.cn/anthropic'))).toEqual([]);
    expect(resting(claudeAt(made('minimax'), 'https://api.minimaxi.com/anthropic'))).toEqual([]);
  });

  test('GitHub Copilot’s half rests like the others, and is the one that starts when its address was typed', () => {
    expect(resting(claudeAt(made('zai-glm'), GATEWAY))).toEqual(['copilot']);
    const zai = made('zai-glm');
    const copilot = { env: { ...zai.copilot.env, COPILOT_PROVIDER_BASE_URL: GATEWAY } };
    expect(resting({ ...zai, copilot })).toEqual(['claude']);
  });

  test('an address and a key on top count for every half', () => {
    const { claude, codex } = made('deepseek');
    const { ANTHROPIC_BASE_URL: _own, ...claudeKeys } = claude.env;
    const top = { ...made('deepseek'), env: { ANTHROPIC_BASE_URL: GATEWAY }, claude: { env: claudeKeys } };
    expect(resting(top)).toEqual(['codex']);
    // The key on top, the address in the half.
    const shared = {
      ...made('deepseek'),
      env: { ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}', DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
      claude: { env: { ANTHROPIC_BASE_URL: GATEWAY } },
      codex: { env: {}, codexProvider: codex.codexProvider },
    };
    expect(resting(shared)).toEqual(['codex']);
    // A Copilot half beside a login of one tool, which keeps its variables on top.
    const zai = made('zai-glm');
    const flat = { ...zai, claude: undefined, env: { ...zai.claude.env, ANTHROPIC_BASE_URL: GATEWAY } };
    expect(resting(flat)).toEqual(['copilot']);
  });

  test('a half with no address written is judged at the address its tool then uses', () => {
    const { ANTHROPIC_BASE_URL: _own, ...keys } = made('deepseek').claude.env;
    // Claude Code would ask Anthropic, Codex OpenAI: neither is DeepSeek nor an address of the login.
    expect(resting({ ...made('deepseek'), claude: { env: keys } })).toEqual(['claude']);
    // Codex without a provider sends the key of its own variable, and no other one.
    const codex = { env: { OPENAI_API_KEY: '${secret:DEEPSEEK_API_KEY}' } };
    expect(resting({ ...made('deepseek'), codex })).toEqual(['codex']);
    expect(resting({ ...made('deepseek'), codex: { env: made('deepseek').codex.env } })).toEqual([]);
    // With an address in its own variable it goes there.
    const own = { env: { ...codex.env, OPENAI_BASE_URL: 'https://api.deepseek.com/v1' } };
    expect(resting({ ...made('deepseek'), codex: own })).toEqual([]);
    const { COPILOT_PROVIDER_BASE_URL: _base, ...copilot } = made('zai-glm').copilot.env;
    expect(resting({ ...made('zai-glm'), copilot: { env: copilot } })).toEqual(['copilot']);
  });

  test('a stray address rests the others, never the tool it was written for', () => {
    const own = made('zai-glm');
    const stray = { ...own, claude: { env: { ...own.claude.env, OPENAI_BASE_URL: GATEWAY } } };
    expect(resting(stray)).toEqual(['copilot']);
    expect(resting({ ...own, env: { ANTHROPIC_BASE_URL: GATEWAY } })).toEqual(['copilot']);
  });

  test('a key of its own is a choice; one that is also used elsewhere is not; no key at all is nothing to keep back', () => {
    const moved = claudeAt(made('deepseek'), GATEWAY);
    const codexWith = (key: string): File => ({
      ...moved,
      codex: { ...moved.codex, env: { DEEPSEEK_API_KEY: key } },
    });
    expect(resting(codexWith('${secret:MY_OWN_KEY}'))).toEqual([]);
    expect(resting(codexWith('${secret:MY_OWN_KEY}${secret:DEEPSEEK_API_KEY}'))).toEqual(['codex']);
    expect(resting(codexWith(''))).toEqual([]);
    // A token on top for the commands a ferret runs is no tool's key: the way out stays open.
    const top = { GITHUB_TOKEN: '${secret:GITHUB_TOKEN}', DATABASE_URL: '${secret:DATABASE_URL}' };
    expect(resting({ ...codexWith('${secret:MY_OWN_KEY}'), env: top })).toEqual([]);
    expect(resting({ ...codexWith('${secret:DEEPSEEK_API_KEY}'), env: top })).toEqual(['codex']);
    // The key two tools share, which never went to the third one's address, is no reason either.
    const zai = made('zai-glm');
    const third = {
      env: {
        ...zai.copilot.env,
        COPILOT_PROVIDER_BASE_URL: GATEWAY,
        COPILOT_PROVIDER_API_KEY: '${secret:MY_OWN_KEY}',
      },
    };
    expect(resting({ ...made('deepseek'), copilot: third })).toEqual([]);
  });

  test('only a name a tool or the maker reads is an address of the login', () => {
    for (const id of [...TWO, 'zai-glm']) {
      for (const [name, value] of [
        ['DATABASE_URL', 'postgres://db.example.com/app'],
        ['DATABASE_URL', '${secret:DATABASE_URL}'],
        ['JIRA_BASE_URL', 'https://jira.example.com'],
        ['JIRA_BASE_URL', '${secret:JIRA}'],
        ['GITHUB_API_BASE', 'https://github.example.com/api'],
        ['SENTRY_URL', 'https://sentry.example.com'],
      ] as const) {
        const file = made(id);
        expect(resting({ ...file, env: { [name]: value } }), `${id} ${name} on top`).toEqual([]);
        const inHalf = { ...file, claude: { env: { ...file.claude.env, [name]: value } } };
        expect(resting(inHalf), `${id} ${name} in the half`).toEqual([]);
      }
    }
    // The maker's own name on top speaks for every tool that shares the key, never for a key of its own.
    const own: File = { ...made('deepseek'), env: { DEEPSEEK_BASE_URL: GATEWAY } };
    expect(resting(own)).toEqual(['claude', 'codex']);
    expect(resting({ ...own, codex: { ...own.codex, env: { DEEPSEEK_API_KEY: '${secret:MY_OWN_KEY}' } } })).toEqual([]);
  });

  test('Codex with a provider’s address reads no other one', () => {
    const file = made('deepseek');
    const typed = { ...file, codex: { ...file.codex, env: { ...file.codex.env, OPENAI_BASE_URL: GATEWAY } } };
    expect(resting(typed)).toEqual([]);
    expect(resting({ ...file, env: { OPENAI_BASE_URL: GATEWAY } })).toEqual([]);
    expect(resting(codexAt(typed, GATEWAY))).toEqual(['claude']);
  });

  test('Claude Code with a cloud’s switch goes to that cloud, not to its default', () => {
    const key = '${secret:AWS_BEARER_TOKEN_BEDROCK}';
    const bedrock = {
      preset: 'amazon-bedrock-api-key',
      env: { AWS_BEARER_TOKEN_BEDROCK: key },
      claude: { env: { CLAUDE_CODE_USE_BEDROCK: '1' } },
      codex: {
        env: { OPENAI_API_KEY: key },
        codexProvider: { id: 'x', baseUrl: 'https://bedrock-runtime.us-west-2.amazonaws.com/v1' },
      },
    };
    expect(resting(bedrock)).toEqual([]);
    // A switch that is off, or one that names no cloud: Claude Code would ask Anthropic.
    for (const off of ['', '0', 'false', 'enabled'])
      expect(resting({ ...bedrock, claude: { env: { CLAUDE_CODE_USE_BEDROCK: off } } }), off).toEqual(['claude']);
    expect(resting({ ...bedrock, claude: { env: { CLAUDE_CODE_USE_GATEWAY: '1' } } })).toEqual(['claude']);
    const gateway = { ANTHROPIC_BEDROCK_BASE_URL: GATEWAY, CLAUDE_CODE_USE_BEDROCK: '1' };
    expect(
      resting({
        ...bedrock,
        codex: { env: { OPENAI_API_KEY: key, OPENAI_BASE_URL: bedrock.codex.codexProvider.baseUrl } },
        claude: { env: gateway },
      }),
    ).toEqual(['codex']);
  });

  test('a login of no preset, or of a preset that is no maker, is as before', () => {
    const { preset: _preset, ...none } = claudeAt(made('deepseek'), GATEWAY);
    expect(resting(none)).toEqual([]);
    expect(resting({ ...none, preset: 'custom-gateway' })).toEqual([]);
    expect(resting({ preset: 'deepseek', env: { ANTHROPIC_BASE_URL: GATEWAY } })).toEqual([]);
  });
});

describe('what a half that rests is given', () => {
  test('no key and one sentence at the start; the tool whose address was typed starts as before; the file never changes', async () => {
    for (const id of TWO) {
      const file = claudeAt(made(id), GATEWAY);
      const before = structuredClone(file);
      const sentence = `Codex uses ${MAKER[id]}'s own address, this login uses another one, so it gets no key. To use it there too, give its part a key of its own.`;
      expect(restingHalfSentence(file, 'codex')).toBe(sentence);
      await expect(launchEnv(file, 'codex')).rejects.toThrow(sentence);
      expect(await launchEnv(file, 'claude-code')).toMatchObject({ ANTHROPIC_BASE_URL: GATEWAY });
      expect(file).toEqual(before);
    }
    const zai = claudeAt(made('zai-glm'), GATEWAY);
    await expect(launchEnv(zai, 'copilot')).rejects.toThrow("GitHub Copilot uses Z.ai's own address");
    await expect(launchEnv(codexAt(made('kimi'), GATEWAY), 'claude-code')).rejects.toThrow('Claude Code uses Kimi');
  });

  test('a person’s own wrapper and the model lists are made without its key, also one that stands on top', () => {
    const templateOf = (file: File) => environmentTemplates(new Map([['x', file as LoginFile]]), () => 'valid')[0];
    const moved = claudeAt(made('deepseek'), GATEWAY);
    expect(templateOf(moved)).toMatchObject({
      claude: { env: { ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}' } },
      codex: { env: { DEEPSEEK_API_KEY: '' }, codexProvider: moved.codex.codexProvider },
    });
    expect(templateOf({ ...moved, env: { SHARED_API_KEY: '${secret:DEEPSEEK_API_KEY}' } })).toMatchObject({
      codex: { env: { DEEPSEEK_API_KEY: '', SHARED_API_KEY: '' } },
    });
    // The variables of other programs stay as they are; a tool half that does not start is not in it.
    const command = { DATABASE_URL: '${secret:DATABASE_URL}' };
    expect(templateOf({ ...moved, env: command })).toMatchObject({
      env: command,
      codex: { env: { DEEPSEEK_API_KEY: '' } },
    });
    const zai = templateOf(claudeAt(made('zai-glm'), GATEWAY));
    expect(zai).not.toHaveProperty('copilot');
    expect(zai).not.toHaveProperty('opencode');
    // Nothing rests: the very same login.
    const own = made('deepseek');
    expect(withRestingKeysTakenOut(own)).toBe(own);
    expect(withoutRestingHalves(own)).toBe(own);
  });

  test('the built-in agent uses the half that was typed', async () => {
    const file = codexAt(made('deepseek'), 'https://gateway.example.com/v1');
    const plan = planProvider('x', plannable(file as LoginFile) as never);
    expect(plan).toMatchObject({
      ok: true,
      value: { wire: 'openai-responses', baseUrl: 'https://gateway.example.com/v1' },
    });
    const given = await launchEnv(file, 'ferretry-free');
    expect(Object.keys(given)).toEqual(Object.keys(file.codex.env));
  });
});

describe('a new login with another address', () => {
  const facts = { machineName: 'this machine', presets: builtInPresets(), usedBy: () => [] };
  const add = (id: string, env: Record<string, string>, extra: File = {}) =>
    deriveLoginChange(
      new Map(),
      {
        kind: 'login.add',
        id: 'x',
        harness: 'claude-code',
        store: 'environment',
        preset: id,
        env: { ...filledEnv(presetOf(id)), ...env },
        ...extra,
      } as never,
      facts,
    );

  test('has the half of the tool it was typed for alone, and says so', () => {
    for (const id of [...TWO, 'zai-glm']) {
      const edit = add(id, { ANTHROPIC_BASE_URL: GATEWAY });
      const patch = (edit.writes[0] as { patch: File }).patch;
      expect(
        Object.keys(patch).filter(key => ['claude', 'codex', 'copilot', 'opencode'].includes(key)),
        id,
      ).toEqual([]);
      expect(patch.env.ANTHROPIC_BASE_URL).toBe(GATEWAY);
      expect(edit.consequences).toContain('Another address: this login works with Claude Code only.');
    }
  });

  test('Copilot’s address alone makes Copilot’s half alone', () => {
    const env = { ...filledEnv(presetOf('zai-glm')), COPILOT_PROVIDER_BASE_URL: GATEWAY };
    expect(halvesLeftOut(presetOf('zai-glm'), { env })).toEqual(['claude']);
    const login = credentialFromPreset(presetOf('zai-glm'), { env });
    expect(login.claude).toBeUndefined();
    expect(login.copilot?.env.COPILOT_PROVIDER_BASE_URL).toBe(GATEWAY);
  });

  test('a half asked for by name is refused with the sentence; the maker’s own address makes every half', () => {
    const ask = (env: Record<string, string>) => () => add('kimi', env, { halves: ['claude-code', 'codex'] });
    expect(ask({ ANTHROPIC_BASE_URL: GATEWAY })).toThrow(LoginChangeRefusal);
    expect(ask({ ANTHROPIC_BASE_URL: GATEWAY })).toThrow("Codex uses Kimi's own address");
    const patch = (ask({})().writes[0] as { patch: File }).patch;
    expect(Object.keys(patch)).toEqual(expect.arrayContaining(['claude', 'codex']));
  });
});
