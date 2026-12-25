/**
 * PACK MODE'S APPLICATION SERVICE (docs/pack-mode.md): the view the settings page reads, what `fy recommend`
 * prints, the routing line a Pack ferret's system prompt carries, and the inventory Clean up is shown.
 *
 * ONE routing prompt drives every decision: the ferret reads it in its system prompt and in `recommend`.
 * Starting a helper is Ferrets' (`fy new`); Packs shapes a start only through its `start.decide` taker.
 */
import type {
  StartCheckInput,
  StartChoice,
  StartChooseInput,
  StartPreview,
  StartVerdict,
} from '@ferretry/core-ferrets/contract';
import type {
  PackConfig,
  PackFleetModel,
  PackInventory,
  PackModelOption,
  PackRecommendation,
  PackView,
  RoutingFile,
  RoutingPromptView,
} from '../../contract/index.ts';
import { modelVocabulary, promptBans } from '../../contract/index.ts';
import type { ModelCatalogView } from './catalog.ts';
import { buildInventory } from './cleanup/inventory.ts';
import { autoSentence, checkModel, chooseModel, unreadSentence } from './choose.ts';
import { automaticOrder, availableModels, type PackFleetFacts } from './recommend.ts';
import { defaultPrompt, effectiveRouting, fleetModels, routingLine } from './routing.ts';

/** The settings in effect, read fresh for every request. */
interface PackSettings {
  readonly config: PackConfig;
  readonly routingFile: RoutingFile;
}

export interface PackPorts {
  settings(): Promise<PackSettings>;
  catalogs(): Promise<readonly ModelCatalogView[]>;
  facts(): Promise<PackFleetFacts>;
  /** The shipped command name, so every command it prints exists after a rename. */
  readonly bin: string;
  /** Now, as an instant: when an inventory was taken. */
  now(): string;
}

/** Everything one decision reads, read once. */
interface Snapshot {
  readonly settings: PackSettings;
  readonly facts: PackFleetFacts;
  readonly models: readonly PackFleetModel[];
  readonly routing: RoutingPromptView;
  readonly available: readonly PackModelOption[];
}
/** What `fy recommend` and the preview say when Pack mode is off: `--auto` is the owner's switch for helpers choosing models. */
const AUTO_OFF = 'Auto is off: Pack mode is off.';

export class PackService {
  constructor(private readonly ports: PackPorts) {}

  private async snapshot(): Promise<Snapshot> {
    const [settings, catalogs, facts] = await Promise.all([
      this.ports.settings(),
      this.ports.catalogs(),
      this.ports.facts(),
    ]);
    const models = fleetModels(catalogs, facts.runtimes);
    const routing = effectiveRouting(settings.routingFile, catalogs, facts.runtimes, this.ports.bin);
    return {
      settings,
      facts,
      models,
      routing,
      available: availableModels(facts, models, routing.text, this.ports.bin),
    };
  }

  /** The settings, the routing prompt in effect, the vocabulary and the models usable now. */
  async view(): Promise<Omit<PackView, 'undo' | 'cleanUp'>> {
    const { settings, models, routing, available } = await this.snapshot();
    // An open page reads this answer strictly: the owner's name for a runtime (`runtimeLabel`) goes to `recommend` alone.
    return {
      config: settings.config,
      routing,
      models,
      available: available.map(({ runtimeLabel: _name, ...option }) => option),
    };
  }

  /** The default routing prompt, rendered from the catalogs in effect, whatever the file says. */
  async defaultPrompt(): Promise<string> {
    const [catalogs, facts] = await Promise.all([this.ports.catalogs(), this.ports.facts()]);
    return defaultPrompt(fleetModels(catalogs, facts.runtimes), this.ports.bin);
  }

  /** What the clean-up ferret is shown (`./cleanup/inventory.ts`): the harness config, names and states only. */
  async inventory(): Promise<PackInventory> {
    const { facts, models, routing } = await this.snapshot();
    return buildInventory({ facts, models, routing, now: facts.now ?? this.ports.now() });
  }

  /**
   * The routing prompt as the one line a Pack ferret's system prompt carries (`FY_PACK_ROUTING`), from the
   * prompt in effect now — derived at every launch, so a restart hears the latest saved prompt.
   */
  async routingLine(): Promise<string> {
    const [settings, catalogs, facts] = await Promise.all([
      this.ports.settings(),
      this.ports.catalogs(),
      this.ports.facts(),
    ]);
    return routingLine(effectiveRouting(settings.routingFile, catalogs, facts.runtimes, this.ports.bin).text);
  }

  /** The routing prompt and the models usable now; `next` is what `--auto` would try first. */
  async recommend(input: { readonly task?: string | undefined }): Promise<PackRecommendation> {
    const { routing, available, settings, models } = await this.snapshot();
    const first = automaticOrder(available)[0];
    return {
      ...(input.task === undefined ? {} : { task: input.task }),
      routing,
      available,
      ...(first?.command === undefined ? {} : { next: first.command }),
      autoSummary: settings.config.enabled
        ? autoSentence(available, { by: 'owner' }, promptBans(routing.text, modelVocabulary(models))).sentence
        : AUTO_OFF,
    };
  }

  /** `start.choose`, `preview`: the sentence shown before a `--auto` start, from the same reading the start chooses from. */
  async preview(input: StartChooseInput): Promise<StartPreview> {
    const { settings, routing, available, models } = await this.snapshot();
    if (!settings.config.enabled) return { ready: false, sentence: AUTO_OFF };
    return autoSentence(available, input, promptBans(routing.text, modelVocabulary(models)));
  }

  /**
   * `start.choose`, `check`: the advice check of a ferret's start, from the same reading `--auto` and the preview use. Pack mode off, a
   * rule that names no model, or a prompt that could not be read whole (the check never blocks on a text it cannot read) = no check.
   */
  async check(input: StartCheckInput): Promise<StartVerdict> {
    const { settings, available, routing, models } = await this.snapshot();
    if (!settings.config.enabled) return { ok: true };
    if (unreadSentence(promptBans(routing.text, modelVocabulary(models)), { by: input.by }) !== undefined)
      return { ok: true };
    return checkModel(available, input, this.ports.bin);
  }

  /**
   * `start.choose`: the runtime, model and effort a `--auto` start runs on. Pack mode off is a refusal (Pack mode is the
   * owner's switch for helpers choosing models), as is a catalog that cannot be read: the start never falls back to the
   * machine's default.
   */
  async choose(input: StartChooseInput): Promise<StartChoice> {
    const { settings, facts, available, routing, models } = await this.snapshot();
    const bin = this.ports.bin;
    if (!settings.config.enabled)
      return {
        ok: false,
        sentence: `${bin} new --auto could not choose a model, so nothing was started: Pack mode is off. Run \`${bin} recommend\` to see every model, then start with --runtime <name>.`,
      };
    const unread = unreadSentence(promptBans(routing.text, modelVocabulary(models)), input);
    if (unread !== undefined) return { ok: false, sentence: unread };
    return chooseModel(
      available,
      input,
      runtime => facts.runtimes.find(candidate => candidate.name === runtime)?.credential.id,
      bin,
    );
  }
}
