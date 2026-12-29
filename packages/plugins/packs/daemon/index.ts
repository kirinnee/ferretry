import { tmpdir } from 'node:os';
import {
  DONE_WITHOUT_WORDS,
  type FerretId,
  type FerretsApi,
  type FerretSummary,
} from '@ferretry/core-ferrets/contract';
import type { MailboxApi } from '@ferretry/core-mailbox/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { isSupportedHarnessKey, RuntimeIdSchema, type RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { ferretReach } from '@ferretry/plugin-usage/contract';
import {
  DEFAULT_ROUTING_FILE,
  type FerretPackPatchResult,
  type FerretPackSwitch,
  type FerretResult,
  PACK_MESSAGES_MEMBERS_MAX,
  PACKS_CONFIG,
  type PackCleanUpRequest,
  type PackConfig,
  type PacksFile,
  packConfigFromFile,
  type PackEvents,
  type PackMessages,
  type PackTable,
  type PackView,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { FleetFacts } from './adapters/fleet-facts.ts';
import { ConfigGuideWriter } from './adapters/guide-config.ts';
import { LoginQuotaFacts } from './adapters/login-quota.ts';
import { PackFerrets } from './adapters/ferrets.ts';
import { RuntimeLaunchProbe } from './adapters/launch-probe.ts';
import { StateReplacedRouting } from './adapters/replaced.ts';
import { StateCleanUpRunStore } from './adapters/run-store.ts';
import { StatePackSwitches } from './adapters/switches.ts';
import { packInstructed } from './lib/admission.ts';
import { maskedText, maskedTexts } from './lib/masked.ts';
import type { ModelCatalogView } from './lib/catalog.ts';
import { CleanUpService } from './lib/cleanup/service.ts';
import { GuideFileService } from './lib/cleanup/file.ts';
import { milliseconds } from '@ferretry/std';
import { launchEnvironment, limitedParent, scratchDecision, startDecision, withinTime } from './lib/hooks.ts';
import { ProbeCache } from './lib/probe.ts';
import { PACK_ROUTING_MAX_AGE_MS, PackRoutingKeep } from './lib/routing-keep.ts';
import { readFerretResult, ResultUncheckedError } from './lib/result.ts';
import { packRoutes } from './lib/routes.ts';
import { PackService } from './lib/service.ts';
import { packSwitchOutcome } from './lib/switch.ts';
import { COMMON_SCRATCH_ROOTS, resolveScratchRoots } from './lib/scratch.ts';
import { shareInFlight } from './lib/in-flight.ts';
import { buildPackEvents, type PackEventFact } from './lib/pack-events.ts';
import { lastSentBy } from './lib/last-sent.ts';
import { buildPackMessages, type MemberMail, reduceMail } from './lib/pack-messages.ts';
import { memoFigures, readFigures } from './lib/figures.ts';
import { mapBounded } from './lib/bounded.ts';
import { packMembers, packRowState, prOf, readPackFacts, readPackTable } from './lib/table.ts';

/** The shipped command name every printed command uses. */
const BIN = 'fy';

/** The temporary folders this machine has: the common ones, and its own `TMPDIR` (`os.tmpdir()`). */
const SCRATCH_ROOTS: readonly string[] = [...COMMON_SCRATCH_ROOTS, tmpdir()];

/** How long the routing line may take at a launch: past it the line is left out and the rest of Pack mode starts. */
const ROUTING_DEADLINE_MS = 5000;

/**
 * Packs (daemon half, §2.3): Pack mode. `recommend`, the pack table, the routing prompt and its clean-up ferret, each
 * ferret's own switch. Starting a helper is Ferrets' (`fy new`): Packs shapes a start only through the hooks it takes.
 *
 * It takes `start.decide` (a child's depth and width, whichever command started it) and `launch.parts` (whether a ferret
 * is TOLD about Pack mode, and the routing line it reads). It calls out to nothing and spends on nothing by itself.
 */
export default implementDaemon(manifest, {
  build: ({ needs, uses, kernel }) => {
    const file = (): PacksFile => kernel.config.file(PACKS_CONFIG) ?? {};
    const config = (): PackConfig => packConfigFromFile(file());
    // A directory with every link resolved (the kernel's read-only check); one that is not here throws, and stays as spelled.
    const realPathOf = async (path: string): Promise<string> => {
      const checked = await kernel.paths.checkDirectory(path);
      if (!checked.ok) throw new Error(checked.error.message);
      return checked.value.realPath;
    };
    const switches = new StatePackSwitches(kernel.state);
    const ferrets = (): FerretsApi => needs.ferrets;
    const packFerrets = new PackFerrets(ferrets);
    const runtimes = (): RuntimesApi | undefined => uses.runtimes.current();
    // The model catalogs in effect, from Logins (which owns them). A Logins that is off or fails offers none: the routing
    // prompt is then rendered from no catalog, and each runtime's own model list still names what it offers.
    const catalogs = async (): Promise<readonly ModelCatalogView[]> => {
      const logins = uses.logins.current();
      if (logins === undefined) return [];
      try {
        return (await logins.models()).catalogs;
      } catch {
        return [];
      }
    };
    // The limits live ferrets prove, read from the REAL Ferrets port (`list()` + `prompt().limit`).
    const quota = new LoginQuotaFacts(
      () => uses.logins.current(),
      () => ferrets(),
      () => kernel.clock.nowMs(),
    );
    const fleet = new FleetFacts(
      runtimes,
      () => uses.logins.current(),
      () => uses.usage.current(),
      () => kernel.clock.now(),
      () => quota,
    );
    const probes = new ProbeCache(new RuntimeLaunchProbe(runtimes, () => kernel.clock.nowMs()), () =>
      kernel.clock.nowMs(),
    );

    const service = new PackService({
      settings: async () => ({ config: config(), routingFile: file().routing ?? DEFAULT_ROUTING_FILE }),
      catalogs,
      facts: async () => await fleet.facts(),
      bin: BIN,
      now: () => kernel.clock.now(),
    });

    /**
     * Today's `pack.result`: the finished ferret's `summary.md`, read through Ferrets (`FerretsApi.summary`, NOT masked),
     * then masked whole inside ONE `Redaction.read` before anything keeps or serves it: `PacksApi.result`
     * and Clean up's rewrite all read it here. A redactor that fails withholds it: this throws
     * {@link ResultUncheckedError} rather than hand back text that was not checked.
     */
    const result = async (ferret: string): Promise<FerretResult | undefined> => {
      const summary = await ferrets().get(ferret as FerretId);
      if (summary === undefined) return undefined;
      const found = await readFerretResult(
        summary,
        async () => await ferrets().summary(ferret as FerretId),
        DONE_WITHOUT_WORDS,
      );
      if (found.summary === undefined) return found;
      const text = found.summary;
      let summaryMasked: string;
      try {
        summaryMasked = await kernel.redaction.read(async scope => await maskedText(scope, text));
      } catch {
        throw new ResultUncheckedError();
      }
      return { ...found, summary: summaryMasked };
    };

    const cleanUp = new CleanUpService({
      startHeld: () => kernel.loop.machineHold?.().holdStarts === true,
      inventory: async () => await service.inventory(),
      runtime: async name => {
        const id = RuntimeIdSchema.safeParse(name);
        const found = id.success ? await runtimes()?.get(id.data) : undefined;
        // The check (`RuntimeLaunchProbe`) and the start both name the runtime by its name.
        // A runtime on a harness Packs has no routing for is not one it can clean up with.
        return found === undefined || !isSupportedHarnessKey(found.harness)
          ? undefined
          : { wrapper: found.id, harness: found.harness };
      },
      probeSettings: async () => config().probe,
      probe: async (request, ttlMs) => await probes.probe(request, ttlMs),
      start: async request => await packFerrets.startBuilder(request),
      status: async id => await packFerrets.state(id),
      result: async id => (await result(id))?.summary,
      stop: async (id, reason) => await packFerrets.stop(id, reason),
      runs: new StateCleanUpRunStore(kernel.state),
      now: () => kernel.clock.now(),
      newId: () => kernel.ids.mint('run'),
      // GAP (the WorkFolders seam, D2 #19; a ruling for britnee): today's builder ran in the Ferretry home. Ferrets starts a
      // ferret in a folder the START names (`StartRequest.workFolder` is a trusted plugin's own choice), but nothing hands
      // Pack mode a folder the KERNEL chose for a builder, and the only folders Pack mode can name are inside the state home
      // (`state.pathOf`), where an unattended model run could reach the credentials and sessions the fence keeps agents out
      // of. So Clean up refuses to start and says so (the sentence names what is missing and how to edit by hand); no side
      // door. It stays a person's act (`POST /v1/pack/routing/clean-up` is person-only): nothing in Packs checks or starts
      // a runtime unattended.
      home: undefined,
      bin: BIN,
    });

    // Accept and undo write `packs.yaml` through the kernel's config writer (the service behind `PUT /v1/config/file`),
    // against the etag read with the file; an edit the writer holds for the owner is reported held.
    const guideWriter = new ConfigGuideWriter(kernel.config);
    const guideFile = new GuideFileService({
      read: async () => await guideWriter.read(),
      write: async (routing, etag) => await guideWriter.write(routing, etag),
      replaced: new StateReplacedRouting(kernel.state),
      now: () => kernel.clock.now(),
    });

    /** The routing line, derived once per configuration (`routing-keep.ts`). */
    const routingKeep = new PackRoutingKeep({
      generation: async () => kernel.config.file(PACKS_CONFIG),
      derive: async () => await service.routingLine(),
      now: () => kernel.clock.nowMs(),
      maxAgeMs: PACK_ROUTING_MAX_AGE_MS,
    });

    const instructed = async (ferret: string): Promise<boolean> => {
      if (!(await packFerrets.eligible(ferret))) return false;
      return packInstructed(config(), await switches.get(ferret), await packFerrets.depth(ferret));
    };

    /**
     * A lead's pack table. A ferret reads a pack in its own lineage: its own and its helpers' (`mayTouch`), and — as
     * today — its lead's (the asked ferret may touch the caller). The excerpts are masked whole inside ONE
     * `Redaction.read` before they are cut, and a redactor that fails withholds them (`readPackTable`).
     */
    // Context fullness per member, from the ferret's own state document; remembered for half a minute and shared while a read
    // is under way, so refreshing panels do not re-read every document.
    const figures = memoFigures(
      async (id, ended) => {
        const api = ferrets();
        return await readFigures(
          {
            ...(api.ingestEvidence === undefined
              ? {}
              : { evidence: async ferret => await api.ingestEvidence?.(ferret as FerretId) }),
          },
          id,
          ended,
        );
      },
      () => kernel.clock.nowMs(),
      30_000,
    );
    // What every member spent is Usage's reading, in one call for the pack: it answers at once from cached folds.
    const spend = async (ids: readonly string[]) => {
      const usage = uses.usage.current();
      return usage === undefined ? undefined : await usage.sessionSpend(ids);
    };
    /** The asked ferret, once the caller is known to be in its lineage; `undefined` for a ferret that is not there. */
    const rootOf = async (ferret: string, caller?: string): Promise<FerretSummary | undefined> => {
      const api = ferrets();
      const root = await api.get(ferret as FerretId);
      if (root === undefined) return undefined;
      if (
        caller !== undefined &&
        !api.mayTouch(caller as FerretId, ferret as FerretId) &&
        !api.mayTouch(ferret as FerretId, caller as FerretId)
      )
        throw new ApiError(403, 'a ferret reads only a pack in its own lineage', 'forbidden');
      return root;
    };
    const sitrepOf = async (id: string) => {
      const found = await ferrets().sitrep(id as FerretId);
      return found === undefined ? undefined : { lines: found.lines, blockers: found.blockers.length };
    };
    // Two viewers of one pack, or a refresh that overlaps the last, share the read already under way.
    const tableRead = shareInFlight<PackTable>();
    const factsRead = shareInFlight<{ readonly members: readonly PackEventFact[] }>();
    const table = async (ferret: string, caller?: string): Promise<PackTable | undefined> => {
      const root = await rootOf(ferret, caller);
      if (root === undefined) return undefined;
      // Two readers share a read under way only when they may read the same things: the asked ferret's pack is shared by
      // callers of one identity (a person, or one ferret), because what each may see of a member's spend is theirs alone.
      const reach = ferretReach(caller, (from, member) => ferrets().mayTouch(from as FerretId, member as FerretId));
      return await tableRead(`${root.id}\u0000${caller === undefined ? '*' : `ferret:${caller}`}`, async () => {
        const api = ferrets();
        return await readPackTable({
          root,
          ferrets: await api.list(),
          sitrep: sitrepOf,
          redact: async texts => await maskedTexts(kernel.redaction, texts),
          model: async id => await api.displayModel?.(id as FerretId),
          figures,
          spend,
          mayReadSpend: reach,
          // What the members sent the asking ferret (the pack's root for a person): ONE queue read, whatever the pack's size.
          sent: async members => {
            const mailbox = uses.mailbox.current();
            return mailbox === undefined
              ? new Map()
              : lastSentBy((await mailbox.queue((caller ?? root.id) as FerretId)).messages, members);
          },
          // A ferret above the asked one is shown under the very test that let the caller ask: it is in the caller's lineage.
          mayShowAbove: above =>
            caller === undefined ||
            api.mayTouch(caller as FerretId, above as FerretId) ||
            api.mayTouch(above as FerretId, caller as FerretId),
          nowMs: kernel.clock.nowMs(),
        });
      });
    };

    /**
     * The pack's state-changes log. It reads only what the log is made of — who is in the pack, each one's state and its PR — and
     * never the table's figures, models or excerpts, so a pack of dozens of ferrets costs the sitrep reads and nothing more.
     */
    const events = async (
      ferret: string,
      caller: string | undefined,
      limit: number,
    ): Promise<PackEvents | undefined> => {
      const root = await rootOf(ferret, caller);
      if (root === undefined) return undefined;
      const facts = await factsRead(root.id, async () => {
        const read = await readPackFacts({
          root,
          ferrets: await ferrets().list(),
          sitrep: sitrepOf,
          nowMs: kernel.clock.nowMs(),
        });
        return {
          members: read.members.slice(1).map(({ ferret: member }, index): PackEventFact => {
            const parent = member.parent?.trim();
            return {
              id: member.id,
              name: member.name,
              ...(parent === undefined || parent === '' ? {} : { parent }),
              state: packRowState(member.state, read.sitreps[index + 1]?.blockers ?? 0),
              createdAt: member.createdAt,
              stateAt: member.stateAt,
              pr: prOf(read.sitreps[index + 1]?.lines ?? []),
            };
          }),
        };
      });
      return buildPackEvents(root, facts.members, limit, kernel.clock.nowMs());
    };

    /**
     * Who wrote to whom in the pack. The pack is its whole LINEAGE (ended helpers too, whatever their end time), so a helper that
     * stopped hours ago is still drawn and named. Each member's Mailbox stores (the delivery queue and the send ledger) are read
     * once, four members at a time, at most {@link PACK_MESSAGES_MEMBERS_MAX} of them (the live ones first, then the ones that
     * ended), each reduced AT ONCE to rows of id, time, sender and outcome: no message text is ever kept. The answer is shared for
     * 30 s between viewers of one pack and expired entries are dropped.
     */
    const mailRead = shareInFlight<readonly MemberMail[]>();
    const mailKept = new Map<string, { readonly at: number; readonly mail: readonly MemberMail[] }>();
    const MAIL_KEEP_MS = 30_000;
    const messages = async (
      ferret: string,
      caller: string | undefined,
      options: { readonly limit: number; readonly includeFerretry: boolean },
    ): Promise<PackMessages | undefined> => {
      const root = await rootOf(ferret, caller);
      if (root === undefined) return undefined;
      const nowMs = kernel.clock.nowMs();
      for (const [key, entry] of mailKept) if (nowMs - entry.at >= MAIL_KEEP_MS) mailKept.delete(key);
      const below = packMembers(await ferrets().list(), root.id.trim(), nowMs, Number.POSITIVE_INFINITY).map(
        ({ ferret: member }) => member,
      );
      const lineage = [root, ...below];
      // Read order past the cap: the asked ferret first, then the live ones in tree order, then the ended ones NEWEST-ENDED FIRST (by
      // their own end time, not by name), so what is left out is always what ended longest ago.
      const endedMs = (member: FerretSummary): number => {
        const at = Date.parse(member.stateAt);
        return Number.isNaN(at) ? 0 : at;
      };
      const ordered = [
        root,
        ...below.filter(member => member.state !== 'stopped'),
        ...below.filter(member => member.state === 'stopped').sort((a, b) => endedMs(b) - endedMs(a)),
      ];
      const read = ordered.slice(0, PACK_MESSAGES_MEMBERS_MAX);
      const kept = mailKept.get(root.id);
      const mail =
        kept !== undefined
          ? kept.mail
          : await mailRead(root.id, async () => {
              const mailbox: MailboxApi | undefined = uses.mailbox.current();
              const got = await mapBounded(read, 4, async (member): Promise<MemberMail> => {
                if (mailbox === undefined) return { id: member.id, name: member.name, rows: [], unreadable: true };
                const id = member.id as FerretId;
                const [queue, sends] = await Promise.all([
                  mailbox.queue(id).then(
                    found => found.messages,
                    () => undefined,
                  ),
                  mailbox.sends(id).then(
                    found => found.sends,
                    () => undefined,
                  ),
                ]);
                return { id: member.id, name: member.name, ...reduceMail(queue, sends) };
              });
              mailKept.set(root.id, { at: kernel.clock.nowMs(), mail: got });
              return got;
            });
      return buildPackMessages(
        root,
        lineage.map(({ id, name }) => ({ id, name })),
        mail,
        { ...options, notRead: lineage.length - read.length, nowMs },
      );
    };

    const readSwitch = async (ferret: string): Promise<FerretPackSwitch | undefined> =>
      (await ferrets().get(ferret as FerretId)) === undefined
        ? undefined
        : { enabled: (await switches.get(ferret)) ?? true };

    const setSwitch = async (ferret: string, enabled: boolean): Promise<FerretPackPatchResult | undefined> => {
      const summary = await ferrets().get(ferret as FerretId);
      if (summary === undefined) return undefined;
      const before = await switches.get(ferret);
      await switches.set(ferret, enabled, kernel.clock.now());
      return {
        ferret: summary,
        ...packSwitchOutcome({ enabled: before, running: summary.state !== 'stopped' }, enabled),
      };
    };

    const view = async (): Promise<PackView> => {
      const [base, undo, status] = await Promise.all([service.view(), guideFile.undoable(), cleanUp.status()]);
      return { ...base, ...(undo === undefined ? {} : { undo }), cleanUp: status };
    };

    return {
      routes: packRoutes(
        {
          service,
          routing: {
            cleanUp: {
              status: async () => await cleanUp.status(),
              start: async (request: PackCleanUpRequest) => await cleanUp.start(request),
              job: async id => await cleanUp.job(id),
            },
            file: {
              undoable: async () => await guideFile.undoable(),
              accept: async request => await guideFile.accept(request),
              undo: async () => await guideFile.undo(),
            },
          },
          table,
          events,
          messages,
          readSwitch,
          setSwitch,
        },
        kernel.redaction,
        kernel.log,
      ),
      provides: {
        packs: {
          view,
          recommend: async input => await service.recommend(input),
          routingLine: async () => await routingKeep.line(),
          instructed: async ferret => await instructed(ferret),
          result: async ferret => await result(ferret),
          table: async (ferret, caller) => await table(ferret, caller),
          setSwitch,
        },
      },
      hooks: {
        // `fy new --auto`: which runtime, model and effort to start on. Packs is the one owner of the order
        // (`automaticOrder`); Ferrets starts exactly what this names and refuses when it names nothing.
        'start.choose:packs': {
          choose: async input => await service.choose(input),
          preview: async input => await service.preview(input),
        },
        // Admission (RULING #43): Packs' OWN yes here is the only thing that admits a helper; Ferrets refuses a child
        // Packs did not answer for. A started child's depth and how many its parent may have, whichever command started
        // it; a resume is answered yes without the limits, as today.
        'start.decide': async input => {
          // The roots are resolved through their links, as the folder is (`realFolder`), only for a start that asked.
          const scratch = scratchDecision(
            input,
            input.allowScratch === false ? await resolveScratchRoots(SCRATCH_ROOTS, realPathOf) : SCRATCH_ROOTS,
          );
          if (scratch !== undefined) return scratch;
          const parent = limitedParent(input);
          return startDecision(
            parent === undefined ? undefined : await packFerrets.parent(parent, input.ferret),
            config().limits,
          );
        },
        // What a ferret is TOLD about Pack mode, decided at every launch. The learning miner, the clean-up ferret and a
        // warden's lineage are never told (today's `ordinaryFerret`), so none of them can start helpers unattended.
        'launch.parts': () => [
          {
            id: 'packs',
            item: {
              parts: async spec => {
                const env = await launchEnvironment(
                  config(),
                  {
                    eligible: await packFerrets.eligible(spec.ferret),
                    ownSwitch: await switches.get(spec.ferret),
                    depth: await packFerrets.depth(spec.ferret),
                  },
                  async () =>
                    await withinTime(routingKeep.line(), ROUTING_DEADLINE_MS, (ms, fn) =>
                      kernel.clock.after(milliseconds(ms), fn),
                    ),
                  message => kernel.log.warn(message),
                );
                return [{ kind: 'env' as const, env }];
              },
            },
          },
        ],
      },
    };
  },
});
