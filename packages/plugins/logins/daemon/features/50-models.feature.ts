import { type Instant, hours, milliseconds } from '@ferretry/std';
import { MODEL_LIST_ID, MODEL_LIST_MAX_IDS, type ModelListRefreshResult, ModelsChanged } from '../../contract/index.ts';
import { HostedModelCatalog, StateModelCatalogCache, StateModelListStore } from '../adapters/models/index.ts';
import { AuthorizedProviderProbe, BoundedTransport } from '../adapters/provider-probe/index.ts';
import { parseModelCatalog } from '../lib/catalog/catalog.ts';
import type { ModelCatalog } from '../lib/catalog/schema.ts';
import { loginModelCatalogId } from '../lib/catalog/catalog.ts';
import { endpointFiles, modelFiles } from '../lib/config.ts';
import { suggestedOllamaModel } from '../lib/local-models/ollama.ts';
import { LocalModelsService } from '../lib/local-models/service.ts';
import { modelListReadDraft } from '../lib/model-lists/audit.ts';
import { ModelListService } from '../lib/model-lists/service.ts';
import { ModelCatalogService } from '../lib/models/service.ts';
import { PublishedModelCatalogService } from '../lib/models/published.ts';
import { modelPriceCatalogs } from '../lib/models/prices.ts';
import { modelCatalogSourcesView } from '../lib/models/sources.ts';
import { modelCatalogsView, type PublishedCatalogState } from '../lib/models/view.ts';
import { presetFromFile, type ProviderPreset, type ProviderPresetFile } from '../lib/presets/schema.ts';
import { ProviderPresetService } from '../lib/provider-probe/presets.ts';
import { ProviderProbeService } from '../lib/provider-probe/service.ts';
import { modelListRoutes } from '../lib/routes/model-lists.ts';
import { modelRoutes } from '../lib/routes/models.ts';
import { HOSTED_APP_ORIGIN, HOSTED_APP_RELEASE_KEY } from '../lib/shared/hosted.ts';
import { type LoginsFeature, built } from './types.ts';

/**
 * THE MODEL CATALOGS AND PROVIDER READS: presets and catalogs (data, with this machine's own files over the built-ins),
 * the published catalog, the local models read, the keyed provider probe and each login's live model list.
 */
export default {
  id: 'models',
  register: f => {
    const { kernel, needs, files, late, uses } = f;
    const { clock, config, events, jobs, log, state } = kernel;

    // ── presets and model catalogs: data, with this machine's own files over the built-ins ──────────────────────
    const machinePresets = async (): Promise<Readonly<Record<string, ProviderPreset>>> =>
      Object.fromEntries(
        [...endpointFiles(config).entries()].map(([id, file]) => [
          id,
          presetFromFile(id, file as ProviderPresetFile, 'file'),
        ]),
      );
    const presetService: ProviderPresetService = new ProviderPresetService({ presets: machinePresets }, undefined, () =>
      catalogs.catalogs(),
    );
    const catalogs: ModelCatalogService = new ModelCatalogService({
      discovery: () => published.discovery(),
      files: async () => {
        const out: Record<string, ModelCatalog> = {};
        for (const [id, file] of modelFiles(config)) {
          const parsed = parseModelCatalog(id, file, 'file');
          if (parsed.ok) out[id] = parsed.value;
        }
        return out;
      },
      published: async () => await published.catalogs(),
      presets: () => presetService.presets(),
      ollama: () => localModels.snapshot(),
    });

    const origin = HOSTED_APP_ORIGIN;
    const published = new PublishedModelCatalogService({
      fetch: new HostedModelCatalog(origin, kernel.fetch, clock),
      cache: new StateModelCatalogCache(state),
      publicKeyPem: HOSTED_APP_RELEASE_KEY,
      nowMs: () => clock.nowMs(),
      onUpdated: async () => {
        events.publish(ModelsChanged, {});
      },
    });

    // ── providers: every authorized read goes through the Vault, which holds the key and never returns it ───────
    const probe = new AuthorizedProviderProbe(needs.vault, new BoundedTransport(kernel.fetch, clock));
    const localModels = new LocalModelsService({
      probe,
      address: undefined,
      enabled: true,
      suggested: async () => suggestedOllamaModel(await catalogs.catalogs()),
      now: () => clock.now(),
      onChanged: async () => {
        events.publish(ModelsChanged, {});
      },
    });
    const providerProbe = new ProviderProbeService({
      probe,
      clock: {
        monotonicMs: () => clock.nowMs(),
        now: () => clock.now(),
        pause: ms => clock.sleep(milliseconds(ms)),
      },
      modelListRecorder: loginId => modelLists.recorder(loginId),
      // Each keyed list read puts the login's key on a request: the Vault does not write `secrets.used` for that, so the
      // read does (the secret's name, the host and the outcome's kind; docs/audit.md).
      onListRead: async note => {
        await needs.gate.audit(modelListReadDraft(note));
      },
    });
    // Each login's live model list: read when somebody's act causes it (Add login, Test, a picker open past a day,
    // "Refresh list"), never on a timer. Ids only, in `state/logins/model-lists/`.
    const modelLists: ModelListService = new ModelListService({
      store: new StateModelListStore(state),
      now: () => clock.now(),
      nowMs: () => clock.nowMs(),
      // The login's file as it is in effect: an edit of its key or address is a different revision, and a removal is none.
      revision: id => {
        const file = files().get(id);
        return file === undefined ? undefined : JSON.stringify(file);
      },
      read: async id => {
        const entry = await built(late.catalog, 'logins catalog')
          .entry(id)
          .catch(() => undefined);
        if (entry === undefined) return undefined;
        const preset =
          entry.credential.preset === undefined
            ? undefined
            : (await presetService.presets()).find(candidate => candidate.id === entry.credential.preset);
        const answer = await providerProbe.listModels({
          id,
          credential: entry.credential,
          preset,
          ended: late.health?.health.peek(id)?.ended !== undefined,
        });
        if (answer === undefined) return undefined;
        return answer === 'failed' ? { kind: 'none' } : { kind: 'listed', payload: answer.payload };
      },
      onChanged: async () => {
        events.publish(ModelsChanged, {});
      },
    });
    late.presets = presetService;
    late.catalogs = catalogs;
    late.localModels = localModels;
    late.providerProbe = providerProbe;
    late.modelLists = modelLists;

    // The local server is read once after start (never on a timer), and so is the published catalog. The catalog is then
    // followed by the hourly job below, which replaces the lazy six-hour check a read of the catalogs used to start.
    jobs.add({
      id: 'logins.models-refresh',
      schedule: { onceAfterStart: true, delay: milliseconds(1_000) },
      run: async () => {
        await published.refresh(false).catch(error => {
          log.warn('the published model catalog could not be checked', {
            reason: error instanceof Error ? error.message : 'unknown',
          });
        });
        await localModels.refresh();
      },
    });

    jobs.add({
      id: 'logins.catalog-check',
      schedule: { every: hours(1) },
      run: async () => {
        await published.refresh(true).catch(error => {
          log.warn('the published model catalog could not be checked', {
            reason: error instanceof Error ? error.message : 'unknown',
          });
        });
      },
    });

    // What the signed model feed (Feed plugin) lists for a login's provider, as a login's list: keyless, so it reaches
    // every login, and never complete (a provider's catalog says nothing about what THIS key may use). A keyed list the
    // login holds wins; feed ids are offered as "New, not reviewed" rows and are never a default.
    const withFeedList = async (id: string, result: ModelListRefreshResult): Promise<ModelListRefreshResult> => {
      const feed = uses.feed.current();
      if (feed === undefined || result.list !== undefined) return result;
      try {
        const entry = await built(late.catalog, 'logins catalog').entry(id);
        const catalogId = loginModelCatalogId(
          entry.credential,
          entry.credential.harness,
          await presetService.presets(),
        );
        if (catalogId === undefined) return result;
        const [ids, status] = await Promise.all([feed.models(catalogId), feed.status()]);
        const usable = ids.filter(candidate => MODEL_LIST_ID.test(candidate)).slice(0, MODEL_LIST_MAX_IDS);
        if (usable.length === 0 || status.readAt === undefined) return result;
        return {
          loginId: result.loginId,
          outcome: result.outcome === 'unavailable' ? 'current' : result.outcome,
          list: { fetchedAt: status.readAt, complete: false, ids: usable },
        };
      } catch {
        return result;
      }
    };

    const publishedState = (held: Awaited<ReturnType<typeof published.status>>): PublishedCatalogState => ({
      origin,
      enabled: published.enabled,
      ...(held.version === undefined ? {} : { version: held.version }),
      ...(held.fetchedAt === undefined ? {} : { fetchedAt: held.fetchedAt as Instant }),
      ...(held.checkedAt === undefined ? {} : { checkedAt: held.checkedAt as Instant }),
      ...(held.last === undefined ? {} : { last: held.last }),
    });
    const modelsView = async () =>
      modelCatalogsView(await catalogs.catalogs(), publishedState(await published.status()));

    return {
      routes: {
        ...modelListRoutes({
          refresh: async (id, options) => {
            await built(late.catalog, 'logins catalog').entry(id); // a login this machine does not have is a 404
            return await withFeedList(id, await modelLists.refresh(id, options));
          },
        }),
        ...modelRoutes({
          view: modelsView,
          refresh: () => published.refresh(true),
          refreshLocal: () => localModels.refresh(),
        }),
      },
      port: {
        models: modelsView,
        modelPrices: async () => modelPriceCatalogs(await catalogs.catalogs()),
        modelSources: async () => modelCatalogSourcesView(await catalogs.sources()),
        modelLists: () => modelLists.all(),
      },
    };
  },
} satisfies LoginsFeature;
