import { describe, expect, it } from 'bun:test';
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import type { InstructionsFile, RuntimeId, RuntimeLayers } from '../../../contract/index.ts';
import { AUTONOMOUS_INSTRUCTIONS } from '../../../daemon/lib/account/builtin-autonomous.ts';
import {
  MISSING_RULES_ID,
  profileInstructionId,
  profileInstructionParts,
} from '../../../daemon/lib/profile-instructions.ts';

type Spec = Parameters<LaunchPartSource['parts']>[0];

const layersOf = (instructions: readonly string[]): RuntimeLayers => ({
  runtime: 'r' as RuntimeId,
  profile: 'person',
  mcp: [],
  skills: [],
  instructions,
});

function sourceOf(
  instructions: readonly string[] | 'broken' | 'unknown',
  files: Readonly<Record<string, InstructionsFile>>,
) {
  const warned: string[] = [];
  const source = profileInstructionParts({
    layers: async () => {
      if (instructions === 'broken') throw new Error('profile person names the base profile nowhere');
      return instructions === 'unknown' ? undefined : layersOf(instructions);
    },
    items: () => new Map(Object.entries(files)),
    warn: sentence => warned.push(sentence),
  });
  const ask = async (harness: string, runtime: string | null = 'r'): Promise<readonly LaunchPart[]> =>
    await source.parts({ harness, ...(runtime === null ? {} : { runtime }) } as unknown as Spec);
  return { ask, warned };
}

const texts = (parts: readonly LaunchPart[]): string[] =>
  parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : []));

describe('profile instruction parts', () => {
  it('give one part per item, in the profile order, with the text as written', async () => {
    const { ask } = sourceOf(['b', 'a'], {
      a: { text: 'Alpha ${secret:NAME}\n' },
      b: { text: '  Bravo  ' },
    });

    const parts = await ask('claude-code');

    expect(parts).toEqual([
      { kind: 'instruction', id: profileInstructionId('b'), text: 'Bravo' },
      { kind: 'instruction', id: profileInstructionId('a'), text: 'Alpha ${secret:NAME}' },
    ]);
  });

  it('give nothing for a launch with no runtime or a runtime nobody knows', async () => {
    expect(await sourceOf(['a'], { a: { text: 'A' } }).ask('claude-code', null)).toEqual([]);
    expect(await sourceOf('unknown', {}).ask('claude-code')).toEqual([]);
  });

  it('send a generic item to every harness and a harness item only to its own', async () => {
    const files = {
      generic: { text: 'Generic' },
      claude: { text: 'Claude only', harness: 'claude' },
      codex: { text: 'Codex only', harness: 'codex' },
    };
    const { ask } = sourceOf(['generic', 'claude', 'codex'], files);

    expect(texts(await ask('claude-code'))).toEqual(['Generic', 'Claude only']);
    expect(texts(await ask('codex'))).toEqual(['Generic', 'Codex only']);
    // The built-in agent and every harness Runtimes has no word for get the generic items only.
    expect(texts(await ask('ferretry-harness'))).toEqual(['Generic']);
    expect(texts(await ask('opencode'))).toEqual(['Generic']);
  });

  it('put one copy of a text that two items hold', async () => {
    const { ask } = sourceOf(['one', 'mid', 'two'], {
      one: { text: 'Never skip the tests.' },
      mid: { text: 'Haiku time.' },
      two: { text: 'Never skip the tests.\n' },
    });

    expect(texts(await ask('claude-code'))).toEqual(['Haiku time.', 'Never skip the tests.']);
  });

  it('carry the built-in text when no item of its name was written, and the person item when one was', async () => {
    expect(texts(await sourceOf(['ferretry-work-alone'], {}).ask('codex'))).toEqual([AUTONOMOUS_INSTRUCTIONS.trim()]);
    expect(
      texts(await sourceOf(['ferretry-work-alone'], { 'ferretry-work-alone': { text: 'Mine.' } }).ask('codex')),
    ).toEqual(['Mine.']);
  });

  it('say in words which rules are missing, and still give the rest', async () => {
    const { ask, warned } = sourceOf(['a', 'ghost'], { a: { text: 'A' } });

    const parts = await ask('claude-code');

    expect(parts.map(part => (part.kind === 'instruction' ? part.id : part.kind))).toEqual([
      profileInstructionId('a'),
      MISSING_RULES_ID,
    ]);
    const missing = texts(parts)[1] ?? '';
    expect(missing).toContain('instructions/ghost');
    expect(missing).toContain('could not read');
    expect(warned).toHaveLength(1);
  });

  it('follow a runtime that was renamed: a launch that still names the former one gets the current profile', async () => {
    const source = profileInstructionParts({
      layers: async runtime => (runtime === 'play' ? layersOf(['a']) : undefined),
      currentName: async runtime => (runtime === 'work' ? 'play' : undefined),
      items: () => new Map([['a', { text: 'A' }]]),
      warn: () => {},
    });

    const parts = await source.parts({ harness: 'claude-code', runtime: 'work' } as unknown as Spec);

    expect(texts(parts)).toEqual(['A']);
  });

  it('give nothing for an unknown runtime whose current name is unknown, the same, or unreadable', async () => {
    const make = (currentName: (runtime: string) => Promise<string | undefined>) =>
      profileInstructionParts({
        layers: async () => undefined,
        currentName,
        items: () => new Map(),
        warn: () => {},
      });
    const spec = { harness: 'claude-code', runtime: 'work' } as unknown as Spec;

    expect(await make(async () => undefined).parts(spec)).toEqual([]);
    expect(await make(async runtime => runtime).parts(spec)).toEqual([]);
    expect(
      await make(async () => {
        throw new Error('down');
      }).parts(spec),
    ).toEqual([]);
  });

  it("say the profile could not be read when the renamed runtime's own profile is broken", async () => {
    const warned: string[] = [];
    const source = profileInstructionParts({
      layers: async runtime => {
        if (runtime === 'play') throw new Error('broken');
        return undefined;
      },
      currentName: async () => 'play',
      items: () => new Map(),
      warn: line => warned.push(line),
    });

    const parts = await source.parts({ harness: 'claude-code', runtime: 'work' } as unknown as Spec);

    expect(parts.map(part => (part.kind === 'instruction' ? part.id : part.kind))).toEqual(['profile:rules-missing']);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('play');
  });

  it('say that the whole profile could not be read when its stack is broken', async () => {
    const { ask, warned } = sourceOf('broken', {});

    const parts = await ask('claude-code');

    expect(parts.map(part => (part.kind === 'instruction' ? part.id : part.kind))).toEqual([MISSING_RULES_ID]);
    expect(texts(parts)[0]).toContain('could not read the profile of runtime r');
    expect(warned).toHaveLength(1);
    // The sentence names the runtime, never the error text.
    expect(texts(parts)[0]).not.toContain('nowhere');
  });
});
