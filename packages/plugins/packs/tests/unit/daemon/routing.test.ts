import { describe, it } from 'bun:test';
import { MAX_ROUTING_PROMPT_CHARS, RoutingPromptSchema } from '../../../contract/index.ts';
import { modelVocabulary, namedModels, promptBans } from '../../../contract/mentions.ts';
import type { Instant } from '@ferretry/std';
import { SHIPPED_MODEL_CATALOGS } from '@ferretry/plugin-logins/contract/testing';
import should from 'should';
import {
  cut,
  defaultPrompt,
  effectiveRouting,
  fleetModels,
  PROVIDER_PREFERENCE,
  ROUTING_LINE_PREFIX,
  routingLine,
} from '../../../daemon/lib/routing.ts';
import type { ModelCatalogView } from '../../../daemon/lib/catalog.ts';
import { catalog, choice, entry, runtime } from './support.ts';

const ANTHROPIC = catalog('anthropic', 'Anthropic', {
  claude: [
    entry('opus', 'Opus', 'best', { efforts: ['low', 'high', 'max'], context: 1_000_000 }),
    entry('sonnet', 'Sonnet', 'balanced', { context: 200_000 }),
    entry('haiku', 'Haiku', 'fast', { efforts: ['low', 'medium'] }),
  ],
});
const OPENAI = catalog('openai', 'OpenAI', {
  codex: [
    entry('gpt-5', 'GPT-5', 'best', { efforts: ['minimal', 'xhigh'] }),
    entry('gpt-mid', 'GPT Mid', 'balanced'),
    entry('gpt-mini', 'GPT Mini', 'fast'),
  ],
});
const GATEWAY = catalog('gateway', 'A Gateway', {
  claude: [entry('gw-opus', 'Opus', 'best', { efforts: ['high'] }), entry('gw-own', 'Gateway Own', 'best')],
});
const ALL = [GATEWAY, OPENAI, ANTHROPIC];

describe('fleetModels', () => {
  it('should list every catalog entry in provider preference order, with the runtimes here that run each', () => {
    // Arrange
    const here = [
      runtime('claude-main', { catalogId: 'anthropic', choices: [choice('opus', 'Opus'), choice('sonnet', 'Sonnet')] }),
      runtime('codex-main', { harness: 'codex', catalogId: 'openai', choices: [choice('gpt-5', 'GPT-5')] }),
    ];

    // Act
    const models = fleetModels(ALL, here);

    // Assert
    should(models.map(model => `${model.provider}/${model.id}`)).deepEqual([
      'anthropic/opus',
      'anthropic/sonnet',
      'anthropic/haiku',
      'openai/gpt-5',
      'openai/gpt-mid',
      'openai/gpt-mini',
      'gateway/gw-opus',
      'gateway/gw-own',
    ]);
    should(models.find(model => model.id === 'opus')?.runtimes).deepEqual(['claude-main']);
    should(models.find(model => model.id === 'gpt-5')?.runtimes).deepEqual(['codex-main']);
    should(models.find(model => model.id === 'haiku')?.runtimes).deepEqual([]);
    should(models.find(model => model.id === 'opus')).not.have.property('description');
    should(PROVIDER_PREFERENCE[0]).equal('anthropic');
  });
});

describe('defaultPrompt', () => {
  it('should name the balanced tier first for everyday work (the one --auto takes first), then the strongest at high for a review with another family second, at its highest for planning, and fast for chores', () => {
    // Act
    const prompt = defaultPrompt(fleetModels(ALL, []), 'fy');

    // Assert
    should(prompt).equal(
      [
        "Pick each sub-task's model by the kind of work:",
        '- Everyday coding: sonnet, then gpt-mid.',
        '- Review and checking: opus at high, more when the owner asks for it; for a second opinion from another family, gpt-5 at xhigh.',
        '- Planning and the hardest or most critical code: opus at max.',
        '- Mechanical chores and bulk edits: haiku at low.',
        'Prefer a login with quota left. When a model is refused, take the next one named here.',
      ].join('\n'),
    );
    should(RoutingPromptSchema.safeParse(prompt).success).be.true();
  });

  it('should give each model it names the effort of its review first, and rule none of them out', () => {
    // Arrange
    const models = fleetModels(ALL, []);
    const prompt = defaultPrompt(models, 'fy');

    // Act: read as `fy recommend` and `fy new --auto` read it, whose start command a ferret copies.
    const named = namedModels(prompt, modelVocabulary(models));
    const bans = promptBans(prompt, modelVocabulary(models));

    // Assert
    should(
      named.map(entry => `${entry.model.id} ${entry.effort ?? '-'} ${String(entry.forbidden ?? false)}`),
    ).deepEqual(['sonnet - false', 'gpt-mid - false', 'opus high false', 'gpt-5 xhigh false', 'haiku low false']);
    should([bans.models, bans.families, bans.unknown, bans.askFirst, bans.askFirstFamilies]).deepEqual([
      [],
      [],
      [],
      [],
      [],
    ]);
  });

  it('should prefer a model a runtime here runs over a better-placed one nothing here runs', () => {
    // Arrange
    const here = [
      runtime('codex-main', { harness: 'codex', catalogId: 'openai', choices: [choice('gpt-5', 'GPT-5')] }),
    ];

    // Act
    const prompt = defaultPrompt(fleetModels(ALL, here), 'fy');

    // Assert
    should(prompt).containEql('checking: gpt-5 at xhigh; for a second opinion from another family, opus at high.');
    should(prompt).containEql('critical code: gpt-5 at xhigh.');
  });

  it('should keep another family as the everyday fallback when a second Sonnet version is listed', () => {
    // Arrange
    const anthropic = catalog('anthropic', 'Anthropic', {
      claude: [
        entry('claude-opus-5-6', 'Opus 5.6', 'best'),
        entry('claude-sonnet-5-5', 'Sonnet 5.5', 'balanced'),
        entry('claude-sonnet-5-6', 'Sonnet 5.6', 'balanced'),
      ],
    });

    // Act
    const prompt = defaultPrompt(fleetModels([anthropic, OPENAI], []), 'fy');

    // Assert
    should(prompt).containEql('Everyday coding: claude-sonnet-5-5, then gpt-mid.');
    should(prompt).not.containEql('claude-sonnet-5-6');
  });

  // The shipped catalogs (built-ins.json), not fixtures: Sonnet 5.6 is listed but must never be named as a second
  // everyday model, on any provider that resells it.
  it.each([
    'anthropic',
    'amazon-bedrock',
    'google-vertex',
    'vercel-ai-gateway',
    'gateway',
    'bedrock-mantle',
    'microsoft-foundry',
    'openrouter',
  ])('should keep Sonnet 5.6 out of default routing with a real %s runtime', provider => {
    // Arrange
    const catalogs: readonly ModelCatalogView[] = SHIPPED_MODEL_CATALOGS;
    const selected = catalogs.find(shipped => shipped.id === provider) as ModelCatalogView;
    const anthropic = catalogs.find(shipped => shipped.id === 'anthropic') as ModelCatalogView;
    const on = (shipped: ModelCatalogView) =>
      runtime(shipped.id, {
        catalogId: shipped.id,
        choices: (shipped.claude ?? []).map(model => choice(model.id, model.label)),
      });
    const cases = [[], [on(selected)], [on(selected), on(anthropic)]];

    for (const here of cases) {
      // Act
      const prompt = defaultPrompt(fleetModels(catalogs, here), 'fy');
      const everyday = prompt.split('\n').find(line => line.startsWith('- Everyday coding:')) as string;

      // Assert
      should(everyday).not.match(/sonnet-5[-.]6/u);
      should(prompt).not.match(/sonnet-5[-.]6/u);
    }
  });

  it('should leave out a tier no catalog lists, and say so when there is nothing at all', () => {
    // Arrange
    const bestOnly = catalog('anthropic', 'Anthropic', { claude: [entry('opus', 'Opus', 'best')] });

    // Act
    const some = defaultPrompt(fleetModels([bestOnly], []), 'fy');
    const none = defaultPrompt([], 'zz');

    // Assert
    should(some).containEql('checking: opus.');
    should(some).containEql('critical code: opus.');
    should(some).not.containEql('Everyday');
    should(some).not.containEql('chores');
    should(none).containEql('`zz recommend` shows what can run.');
  });
});

describe('effectiveRouting', () => {
  it("should be the file's prompt, with where an accepted clean-up came from", () => {
    // Arrange
    const suggested = {
      by: 'opus',
      via: 'claude-main',
      at: '2026-10-22T00:00:00Z' as Instant,
      acceptedAt: '2026-10-22T01:00:00Z' as Instant,
    };

    // Act
    const actual = effectiveRouting({ prompt: 'Everything on opus.', suggested }, ALL, []);

    // Assert
    should(actual).deepEqual({ text: 'Everything on opus.', source: 'file', suggested });
  });

  it('should be the default rendered from the catalogs when the file has no prompt', () => {
    should(effectiveRouting({}, ALL, [])).deepEqual({
      text: defaultPrompt(fleetModels(ALL, []), 'fy'),
      source: 'default',
    });
  });
});

describe('routingLine', () => {
  it('should make the prompt one line: bullets dropped, a sentence end kept, other lines joined with "; "', () => {
    // Act
    const line = routingLine('Pick by work:\n- Planning: opus at max\n- Chores: haiku.\n\nPrefer quota left');

    // Assert
    should(line).equal(`${ROUTING_LINE_PREFIX}Pick by work: Planning: opus at max; Chores: haiku. Prefer quota left`);
  });

  it('should leave nothing that could break either harness quoting', () => {
    // Act
    const line = routingLine('Use "opus" \\ for\tplans\u0007 now');

    // Assert
    should(line).equal("Routing: Use 'opus' for plans now");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it must not hold
    should(line).not.match(/["\\\u0000-\u001f\u007f]/u);
  });

  it('should stay within the prompt limit and its prefix for the longest prompt', () => {
    should(routingLine('x'.repeat(MAX_ROUTING_PROMPT_CHARS)).length).equal(
      ROUTING_LINE_PREFIX.length + MAX_ROUTING_PROMPT_CHARS,
    );
  });
});

describe('cut', () => {
  it('should keep text that fits whole, and cut longer text at a sentence end with an ellipsis', () => {
    should(cut('short', 10)).deepEqual({ text: 'short', cut: false });
    const actual = cut('First sentence here. Second one is long and goes on.', 30);
    should(actual).deepEqual({ text: 'First sentence here.…', cut: true });
    should(cut('x'.repeat(50), 20).text.length).equal(20);
  });
});
