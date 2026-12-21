import { ApiError, type RouteHandler, type MemberRouteHandler } from '@ferretry/kernel/contract';
import { buildGitHubRoutes } from './features/share/index.ts';
import { RegistryPublicIntake } from './lib/registry-installs/public-intake.ts';
import { PublicGitHubReader } from './adapters/public-github-reader.ts';
import { GitHubIntake } from './lib/share/github.ts';
import { publicInstallRoutes } from './lib/routes/public-installs.ts';
import { linkOpenRoutes } from './lib/routes/link-open.ts';
import { implementDaemon, type DaemonHalf } from '@ferretry/kernel/manifest';
import { auditKind } from '@ferretry/core-gate/contract';
import { milliseconds } from '@ferretry/std';
import { createHash } from './adapters/share-code-hasher.ts';
import manifest from '../manifest.ts';
import {
  RegistryChanged,
  RegistryFindSources,
  RegistryInstallSummarySchema,
  RegistryParts,
} from '../contract/index.ts';
import {
  RegistryLinkKeys,
  RegistryInstallPrefs,
  RegistryFirstSeen,
  RegistryFindIndexState,
  RegistryPulls,
  RegistrySites,
} from '../contract/storage.ts';
import { RegistryConfigFile, MEMBER_UNLOCK_DAYS } from '../contract/config.ts';
import {
  documentStore,
  blobStore,
  linkKeyVault,
  linksDamage,
  membersDamage,
  registriesDamage,
  installsDamage,
  sitesDamage,
  firstSeenDamage,
} from './adapters/state.ts';
import { itemProviders } from './adapters/items.ts';
import { FIND_INDEX_WORKER_URL, findIndexClient } from './adapters/find/index-client.ts';
import { RegistryFindService } from './lib/find/service.ts';
import { findInstalledFacts, findOwnLists } from './lib/find/own-lists.ts';
import { registryFindRoutes } from './lib/routes/registry-find.ts';
import { APP_ORIGIN, DIRECTORY_ORIGIN, connectionFacts, type RegistryKernel } from './adapters/host-facts.ts';
import { toBase64Url } from './lib/relay-wire/index.ts';
import { WebCryptoSessionCrypto } from './adapters/web-crypto.ts';
import { StatePasskeyStore } from './adapters/member-passkey-store.ts';
import { StateUnlockLedger } from './adapters/member-unlocks.ts';
import { memberVerifier } from './adapters/access.ts';
import { guestMode } from './adapters/guest-mode.ts';
import { LiveGuestSessions } from './lib/registry-public/sessions.ts';
import { GuestBudget } from './lib/registry-public/budget.ts';
import { publicGuestRoutes } from './lib/registry-public/routes.ts';
import { memberMode } from './adapters/member-mode.ts';
import { HttpLinkStoreClient } from './adapters/http-link-store-client.ts';
import { ConfiguredLinkStoreLocator } from './adapters/link-store-locator.ts';
import { SharedRegistryService } from './lib/shared-registries/service.ts';
import { RegistryDocumentSchema, EMPTY_REGISTRIES_DOCUMENT } from './lib/shared-registries/document.ts';
import { linkUsageOf } from './lib/registry-links/usage.ts';
import { RegistryLinkService } from './lib/registry-links/service.ts';
import { LinksDocumentSchema, EMPTY_LINKS_DOCUMENT, type LinksDocument } from './lib/registry-links/document.ts';
import { linkStoreHosts } from './lib/registry-links/store-origin.ts';
import { RegistryMemberService } from './lib/registry-members/service.ts';
import { MemberPasskeyService } from './lib/registry-members/passkeys.ts';
import { MemberJoinGate } from './lib/registry-members/join.ts';
import { MemberJoinProver } from './lib/registry-members/join-proof.ts';
import { LiveMemberSessions } from './lib/registry-members/sessions.ts';
import { shareLinkTarget } from './lib/registry-members/link-target.ts';
import { memberFailure, sharedRoutes } from './lib/registry-members/shared-routes.ts';
import {
  MembersDocumentSchema,
  SharesDocumentSchema,
  EMPTY_MEMBERS_DOCUMENT,
  EMPTY_SHARES_DOCUMENT,
} from './lib/registry-members/document.ts';
import { ChallengeLedger } from './lib/member-passkeys/challenges.ts';
import { RegistryInstallService } from './lib/registry-installs/service.ts';
import { machineInventory } from './lib/registry-installs/safety.ts';
import { RegistryPartInstalls } from './lib/registry-installs/parts.ts';
import { RegistryApprovedReaders } from './lib/registry-installs/approved-readers.ts';
import { RegistryInstallStateSchema, EMPTY_REGISTRY_INSTALL_STATE } from './lib/registry-installs/store.ts';
import { EMPTY_FIRST_SEEN, FirstSeenStateSchema } from './lib/registry-installs/first-seen.ts';
import { RegistryInstallPrefsStateSchema, EMPTY_REGISTRY_INSTALL_PREFS } from './lib/registry-installs/prefs.ts';
import { registryPublicRoutes } from './lib/routes/registry-public.ts';
import { sharedRegistryRoutes } from './lib/routes/shared-registries.ts';
import { registryMemberRoutes } from './lib/routes/registry-members.ts';
import { registryLinkRoutes } from './lib/routes/registry-links.ts';
import { registryInstallRoutes } from './lib/routes/registry-installs.ts';
import { registryPullsRoutes } from './lib/routes/registry-pulls.ts';
import { PulledItems } from './lib/pulls/service.ts';
import { EMPTY_REGISTRY_PULLS, RegistryPullsStateSchema } from './lib/pulls/state.ts';
import { registrySiteRoutes } from './lib/routes/registry-sites.ts';
import { EMPTY_SITES_DOCUMENT, RegistrySiteService, RegistrySitesDocumentSchema } from './lib/sites/service.ts';
import { makeSite } from './lib/sites/make.ts';
import type { AuditEntry } from './lib/audit.ts';
import type { DocumentDamage } from './adapters/state.ts';

/** Composition moved from today's daemon/bin/fyd.ts registry block; all IO is through declared ports. */
export default implementDaemon(manifest, {
  // Find's index thread: `fyd --check` starts and stops it, so a binary that did not carry it is seen at once.
  workers: { 'find-index': FIND_INDEX_WORKER_URL },
  build(ctx) {
    const kernel = ctx.kernel as RegistryKernel;
    const now = () => kernel.clock.nowMs();
    const crypto = new WebCryptoSessionCrypto();
    const facts = connectionFacts(ctx.uses.connections);
    const providers = itemProviders(ctx.hooks, ctx.uses.projects);
    const file = (name: string) => {
      const declared = manifest.data.state.find(state => state.name === name);
      if (declared === undefined) throw new TypeError(`Registries did not declare ${name}.`);
      return declared;
    };
    /** Set once Find is built below: it reads registries and installs again after either changes. */
    let findChanged = (): void => undefined;
    const changed = (change: 'registry' | 'share' | 'member' | 'link' | 'install') => {
      if (change === 'registry' || change === 'install') findChanged();
      kernel.events.publish(RegistryChanged, { change });
    };
    // read-scoped: none — declared typed state stores are composed here; no file or secret text is displayed.
    function store<T>(
      name: string,
      schema: import('zod').z.ZodType<T>,
      empty: T,
      change: 'registry' | 'share' | 'member' | 'link' | 'install',
      damage: DocumentDamage,
    ) {
      const document = documentStore(kernel.state, file(name), schema, empty, damage);
      return {
        read: document.read,
        write: async (value: T) => {
          await document.write(value);
          changed(change);
        },
      };
    }
    const registryDocuments = store(
      'registries',
      RegistryDocumentSchema,
      EMPTY_REGISTRIES_DOCUMENT,
      'registry',
      registriesDamage,
    );
    const linkStore = store('links', LinksDocumentSchema, EMPTY_LINKS_DOCUMENT, 'link', linksDamage);
    // The network resolver is synchronous, so the stores remembered by links are kept in memory: read once at boot,
    // then replaced on every link write (a write made before the boot read finishes wins).
    let rememberedStores: readonly string[] = [];
    let linkWritten = false;
    void linkStore
      .read()
      .then(document => {
        if (!linkWritten) rememberedStores = document.links.map(link => link.storeOrigin);
      })
      .catch(() => undefined);
    const linkDocuments = {
      read: linkStore.read,
      write: async (document: LinksDocument) => {
        linkWritten = true;
        await linkStore.write(document);
        rememberedStores = document.links.map(link => link.storeOrigin);
      },
    };
    const identity = {
      identity: async () => ({ daemonId: kernel.identity.daemonId, signer: kernel.signer }),
      publisherName: () => kernel.identity.daemonName,
    };
    const audit = {
      record: async (entry: AuditEntry) => await ctx.needs.gate.audit({ ...entry, event: auditKind(entry.event) }),
    };
    const currentIdentity = () => kernel.identity;
    /** `registries.yaml` `memberUnlockDays` (1..90, default 30), read live; raising it loosens, so it is the owner's. */
    const unlockDays = () => kernel.config.file(RegistryConfigFile)?.memberUnlockDays ?? MEMBER_UNLOCK_DAYS.default;
    const publisher = () => {
      const connection = ctx.uses.connections.current();
      if (connection === undefined || facts() === undefined)
        throw new ApiError(503, 'Connections cannot describe this machine.', 'signing_unavailable');
      // "Relay off" is Connections' word to a pairing device, not an address a registry member could dial.
      const carriers = connection.carriers().filter(carrier => carrier.kind !== 'relay-off');
      return { ...currentIdentity(), carriers, memberUnlockDays: unlockDays() };
    };
    const live = new LiveMemberSessions();
    const guestLive = new LiveGuestSessions();
    const guestBudget = new GuestBudget();
    const members = new RegistryMemberService({
      members: store('members', MembersDocumentSchema, EMPTY_MEMBERS_DOCUMENT, 'member', membersDamage),
      shares: store('shares', SharesDocumentSchema, EMPTY_SHARES_DOCUMENT, 'share', membersDamage),
      hasher: { hex: text => createHash(text) },
      crypto,
      registries: { knownIds: async () => new Set((await registries.list()).registries.map(registry => registry.id)) },
      links: {
        target: () => {
          const connection = facts();
          return shareLinkTarget(
            connection?.advertisement,
            kernel.identity.daemonId,
            connection === undefined ? '' : APP_ORIGIN,
            connection?.discoveredRelayUrl,
          );
        },
      },
      sessions: {
        closeMember: async memberId => await live.closeMember(memberId),
        closeKey: async (memberId, keyId) => {
          await live.closeKey(memberId, keyId);
          await passkeys.forgetKey(keyId);
        },
      },
      audit,
      now,
    });
    const passkeyStore = new StatePasskeyStore(kernel.state, file('member-passkeys'));
    const verifier = memberVerifier(ctx.needs.access);
    const random = { bytes: (length: number) => crypto.randomBytes(length) };
    const clock = { nowMs: now };
    // TODO(Access contract): today's `passkeysChanged` signal ('member-key-forgotten', so Accounts' sign-in rules drop a
    // forgotten browser's passkeys) has no hook on Access's port yet; wire `passkeysChanged` here when it does.
    const passkeys = new MemberPasskeyService({
      store: passkeyStore,
      verifier,
      challenges: new ChallengeLedger(),
      random,
      clock,
      unlocks: new StateUnlockLedger(kernel.state, file('member-unlocks'), () => currentIdentity().daemonId),
      members,
      registryNames: async () =>
        new Map((await registries.list()).registries.map(registry => [registry.id, registry.name])),
      allowedOrigins: () => facts()?.allowedOrigins ?? [],
      relyingPartyName: 'Ferretry',
      daemonName: () => currentIdentity().daemonName,
      unlockDays,
      audit,
    });
    const join = new MemberJoinGate({
      members,
      proof: new MemberJoinProver({
        passkeysOf: async memberId => await passkeys.passkeysOf(memberId),
        store: passkeyStore,
        verifier,
        random,
        clock,
        allowedOrigins: () => facts()?.allowedOrigins ?? [],
      }),
      publisher,
      audit,
      now,
      after: (run, ms) => {
        kernel.clock.after(milliseconds(ms), run);
      },
    });
    const member = memberMode({ members, passkeys, join, live });
    const registries = new SharedRegistryService({
      membership: members,
      guests: guestLive,
      linkUsage: linkUsageOf(linkDocuments),
      documents: registryDocuments,
      blobs: blobStore(kernel.state, file('blobs')),
      skillTree: providers.tree,
      parts: kind => {
        const provider = ctx.hooks.provider(RegistryParts, kind);
        return provider === 'unavailable' ? undefined : provider;
      },
      skills: providers.skills,
      mcp: providers.mcp,
      identity,
      crypto,
      now,
    });
    // Which registries are public is known before the first guest handshake, not learnt by it.
    void registries.initPublicVisibility();
    const guest = guestMode({
      registries,
      live: guestLive,
      audit,
      now,
      after: (run, ms) => {
        kernel.clock.after(milliseconds(ms), run);
      },
    });
    const guestCredentials = {
      standing: (
        holder: Parameters<typeof member.credentials.standing>[0],
        at: Parameters<typeof member.credentials.standing>[1],
      ) =>
        holder.startsWith('guest:') ? guest.credentials.standing(holder, at) : member.credentials.standing(holder, at),
      // Both counters only ever grow, so their sum changes whenever either does: a standing re-read is due.
      generation: () => member.credentials.generation() + guest.credentials.generation(),
    };
    const client = new HttpLinkStoreClient(crypto, identity, {
      fetcher: async (input, init) => await kernel.fetch.request(input, init),
    });
    const links = new RegistryLinkService({
      documents: linkDocuments,
      vault: linkKeyVault(ctx.needs.sealed.open(kernel.state, RegistryLinkKeys)),
      locator: new ConfiguredLinkStoreLocator(
        () => kernel.config.file(RegistryConfigFile)?.linkStore ?? { enabled: false },
        () => (facts() === undefined ? undefined : DIRECTORY_ORIGIN),
        client,
      ),
      client,
      items: registries,
      identity,
      crypto,
      now,
      appOrigin: APP_ORIGIN,
      random: () => {
        const bytes = crypto.randomBytes(4);
        return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) / 0x1_0000_0000;
      },
      audit,
    });
    /** Set once Find is built: a site added or removed is read (or dropped) by the next sources check, at once. */
    let sitesChanged = (): void => undefined;
    const sites = new RegistrySiteService({
      web: kernel.publicWeb,
      store: documentStore(kernel.state, RegistrySites, RegistrySitesDocumentSchema, EMPTY_SITES_DOCUMENT, sitesDamage),
      now,
      changed: () => sitesChanged(),
    });
    const installStore = store(
      'installs',
      RegistryInstallStateSchema,
      EMPTY_REGISTRY_INSTALL_STATE,
      'install',
      installsDamage('install', 'installs'),
    );
    const pullsStore = documentStore(
      kernel.state,
      RegistryPulls,
      RegistryPullsStateSchema,
      EMPTY_REGISTRY_PULLS,
      installsDamage('pull', 'pulled items'),
    );
    const parts = new RegistryPartInstalls(kind => approvedReaders.provider(kind));
    const installs = new RegistryInstallService({
      crypto,
      pulls: pullsStore,
      relisted: async () => await pulls.relisted(),
      publicReader: new RegistryPublicIntake({
        crypto,
        web: kernel.publicWeb,
        github: new GitHubIntake(new PublicGitHubReader(kernel.publicWeb, now), now),
        site: id => sites.site(id),
        list: id => {
          const source = ctx.hooks.provider(RegistryFindSources, id);
          const owner = ctx.hooks.declaredProvider(RegistryFindSources, id);
          const entry = kernel.plugins.inventory().find(plugin => plugin.id === owner && plugin.on);
          return source === 'unavailable' || entry === undefined
            ? undefined
            : { source, hosts: entry.networkHosts ?? [] };
        },
      }),
      store: installStore,
      prefs: documentStore(
        kernel.state,
        RegistryInstallPrefs,
        RegistryInstallPrefsStateSchema,
        EMPTY_REGISTRY_INSTALL_PREFS,
        installsDamage('preference', 'preferences'),
      ),
      firstSeen: documentStore(
        kernel.state,
        RegistryFirstSeen,
        FirstSeenStateSchema,
        EMPTY_FIRST_SEEN,
        firstSeenDamage,
      ),
      projectRoots: providers.projectRoots,
      mcpFiles: providers.mcpFiles,
      skillFiles: providers.skillFiles,
      runtimeSkills: providers.assets,
      fleet: providers.runtime,
      inventory: async () => await machineInventory(providers.skills, providers.mcp),
      packageTargets: async () => ({
        projectRoots: ((await ctx.uses.projects.current()?.list()) ?? []).map(project => project.path),
        runtimes: ((await ctx.uses.runtimes.current()?.list()) ?? []).map(({ id, profile, harness }) => ({
          id,
          name: id,
          profile,
          harness,
        })),
      }),
      parts,
      secretNames: async () => new Set((await ctx.needs.vault.names()).map(secret => secret.name)),
      now,
      mint: prefix => `${prefix}_${toBase64Url(crypto.randomBytes(16))}`,
    });
    const pulls = new PulledItems({
      crypto,
      installs: installStore,
      store: pullsStore,
      parts,
      exclusive: work => installs.exclusive(work),
      now,
    });
    const approvedReaders = new RegistryApprovedReaders(
      () => ctx.hooks.providers(RegistryParts),
      kind => installs.approvedParts(kind),
      () => !kernel.lifecycle.stopping(),
    );
    approvedReaders.wire();
    const findAfter = (ms: number, run: () => void) => kernel.clock.after(milliseconds(ms), run);
    const findIndex = findIndexClient({
      workers: kernel.workers,
      clock: kernel.clock,
      remove: async () => await kernel.state.remove(RegistryFindIndexState),
      rebuild: () => void find.rebuilt().catch(() => undefined),
    });
    const find = new RegistryFindService({
      index: findIndex,
      own: async () =>
        await findOwnLists({ registries: async () => await registries.list(), installs: () => installs.list() }),
      installed: async () => findInstalledFacts(await installs.list()),
      // A list whose plugin is off provides nothing, so its rows go.
      lists: () => [
        ...sites.lists().map(list => ({
          id: list.address.id,
          source: `site:${list.address.id}`,
          name: list.name,
          type: 'public' as const,
          page: async (cursor: string | undefined, signal: AbortSignal) => await list.page(cursor, signal),
        })),
        ...[...ctx.hooks.providers(RegistryFindSources)].map(([id, list]) => ({
          id,
          source: `hook:${id}`,
          name: list.name,
          type: 'public' as const,
          ...(list.active === undefined ? {} : { active: () => list.active?.() ?? true }),
          page: async (cursor: string | undefined, signal: AbortSignal) => await list.page(cursor, signal),
        })),
      ],
      now,
      after: findAfter,
    });
    findChanged = () => find.changed();
    sitesChanged = () => find.start(undefined, true);
    kernel.lifecycle.onStop(async () => {
      await find.close();
      await findIndex.close();
    });
    const main = [
      ...buildGitHubRoutes(kernel),
      ...publicInstallRoutes(installs),
      ...registrySiteRoutes({
        list: async () => await sites.list(),
        add: async address => await sites.add(address),
        offers: async address => await sites.offers(address),
        remove: async id => {
          await sites.remove(id);
        },
        exportRegistry: async id => await registries.exportRegistry(id, {}),
        make: makeSite,
      }),
      ...linkOpenRoutes(installs),
      ...registryFindRoutes(find),
      ...sharedRegistryRoutes({ registries }),
      ...registryPublicRoutes({
        registries,
        target: () => {
          const connection = facts();
          return shareLinkTarget(
            connection?.advertisement,
            kernel.identity.daemonId,
            APP_ORIGIN,
            connection?.discoveredRelayUrl,
          );
        },
      }),
      ...registryMemberRoutes({ members }),
      ...registryLinkRoutes({ links }),
      ...registryInstallRoutes(installs),
      ...registryPullsRoutes(pulls),
    ];
    const routes = Object.fromEntries(main.map(route => [`${route.method} ${route.path}`, route.handle])) as Record<
      string,
      RouteHandler
    >;
    const shared = sharedRoutes({
      members,
      passkeys,
      sessions: live,
      registries: {
        registries: async () =>
          (await registries.list()).registries.map(({ id, name, revision }) => ({ id, name, revision })),
        signedManifest: async id => await registries.signedManifest(id),
        versionsRevision: async (id, item) => await registries.versionsRevision(id, item),
        signedVersions: async (id, item) => await registries.signedVersions(id, item),
        frozenItem: async (id, item, version) => await registries.frozenItem(id, item, version),
      },
      publisher,
      contractHash: () => kernel.contract.hash('member'),
      audit,
      now,
    });
    const memberRoutes = Object.fromEntries(
      shared.map(route => [
        `${route.method} ${route.path}`,
        (async call => {
          try {
            const page = member.pages.get(call.session);
            const access = await members.access(call.principal.holder);
            if (page === undefined || access === undefined || page.keyId !== access.keyId)
              throw new ApiError(401, 'this browser is no longer registered here', 'unauthorized');
            if (route.needs === 'unlocked' && passkeys.unlockExpiresAt(access.keyId) === undefined)
              throw new ApiError(403, 'unlock with your passkey first', 'member_locked');
            return await route.handle({
              request: call.request,
              params: call.params,
              access,
              appSession: page.appSession,
              sessionId: call.session,
            });
          } catch (error) {
            // The member side's refusals answer as they always did: their own code and status, never a bare 500.
            throw memberFailure(error);
          }
        }) satisfies MemberRouteHandler,
      ]),
    ) as Record<string, MemberRouteHandler>;
    for (const route of publicGuestRoutes({ registries, budget: guestBudget, now })) {
      memberRoutes[`${route.method} ${route.path}`] = (async call => {
        if (call.principal.kind !== 'guest')
          throw new ApiError(403, 'This route is for public registry guests.', 'forbidden');
        return await route.handle({
          request: call.request,
          params: call.params,
          holder: call.principal.holder,
          session: call.session,
        });
      }) satisfies MemberRouteHandler;
    }
    for (const route of manifest.actions.routes)
      if (routes[route.key] === undefined) throw new TypeError(`Registries has no handler for ${route.key}.`);
    for (const route of manifest.actions.memberRoutes)
      if (memberRoutes[route.key] === undefined)
        throw new TypeError(`Registries has no member handler for ${route.key}.`);
    // A withdrawal or a block that could not park every plugin is finished here at boot, and again by the next report or block.
    kernel.jobs.add({
      id: 'registries-pulls-settle',
      schedule: { onceAfterStart: true },
      run: async () => {
        const settled = await pulls.settle();
        if (settled.incomplete > 0)
          kernel.log.warn(
            `${settled.incomplete} code plugin(s) could not be parked or released; they will be tried again.`,
          );
      },
    });
    kernel.jobs.add({
      id: 'registries-load-members',
      schedule: { onceAfterStart: true },
      run: async () => {
        await members.ready();
        const notice = await passkeys.restore();
        if (notice !== undefined) kernel.log.warn(notice);
      },
    });
    for (const [id, every, run] of [
      [
        'registries-sweep',
        60_000,
        async () => {
          await members.sweep();
        },
      ],
      [
        'registries-link-reconcile',
        60_000,
        async () => {
          await links.reconcile();
        },
      ],
      [
        'registries-link-refresh',
        6 * 60 * 60_000,
        async () => {
          await links.refresh();
        },
      ],
    ] as const) {
      kernel.jobs.add({ id: `${id}-boot`, schedule: { onceAfterStart: true }, run });
      kernel.jobs.add({ id, schedule: { every: milliseconds(every) }, run });
    }
    // Find's lists: read at boot and then hourly. A search never waits for this.
    kernel.jobs.add({
      id: 'registries-find-boot',
      schedule: { onceAfterStart: true },
      lane: 'worker',
      run: async signal => find.start(signal),
    });
    kernel.jobs.add({
      id: 'registries-find',
      schedule: { every: milliseconds(60 * 60_000) },
      run: async signal => find.start(signal),
    });
    kernel.jobs.add({
      id: 'registries-find-sources',
      schedule: { every: milliseconds(60_000) },
      run: async signal => find.start(signal, true),
    });
    // `network: [{ resolver: 'link-store' }]`: the stores a link may reach, asked at each fetch with nothing about it.
    const linkStoreNetwork = (): readonly string[] => {
      const setting = kernel.config.file(RegistryConfigFile)?.linkStore;
      return linkStoreHosts({
        configured: setting !== undefined && 'url' in setting ? setting.url : undefined,
        directory: facts() === undefined ? undefined : DIRECTORY_ORIGIN,
        remembered: rememberedStores,
      });
    };
    return {
      beforeListen: async () => {
        approvedReaders.wire();
      },
      resolvers: { 'link-store': linkStoreNetwork },
      routes: routes as DaemonHalf<typeof manifest>['routes'],
      memberRoutes: memberRoutes as DaemonHalf<typeof manifest>['memberRoutes'],
      hooks: {
        'credentials:member': guestCredentials,
        'session.modes:guest': guest.mode,
        'session.modes:member': member.mode,
      },
      provides: {
        shareWindow: members.window,
        registries: {
          approvedParts: (kind: string) => installs.approvedParts(kind),
          installs: async () =>
            (await installs.list()).installs.flatMap(install =>
              install.provenance.source !== 'registry'
                ? []
                : [
                    RegistryInstallSummarySchema.parse({
                      id: install.installId,
                      registry: install.provenance.registryId,
                      item: install.provenance.itemId,
                      kind: install.provenance.kind,
                      digest: install.provenance.digest,
                    }),
                  ],
            ),
        },
      },
    };
  },
});
