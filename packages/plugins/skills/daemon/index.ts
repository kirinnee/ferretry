import type { ConfigCollectionDef, FerretId } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import type { RegistrySkillProvider } from '@ferretry/plugin-registry/contract';
import {
  type FerretSkills,
  type FerretSkillsInventory,
  SKILLS_CONFIG,
  isSkillsHarnessKey,
  type SkillsApi,
  type SkillsItem,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { RegistrySkillTree } from './adapters/registry-skill-tree.ts';
import { InstalledSkillAssets } from './adapters/installed-assets.ts';
import { InstalledSkillFiles } from './adapters/installed-store.ts';
import { ProjectSkillFolders } from './adapters/project-skill-folders.ts';
import { ProjectSkillFiles } from './adapters/project-skill-files.ts';
import { SkillFilesRouter } from './adapters/skill-files-router.ts';
import { RootSkillFiles } from './adapters/skill-files.ts';
import { skillsRegistryRuntime } from './lib/registry-runtime.ts';
import { composerSkills } from './lib/composer.ts';
import { MAX_SKILL_MANIFEST_BYTES, SkillsInventoryService } from './lib/inventory.ts';
import { inventoryRoutes } from './routes.ts';
import { launchSelection, skillParts } from './lib/launch-parts.ts';
import { createSkillsItem, replaceSkillsItem, skillsImportPut } from './features/host-import/index.ts';
import { installedFolder, skillsComponentSource } from './lib/profile-component-source.ts';
import { SkillStore } from './lib/skill-store.ts';
import { skillReferenceProvider } from './lib/reference-catalog.ts';

/**
 * Skills (§2.3): the inventory of every skill a ferret sees.
 *
 * Where the skills come from (S1):
 * - an ACCOUNT HOME's skills through Runtimes' bounded reader (`homes`, `home(id)`): a plain folder is `user`, a link the
 *   reader says is Ferretry's own is `ferretry`. A home is never a path Skills opens;
 * - the v4-installed skills an account LAYERS: its home's link into the fleet's `assets/skills/<name>` is listed by the
 *   home's reader as `ferretry`. The shared asset tree itself is never listed under an account that does not link it;
 * - the skill items a runtime's profile selects (`layers(runtime).skills`), resolved to Skills' own installed store;
 * - a REGISTERED PROJECT's `.claude/skills` and `.agents/skills`, through the kernel's read-only `imports` root scoped to
 *   that one folder, and a ferret's own folder through its `work` root.
 * A ferret that runs no published account lists its project skills and the items its launch carries, and nothing from
 * the daemon user's own harness home: a 5.0 ferret never reads `~/.claude` or `~/.codex`.
 *
 * Runtimes or Projects off: that part is empty (no homes, no projects), and a launch carries no skill item, because the
 * profile that would select one cannot be read.
 */
export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel } = ctx;
    const ferrets = ctx.needs.ferrets;
    const { runtimes, projects } = ctx.uses;

    const items = (): ReadonlyMap<string, SkillsItem> =>
      kernel.config.collection(SKILLS_CONFIG as ConfigCollectionDef<SkillsItem>);

    // ── where skills live ──────────────────────────────────────────────────────────────────────────────────────────
    // A fleet that cannot be read (a manifest damaged mid-apply) lists no home: the inventory answers, it does not fail.
    const publishedHomes = async () =>
      (await runtimes
        .current()
        ?.homes()
        .catch(() => undefined)) ?? [];
    const registeredRoots = async (): Promise<readonly string[]> =>
      ((await projects.current()?.list()) ?? []).map(project => project.path);
    const store = new SkillStore(kernel.state, kernel.roots);
    const installed = new InstalledSkillFiles(kernel.state);
    const projectFiles = new ProjectSkillFiles(registeredRoots, (folder, within) =>
      kernel.roots.root('imports', { subfolder: folder, within }),
    );
    const routing = (work?: { readonly files: RootSkillFiles; readonly base: string }) =>
      new SkillFilesRouter({
        homes: publishedHomes,
        home: id => runtimes.current()?.home(id),
        assets: () => runtimes.current()?.assetSkills?.(),
        installed,
        projects: projectFiles,
        ...(work === undefined ? {} : { work }),
      });

    // What a runtime's profile stack selects, as the installed skills the launch hands over (a profile that cannot be
    // resolved selects nothing: never a guess).
    const selectedItems = async (runtime: string): Promise<ReadonlySet<string>> => {
      const layers = await runtimes
        .current()
        ?.layers(runtime as never)
        .catch(() => undefined);
      return new Set(layers?.skills ?? []);
    };
    const selectedEntries = async (runtime: string) => {
      const chosen = await selectedItems(runtime);
      const folders = [...items()].filter(([name]) => chosen.has(name)).flatMap(([, item]) => item.items);
      return await installed.entries(folders);
    };
    const portsFor = (files: SkillFilesRouter) => ({
      files,
      homes: async () =>
        (await publishedHomes()).flatMap(home =>
          // A home of a harness this plugin has no skills layout for lists none here: never read as another harness.
          isSkillsHarnessKey(home.harness) ? [{ runtimes: home.runtimes, harness: home.harness, home: home.home }] : [],
        ),
      projects: async () =>
        ((await projects.current()?.list()) ?? []).map(project => ({
          id: project.id,
          name: project.name,
          path: project.path,
        })),
      selected: selectedEntries,
    });

    const ferretView = async (id: string): Promise<FerretSkillsInventory | undefined> => {
      const ferret = await ferrets.get(id as FerretId);
      // A ferret on a harness this plugin has no skills layout for has no inventory here: never read as another harness.
      if (ferret?.folder === undefined || !isSkillsHarnessKey(ferret.harness)) return undefined;
      const work = {
        files: new RootSkillFiles(kernel.roots.root('work', { ferret: ferret.id }), ferret.folder),
        base: ferret.folder,
      };
      const service = new SkillsInventoryService(portsFor(routing(work)));
      return await service.ferret({
        id: ferret.id,
        harness: ferret.harness,
        folder: ferret.folder,
        ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
      });
    };

    const machine = new SkillsInventoryService(portsFor(routing()));

    // ── what Registry asks of the skill kind (`registry.items:skill`) ─────────────────────────────────────────────────
    // The folders a project install may write to: a registered project and a live managed worktree, as MCP's.
    const catalogRoots = async (): Promise<readonly string[]> => {
      const worktrees = ((await ferrets.managedWorktrees?.()) ?? [])
        .filter(row => row.removedAt === undefined && row.unresolved === undefined)
        .map(row => row.path);
      return [...new Set([...(await registeredRoots()), ...worktrees])];
    };
    const catalogItems: RegistrySkillProvider = {
      kind: 'skill',
      // Every skill the machine view lists, once per path (a skill linked into two homes is one folder).
      sources: async () => {
        const inventory = await machine.machine();
        const entries = [
          ...inventory.homes.flatMap(home => home.skills),
          ...inventory.projects.flatMap(project => project.skills),
        ];
        return [...new Map(entries.map(entry => [entry.path, { path: entry.path, name: entry.name }])).values()];
      },
      tree: new RegistrySkillTree({
        homes: publishedHomes,
        home: id => runtimes.current()?.home(id),
        roots: registeredRoots,
        open: (folder, within) => kernel.roots.root('imports', { subfolder: folder, within }),
      }),
      projectRoots: catalogRoots,
      project: new ProjectSkillFolders(catalogRoots, root =>
        kernel.roots.root('project-files', { subfolder: root, within: root }),
      ),
      assets: new InstalledSkillAssets(store),
      runtime: skillsRegistryRuntime({
        runtimes: () => runtimes.current(),
        items,
        // The person's own install: the kernel decides from the ambient call (host, or a governed device holding
        // fleet.configure); a ferret's credential never reaches the install route.
        writeItem: async (name, patch, ifMatch) =>
          await kernel.config.writeAsCaller(
            SKILLS_CONFIG,
            name,
            { patch },
            ifMatch === undefined ? undefined : { ifMatch },
          ),
        removeItem: async name => await kernel.config.remove(SKILLS_CONFIG, name),
        store,
      }),
    };

    const api: SkillsApi = {
      inventory: async () => await machine.machine(),
      ferretInventory: ferretView,
      forComposer: async (ferret): Promise<FerretSkills | undefined> => {
        const view = await ferretView(ferret);
        return view === undefined ? undefined : composerSkills(view);
      },
      // The listed-only rule (G175's read twin): a path is read only when an inventory this caller may see names it.
      file: async (path, ferret) => {
        if (ferret === undefined) return await machine.file(path, await machine.machinePaths());
        const view = await ferretView(ferret);
        if (view === undefined || !view.skills.some(skill => skill.path === path)) return undefined;
        const summary = await ferrets.get(ferret as FerretId);
        if (summary?.folder === undefined) return undefined;
        const work = {
          files: new RootSkillFiles(kernel.roots.root('work', { ferret: summary.id }), summary.folder),
          base: summary.folder,
        };
        return await routing(work).read(path, MAX_SKILL_MANIFEST_BYTES);
      },
    };

    return {
      routes: inventoryRoutes(api),
      provides: { skills: api },
      hooks: {
        // Registry shares and installs skills through this one provider (its `registry.items` hook, key `skill`).
        'registry.items:skill': catalogItems,
        // The composer's `/` and `$` menus: one provider, because Claude's `/name` and Codex's `$name` are one skill.
        'reference.catalog:/': skillReferenceProvider(api.forComposer),
        'reference.catalog:$': skillReferenceProvider(api.forComposer),
        // Runtimes' read of the `skills` components a profile names: this plugin's own items, live, no cache.
        // `put` is the setup import's write: this plugin creates its own item file (host-import/put.ts).
        'runtimes.components.skills:components': {
          ...skillsComponentSource(items, listener => kernel.config.watch(SKILLS_CONFIG, listener)),
          folder: item => installedFolder(store, item),
          put: skillsImportPut({
            has: name => items().has(name),
            etag: async name => await kernel.config.etag(SKILLS_CONFIG, name),
            create: createSkillsItem(kernel.config),
            replace: replaceSkillsItem(kernel.config),
            store,
          }),
        },
        // Skills' own installed skills (`installed/<name>/`) go to a launch only for an item the runtime's profile selects.
        // Required: a profile stack Runtimes cannot read refuses the launch in its sentence (`launchSelection`), never an
        // empty skills folder in silence.
        'launch.parts': () => [
          {
            id: 'skills',
            item: {
              required: true,
              parts: async spec => {
                if (spec.runtime === undefined || !isSkillsHarnessKey(spec.harness)) return [];
                const current = runtimes.current();
                const selected = await launchSelection(
                  current === undefined ? undefined : runtime => current.layers(runtime as never),
                  spec.runtime,
                );
                // The installed folders themselves stay an addition: one the store cannot hand over skips, as before, and says so.
                return await skillParts(items(), spec.harness, name => store.tree(name), selected).catch(
                  (error: unknown) => {
                    kernel.log.warn(
                      `Skills: ferret ${spec.ferret} started without its skills, because the installed store could not hand them over: ${error instanceof Error ? error.message : String(error)}`,
                    );
                    return [];
                  },
                );
              },
            },
          },
        ],
      },
    };
  },
});
