/**
 * The Test of ONE tool, through the service and the real plan, for every built-in maker with a part for more than one tool: a tool that
 * gets no key from the login sends none, wherever the other address stands, and the answer is the sentence that says why. Whether it
 * gets one is a question to the WHOLE login; its part alone would look as if it stood at the maker. Invented addresses; nothing is sent.
 */
import { describe, expect, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  ADDRESS_VARIABLE,
  type AddressedHalf,
  AddressedHalfSchema,
  LoginFileSchema,
  restingHalfSentence,
  restingHalves,
} from '../../../contract/index.ts';
import { FleetCredentialsService } from '../../../daemon/lib/credentials/credentials-service.ts';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import { credentialFromPreset } from '../../../daemon/lib/presets/login.ts';
import type { ProviderProbePlan } from '../../../daemon/lib/provider-probe/plan.ts';
import { ProviderProbeService } from '../../../daemon/lib/provider-probe/service.ts';
import { credentialOf } from '../../../daemon/lib/shared/credential.ts';
import { harnessKey } from '../../../daemon/lib/shared/harness.ts';
import { filledEnv } from '../../support/preset-env.ts';

// biome-ignore lint/suspicious/noExplicitAny: a login file as a person would edit it
type File = Record<string, any>;
const GATEWAY = 'https://gateway.example.com/v1';
const HALVES = AddressedHalfSchema.options;
const MAKERS = ['deepseek', 'kimi', 'minimax', 'openrouter', 'zai-glm'] as const;

const made = (id: string): File => {
  const preset = builtInPresets().find(entry => entry.id === id);
  if (preset === undefined) throw new Error(`no preset ${id}`);
  const login = credentialFromPreset(preset, { env: filledEnv(preset) });
  return { ...structuredClone(login), harness: harnessKey(login.harness) };
};

/** The login with one tool's address elsewhere: in the tool's own part, or on top, where the part names none or still names its own. */
const PLACES = ['in its part', 'on top', 'on top of its own'] as const;
const elsewhere = (file: File, tool: AddressedHalf, place: (typeof PLACES)[number]): File => {
  const part = structuredClone(file[tool]) as File;
  const name = ADDRESS_VARIABLE[tool];
  if (place === 'in its part') {
    if (part.codexProvider !== undefined) part.codexProvider.baseUrl = GATEWAY;
    else part.env = { ...part.env, [name]: GATEWAY };
    return { ...file, [tool]: part };
  }
  if (place === 'on top') delete part.env[name];
  return { ...file, env: { ...file.env, [name]: GATEWAY }, [tool]: part };
};

const ask = async (file: File, half: AddressedHalf) => {
  const sent: ProviderProbePlan[] = [];
  const probe = new ProviderProbeService({
    probe: {
      probe: async (plan: ProviderProbePlan) => {
        sent.push(plan);
        return { kind: 'completion', payload: {} } as never;
      },
    },
    clock: { monotonicMs: () => 1, now: () => '2026-12-28T08:00:00.000Z' as Instant, pause: async () => {} },
  });
  const credential = credentialOf(LoginFileSchema.parse(file));
  const service = new FleetCredentialsService({
    catalog: { entry: async () => ({ id: 'one', credential }) },
    environment: {
      presets: async () => builtInPresets(),
      test: async (subject: never, consent: never) => await probe.test(subject, consent),
    },
  } as never);
  const answer = await service.test('one', { allowInference: true, half }, {
    decide: () => ({ allowed: true }),
  } as never);
  return { answer, sent };
};

describe('the Test of one tool of a login', () => {
  for (const id of MAKERS)
    it(`${id}: a tool that gets no key sends none, whichever tool goes elsewhere and wherever that stands`, async () => {
      const file = made(id);
      const tools = HALVES.filter(half => file[half] !== undefined);
      let asked = 0;
      for (const tool of tools)
        for (const place of PLACES) {
          const moved = elsewhere(file, tool, place);
          for (const half of restingHalves(moved as never)) {
            asked += 1;
            const { answer, sent } = await ask(moved, half);
            expect(sent, `${tool} ${place}, ${half}`).toEqual([]);
            expect(answer, `${tool} ${place}, ${half}`).toMatchObject({
              code: 'not_testable',
              message: restingHalfSentence(moved as never, half),
              spent: 'nothing',
            });
          }
          // The tool that goes elsewhere is not asked at the maker either. A name on top moves no tool whose part names its own address.
          if (place === 'in its part' || (place === 'on top' && file[tool].codexProvider === undefined))
            expect((await ask(moved, tool)).sent, `${tool} ${place}`).toEqual([]);
        }
      expect(asked).toBeGreaterThanOrEqual(3);
      // As it was made, each tool is asked at the maker: the row can tell the two apart.
      for (const half of tools) expect((await ask(file, half)).sent.length, half).toBeGreaterThan(0);
    });

  it('a login without a part for that tool is refused', async () => {
    await expect(ask(made('deepseek'), 'copilot')).rejects.toThrow('This login has no part for that tool.');
  });

  it('a tool with a key of its own is asked with that key alone', async () => {
    const moved = elsewhere(made('deepseek'), 'claude', 'in its part');
    const codex = { ...moved.codex, env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY_2}' } };
    const { answer, sent } = await ask({ ...moved, codex }, 'codex');
    expect(answer.code).toBe('ok');
    expect(sent).toMatchObject([{ secretName: 'DEEPSEEK_API_KEY_2', hosts: ['api.deepseek.com'] }]);
  });
});
