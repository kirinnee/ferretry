import { describe, it } from 'bun:test';
import should from 'should';
import {
  catalogChoice,
  fastInForce,
  fastLaunchVerified,
  fastStartRefusal,
  fastModeFacts,
  modelInForce,
} from '../../daemon/lib/fast-mode.ts';
import type { RuntimeModelCatalog } from '../../daemon/lib/models.ts';

/** The shape of the facts, not the CLI: which models, which default, which record wins. */

/** A session's records as the planner reads them: what the harness reported and what the launch asked for. */
const VIEW = (
  state: {
    observedModel?: string;
    observedFast?: boolean;
    observedModelAt?: string;
    fastSwitchedAt?: string;
    launchModel?: string;
    launchFast?: boolean;
  } = {},
) => state;

const catalog: RuntimeModelCatalog = {
  harness: 'codex',
  source: 'codex-app-server',
  choices: [
    { value: 'gpt-6-astra', label: 'GPT-6-Astra', reasoningEfforts: [], fast: true },
    { value: 'gpt-6-sol', label: 'GPT-6-Sol', reasoningEfforts: [], fast: true, fastDefault: true },
    { value: 'gpt-daybreak', label: 'Daybreak Blue', reasoningEfforts: [], fast: false },
    { value: 'unsaid', label: 'Unsaid', reasoningEfforts: [] },
    { value: 'gpt-6-luna[1m]', label: 'Luna', reasoningEfforts: [], fast: true },
  ],
};

describe('finding the model in force in a catalog', () => {
  it('should match a model the harness reports without the selector the catalog keeps, and the reverse', () => {
    // Act / Assert
    should(catalogChoice(catalog, 'gpt-6-luna')?.label).equal('Luna');
    should(catalogChoice(catalog, 'gpt-6-luna[1m]')?.label).equal('Luna');
    should(catalogChoice(catalog, 'nobody')).equal(undefined);
    should(catalogChoice(catalog, undefined)).equal(undefined);
  });

  it('should prefer the model the harness reported over the one the session was launched on', () => {
    // Act / Assert
    should(modelInForce(VIEW({ observedModel: 'a', launchModel: 'b' }))).equal('a');
    should(modelInForce(VIEW({ launchModel: 'b' }))).equal('b');
    should(modelInForce(VIEW())).equal(undefined);
  });
});

describe('whether fast mode is on right now', () => {
  const choice = (model: string) => catalogChoice(catalog, model);

  it('should prefer what the harness reported, then what the launch asked for', () => {
    // Act / Assert
    should(fastInForce(VIEW({ observedFast: false }), choice('gpt-6-sol'))).equal(false);
    should(fastInForce(VIEW({ observedFast: true }), choice('gpt-6-astra'))).equal(true);
  });

  it("should fall back to the model's own default, which is on only where the catalog says so", () => {
    // Act / Assert
    should(fastInForce(VIEW(), choice('gpt-6-sol'))).equal(true);
    should(fastInForce(VIEW(), choice('gpt-6-astra'))).equal(false);
    should(fastInForce(VIEW(), choice('gpt-daybreak'))).equal(false);
  });

  it('should say nothing for a model the catalog does not know', () => {
    // Act / Assert
    should(fastInForce(VIEW(), undefined)).equal(undefined);
  });
});

describe('the facts a fast switch is planned from', () => {
  it('should carry support, the label, and the current state', () => {
    // Act
    const facts = fastModeFacts(VIEW({ observedModel: 'gpt-6-sol', observedFast: true }), catalog);

    // Assert
    should(facts).deepEqual({ supported: true, model: 'GPT-6-Sol', current: true });
  });

  it('should say nothing about support the catalog did not state, but still name the model', () => {
    // Act
    const facts = fastModeFacts(VIEW({ observedModel: 'unsaid', launchFast: undefined }), catalog);

    // Assert
    should(facts).deepEqual({ model: 'Unsaid' });
  });

  it('should name an unknown model by its id and leave support and state unknown', () => {
    // Act
    const facts = fastModeFacts(VIEW({ observedModel: 'mystery' }), catalog);

    // Assert
    should(facts).deepEqual({ model: 'mystery' });
  });

  it('should say nothing at all when no model is known', () => {
    // Act
    const facts = fastModeFacts(VIEW(), catalog);

    // Assert
    should(facts).deepEqual({});
  });
});

describe('refusing a start that asks for fast mode the model does not have', () => {
  const choices = catalog.choices;

  it('should allow a Codex model only when the catalog says it has a fast tier', () => {
    // Act / Assert
    should(fastStartRefusal('gpt-daybreak', choices)).equal('Daybreak Blue has no fast mode');
    should(fastStartRefusal('gpt-6-sol', choices)).equal(undefined);
    should(fastStartRefusal('unsaid', choices)).equal(
      "Codex's model list does not say Unsaid has fast mode, so it cannot be confirmed",
    );
    should(fastStartRefusal('not-listed', choices)).equal(
      "Codex's model list does not include not-listed, so its fast mode cannot be confirmed",
    );
    should(fastStartRefusal('gpt-daybreak', [])).equal(
      "Codex's model list does not include gpt-daybreak, so its fast mode cannot be confirmed",
    );
  });
});

describe('passing the priority tier at a launch only when it was verified', () => {
  const held = [
    { ...catalog.choices[1], isDefault: true as const },
    ...catalog.choices.slice(2),
  ] as typeof catalog.choices;

  it('should pass no tier when no model list is held, whatever model is named', () => {
    // Act / Assert
    should(fastLaunchVerified('gpt-6-sol', undefined)).equal(false);
    should(fastLaunchVerified(undefined, undefined)).equal(false);
  });

  it('should pass the tier for a named model only when the list says it has a fast tier', () => {
    // Act / Assert
    should(fastLaunchVerified('gpt-6-astra', held)).equal(false); // not in the held list
    should(fastLaunchVerified('gpt-daybreak', held)).equal(false); // listed with no fast mode
    should(fastLaunchVerified('unsaid', held)).equal(false); // listed with no fast-tier evidence
    should(fastLaunchVerified('gpt-6-sol', held)).equal(true);
  });

  it("should judge a launch that names no model on the held list's default", () => {
    // Act / Assert
    should(fastLaunchVerified(undefined, held)).equal(true);
    should(fastLaunchVerified(undefined, [{ ...catalog.choices[2], isDefault: true as const }] as typeof held)).equal(
      false,
    );
  });

  it('should pass no tier when no model is named and the held list has no default', () => {
    // Act / Assert
    should(fastLaunchVerified(undefined, catalog.choices.slice(2))).equal(false);
  });
});

describe('reading what the launch decided', () => {
  it('should prefer the launch state when the harness has reported nothing', () => {
    // Act / Assert
    should(fastInForce(VIEW({}), catalogChoice(catalog, 'gpt-6-sol'))).equal(true);
    should(fastInForce(VIEW({ launchFast: false }), catalogChoice(catalog, 'gpt-6-sol'))).equal(false);
    should(fastInForce(VIEW({ launchFast: true }), catalogChoice(catalog, 'gpt-daybreak'))).equal(true);
  });
});

/**
 * "OFF MUST NEVER TURN IT ON". Codex's `/fast` flips, so a toggle is only safe from a tier the harness reported AFTER the
 * last toggle. The planner reads `current`; an unknown `current` is refused, which is the safe direction.
 */
describe('the tier a toggle is decided from (observed after the last toggle, never guessed)', () => {
  const T0 = '2026-12-21T10:00:00.000Z';
  const T1 = '2026-12-21T10:05:00.000Z';
  const T2 = '2026-12-21T10:10:00.000Z';

  it('should call the tier unknown when what was observed is older than the last toggle', () => {
    // Arrange — fast was observed ON at 10:00, then `/fast` was typed at 10:05: the tier now may be either.
    const view = { observedModel: 'gpt-6-astra', observedFast: true, observedModelAt: T0, fastSwitchedAt: T1 };

    // Act
    const facts = fastModeFacts(view, catalog);

    // Assert
    should(facts).deepEqual({ supported: true, model: 'GPT-6-Astra' });
  });

  it('should call the tier unknown when it was observed at the very instant of the last toggle', () => {
    const view = { observedModel: 'gpt-6-astra', observedFast: true, observedModelAt: T1, fastSwitchedAt: T1 };
    should(fastModeFacts(view, catalog)).deepEqual({ supported: true, model: 'GPT-6-Astra' });
  });

  it('should call the tier unknown after a toggle when nothing was ever observed', () => {
    const view = { observedModel: 'gpt-6-astra', launchFast: true, fastSwitchedAt: T1 };
    should(fastModeFacts(view, catalog)).deepEqual({ supported: true, model: 'GPT-6-Astra' });
  });

  it('should trust a tier observed after the last toggle', () => {
    const view = { observedModel: 'gpt-6-astra', observedFast: false, observedModelAt: T2, fastSwitchedAt: T1 };
    should(fastModeFacts(view, catalog)).deepEqual({ supported: true, model: 'GPT-6-Astra', current: false });
  });

  it('should trust the observed tier, else the launch tier, when it was never toggled', () => {
    should(fastModeFacts({ observedModel: 'gpt-6-astra', observedFast: false, launchFast: true }, catalog)).deepEqual({
      supported: true,
      model: 'GPT-6-Astra',
      current: false,
    });
    should(fastModeFacts({ observedModel: 'gpt-6-astra', launchFast: true }, catalog)).deepEqual({
      supported: true,
      model: 'GPT-6-Astra',
      current: true,
    });
  });

  it('should NOT guess the model default for a toggle: a fast-by-default model with no observation is unknown', () => {
    // Arrange — gpt-6-sol runs fast by default, which is exactly the guess that can say "on" when the pane is off.
    const facts = fastModeFacts({ observedModel: 'gpt-6-sol' }, catalog);

    // Assert
    should(facts).deepEqual({ supported: true, model: 'GPT-6-Sol' });
  });

  it('should keep the model default for DISPLAY: fastInForce is not the planner input', () => {
    should(fastInForce({ observedModel: 'gpt-6-sol' }, catalogChoice(catalog, 'gpt-6-sol'))).equal(true);
  });
});
