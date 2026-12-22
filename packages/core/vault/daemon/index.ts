import type { FerretId, KernelPorts, SecretResolver } from '@ferretry/kernel/contract';
import { SecretOwnerReveal, secretRevealRoute } from './lib/secrets/owner-reveal.ts';
import type { FerretState } from '@ferretry/core-ferrets/contract';
import { auditKind } from '@ferretry/core-gate/contract';
import { implementDaemon, type Needer, neederMayReach, perNeeder } from '@ferretry/kernel/manifest';
import { err, ok, type Result } from '@ferretry/std';
import manifest from '../manifest.ts';
import {
  type AuthorizedOutcome,
  type CredentialPlacement,
  MINTED_DEFAULT_BODY_BYTES,
  MINTED_ECHO_MASK,
  type MintedExchangeOutcome,
  MintedExchangeRequestSchema,
  MintsFile,
  CredentialPlacementSchema,
  EVERY_TERMINAL_READER,
  EveryTerminalFile,
  type OutboundHttpRequest,
  OutboundHttpRequestSchema,
  RedactionSources,
  ProfileSecrets,
  type DaemonId,
  SecretCloneParts,
  type SecretCloneAccounts,
  SecretScopes,
  SecretsChanged,
  type SecretName,
  type SecretScope,
  SecretUseRequestSchema,
  type SecretUseCommand,
  type SecretUseBoundary,
  type SecretUseRefusal,
  type SecretUseResult,
  type VaultApi,
  VaultConfigFile,
} from '../contract/index.ts';
import { KernelOutboundTransport } from './adapters/secrets/kernel-outbound-transport.ts';
import { ConfigSecretLimits } from './adapters/secrets/config-secret-limits.ts';
import { KernelProgramProof } from './adapters/secrets/kernel-program-proof.ts';
import { ConfigSecretRecipes } from './adapters/secrets/config-secret-recipes.ts';
import { KernelSealedDocuments } from './adapters/secrets/kernel-sealed-documents.ts';
import { kernelSealedFiles } from './adapters/secrets/kernel-sealed-files.ts';
import { KernelSecretChildRunner } from './adapters/secrets/kernel-secret-child-runner.ts';
import { FileSecretDocumentStore } from './adapters/secrets/file-secret-document-store.ts';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { keychainFinder } from './adapters/secrets/keychain-finder.ts';
import { placedKeyFiles } from './adapters/secrets/placed-key-files.ts';
import { KeyPlacement } from './lib/secrets/key-placement.ts';
import { keyDoctor } from './lib/secrets/key-doctor.ts';
import { FileSecretKey, WebCryptoSecretCipher } from './adapters/secrets/webcrypto-secret-cipher.ts';
import { buildInputs } from './inputs.ts';
import type { AccountId, TwoFactorId } from './lib/inputs/borrowed.ts';
import { EphemeralAwareRedactor } from './lib/inputs/ephemeral-redactor.ts';
import { EphemeralValues } from './lib/inputs/ephemeral-values.ts';
import { InputRequestError } from './lib/inputs/errors.ts';
import { secretRouteHandlers } from './lib/runtime/mounts/secrets.ts';
import { OutboundProviderAuthorizer } from './lib/secrets/authorizer.ts';
import { echoMask, maskReplyHeaders, maskText, sanitizeBody } from '../contract/echo-mask.ts';
import { EveryTerminalMarks } from './lib/secrets/every-terminal.ts';
import { admitUse, hasAnyLimit, type LimitRefusals, refuseHost, refuseUnnamedHost } from './lib/secrets/limits.ts';
import { MintLedger } from './lib/secrets/mint-ledger.ts';
import { sameText } from './lib/secrets/same-text.ts';
import {
  isCoreNeeder,
  isMintedSecret,
  mayRunProgram,
  mayTouchSecret,
  mayUseSecret,
  namesAreNarrowed,
  reachableHosts,
  secretsNamedBy,
  UndeclaredProgramError,
  UndeclaredSecretError,
} from './lib/secrets/reach.ts';
import { ChildEnvironments, namesSecret } from './lib/secrets/child-environments.ts';
import {
  type CloneAudit,
  type SecretCloneIdentitySource,
  SecretExportService,
  SecretImportService,
} from './lib/secrets/clone.ts';
import { HoldRegistry } from './lib/secrets/output-guard.ts';
import { launchEnvironment } from './lib/secrets/policy.ts';
import { VaultRedaction } from './lib/secrets/read-scope.ts';
import { callerOf, isPlainName, lookupFor, resolveSecret, type SecretCaller } from './lib/secrets/resolve.ts';
import { DeclaredMaskSource } from './lib/secrets/mask-source.ts';
import { combinedValues, SecretRedactor } from './lib/secrets/redaction.ts';
import { savedRedaction } from './lib/secrets/saved-redaction.ts';
import { UnknownSecretError } from './lib/secrets/types.ts';
import { SecretUseError, SecretUseService } from './lib/secrets/use.ts';
import { allowedDestination, optionalSecretReferenceOf, secretReferencesIn } from '../contract/index.ts';
import { SecretDirectory, SecretVault } from './lib/secrets/vault.ts';

/**
 * The machine's own identity, for copying secrets between machines: the kernel keeps the key and signs an offer's fields
 * under the secret-offer label (`kernel.signer.signSecretOffer`, allowed to the Vault alone) — nothing reads the key.
 */
const kernelCloneIdentity = (kernel: Pick<KernelPorts, 'identity' | 'signer'>): SecretCloneIdentitySource => ({
  daemonId: async () => kernel.identity.daemonId as DaemonId,
  signOffer: async fields => {
    const signed = await kernel.signer.signSecretOffer({ ...fields });
    return { ...signed, daemonId: signed.daemonId as DaemonId };
  },
});

/** The one plugin that looks at a page's number and a terminal's prompt for a phone approval, and may ask whether a ferret steered. */
const PHONE_APPROVAL_LOOKER = 'accounts';
/** The one plugin that captures a secure copy: it runs the command and holds the value in the masking registry. */
const SECURE_COPY_OWNER = 'accounts';
/** The plugins whose request tools carry a ferret's `push: true` raise. */
const PHONE_APPROVAL_RAISERS: readonly string[] = ['browsers', 'terminals'];

/**
 * The Vault's daemon half (§2.2): the sealed store and key (byte for byte, spine D16), `${secret:NAME}` use, the
 * authorized fetch, the read-scoped redaction and the output guard. Every value-holder is built HERE and nowhere
 * else, so the list of things that can open the vault is this function (S7):
 *
 *   redaction · use · child environments (the fleet launch's, now `childEnvironment`) · authorized fetch · export ·
 *   the kernel's own `${secret:NAME}` lookup (`secretResolver`, kernel-bound: no route, tool or half is handed it).
 *
 * The vault KEY has one more holder, as today (the MCP sign-in's and the accounts' second documents, the link keys):
 * `sealedDocuments`, which opens only the calling plugin's own documents and never `vault.json`.
 *
 * The routes are handed `SecretDirectory` and the services, never a `SecretVault` (S6).
 */

export default implementDaemon(manifest, {
  build(ctx) {
    const { kernel } = ctx;
    const sealedFiles = kernelSealedFiles(kernel.state);
    // Where the key rests (a keychain where there is one, the file otherwise): the store, the cipher and every sealed
    // document read "the key file" through this and follow the key with no change of their own.
    const placement = new KeyPlacement({
      files: sealedFiles,
      hasSealedDocuments: () => key.hasSealedDocuments(),
      keychain: keychainFinder({
        paths: kernel.paths,
        spawn: kernel.spawn,
        daemonId: kernel.identity.daemonId,
      }),
    });
    const files = placedKeyFiles(sealedFiles, placement);
    const store = new FileSecretDocumentStore(files);
    const key = new FileSecretKey(files);
    const cipher = new WebCryptoSecretCipher(key);
    const directory = new SecretDirectory(store, cipher, kernel.clock);
    const vault = new SecretVault(store, cipher);
    const environments = new ChildEnvironments();
    const holds = new HoldRegistry();

    const inputClock = { now: () => kernel.clock.nowMs() };
    const values = new EphemeralValues(inputClock);
    // Declaration metadata names even a failed or stopped provider, so only an undeclared source masks nothing; a
    // declared one that is not live is unavailable and refuses (S19).
    const contributedMasks = new DeclaredMaskSource(() => {
      if (ctx.hooks.declaredProvider(RedactionSources, 'source') === undefined) return 'absent';
      return ctx.hooks.provider(RedactionSources, 'source');
    });
    // The vault is matched by digest (one matcher per vault version); only the contributed values are opened per read.
    const maskSources = combinedValues(vault, contributedMasks);
    const durableMasks = combinedValues(vault, { values: async () => await contributedMasks.durableValues() });
    const masks = new EphemeralAwareRedactor(new SecretRedactor(maskSources), values);
    // An index of masked text is made under every DURABLE value: the vault's secrets AND the logins' passwords and seeds Accounts contributes,
    // named by one identity over both stores' sealed entries. Typed values and unsaved memory-only stages are masked in the live answer below.
    const redaction = new VaultRedaction(
      maskSources,
      scrub => masks.scope(scrub),
      savedRedaction(durableMasks, { vault, contributed: contributedMasks }),
    );
    const redact = async (text: string): Promise<string> => await masks.redact(text);
    const secretStore = directory;
    // Ferrets already needs Vault: lifecycle events carry status without a reverse needs edge (I108).
    // Unknown or unreadable status keeps masking, as today; only known ends release the typed values.
    const ferretStates = new Map<string, FerretState | 'gone'>();
    const ferretEnded = async (ferret: FerretId): Promise<boolean> => {
      const state = ferretStates.get(ferret);
      return state === 'stopped' || state === 'gone';
    };
    // The project a ferret was started in, asked of Ferrets (which stamped it) and of nobody else. Absent, unavailable or
    // throwing: no project, so the caller reaches the machine's secrets only (docs/secrets.md › Scopes).
    const projectOf = async (ferret: string): Promise<string | undefined> => {
      if (ctx.hooks.declaredProvider(SecretScopes, 'ferrets') === undefined) return undefined;
      const provider = ctx.hooks.provider(SecretScopes, 'ferrets');
      return provider === 'unavailable' ? undefined : await provider.projectOf(ferret);
    };
    // Each secret's own limits (docs/secrets.md › Per-secret limits): `config/vault-limits/<NAME>.yaml`, never the sealed vault.
    const limits = new ConfigSecretLimits(kernel.config);
    const inputs = buildInputs(ctx, { values, redact, secretStore, ferretEnded, projectOf, limits });
    // The operator's `secretEnvironment` recipes are `config/vault.yaml` (`VaultConfigFile`), read on every use so an
    // edit lands without a restart; the one adapter is both the recipe source and the listing's references, so the two
    // never disagree. GAP (for the lead): the fleet accounts' references (Accounts' and Logins' code) are not offered
    // by those ports yet, so the listing shows the recipes' only.
    const recipes = new ConfigSecretRecipes(() => kernel.config.file(VaultConfigFile)?.secretEnvironment ?? {});
    // A refusal of a limit is recorded in the security log by NAME: the secret, what was refused and which limit; never a value.
    const limitRefusals: LimitRefusals = {
      refused: event => {
        void ctx.needs.gate
          .audit({
            event: auditKind('secrets.used'),
            actor: { kind: 'host' },
            subject: event.secret,
            outcome: 'refused',
            detail: { limit: event.kind, target: event.target },
          })
          .catch(() => undefined);
      },
    };
    const programProof = new KernelProgramProof(kernel.paths);
    const uses = new SecretUseService(
      vault,
      new KernelSecretChildRunner(kernel.spawn, kernel.clock),
      environments,
      recipes,
      masks,
      { limits, proof: programProof, refusals: limitRefusals },
    );
    const mints = new MintLedger({
      read: async () => {
        const read = await kernel.state.read(MintsFile);
        if (!read.ok) throw new Error('the mint ledger could not be read');
        return read.value;
      },
      update: async change => {
        const done = await kernel.state.update(MintsFile, current => change(current ?? { format: 1, entries: {} }));
        if (!done.ok) throw new Error('the mint ledger could not be written');
      },
    });
    // The names the owner marked "In every terminal": their own file, read afresh at every use (never a value).
    const everyTerminal = new EveryTerminalMarks(
      {
        read: async () => {
          const read = await kernel.state.read(EveryTerminalFile);
          if (!read.ok) throw new Error('the every-terminal marks could not be read');
          return read.value;
        },
        update: async change => {
          const done = await kernel.state.update(EveryTerminalFile, current =>
            change(current ?? { format: 1, names: [] }),
          );
          if (!done.ok) throw new Error('the every-terminal marks could not be written');
        },
        // A damaged file is removed (which clears the damage note) and a fresh empty document written in its place.
        reset: async () => {
          await kernel.state.remove(EveryTerminalFile);
          await kernel.state.write(EveryTerminalFile, { format: 1, names: [] });
        },
      },
      // A mark names a MACHINE secret: a stored scoped key (a hand-edited marks file) is never opened, so no scope is read.
      async name => (isPlainName(name) ? await vault.openEntry(name) : undefined),
      // A terminal is an unrestricted shell: a secret with ANY limit (or limits that cannot be read) is never given to one.
      name => hasAnyLimit(limits, name),
      // Said once per name, by name, never a value: the open still goes ahead without it (docs/secrets.md › In every terminal).
      // ONE bounded record PER name (a secret name is at most 64 characters, so a batch never overflows a field and each
      // pause is its own row in the journal, never folded into another's).
      names => {
        for (const name of names)
          void ctx.needs.gate
            .audit({
              event: auditKind('secrets.used'),
              actor: { kind: 'host' },
              subject: name,
              outcome: 'refused',
              detail: { action: 'every-terminal-paused', name, why: 'has limits' },
            })
            .catch(() => undefined);
      },
    );
    const authorizer = new OutboundProviderAuthorizer(
      vault,
      new KernelOutboundTransport(kernel.fetch, kernel.clock),
      limits,
      limitRefusals,
    );
    const crypto = new WebCryptoCloneCrypto();
    // The accounts part of a copy is Accounts' (the `secrets.clone-parts` hook): absent or unavailable, a copy of accounts is refused.
    const cloneAccounts = (): SecretCloneAccounts | undefined => {
      if (ctx.hooks.declaredProvider(SecretCloneParts, 'accounts') === undefined) return undefined;
      const provider = ctx.hooks.provider(SecretCloneParts, 'accounts');
      return provider === 'unavailable' ? undefined : provider;
    };
    // A copy leaves one summary record by import id, and one per account by handle (a record's text is short): names and counts only.
    const auditClone: CloneAudit = record => {
      const event = auditKind(record.direction === 'export' ? 'secrets.used' : 'secrets.changed');
      const action = record.direction === 'export' ? 'clone-export' : 'clone-import';
      const names = (list: readonly string[]): string => list.join(',').slice(0, 160) || 'none';
      const note = (subject: string, detail: Record<string, string | number | boolean>): void => {
        void ctx.needs.gate
          .audit({
            event,
            actor: { kind: 'host' },
            subject,
            outcome: record.incomplete === true ? 'failed' : 'succeeded',
            detail: { action, importId: record.importId, ...detail },
          })
          .catch(() => undefined);
      };
      note(record.importId, {
        peer: record.peer,
        secrets: record.secrets,
        ...(record.accounts === undefined ? {} : { accounts: record.accounts.length, seeds: record.seeds === true }),
        ...(record.accountsSkipped === undefined ? {} : { accountsSkipped: record.accountsSkipped }),
        // A copy that stopped part-way says so, with the handles that are here and the secrets that are not (a record's text is short).
        ...(record.incomplete === true
          ? {
              incomplete: true,
              accountsFiled: names(record.accounts ?? []),
              secretsNotFiled: names(record.secretsNotFiled ?? []),
            }
          : {}),
      });
      for (const id of record.accounts ?? []) note(id, { account: true });
    };
    const imports = new SecretImportService({
      crypto,
      identity: kernelCloneIdentity(kernel),
      directory,
      clock: kernel.clock,
      accounts: cloneAccounts,
      audit: auditClone,
    });
    const exports = new SecretExportService({
      crypto,
      identity: kernelCloneIdentity(kernel),
      vault,
      directory,
      clock: kernel.clock,
      accounts: cloneAccounts,
      audit: auditClone,
    });

    let generation = 0;
    const changed = (): void => {
      generation += 1;
      kernel.events.publish(SecretsChanged, { generation });
    };
    // A create-only write by a plugin (`permissions.createSecrets`) leaves a `secrets.changed` record in the security log: the
    // secret's NAME and the plugin that filed it, never a value, a digest or a write identity. The route that carried the act
    // (the fleet apply) records who asked; this records what was added. The log reports its own failures; the write is decided.
    const auditCreate = async (
      plugin: string,
      name: string,
      outcome: 'succeeded' | 'refused',
      action: 'import-create' | 'import-take-back' = 'import-create',
    ): Promise<void> => {
      try {
        await ctx.needs.gate.audit({
          event: auditKind('secrets.changed'),
          actor: { kind: 'host' },
          subject: name,
          outcome,
          detail: { action, plugin },
        });
      } catch {
        // see above
      }
    };

    const callerFor = async (ferret: string | undefined): Promise<SecretCaller> => await callerOf(ferret, projectOf);
    // A name that resolved from a narrower scope than the machine is written to the security log by NAME and SCOPE, never a value.
    const auditScope =
      (action: string, event: 'secrets.used' | 'secrets.changed', ferret?: string) =>
      (name: string, scope: SecretScope): void => {
        void ctx.needs.gate
          .audit({
            event: auditKind(event),
            actor: { kind: 'host' },
            subject: name,
            outcome: 'succeeded',
            detail: ferret === undefined ? { action, scope } : { action, scope, ferret },
          })
          .catch(() => undefined);
      };

    const run = async (
      command: SecretUseCommand,
      ferret?: FerretId,
      boundary?: SecretUseBoundary,
    ): Promise<Result<SecretUseResult, SecretUseRefusal>> => {
      try {
        return ok(
          await uses.run(command, await callerFor(ferret), auditScope('use', 'secrets.used', ferret), boundary),
        );
      } catch (error) {
        if (error instanceof SecretUseError) return err(error.refusal);
        if (error instanceof UnknownSecretError) return err('unknown_secret');
        throw error;
      }
    };

    // Resolve every required reference or refuse; omit absent whole-value `${secret?:NAME}` references (S62–S64).
    // The handle binds requester and whether PATH named a secret; Q7 permits only that plugin's non-secret PATH.
    // A handle minted without a requester cannot be searched by a plugin.
    const mintChildEnvironment = async (
      env: Readonly<Record<string, string>>,
      requester: string | undefined,
      ferret: string | undefined,
      refuseSubscriptionLogin?: boolean,
      program?: string,
    ): ReturnType<VaultApi['childEnvironment']> => {
      // ONE reading of the caller's object: the PATH judged for a secret reference is the PATH that is resolved.
      const asked: Readonly<Record<string, string>> = Object.freeze({ ...env });
      // The ferret's own view: its ferret scope, its project's and the machine's, the narrowest winning.
      const caller = await callerFor(ferret);
      const noted = auditScope('launch', 'secrets.used', ferret);
      const held = await vault.values();
      const values = lookupFor(held, caller, noted);
      const resolved = launchEnvironment(asked, values);
      if (!resolved.ok) return err({ unknown: resolved.unknown });
      // EACH RESOLVED SECRET'S OWN PROGRAM LIMIT, against the program this launch runs: the stored key the name resolved
      // to for THIS caller (a ferret's, a project's or the machine's) is what is asked, as a use asks it.
      let admittedKeys: readonly string[] | undefined;
      if (program !== undefined) {
        const keys: string[] = [];
        for (const name of secretsNamedBy({ secrets: [], env: asked })) {
          const found = resolveSecret(name, caller, held);
          if (found.kind === 'resolved') keys.push(found.key);
        }
        const admission = await admitUse(limits, programProof, limitRefusals, keys, program);
        if (admission.kind === 'refused') return err({ unknown: [], code: 'secret_limited', sentence: admission.why });
        admittedKeys = keys;
      }
      // Classify only inside the sealed Vault -> child path, regardless of variable or provider.
      if (refuseSubscriptionLogin === true) {
        const referenced = Object.values(asked).flatMap(raw => {
          const optional = optionalSecretReferenceOf(raw);
          return optional === undefined ? secretReferencesIn(raw) : [optional];
        });
        // Classify each referenced value BEFORE template context can hide its token boundary. Unused secrets do not count.
        const material = [...referenced.map(name => values.get(name)), ...Object.values(resolved.value)];
        if (material.some(value => value !== undefined && /\bsk-ant-o(?:at|rt)\d+-/u.test(value)))
          return err({ unknown: [], code: 'subscription_login' });
      }
      return ok(
        environments.mint(resolved.value, {
          ...(requester === undefined ? {} : { requester }),
          pathFromSecret: namesSecret(asked.PATH),
          ...(admittedKeys === undefined ? {} : { admittedKeys }),
        }),
      );
    };
    // The launch's admission, ASKED AGAIN with the program that is about to run: the harness's program is read again at
    // the final start, so one that changed since (a new path, another install) is judged against the same secrets' limits
    // BEFORE the sealed handle is opened. The same decision as the first admission; a refusal is a sentence, never a value.
    const stillAdmitted: VaultApi['stillAdmitted'] = async (env, program) => {
      const keys = environments.admittedKeysOf(env);
      if (keys === undefined) return undefined;
      const admission = await admitUse(limits, programProof, limitRefusals, keys, program);
      return admission.kind === 'refused' ? admission.why : undefined;
    };
    const childEnvironment = async (
      ferret: FerretId,
      env: Readonly<Record<string, string>>,
      refuseSubscriptionLogin?: boolean,
      program?: string,
    ): ReturnType<VaultApi['childEnvironment']> =>
      await mintChildEnvironment(env, undefined, ferret, refuseSubscriptionLogin, program);

    // Kernel-only `${secret:NAME}` lookup: an unreadable store raises, answered as `unknown`.
    // No route, tool or other plugin receives this resolver.
    const secretResolver: SecretResolver = {
      // The kernel resolves a plugin's OWN configured secret: the machine's, whoever the plugin later serves.
      resolve: async name => lookupFor(await vault.values(), {}).get(name),
      // The secret's own host limit on the kernel's own send path (and `resolve`, which names no host).
      mayGoTo: (name, host) =>
        !isPlainName(name)
          ? 'a stored key is not a secret name'
          : host === undefined
            ? refuseUnnamedHost(limits, limitRefusals, name as SecretName)
            : refuseHost(limits, limitRefusals, name as SecretName, host.toLowerCase()),
    };

    // Its OWN sealed child path (secure-clip-1 fix1, P1-2): the sealed allowlist only, never the git/gh tool overlay.
    const copyRunner = new KernelSecretChildRunner(kernel.spawn, kernel.clock, undefined, true);
    const full: VaultApi = {
      maskOwnerCode: code => values.hold('owner-reveal', code, 'owner reveal', 120),
      names: async () => await directory.list(),
      has: async name => (await directory.list()).some(secret => secret.name === name),
      put: async (name, value) => {
        await directory.put(name, value);
        changed();
      },
      // A core caller's create-only write is not recorded: the ledger is for what a non-core plugin placed itself.
      putNew: async (name, value) => {
        if (!isPlainName(String(name))) throw new Error('a stored key is not a secret name');
        const written = await directory.putNewIdentified(name, value);
        if (written.kind === 'stored') changed();
        return written.kind;
      },
      remove: async name => {
        // A removed secret takes its "In every terminal" mark with it (first: a failed removal then only tightens).
        await everyTerminal.forget(name);
        const removed = await directory.remove(name);
        if (removed) changed();
        return removed;
      },
      run,
      authorizeFetch: async (
        name: SecretName,
        hostAllowlist: readonly string[],
        request: OutboundHttpRequest,
        placement?: CredentialPlacement,
      ): Promise<AuthorizedOutcome> => await authorizer.send(name, hostAllowlist, request, placement),
      childEnvironment,
      stillAdmitted,
      raiseInput: async (ferret, raise) => {
        try {
          return ok(await inputs.service.raiseForFerret(ferret, raise));
        } catch (error) {
          if (error instanceof InputRequestError) return err(error.message);
          throw error;
        }
      },
      cancelInput: async (ferret, id) => await inputs.service.cancelForFerret(ferret, id),
      inputState: async id => await inputs.service.requestState(id),
      // What a ferret did to a page and where page scripts ran, told by Browsers (lead DECISIONS-2 #5, I98–I100):
      // the login observer's act notes and the machine-wide script taint a page card's lock reads.
      pageActed: (ferret, script) => inputs.observer?.acted(ferret, 'browser', script) ?? { placed: () => undefined },
      scriptRunning: () => {
        const ended = [inputs.scripts.running(), inputs.grants.running?.() ?? (() => undefined)];
        return () => {
          for (const end of ended) end();
        };
      },
      // A person took a page over (Browsers): a paste still waiting for the owner into it is refused now (secure-clip-1 fix1, P2-5).
      pageTakenOver: async (ferret, keys) => await inputs.service.pageTakenOver(ferret, keys),
      // Which identity's page is on which host, told by Browsers: handed to the saved-logins provider (Accounts), if one is bound.
      pageNoticed: async report => await inputs.noticed(report),
      scriptedOn: host => {
        inputs.scripts.scriptedOn(host);
        inputs.grants.scriptedOn?.(host);
      },
      // The input card a 2FA seed is set up from (Accounts, I173): where the daemon saw its target, and "use it now".
      cardTarget: requestId => inputs.service.cardTarget(requestId),
      inputOpen: ferret => inputs.service.hasOpen(ferret),
      useNow: async (requestId, use) =>
        await inputs.service.useNow(requestId, {
          ...use,
          account: use.account as AccountId,
          factor: use.factor as TwoFactorId,
        }),
      // Approve on your phone: the looks Accounts' approval makes and the raise a request tool hands on. `apiFor`
      // narrows who is handed which; a needer outside both lists is handed none (fail closed).
      pushNumber: async (ferret, key) => await inputs.phoneReach.pushNumber(ferret, key),
      observeTerminal: async (ferret, key) => await inputs.phoneReach.observeTerminal(ferret, key),
      terminalLook: async (ferret, key) => await inputs.phoneReach.terminalLook(ferret, key),
      tainted: (ferret, kind, since) => inputs.phoneReach.tainted(ferret, kind, since),
      raisePhoneApproval: async (ferret, ask) => await inputs.phoneReach.raisePhoneApproval(ferret, ask),
      // A secure copy (docs/secure-copy.md): the command it captures runs with NO shell and an environment that holds
      // nothing but what the kernel host allows every child (no admin token, none of the daemon's secrets); what it
      // printed goes once to the service that seals it. The masking registry is the one the input bridge uses.
      captureCommand: async spec =>
        await copyRunner.run({
          command: spec.command,
          cwd: spec.cwd,
          env: environments.mint({}, { requester: SECURE_COPY_OWNER }),
          timeoutMs: spec.timeoutMs,
          maxOutputBytes: spec.maxOutputBytes,
        }),
      maskCopy: {
        hold: (ferret, value, marker, until) => values.holdUntil(ferret, value, marker, until),
        retime: (ferret, marker, until) => values.retime(ferret, marker, until),
        holdScrollback: (ferret, value, marker) => values.holdScrollback(ferret, value, marker),
        scrollbackFull: (ferret, marker) => values.scrollbackFull(ferret, marker),
      },
    };

    /**
     * "In every terminal": the marked secrets as one open's environment, for Terminals alone. The security log gets one
     * record per open that carried any (the NAMES, never a value); a refusal is logged too, naming the secret that
     * could not be had. A log that cannot be written never decides the open.
     */
    const everyTerminalEnvironment: NonNullable<VaultApi['everyTerminalEnvironment']> = async () => {
      // The FINAL check comes first and nothing is awaited after it: the record below says what was actually delivered, so a
      // name the check withheld gets only its pause record (said by the check itself) and never a `succeeded` one.
      const outcome = everyTerminal.settle(await everyTerminal.environment());
      const names = outcome.ok
        ? Object.keys(outcome.value)
        : outcome.error.kind === 'missing'
          ? [outcome.error.name]
          : [];
      // One bounded record per name given (a refusal with no name is one record of its own). Written without being awaited,
      // so a slow or failing log neither decides the open nor lets a limit saved meanwhile outlast the final check.
      for (const name of outcome.ok ? names : names.length > 0 ? names : [undefined])
        void ctx.needs.gate
          .audit({
            event: auditKind('secrets.used'),
            actor: { kind: 'host' },
            subject: name ?? 'every-terminal',
            outcome: outcome.ok ? 'succeeded' : 'refused',
            detail: { action: 'every-terminal', ...(name === undefined ? {} : { name }) },
          })
          .catch(() => undefined);
      return outcome;
    };

    /** The names a runtime's profile references, from Runtimes (the hook's one provider); none when it is off or fails. */
    const profileReferences = async (runtime: string): Promise<ReadonlySet<string>> => {
      try {
        if (ctx.hooks.declaredProvider(ProfileSecrets, 'profiles') === undefined) return new Set();
        const provider = ctx.hooks.provider(ProfileSecrets, 'profiles');
        return provider === 'unavailable' ? new Set() : new Set(await provider.references(runtime));
      } catch {
        return new Set();
      }
    };

    // The ONE place a needer's own mint is opened (a minted send and a retried import's same-value check share it): ONE
    // reading of the store gives the entry's write identity and its value, and the entry is handed on only while the mint
    // ledger says this needer made that very write. `undefined` for a name not held or not this needer's.
    const openOwnMint = async (
      neederId: string,
      name: SecretName,
    ): Promise<{ readonly write: string; readonly value: string } | undefined> => {
      // A STORED KEY is never a name: refused before the store is opened, so a scoped entry cannot be read as a plugin's mint.
      if (!isPlainName(name)) return undefined;
      const opened = await vault.openEntry(name);
      return opened !== undefined && (await mints.mintedBy(neederId, name, opened.write)) ? opened : undefined;
    };

    /**
     * ONE request with a secret the needer MINTED placed on it, answered as the reply (a stream a caller reads for itself),
     * the credential masked out of it. The name must be one the ledger says THIS needer wrote the current value of; the
     * request is parsed once into plain data; the destination must be a host the needer's own `network` allows; nothing
     * the caller sent already carries the credential header; a redirect is never followed.
     */
    const fetchMinted = async (
      needer: Needer,
      name: SecretName,
      asked: unknown,
      placementAsked?: unknown,
    ): Promise<MintedExchangeOutcome> => {
      const request = MintedExchangeRequestSchema.safeParse(asked);
      const placed = CredentialPlacementSchema.safeParse(
        placementAsked ?? { header: 'authorization', scheme: 'Bearer' },
      );
      if (!request.success || !placed.success) return { kind: 'refused' };
      const secret = String(name);
      // A stored key is never a name: refused before any limit is read for it.
      if (!isPlainName(secret)) return { kind: 'refused' };
      // A name the needer only CREATED (`putNew`) is never placed: it may add and take back such a key, not use it.
      if (!isMintedSecret(needer, secret)) return { kind: 'refused' };
      let parsed: URL;
      try {
        parsed = new URL(request.data.url);
      } catch {
        return { kind: 'refused' };
      }
      // The destination is one the KERNEL says this plugin may reach (its `network` of every kind, a resolver's answer
      // included), and a plain https (or this machine's http) address.
      const mayReach = needer.mayReach ?? ((hostname: string) => neederMayReach(needer, hostname));
      if (!allowedDestination(request.data.url, [parsed.host.toLowerCase()]) || !mayReach(parsed.hostname, parsed.host))
        return { kind: 'refused' };
      const placement = placed.data;
      const carries = (header: string): boolean =>
        Object.keys(request.data.headers).some(name => name.toLowerCase() === header.toLowerCase());
      // The secret's own host limit holds for a minted secret too.
      if (refuseHost(limits, limitRefusals, secret as SecretName, parsed.host.toLowerCase()) !== undefined)
        return { kind: 'refused' };
      if (carries(placement.header)) return { kind: 'refused' };
      // A caller `Host` header is never forwarded (as `kernel.secrets.send`): the connection goes to the host the
      // permission was checked for, and nothing re-aims it.
      if (carries('host')) return { kind: 'refused' };
      // ONE reading of the store gives both the entry's write identity and its value, so what the ledger authorizes is
      // exactly what is sent: a write that lands after this read cannot swap in a value the plugin did not mint.
      let opened: { readonly value: string } | undefined;
      try {
        opened = await openOwnMint(needer.id, secret as SecretName);
      } catch {
        return { kind: 'vault_damaged' };
      }
      if (opened === undefined) return { kind: 'refused' };
      const value = opened.value.trim();
      if (value.length === 0) return { kind: 'secret_missing' };
      const credential = placement.scheme === undefined ? value : `${placement.scheme} ${value}`;
      let response: Response;
      try {
        response = await kernel.fetch.request(request.data.url, {
          method: request.data.method,
          // A body the Vault cannot read is a body it cannot mask: it asks for the plain one.
          headers: { 'accept-encoding': 'identity', ...request.data.headers, [placement.header]: credential },
          ...(request.data.body === undefined ? {} : { body: request.data.body }),
          ...(request.data.signal === undefined ? {} : { signal: request.data.signal }),
          redirect: 'manual',
        });
      } catch (error) {
        if (request.data.signal?.aborted === true) return { kind: 'aborted' };
        return {
          kind: 'unreachable',
          certificate: error instanceof Error && /certificate|ssl|tls/iu.test(error.message),
        };
      }
      // Sanitized HERE, by the holder of what was sent, against the value AS SENT (not whatever the store holds now).
      const around = echoMask([value, credential], MINTED_ECHO_MASK);
      try {
        return {
          kind: 'response',
          status: response.status,
          statusText: maskText(response.statusText, around),
          headers: maskReplyHeaders(response.headers, around),
          body: await sanitizeBody(response, around, request.data.maxBodyBytes ?? MINTED_DEFAULT_BODY_BYTES),
        };
      } catch {
        if (request.data.signal?.aborted === true) return { kind: 'aborted' };
        return { kind: 'unreachable', certificate: false };
      }
    };

    /**
     * THE PORT EACH PLUGIN IS HANDED (§3.7), built once per needing plugin by the kernel. A core caller gets the
     * Vault's own reach; any other plugin gets the same port with the three calls that spend something narrowed to
     * what it is already allowed: a host its manifest's `network` names, a secret its manifest or its own records
     * name ({@link mayUseSecret}), a program its manifest's `spawn` names. A request outside is refused the way
     * today's Vault refuses a host, secret or program it does not allow.
     */
    const apiFor = (needer: Needer): VaultApi => {
      // Every needer's handles name it as their requester (`searchPathOf`), the core ones included.
      const ownChildEnvironment: VaultApi['childEnvironment'] = async (ferret, env, refuseSubscriptionLogin, program) =>
        await mintChildEnvironment(env, needer.id, ferret, refuseSubscriptionLogin, program);
      if (isCoreNeeder(needer)) return { ...full, childEnvironment: ownChildEnvironment };
      // The phone approval's reach is by name: the service that looks (Accounts) and the tools that raise (Browsers, Terminals).
      // Every other needer is handed none of it, so a plugin cannot read a page's number or the prompt of
      // a terminal, or raise an approval, by holding the Vault port.
      const {
        pushNumber,
        observeTerminal,
        terminalLook,
        tainted,
        raisePhoneApproval,
        captureCommand,
        maskCopy,
        maskOwnerCode,
        pageTakenOver,
        pageNoticed,
        inputOpen,
        putNew,
        ...rest
      } = full;
      return {
        ...rest,
        ...(needer.id === SECURE_COPY_OWNER ? { captureCommand, maskCopy, maskOwnerCode } : {}),
        // Browsers alone reports a takeover: the report ends waiting pastes, so no other plugin may make one.
        ...(needer.id === 'browsers' ? { pageTakenOver, pageNoticed } : {}),
        // Terminals alone opens terminals and jobs, so it alone is handed the marked secrets' environment.
        ...(needer.id === EVERY_TERMINAL_READER ? { everyTerminalEnvironment } : {}),
        ...(needer.id === PHONE_APPROVAL_LOOKER
          ? { pushNumber, observeTerminal, terminalLook, tainted, inputOpen }
          : {}),
        ...(PHONE_APPROVAL_RAISERS.includes(needer.id) ? { raisePhoneApproval } : {}),
        // LIST reach: the secrets this needer may use or mints itself. WRITE reach is narrower: only the names it MINTS, so a
        // plugin cannot overwrite or delete a secret it merely uses (an owner's GITHUB_TOKEN named in its records), nor see
        // the owner's others (credential substitution, S12).
        names: async () =>
          namesAreNarrowed(needer)
            ? (await full.names()).filter(secret => mayTouchSecret(needer, secret.name))
            : await full.names(),
        has: async name => mayTouchSecret(needer, String(name)) && (await full.has(name)),
        ...(needer.id === 'relocate'
          ? {
              hasForRuntime: async (runtime: string, name: SecretName) =>
                (await profileReferences(runtime)).has(name) && (await full.has(name)),
            }
          : {}),
        put: async (name, value) => {
          const secret = String(name);
          if (!isMintedSecret(needer, secret)) throw new UndeclaredSecretError(needer, secret, 'write');
          // The write is recorded as THIS plugin's: only a value a plugin wrote itself is one it may place on a request.
          await mints.record(
            needer.id,
            secret as SecretName,
            await directory.putIdentified(secret as SecretName, value),
          );
          changed();
        },
        // CREATE-ONLY, for the plugin whose manifest declares `permissions.createSecrets` (Runtimes' import): any name the Vault
        // does not hold yet, recorded as this plugin's write; a held name answers `exists` and nothing is touched.
        ...(needer.permissions.createSecrets === true && putNew !== undefined
          ? {
              putNew: async (name: SecretName, value: string) => {
                const secret = String(name);
                // A stored key is never a name: refused before anything is created or recorded as this plugin's mint.
                if (!isPlainName(secret)) throw new UndeclaredSecretError(needer, secret, 'write');
                const written = await directory.putNewIdentified(secret as SecretName, value);
                if (written.kind === 'exists') {
                  await auditCreate(needer.id, secret, 'refused');
                  return 'exists' as const;
                }
                await mints.record(needer.id, secret as SecretName, written.write);
                changed();
                await auditCreate(needer.id, secret, 'succeeded');
                return 'stored' as const;
              },
              // The undo of a create, by NAME: only while the entry is still this plugin's own write. It reads nothing out
              // and grants no read of the name, which stays outside the plugin's minted names.
              takeBackNew: async (name: SecretName) => {
                if ((await openOwnMint(needer.id, name)) === undefined) return false;
                const removed = await full.remove(name);
                await mints.forget(name).catch(() => undefined);
                if (removed) {
                  changed();
                  await auditCreate(needer.id, String(name), 'succeeded', 'import-take-back');
                }
                return removed;
              },
              // One boolean, decided in here: the entry must be THIS plugin's own create (the ledger's word) and equal.
              filedSame: async (name: SecretName, value: string) => {
                const opened = await openOwnMint(needer.id, name);
                return opened !== undefined && sameText(opened.value, value);
              },
            }
          : {}),
        remove: async name => {
          const secret = String(name);
          if (!isMintedSecret(needer, secret)) throw new UndeclaredSecretError(needer, secret, 'remove');
          const removed = await full.remove(secret as SecretName);
          await mints.forget(secret as SecretName).catch(() => undefined);
          return removed;
        },
        fetchMinted: async (name, asked, placement) => await fetchMinted(needer, name, asked, placement),
        // The ONE getter: only for the plugin that declares `permissions.revealMinted` (the kernel's boot lets only MCP and the ChatGPT sign-in declare it), and only for a value the
        // mint ledger says it wrote itself (`openOwnMint`, the same word `fetchMinted` takes).
        ...(needer.permissions.revealMinted === true
          ? {
              mintedValue: async (name: SecretName) =>
                isMintedSecret(needer, String(name)) ? (await openOwnMint(needer.id, name))?.value : undefined,
            }
          : {}),
        // Every narrowed call reads what the caller passed ONCE, into plain data of its own, checks that copy and uses
        // only that copy: a getter on the caller's object cannot show a declared value to the check and another to the use.
        run: async (asked, ferret, boundary) => {
          const command = SecretUseRequestSchema.parse(asked);
          const program = command.command[0];
          if (program === undefined || !mayRunProgram(needer, program))
            throw new UndeclaredProgramError(needer, program ?? '');
          if (!secretsNamedBy(command).every(name => mayUseSecret(needer, name))) return err('unknown_secret');
          return await full.run(command, ferret, boundary);
        },
        authorizeFetch: async (name, hostAllowlist, request, placement) => {
          const secret = String(name);
          const hosts = [...hostAllowlist].map(String);
          // The request and the placement are PARSED once into plain data; only that copy is checked and sent (S162).
          const copy = OutboundHttpRequestSchema.safeParse(request);
          const placed = placement === undefined ? undefined : CredentialPlacementSchema.safeParse(placement);
          if (!copy.success || (placed !== undefined && !placed.success)) return { kind: 'refused' };
          if (!mayUseSecret(needer, secret)) return { kind: 'refused' };
          return await full.authorizeFetch(
            secret as SecretName,
            reachableHosts(needer, hosts),
            copy.data,
            placed?.data,
          );
        },
        childEnvironment: async (ferret, asked, refuseSubscriptionLogin, program) => {
          const env = SecretUseRequestSchema.shape.env.parse({ ...asked });
          const refused = secretsNamedBy({ secrets: [], env }).filter(name => !mayUseSecret(needer, name));
          if (refused.length > 0) return err({ unknown: refused });
          return await ownChildEnvironment(ferret, env, refuseSubscriptionLogin, program);
        },
        ...(needer.permissions.profileSecrets === true
          ? {
              // One command for one runtime: what the needer may use, plus the names that runtime's profile references,
              // asked of Runtimes AFRESH for this call and kept by nothing. No value is returned; the kernel opens the handle.
              childEnvironmentForRuntime: async (runtime, asked) => {
                const env = SecretUseRequestSchema.shape.env.parse({ ...asked });
                const granted = await profileReferences(runtime);
                const refused = secretsNamedBy({ secrets: [], env }).filter(
                  name => !mayUseSecret(needer, name) && !granted.has(name),
                );
                if (refused.length > 0) return err({ unknown: refused });
                // Not a ferret's start: the machine's secrets only.
                return await mintChildEnvironment(env, needer.id, undefined);
              },
            }
          : {}),
      };
    };

    return {
      doctor: { 'vault-key': keyDoctor(() => placement.report()) },
      routes: {
        'POST /v1/secrets/reveal': secretRevealRoute(ctx.needs.gate, new SecretOwnerReveal(store, cipher)),
        ...secretRouteHandlers({
          directory,
          references: recipes,
          uses,
          imports,
          exports,
          everyTerminal,
          limits,
          changed,
          callerFor,
          projectOf,
          scopeNoted: auditScope,
        }),
        ...inputs.routes,
      },
      tools: { ...inputs.tools },
      provides: {
        vault: perNeeder(apiFor),
        outputGuard: holds,
        inputHolds: inputs.holds,
        redaction,
        childEnvironments: environments,
        // Each plugin's OWN sealed documents, over the state port the kernel rooted at its folder (change C).
        sealedDocuments: new KernelSealedDocuments(key, kernel.clock),
        secretResolver,
      },
      subscribers: {
        'ferrets.changed': async ({ ferret, state, gone }) => {
          const wasGone = ferretStates.get(ferret) === 'gone';
          if (gone === true) ferretStates.set(ferret, 'gone');
          else if (state !== undefined) ferretStates.set(ferret, state);
          if (await ferretEnded(ferret as FerretId)) {
            await inputs.service.sessionEnded(ferret);
            // A ferret's own secrets end with it, except the ones the owner kept: only on a FINAL end (it left Ferrets' live
            // list), once. A `stopped` ferret can resume, and a restart stops every ferret before it revives, so a stop keeps them.
            if (!wasGone && gone === true && (await directory.dropFerret(ferret)) > 0) changed();
          }
        },
        // The owner's dismissal of an input card ends its request: a wake-up only, the truth is the answers feed.
        'asks.v2.changed': async () => await inputs.drainAnswers(),
        'asks.v2.answered': async () => await inputs.drainAnswers(),
      },
    };
  },
});
