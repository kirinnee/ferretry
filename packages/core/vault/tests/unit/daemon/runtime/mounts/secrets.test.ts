import { describe, it } from 'bun:test';
import {
  deviceStanding,
  ferretStanding,
  governedDeviceStanding,
  ownerStanding,
} from '@ferretry/core-gate/contract/testing';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { testArrival, device as testDevice } from '@ferretry/kernel/testing';
import {
  ApiError,
  type ApiResponse,
  type CallContext,
  type Clock,
  type FerretId,
  type LocalArrival,
} from '@ferretry/kernel/contract';
import should from 'should';
import { MAX_SECRET_VALUE_LENGTH, type SecretCloneAccounts } from '../../../../../contract/index.ts';
import manifest from '../../../../../manifest.ts';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { MAX_REQUEST_BODY_BYTES } from '../../../../../daemon/lib/api/body.ts';
import type { DaemonIdentity } from '@ferretry/std/sealing';
import { secretRouteHandlers } from '../../../../../daemon/lib/runtime/mounts/secrets.ts';
import { ChildEnvironments } from '../../../../../daemon/lib/secrets/child-environments.ts';
import { NO_REFERENCES } from '../../../../../daemon/lib/secrets/view.ts';
import { SecretDirectory, SecretVault } from '../../../../../daemon/lib/secrets/vault.ts';
import { SecretExportService, SecretImportService } from '../../../../../daemon/lib/secrets/clone.ts';
import { SecretStoreError, type SecretDocumentStore } from '../../../../../daemon/lib/secrets/types.ts';
import { FileSecretDocumentStore } from '../../../../../daemon/adapters/secrets/file-secret-document-store.ts';
import type { SealedFiles } from '../../../../../daemon/adapters/secrets/kernel-sealed-files.ts';
import { SecretUseService } from '../../../../../daemon/lib/secrets/use.ts';
import { ConfigSecretLimits } from '../../../../../daemon/adapters/secrets/config-secret-limits.ts';
import { EveryTerminalMarks } from '../../../../../daemon/lib/secrets/every-terminal.ts';
import {
  cloneIdentity,
  EchoSecretChildRunner,
  FakeSecretCipher,
  fakeLimitsConfig,
  MemoryEveryTerminalStore,
  MemorySecretDocuments,
} from '../../support.ts';

/**
 * The secret routes (today's `tests/unit/runtime/mounts/secrets.test.ts` and `secrets-agent-caller.test.ts`), at
 * handler level with Gate's standings: who may write the store, what a listing and a use answer, and the descriptors
 * the manifest declares for them.
 */

const CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const TOKEN = 'sk-live-0123456789';
const ENVS = new ChildEnvironments();

const CLONE_CRYPTO = new WebCryptoCloneCrypto();

/** A real Ed25519 identity for one machine, as the clone tests mint it. */
async function makeIdentity(): Promise<DaemonIdentity> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return await CLONE_CRYPTO.importDaemonIdentity(
    ['-----BEGIN PRIVATE KEY-----', ...(base64.match(/.{1,64}/gu) ?? []), '-----END PRIVATE KEY-----', ''].join('\n'),
  );
}

/** What a person asks a target to open: an import for these names from that source machine. */
const openBody = (source: DaemonIdentity | undefined, names: readonly string[] = ['API_KEY']) => ({
  sourceDaemonId: source?.daemonId ?? `fy_daemon_${'S'.repeat(43)}`,
  names,
});

function subsystem(
  documents: SecretDocumentStore = new MemorySecretDocuments(),
  identityKey?: DaemonIdentity,
  callerFor: (ferret: string | undefined) => Promise<{ ferret?: string; project?: string }> = async () => ({}),
  clock = CLOCK,
  accounts?: SecretCloneAccounts,
) {
  const cipher = new FakeSecretCipher();
  const directory = new SecretDirectory(documents, cipher, clock);
  const vault = new SecretVault(documents, cipher);
  const runner = new EchoSecretChildRunner(ENVS, env => `token=${env.TOKEN ?? ''}`);
  const crypto = CLONE_CRYPTO;
  const identity = cloneIdentity(crypto, identityKey);
  let changes = 0;
  let seals = 0;
  // Counts every seal that actually ran, so a refusal before it is visible as zero.
  const exports = new SecretExportService({ crypto, identity, vault, directory, clock, accounts: () => accounts });
  const seal = exports.seal.bind(exports);
  Object.assign(exports, {
    seal: async (...args: Parameters<typeof seal>) => {
      seals += 1;
      return await seal(...args);
    },
  });
  const limits = new ConfigSecretLimits(fakeLimitsConfig().config);
  const handlers = secretRouteHandlers({
    directory,
    references: NO_REFERENCES,
    uses: new SecretUseService(vault, runner, ENVS),
    imports: new SecretImportService({ crypto, identity, directory, clock, accounts: () => accounts }),
    exports,
    everyTerminal: new EveryTerminalMarks(
      new MemoryEveryTerminalStore(),
      async name => await vault.openEntry(name),
      () => false,
    ),
    limits,
    changed: () => {
      changes += 1;
    },
    callerFor,
    projectOf: async () => undefined,
    scopeNoted: () => () => undefined,
  });
  return { directory, vault, handlers, runner, changes: () => changes, seals: () => seals };
}

/** A call as the kernel hands one to a handler: the request, the raw path parameters, Gate's standing. */
function call(
  standing: ReturnType<typeof ownerStanding>,
  body?: unknown,
  params: Record<string, string> = {},
): CallContext {
  return {
    request: {
      method: 'POST',
      path: '/v1/secrets',
      query: new Map(),
      headers: new Map(),
      arrival: { kind: 'local', privileged: false } as unknown as LocalArrival,
      // Honours the bound the handler reads under, as the kernel's request does: past it, the read throws.
      text: async (limitBytes?: number) => {
        const text = body === undefined ? '' : JSON.stringify(body);
        if (limitBytes !== undefined && new TextEncoder().encode(text).byteLength > limitBytes)
          throw new Error('over the body limit');
        return text;
      },
    },
    params: new Map(Object.entries(params)),
    ...standing,
  } as CallContext;
}

const FERRET = ferretStanding('F1' as FerretId);

async function refusal(work: Promise<ApiResponse>): Promise<ApiError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

const descriptor = (key: string) => manifest.actions.routes.find(route => route.key === key);

describe('the secret routes', () => {
  it('S6 S28 ordinary routes never return a value: listings carry names and instants', async () => {
    // Arrange
    const { directory, handlers } = subsystem();
    await directory.put('TOKEN', TOKEN);

    // Act
    const listing = await handlers['GET /v1/secrets']();

    // Assert
    should(manifest.actions.routes.map(route => route.key)).not.containEql('GET /v1/secrets/:name');
    should(listing.body).not.containEql(TOKEN);
    should(JSON.parse(listing.body).secrets).deepEqual([
      { name: 'TOKEN', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    ]);
  });

  it('S28 management and use responses contain only a mask or summary', async () => {
    // Arrange
    const { handlers } = subsystem();

    // Act — the app writes a value, lists, and a use echoes it back
    const put = await handlers['POST /v1/secrets'](call(ownerStanding(), { name: 'TOKEN', value: TOKEN }));
    const listing = await handlers['GET /v1/secrets']();
    const used = await handlers['POST /v1/secrets/use'](
      call(ownerStanding(), { command: ['printenv', 'TOKEN'], cwd: '/srv/app', secrets: ['TOKEN'] }),
    );

    // Assert — no answer carries the value; the use answer holds the mask
    for (const answer of [put, listing, used]) should(answer.body).not.containEql(TOKEN);
    should(JSON.parse(used.body).stdout).equal('token=[redacted:TOKEN]');
    should(manifest.actions.routes.map(route => route.key)).not.containEql('GET /v1/secrets/:name');
  });

  it('S157 a put answers the summary only, never what it stored', async () => {
    // Arrange
    const { handlers, changes } = subsystem();

    // Act
    const answer = await handlers['POST /v1/secrets'](call(ownerStanding(), { name: 'TOKEN', value: TOKEN }));

    // Assert
    should(answer.status).equal(200);
    should(answer.body).not.containEql(TOKEN);
    should(changes()).equal(1);
  });

  it('files a value only if there is none yet when asked to, and never replaces one, also with two at once', async () => {
    // Arrange
    const { directory, handlers, changes } = subsystem();
    const file = (value: string) =>
      handlers['POST /v1/secrets'](call(ownerStanding(), { name: 'TOKEN', value, onlyNew: true }));

    // Act — two devices save the same new name in the same moment
    const both = await Promise.allSettled([file(TOKEN), file('the-second-made-up-value')]);
    const late = await refusal(file('a-third-made-up-value'));

    // Assert — the first is stored, the others are told, and nothing of theirs is written or said
    should(both.map(outcome => outcome.status)).deepEqual(['fulfilled', 'rejected']);
    should(late).match({ status: 409, code: 'secret_exists' });
    should(JSON.stringify(late.message)).not.containEql('a-third-made-up-value');
    should(changes()).equal(1);
    const used = await handlers['POST /v1/secrets/use'](
      call(ownerStanding(), { command: ['printenv', 'TOKEN'], cwd: '/srv/app', secrets: ['TOKEN'] }),
    );
    should(JSON.parse(used.body).stdout).equal('token=[redacted:TOKEN]');
    should(await directory.list()).have.length(1);

    // A plain save still replaces, and a project's own name is another secret.
    should((await handlers['POST /v1/secrets'](call(ownerStanding(), { name: 'TOKEN', value: TOKEN }))).status).equal(
      200,
    );
    const scoped = await handlers['POST /v1/secrets'](
      call(ownerStanding(), {
        name: 'TOKEN',
        value: TOKEN,
        onlyNew: true,
        target: { scope: 'project', id: '11111111-1111-4111-8111-111111111111' },
      }),
    );
    should(scoped.status).equal(200);
  });

  it('S31 a ferret can still list names and use a secret by name', async () => {
    // Arrange
    const { directory, handlers } = subsystem();
    await directory.put('TOKEN', TOKEN);

    // Act
    const used = await handlers['POST /v1/secrets/use'](
      call(FERRET, { command: ['printenv', 'TOKEN'], cwd: '/srv/app', secrets: ['TOKEN'] }),
    );

    // Assert — the child had the value; the ferret got only the mask.
    should(used.status).equal(200);
    should(JSON.parse(used.body).stdout).equal('token=[redacted:TOKEN]');
    should(used.body).not.containEql(TOKEN);
  });

  it('S32 a ferret cannot set, replace or delete a secret, and is told the two ways a value reaches the store', async () => {
    // Arrange
    const { directory, handlers } = subsystem();
    await directory.put('TOKEN', TOKEN);

    // Act
    const put = await refusal(handlers['POST /v1/secrets'](call(FERRET, { name: 'TOKEN', value: 'attacker-value' })));
    const removed = await refusal(handlers['DELETE /v1/secrets/:name'](call(FERRET, undefined, { name: 'TOKEN' })));

    // Assert
    for (const error of [put, removed]) {
      should(error.status).equal(403);
      should(error.message).containEql('input request');
      should(error.message).containEql('secure copy');
    }
    should((await directory.list()).length).equal(1);
  });

  it('S38 the list and the use sit on secrets.use; set, delete and the copy routes on secrets.configure', () => {
    // Assert
    const axis = (key: string) => descriptor(key)?.capability?.axis;
    should(axis('GET /v1/secrets')).equal('use');
    should(axis('POST /v1/secrets/use')).equal('use');
    for (const key of [
      'POST /v1/secrets',
      'DELETE /v1/secrets/:name',
      'POST /v1/secrets/imports',
      'POST /v1/secrets/imports/:importId',
      'POST /v1/secrets/exports/:importId',
    ]) {
      should(axis(key)).equal('configure');
      should(descriptor(key)?.caller).equal('person');
    }
    for (const route of manifest.actions.routes) should(route.noStore).be.true();
  });

  it('S151 filing a copy is secrets.configure, the person only', () => {
    should(descriptor('POST /v1/secrets/imports/:importId')?.capability?.axis).equal('configure');
    should(descriptor('POST /v1/secrets/imports/:importId')?.caller).equal('person');
  });

  /**
   * Copies secrets from a source machine to a target through the real handlers: the target opens an import, the
   * source seals the chosen names to it, the target files the bundle. Answers each step's JSON.
   */
  async function copied(
    prepare: (machines: { source: SecretDirectory; target: SecretDirectory }) => Promise<void>,
    names: readonly string[],
  ) {
    const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity);
    const target = subsystem(new MemorySecretDocuments(), targetIdentity);
    await prepare({ source: source.directory, target: target.directory });
    const opened = await target.handlers['POST /v1/secrets/imports'](
      call(ownerStanding(), openBody(sourceIdentity, names)),
    );
    const offer = JSON.parse(opened.body) as { readonly importId: string };
    const exportPath = { importId: offer.importId };
    const sealed = await source.handlers['POST /v1/secrets/exports/:importId'](
      call(ownerStanding(), { offer, names }, exportPath),
    );
    const { bundle } = JSON.parse(sealed.body) as { readonly bundle: unknown };
    const filed = await target.handlers['POST /v1/secrets/imports/:importId'](
      call(ownerStanding(), { bundle }, { importId: offer.importId }),
    );
    const bodyBytes = new TextEncoder().encode(JSON.stringify({ bundle })).byteLength;
    return { offer, exportPath, sealed, filed, target, bodyBytes };
  }

  /**
   * Today's audit rule for the two copy routes (`lib/audit/routes.ts`): the subject is the `importId` PATH parameter,
   * and the only field of the answer read is a list of names — `names` at the source, `imported` at the target.
   */
  const ruleRead = (importId: string, answer: string, field: 'names' | 'imported') => ({
    subject: importId,
    names: (JSON.parse(answer) as Record<string, readonly string[]>)[field],
  });

  it('S156 both ends name the same import id, names only, and the receiver records only names it imported', async () => {
    // Arrange — the target already holds DB_PASSWORD, so a copy of it is kept, not imported.
    const VALUE = 'correct-horse-battery-staple';
    const { offer, exportPath, sealed, filed } = await copied(
      async ({ source, target }) => {
        await source.put('API_KEY', TOKEN);
        await source.put('DB_PASSWORD', VALUE);
        await target.put('DB_PASSWORD', 'the-target-own-value');
      },
      ['API_KEY', 'DB_PASSWORD'],
    );

    // Act — what today's rule records at each end.
    const result = JSON.parse(filed.body) as { importId: string; imported: string[]; kept: string[] };
    const sourceRecord = ruleRead(exportPath.importId, sealed.body, 'names');
    const targetRecord = ruleRead(offer.importId, filed.body, 'imported');

    // Assert — the same import id at both ends (and in the target's own answer).
    should(sealed.status).equal(200);
    should(filed.status).equal(200);
    should(sourceRecord.subject).equal(targetRecord.subject);
    should(result.importId).equal(offer.importId);
    // Names only: the fields the rule reads are names, and no value is anywhere the rule could read it.
    should(sourceRecord.names).deepEqual(['API_KEY', 'DB_PASSWORD']);
    for (const answer of [sealed.body, filed.body]) {
      should(answer).not.containEql(TOKEN);
      should(answer).not.containEql(VALUE);
    }
    // The receiver records only what it actually imported; a kept name is reported, never recorded as filed.
    should(targetRecord.names).deepEqual(['API_KEY']);
    should(result.kept).deepEqual(['DB_PASSWORD']);
    // And the descriptors name the kinds: `secrets.used` at the source, `secrets.changed` at the target.
    const kind = (key: string) => (descriptor(key)?.audit as { readonly record?: string } | undefined)?.record;
    should(kind('POST /v1/secrets/exports/:importId')).equal('secrets.used');
    should(kind('POST /v1/secrets/imports/:importId')).equal('secrets.changed');
    should(kind('POST /v1/secrets/use')).equal('secrets.used');
    should(kind('POST /v1/secrets')).equal('secrets.changed');
    should(kind('DELETE /v1/secrets/:name')).equal('secrets.changed');
  });

  it("should file a valid import bundle past half a mebibyte, under today's request body bound", async () => {
    // Arrange — 40 secrets at the 16 KiB value ceiling seal to a bundle of roughly 875 KB.
    const names = Array.from({ length: 40 }, (_, index) => `BIG_${String(index).padStart(2, '0')}`);
    const { filed, target, bodyBytes } = await copied(async ({ source }) => {
      for (const [index, name] of names.entries())
        await source.put(name, `${name}-`.padEnd(MAX_SECRET_VALUE_LENGTH, String.fromCharCode(97 + (index % 26))));
    }, names);

    // Assert — today's bound (MAX_REQUEST_BODY_BYTES), not a tighter one, so the whole batch is filed.
    should(bodyBytes).be.above(512 * 1024);
    should(bodyBytes).be.below(MAX_REQUEST_BODY_BYTES);
    should(filed.status).equal(200);
    should((JSON.parse(filed.body) as { imported: string[] }).imported).deepEqual(names);
    should((await target.directory.list()).length).equal(40);
  });

  it('S159 S147 sealing for another machine needs a passkey for that act, even from an unlocked device', async () => {
    // Arrange — a governed device that is unlocked (stepped up) but has not proved a passkey for THIS act.
    const { handlers } = subsystem();
    const governed = {
      ...deviceStanding('phone', undefined, true),
      governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' as const }) },
    };
    const offer = {
      v: 2,
      importId: 'fy_secret_import_AAAAAAAAAAAAAAAAAAAAAA',
      daemonId: `fy_daemon_${'A'.repeat(43)}`,
      sourceDaemonId: `fy_daemon_${'B'.repeat(43)}`,
      scope: 'machine',
      names: ['TOKEN'],
      identityKey: 'AAAA',
      publicKey: 'AAAA',
      expiresAt: '2026-01-01T00:05:00.000Z',
      signature: 'AAAA',
    };

    // Act
    const answer = await handlers['POST /v1/secrets/exports/:importId'](
      call(governed as never, { offer, names: ['TOKEN'] }, { importId: offer.importId }),
    );

    // Assert — refused before anything is opened; the clone is kept and the keys are offered again on a retry.
    should(answer.status).equal(403);
    should(JSON.parse(answer.body)).match({ code: 'grant_step_up_required', demand: { act: 'clone-secrets' } });
  });

  describe('S159 S147 one proof, one seal: the proof is claimed before anything is sealed', () => {
    /** ONE fresh passkey proof: `claim` takes it in one step (Gate's registry), `taken` counts the winners. */
    function oneProof() {
      let held = true;
      let taken = 0;
      const claim = (() => {
        if (!held) return false;
        held = false;
        taken += 1;
        return true;
      }) as NonNullable<ReturnType<typeof ownerStanding>['claimFreshStepUp']>;
      return { claim, taken: () => taken };
    }
    /** A governed device the admission snapshot says is FRESH — every call is built so before any of them runs. */
    const governedOn = (claim: NonNullable<ReturnType<typeof ownerStanding>['claimFreshStepUp']>) => {
      const base = deviceStanding('phone', undefined, true);
      return {
        ...base,
        presentation: { ...base.presentation, freshStepUp: true },
        governance: { governed: true, decide: () => ({ allowed: true, refusal: 'granted' as const }) },
        claimFreshStepUp: claim,
      };
    };

    /** A source machine and a real offer from a target, so a seal that runs produces a real bundle. */
    async function sourceAndOffer(offered: readonly string[] = ['API_KEY']) {
      const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
      const source = subsystem(new MemorySecretDocuments(), sourceIdentity);
      const target = subsystem(new MemorySecretDocuments(), targetIdentity);
      await source.directory.put('API_KEY', TOKEN);
      await source.directory.put('DB_PASSWORD', 'fake-value-db-password');
      const opened = await target.handlers['POST /v1/secrets/imports'](
        call(ownerStanding(), openBody(sourceIdentity, offered)),
      );
      const offer = JSON.parse(opened.body) as { readonly importId: string };
      const seal = (standing: ReturnType<typeof governedOn> | ReturnType<typeof ownerStanding>, names = offered) =>
        source.handlers['POST /v1/secrets/exports/:importId'](
          call(standing as never, { offer, names }, { importId: offer.importId }),
        );
      return { source, seal };
    }

    it('claims the passkey proof for clone-secrets by name: a proof for another act, or for none, seals nothing', async () => {
      // Arrange
      const { seal } = await sourceAndOffer();
      const asked: unknown[] = [];
      const claim = ((act?: unknown) => {
        asked.push(act);
        return act === 'clone-secrets';
      }) as NonNullable<ReturnType<typeof ownerStanding>['claimFreshStepUp']>;

      // Act
      const answer = await seal(governedOn(claim));

      // Assert
      should(answer.status).equal(200);
      should(asked).deepEqual(['clone-secrets']);
    });

    it('claims the passkey proof for clone-secrets by name: a proof for another act, or for none, seals nothing', async () => {
      // Arrange: Access answers `true` only to an act-less claim (the proof was given for no act, or the worker's)
      const { seal } = await sourceAndOffer();
      const asked: unknown[] = [];
      const claim = ((act?: unknown) => {
        asked.push(act);
        return act === undefined;
      }) as NonNullable<ReturnType<typeof ownerStanding>['claimFreshStepUp']>;

      // Act
      const answer = await seal(governedOn(claim));

      // Assert
      should(answer.status).equal(403);
      should(JSON.parse(answer.body)).match({ code: 'grant_step_up_required', demand: { act: 'clone-secrets' } });
      should(asked).deepEqual(['clone-secrets']);
    });

    it('S159 two seals admitted on ONE fresh proof, both snapshotted fresh before either runs: exactly one seals, nothing is sealed for the other', async () => {
      // Arrange
      const { source, seal } = await sourceAndOffer();
      const proof = oneProof();
      const first = governedOn(proof.claim);
      const second = governedOn(proof.claim);

      // Act
      const answers = await Promise.all([seal(first), seal(second)]);

      // Assert
      should(answers.map(answer => answer.status).sort()).deepEqual([200, 403]);
      const refused = answers.find(answer => answer.status === 403);
      should(JSON.parse(refused?.body ?? '{}')).match({
        code: 'grant_step_up_required',
        demand: { act: 'clone-secrets' },
      });
      should(refused?.body).not.containEql('bundle');
      should(source.seals()).equal(1);
      should(proof.taken()).equal(1);
      for (const answer of answers) should(answer.body).not.containEql(TOKEN);
    });

    it('S159 a seal and a config loosening on one fresh proof, the loosening judged first: exactly one acts, nothing is sealed', async () => {
      // Arrange — the other act takes the proof through the claim every admitted call carries, as Gate's judge does.
      const { source, seal } = await sourceAndOffer();
      const proof = oneProof();
      const standing = governedOn(proof.claim);

      // Act
      const loosening = standing.claimFreshStepUp() ? 'apply' : 'hold';
      const answer = await seal(standing);

      // Assert
      should([loosening, answer.status]).deepEqual(['apply', 403]);
      should(source.seals()).equal(0);
      should(proof.taken()).equal(1);
    });

    it('S159 one fresh proof and no race: the seal runs and the proof is gone, so the next seal asks again', async () => {
      // Arrange
      const { source, seal } = await sourceAndOffer();
      const proof = oneProof();

      // Act
      const sealed = await seal(governedOn(proof.claim));
      const again = await seal(governedOn(proof.claim));

      // Assert
      should(sealed.status).equal(200);
      should(JSON.parse(sealed.body)).have.property('bundle');
      should(again.status).equal(403);
      should(source.seals()).equal(1);
      should(proof.taken()).equal(1);
    });

    it('S147 one passkey proof covers every key of a copy; a declined proof seals nothing and the next try asks again', async () => {
      // Arrange — two keys held, ONE fresh proof
      const { source, seal } = await sourceAndOffer(['API_KEY', 'DB_PASSWORD']);
      const proof = oneProof();

      // Act — one act naming both keys, then a device whose proof is gone
      const both = await seal(governedOn(proof.claim), ['API_KEY', 'DB_PASSWORD']);
      const declined = await seal(governedOn(proof.claim), ['API_KEY', 'DB_PASSWORD']);

      // Assert — one proof sealed both keys; the declined act sealed nothing and says what to do
      should(both.status).equal(200);
      should(proof.taken()).equal(1);
      should(source.seals()).equal(1);
      should(declined.status).equal(403);
      should(JSON.parse(declined.body)).match({ code: 'grant_step_up_required', demand: { act: 'clone-secrets' } });
      should(declined.body).not.containEql('bundle');
    });

    it('S159 the owner at the machine claims no proof at all', async () => {
      // Arrange
      const { source, seal } = await sourceAndOffer();
      const proof = oneProof();

      // Act
      const sealed = await seal({ ...ownerStanding(), claimFreshStepUp: proof.claim });

      // Assert
      should(sealed.status).equal(200);
      should(source.seals()).equal(1);
      should(proof.taken()).equal(0);
    });
  });

  it('S141 a listing over a damaged store says damaged with a diagnosis, never an empty list', async () => {
    // Arrange
    const { handlers } = subsystem(new MemorySecretDocuments(new SecretStoreError('key_missing', 'gone')));

    // Act
    const listing = JSON.parse((await handlers['GET /v1/secrets']()).body);

    // Assert
    should(listing.health).equal('damaged');
    should(listing.diagnosis).containEql('key');
  });

  it('S64 a use naming a secret the store does not hold is refused 404, nothing spawned', async () => {
    // Arrange
    const { handlers, runner } = subsystem();

    // Act
    const error = await refusal(
      handlers['POST /v1/secrets/use'](call(ownerStanding(), { command: ['env'], cwd: '/srv', secrets: ['NOPE'] })),
    );

    // Assert
    should(error.status).equal(404);
    should(error.code).equal('unknown_secret');
    should(runner.spec).be.undefined();
  });

  it('should refuse a relative working directory with 400 invalid_cwd', async () => {
    const { handlers } = subsystem();
    const error = await refusal(
      handlers['POST /v1/secrets/use'](call(ownerStanding(), { command: ['env'], cwd: 'rel' })),
    );
    should(error.status).equal(400);
    should(error.code).equal('invalid_cwd');
  });

  it('S150 an import takes { bundle } and nothing else', async () => {
    const { handlers } = subsystem();
    const error = await refusal(
      handlers['POST /v1/secrets/imports/:importId'](
        call(ownerStanding(), { bundle: {}, overwrite: true }, { importId: 'fy_secret_import_AAAAAAAAAAAAAAAAAAAAAA' }),
      ),
    );
    should(error.status).equal(400);
  });

  it('should answer identity_unavailable (503) while the kernel offers no identity to sign with', async () => {
    const { handlers } = subsystem();
    const error = await refusal(handlers['POST /v1/secrets/imports'](call(ownerStanding(), openBody(undefined))));
    should(error.status).equal(503);
    should(error.code).equal('identity_unavailable');
  });

  it('refuses an export without governance before reading the offer or sealing anything', async () => {
    const { handlers, seals } = subsystem();
    const missing = { ...call(ownerStanding()), governance: undefined } as unknown as CallContext;
    Object.assign(missing.request, {
      text: async () => {
        throw new Error('must not read the offer');
      },
    });

    const error = await refusal(handlers['POST /v1/secrets/exports/:importId'](missing));

    should([error.status, error.code]).eql([500, 'internal_error']);
    should(seals()).equal(0);
  });
});

describe('the secret routes: a domain failure answers as its HTTP status, never a 500', () => {
  it('S6 should answer a use of a secret this daemon does not hold as 404 unknown_secret, naming only the name', async () => {
    const { handlers } = subsystem();

    const error = await refusal(
      handlers['POST /v1/secrets/use'](call(FERRET, { command: ['env'], cwd: '/srv/app', secrets: ['MISSING'] })),
    );

    should(error.status).equal(404);
    should(error.code).equal('unknown_secret');
    should(error.message).containEql('MISSING');
  });

  it('S141 should answer a store that fails a write or a delete with the status its failure maps to', async () => {
    const { directory, handlers } = subsystem();
    Object.assign(directory, {
      put: async () => {
        throw new SecretStoreError('full', 'the store is full');
      },
      remove: async () => {
        throw new SecretStoreError('unreadable', 'the store could not be read');
      },
    });

    const put = await refusal(handlers['POST /v1/secrets'](call(ownerStanding(), { name: 'TOKEN', value: TOKEN })));
    const removed = await refusal(
      handlers['DELETE /v1/secrets/:name'](call(ownerStanding(), undefined, { name: 'TOKEN' })),
    );

    should([put.status, put.code]).eql([409, 'full']);
    should([removed.status, removed.code]).eql([500, 'unreadable']);
  });

  it('S141 should let a failure that is not a domain failure through as itself', async () => {
    const { directory, handlers } = subsystem();
    const broken = new Error('a genuine bug');
    Object.assign(directory, {
      put: async () => {
        throw broken;
      },
    });

    await handlers['POST /v1/secrets'](call(ownerStanding(), { name: 'TOKEN', value: TOKEN })).then(
      () => should.fail('', '', 'a genuine bug must not be dressed as an answer'),
      (error: unknown) => should(error).equal(broken),
    );
  });

  it('S156 should refuse filing the same bundle twice (409 import_spent), and an unknown import (404)', async () => {
    const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity);
    const target = subsystem(new MemorySecretDocuments(), targetIdentity);
    await source.directory.put('API_KEY', TOKEN);
    const offer = JSON.parse(
      (await target.handlers['POST /v1/secrets/imports'](call(ownerStanding(), openBody(sourceIdentity)))).body,
    ) as {
      readonly importId: string;
    };
    const sealed = await source.handlers['POST /v1/secrets/exports/:importId'](
      call(ownerStanding(), { offer, names: ['API_KEY'] }, { importId: offer.importId }),
    );
    const { bundle } = JSON.parse(sealed.body) as { readonly bundle: { readonly importId: string } };
    const params = { importId: offer.importId };

    await target.handlers['POST /v1/secrets/imports/:importId'](call(ownerStanding(), { bundle }, params));
    const again = await refusal(
      target.handlers['POST /v1/secrets/imports/:importId'](call(ownerStanding(), { bundle }, params)),
    );
    const stranger = await refusal(
      source.handlers['POST /v1/secrets/imports/:importId'](call(ownerStanding(), { bundle }, params)),
    );

    should([again.status, again.code]).eql([409, 'import_spent']);
    should([stranger.status, stranger.code]).eql([404, 'import_unknown']);
  });

  it('S159 should refuse sealing a secret this machine does not hold (404), and an offer that names this machine (400)', async () => {
    const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity);
    const target = subsystem(new MemorySecretDocuments(), targetIdentity);
    await source.directory.put('API_KEY', TOKEN);
    const offered = async (machine: ReturnType<typeof subsystem>, from: DaemonIdentity, names = ['API_KEY']) =>
      JSON.parse(
        (await machine.handlers['POST /v1/secrets/imports'](call(ownerStanding(), openBody(from, names)))).body,
      ) as { readonly importId: string };
    const there = await offered(target, sourceIdentity, ['MISSING']);
    // An offer THIS machine opened (for the target as its source): it cannot seal to itself.
    const here = await offered(source, targetIdentity);

    const missing = await refusal(
      source.handlers['POST /v1/secrets/exports/:importId'](
        call(ownerStanding(), { offer: there, names: ['MISSING'] }, { importId: there.importId }),
      ),
    );
    const sameMachine = await refusal(
      source.handlers['POST /v1/secrets/exports/:importId'](
        call(ownerStanding(), { offer: here, names: ['API_KEY'] }, { importId: here.importId }),
      ),
    );

    should([missing.status, missing.code]).eql([404, 'unknown_secret']);
    should([sameMachine.status, sameMachine.code]).eql([400, 'same_machine']);
  });
});

describe('source claims survive a restart and expire only with the acceptance window', () => {
  async function setup() {
    const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
    let ms = Date.parse(CLOCK.now());
    const clock = { now: () => new Date(ms).toISOString() } as unknown as Clock;
    // Reconstruct the real document adapter on restart: merely sharing a memory store would miss a parser dropping claims.
    const saved = new Map<string, string>([['key', 'fake-key']]);
    const files: SealedFiles = {
      readText: async file => saved.get(file),
      writeText: async (file, text) => {
        saved.set(file, text);
      },
    };
    const restart = () => subsystem(new FileSecretDocumentStore(files), sourceIdentity, undefined, clock);
    const source = restart();
    const target = subsystem(new MemorySecretDocuments(), targetIdentity, undefined, clock);
    await source.directory.put('API_KEY', TOKEN);
    const open = async () =>
      JSON.parse(
        (await target.handlers['POST /v1/secrets/imports'](call(ownerStanding(), openBody(sourceIdentity)))).body,
      ) as { readonly importId: string; readonly expiresAt: string };
    const seal = (machine: typeof source, offer: Awaited<ReturnType<typeof open>>) =>
      machine.handlers['POST /v1/secrets/exports/:importId'](
        call(ownerStanding(), { offer, names: ['API_KEY'] }, { importId: offer.importId }),
      );
    return {
      source,
      restart,
      open,
      seal,
      advance: (delta: number) => {
        ms += delta;
      },
    };
  }

  it('refuses a second acceptance of a live offer after restarting the source and changing its secrets', async () => {
    const { source, restart, open, seal } = await setup();
    const offer = await open();
    should((await seal(source, offer)).status).equal(200);
    await source.directory.put('OTHER_KEY', 'fake-other-secret');
    await source.directory.remove('OTHER_KEY');

    const again = await refusal(seal(restart(), offer));

    should([again.status, again.code]).eql([409, 'import_spent']);
    should(again.message).not.containEql(TOKEN);
  });

  it('refuses an in-flight claim after expiry even when another request has pruned its spent record', async () => {
    const { source, restart, open, seal, advance } = await setup();
    const offer = await open();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const values = source.vault.values.bind(source.vault);
    let reads = 0;
    Object.assign(source.vault, {
      values: async () => {
        if (reads++ === 0) {
          entered.resolve();
          await release.promise;
        }
        return await values();
      },
    });
    const pending = seal(source, offer);
    await entered.promise;
    should((await seal(source, offer)).status).equal(200);
    advance(6 * 60_000);
    should((await seal(source, await open())).status).equal(200);
    release.resolve();

    const expired = await refusal(pending);
    const afterRestart = await refusal(seal(restart(), offer));

    should([expired.status, expired.code]).eql([410, 'offer_expired']);
    should([afterRestart.status, afterRestart.code]).eql([410, 'offer_expired']);
  });

  it('keeps concurrent claims single-use and remembers the winner after restarting', async () => {
    const { source, restart, open, seal } = await setup();
    const offer = await open();

    const answers = await Promise.allSettled([seal(source, offer), seal(source, offer)]);
    const winners = answers.filter(answer => answer.status === 'fulfilled');
    const losers = answers.filter(answer => answer.status === 'rejected');

    should(winners.length).equal(1);
    should(losers.length).equal(1);
    should((losers[0] as PromiseRejectedResult).reason.code).equal('import_spent');
    const again = await refusal(seal(restart(), offer));
    should([again.status, again.code]).eql([409, 'import_spent']);
  });
});

describe('one offer is for one source and one selection, and seals once (the whole offer is signed)', () => {
  /** Three machines: the source the offer names, another that holds the same keys, and the target that opens it. */
  async function machines() {
    const [sourceIdentity, otherIdentity, targetIdentity] = await Promise.all([
      makeIdentity(),
      makeIdentity(),
      makeIdentity(),
    ]);
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity);
    const other = subsystem(new MemorySecretDocuments(), otherIdentity);
    const target = subsystem(new MemorySecretDocuments(), targetIdentity);
    for (const machine of [source, other]) {
      await machine.directory.put('API_KEY', TOKEN);
      await machine.directory.put('DB_PASSWORD', 'fake-value-db-password');
    }
    const open = async (names: readonly string[]) => {
      const opened = await target.handlers['POST /v1/secrets/imports'](
        call(ownerStanding(), openBody(sourceIdentity, names)),
      );
      return JSON.parse(opened.body) as Record<string, unknown> & { readonly importId: string };
    };
    const seal = (
      machine: typeof source,
      offer: Record<string, unknown> & { readonly importId: string },
      names: readonly string[],
    ) =>
      machine.handlers['POST /v1/secrets/exports/:importId'](
        call(ownerStanding(), { offer, names }, { importId: offer.importId }),
      );
    return { source, other, target, open, seal, sourceIdentity };
  }

  it('answers the offer with the source, the scope and the names it was opened for', async () => {
    const { open, sourceIdentity } = await machines();

    const offer = await open(['API_KEY', 'DB_PASSWORD']);

    should(offer).containEql({ sourceDaemonId: sourceIdentity.daemonId, scope: 'machine' });
    should(offer.names).deepEqual(['API_KEY', 'DB_PASSWORD']);
  });

  it('refuses an offer signed for selection A when it is presented for selection B, and when A is edited into B', async () => {
    // Arrange — the offer is for API_KEY alone; the source holds DB_PASSWORD too
    const { source, open, seal } = await machines();
    const offer = await open(['API_KEY']);

    // Act
    const other = await refusal(seal(source, offer, ['DB_PASSWORD']));
    const wider = await refusal(seal(source, offer, ['API_KEY', 'DB_PASSWORD']));
    const edited = await refusal(seal(source, { ...offer, names: ['DB_PASSWORD'] }, ['DB_PASSWORD']));

    // Assert — each is refused as an offer that is not the target's word, and none consumed the offer
    for (const error of [other, wider, edited]) should([error.status, error.code]).eql([400, 'offer_invalid']);
    const sealed = await seal(source, offer, ['API_KEY']);
    should(sealed.status).equal(200);
    should((JSON.parse(sealed.body) as { names: string[] }).names).deepEqual(['API_KEY']);
  });

  it('refuses an offer opened for one source when another machine is asked to seal it, and when the source is edited', async () => {
    // Arrange — the offer names the source machine; another machine holds the very same keys
    const { source, other, open, seal } = await machines();
    const offer = await open(['API_KEY']);

    // Act
    const elsewhere = await refusal(seal(other, offer, ['API_KEY']));
    const retargeted = await refusal(
      seal(other, { ...offer, sourceDaemonId: (await makeIdentity()).daemonId }, ['API_KEY']),
    );

    // Assert — and the machine it names still seals it
    for (const error of [elsewhere, retargeted]) should([error.status, error.code]).eql([400, 'offer_invalid']);
    should(other.seals()).equal(2);
    should((await seal(source, offer, ['API_KEY'])).status).equal(200);
  });

  it('refuses a second seal of the same offer, even for the same selection, and seals no second bundle', async () => {
    // Arrange
    const { source, open, seal } = await machines();
    const offer = await open(['API_KEY']);
    const first = await seal(source, offer, ['API_KEY']);

    // Act
    const again = await refusal(seal(source, offer, ['API_KEY']));

    // Assert
    should(first.status).equal(200);
    should([again.status, again.code]).eql([409, 'import_spent']);
    should(again.message).not.containEql('bundle');
  });

  it('seals once when two requests race on one offer', async () => {
    // Arrange
    const { source, open, seal } = await machines();
    const offer = await open(['API_KEY']);

    // Act
    const answers = await Promise.allSettled([seal(source, offer, ['API_KEY']), seal(source, offer, ['API_KEY'])]);

    // Assert — one bundle, one refusal
    should(answers.filter(answer => answer.status === 'fulfilled')).have.length(1);
    const refused = answers.find(answer => answer.status === 'rejected') as PromiseRejectedResult;
    should((refused.reason as ApiError).code).equal('import_spent');
  });

  it('refuses an open that names no source, extra fields, or a name that repeats', async () => {
    const { target } = await machines();
    const ids = await makeIdentity();
    const bad: readonly unknown[] = [
      undefined,
      {},
      { names: ['API_KEY'] },
      { sourceDaemonId: ids.daemonId },
      { sourceDaemonId: ids.daemonId, names: ['API_KEY', 'API_KEY'] },
      { sourceDaemonId: ids.daemonId, names: ['API_KEY'], scope: 'ferret' },
    ];

    for (const body of bad) {
      const error = await refusal(target.handlers['POST /v1/secrets/imports'](call(ownerStanding(), body)));
      should(error.status).equal(400);
    }
  });

  it('opens an import with no names, for a copy of accounts alone, and signs the empty selection into the offer', async () => {
    const { target } = await machines();
    const ids = await makeIdentity();

    const opened = await target.handlers['POST /v1/secrets/imports'](call(ownerStanding(), openBody(ids, [])));

    should(opened.status).equal(201);
    should(JSON.parse(opened.body)).match({ names: [], sourceDaemonId: ids.daemonId });
  });

  it('refuses an open that names this machine as the source: a machine cannot copy secrets to itself', async () => {
    const identity = await makeIdentity();
    const machine = subsystem(new MemorySecretDocuments(), identity);

    const error = await refusal(
      machine.handlers['POST /v1/secrets/imports'](call(ownerStanding(), openBody(identity))),
    );

    should([error.status, error.code]).eql([400, 'same_machine']);
  });
});

describe('scoped secrets through the routes', () => {
  const PROJECT = '11111111-1111-4111-8111-111111111111';
  const SCOPED = `project:${PROJECT}:TOKEN`;

  it('the owner sets a project and a ferret value; the answer names the scope and never the value', async () => {
    const { directory, handlers, changes } = subsystem();

    const project = await handlers['POST /v1/secrets'](
      call(ownerStanding(), { name: 'TOKEN', value: TOKEN, target: { scope: 'project', id: PROJECT } }),
    );
    const ferret = await handlers['POST /v1/secrets'](
      call(ownerStanding(), { name: 'TOKEN', value: 'ferret-value-0001', target: { scope: 'ferret', id: 'f1' } }),
    );

    should(JSON.parse(project.body)).containEql({ name: 'TOKEN', scope: 'project', scopeId: PROJECT });
    should(JSON.parse(ferret.body)).containEql({ name: 'TOKEN', scope: 'ferret', scopeId: 'f1' });
    for (const answer of [project, ferret]) should(answer.body).not.containEql(TOKEN);
    should(changes()).equal(2);
    // The machine's own list is untouched; the owner's listing carries every scope.
    should(await directory.list()).deepEqual([]);
    const listing = JSON.parse((await handlers['GET /v1/secrets']()).body).secrets;
    should(listing.map((secret: { scope: string }) => secret.scope).sort()).deepEqual(['ferret', 'project']);
  });

  it('a ferret cannot set a secret at ANY scope, nor keep one', async () => {
    const { directory, handlers } = subsystem();
    for (const target of [undefined, { scope: 'project', id: PROJECT }, { scope: 'ferret', id: 'F1' }]) {
      const error = await refusal(
        handlers['POST /v1/secrets'](
          call(FERRET, { name: 'TOKEN', value: 'attacker-value', ...(target ? { target } : {}) }),
        ),
      );
      should(error.status).equal(403);
    }
    await directory.put('ferret:F1:TOKEN', TOKEN);
    should(
      (await refusal(handlers['POST /v1/secrets/:name/keep'](call(FERRET, undefined, { name: 'ferret:F1:TOKEN' }))))
        .status,
    ).equal(403);
    should(
      (await refusal(handlers['DELETE /v1/secrets/:name'](call(FERRET, undefined, { name: 'ferret:F1:TOKEN' }))))
        .status,
    ).equal(403);
    should((await directory.listAll()).map(secret => secret.kept)).deepEqual([undefined]);
  });

  it('the owner removes a project secret by its key and keeps a ferret one; a project secret cannot be kept', async () => {
    const { directory, handlers } = subsystem();
    await directory.put(`project:${PROJECT}:TOKEN`, TOKEN);
    await directory.put('ferret:f1:TOKEN', 'ferret-value-0001');

    const kept = await handlers['POST /v1/secrets/:name/keep'](
      call(ownerStanding(), undefined, { name: 'ferret:f1:TOKEN' }),
    );
    const notKeepable = await refusal(
      handlers['POST /v1/secrets/:name/keep'](call(ownerStanding(), undefined, { name: SCOPED })),
    );
    const removed = await handlers['DELETE /v1/secrets/:name'](call(ownerStanding(), undefined, { name: SCOPED }));

    should(JSON.parse(kept.body)).deepEqual({ name: 'TOKEN', kept: true });
    should(notKeepable.status).equal(400);
    should(JSON.parse(removed.body)).deepEqual({ name: 'TOKEN', removed: true });
    should((await directory.listAll()).map(secret => [secret.scope, secret.kept])).deepEqual([['ferret', true]]);
    // A name that is neither a machine name nor a scoped key never reaches the store.
    should(
      (await refusal(handlers['DELETE /v1/secrets/:name'](call(ownerStanding(), undefined, { name: 'other:x:TOKEN' }))))
        .status,
    ).equal(400);
  });

  it('a use by a ferret resolves through its own caller: the project’s value for its project, the machine’s otherwise', async () => {
    const callerFor = async (ferret: string | undefined) => (ferret === undefined ? {} : { ferret, project: PROJECT });
    const { directory, handlers } = subsystem(undefined, undefined, callerFor);
    await directory.put('TOKEN', 'machine-value-0001');
    await directory.put(`project:${PROJECT}:TOKEN`, 'project-value-0002');

    const used = await handlers['POST /v1/secrets/use'](
      call(FERRET, { command: ['printenv', 'TOKEN'], cwd: '/srv/app', secrets: ['TOKEN'] }),
    );
    const owner = await handlers['POST /v1/secrets/use'](
      call(ownerStanding(), { command: ['printenv', 'TOKEN'], cwd: '/srv/app', secrets: ['TOKEN'] }),
    );

    // Both are masked by name; the difference is which value was in the child, shown by what it was masked from.
    should(JSON.parse(used.body).stdout).equal('token=[redacted:TOKEN]');
    should(JSON.parse(owner.body).stdout).equal('token=[redacted:TOKEN]');
    should(used.body).not.containEql('project-value-0002');
  });

  it('keeping a ferret secret that does not exist is a 404, and nothing is recorded as kept', async () => {
    const { handlers, changes } = subsystem();

    const missing = await refusal(
      handlers['POST /v1/secrets/:name/keep'](call(ownerStanding(), undefined, { name: 'ferret:f1:TOKEN' })),
    );

    should(missing.status).equal(404);
    should(changes()).equal(0);
  });

  it('the keep route is declared secrets.configure for the person and records its own audit', () => {
    should(descriptor('POST /v1/secrets/:name/keep')?.capability?.axis).equal('configure');
    should(descriptor('POST /v1/secrets/:name/keep')?.caller).equal('person');
  });
});

describe('the secret routes: per-secret limits', () => {
  const LIMITS = 'PUT /v1/secrets/:name/limits';

  it('W2-3 sets a limit by name, lists it, and answers names only', async () => {
    // Arrange
    const { directory, handlers } = subsystem();
    await directory.put('GROQ_API_KEY', TOKEN);

    // Act
    const set = await handlers[LIMITS](
      call(ownerStanding(), { hosts: ['api.groq.com'], programs: ['curl'] }, { name: 'GROQ_API_KEY' }),
    );
    const listing = JSON.parse((await handlers['GET /v1/secrets']()).body);

    // Assert
    should(JSON.parse(set.body)).deepEqual({
      name: 'GROQ_API_KEY',
      hosts: ['api.groq.com'],
      programs: ['curl'],
      held: [],
    });
    should(listing.limits).deepEqual([
      { name: 'GROQ_API_KEY', hosts: ['api.groq.com'], programs: ['curl'], suggestedHosts: [] },
    ]);
    should(set.body + JSON.stringify(listing)).not.containEql(TOKEN);
  });

  it('W2-3 answers a widening as held, with the tighter limits still in effect', async () => {
    // Arrange
    const { directory, handlers } = subsystem();
    await directory.put('GROQ_API_KEY', TOKEN);
    await handlers[LIMITS](call(ownerStanding(), { hosts: ['api.groq.com'] }, { name: 'GROQ_API_KEY' }));

    // Act
    const widened = JSON.parse(
      (await handlers[LIMITS](call(ownerStanding(), { hosts: [] }, { name: 'GROQ_API_KEY' }))).body,
    );

    // Assert
    should(widened.hosts).deepEqual(['api.groq.com']);
    should(widened.held).have.length(1);
  });

  it('W2-3 refuses a ferret, an unknown secret and a body that is not host and program names', async () => {
    const { directory, handlers } = subsystem();
    await directory.put('GROQ_API_KEY', TOKEN);

    should((await refusal(handlers[LIMITS](call(FERRET, { hosts: [] }, { name: 'GROQ_API_KEY' })))).status).equal(403);
    should((await refusal(handlers[LIMITS](call(ownerStanding(), { hosts: [] }, { name: 'NOPE_KEY' })))).status).equal(
      404,
    );
    should(
      (await refusal(handlers[LIMITS](call(ownerStanding(), { hosts: ['https://x/y'] }, { name: 'GROQ_API_KEY' }))))
        .status,
    ).equal(400);
  });

  it('W2-3 answers a program a secret is not limited to as 403 secret_limited, nothing spawned', async () => {
    // Arrange
    const documents = new MemorySecretDocuments();
    const cipher = new FakeSecretCipher();
    const directory = new SecretDirectory(documents, cipher, CLOCK);
    await directory.put('TOKEN', TOKEN);
    const runner = new EchoSecretChildRunner(ENVS);
    const limits = new ConfigSecretLimits(fakeLimitsConfig().config);
    await limits.set('TOKEN', { programs: ['curl'] });
    const handlers = secretRouteHandlers({
      directory,
      references: NO_REFERENCES,
      uses: new SecretUseService(new SecretVault(documents, cipher), runner, ENVS, undefined, undefined, {
        limits,
        proof: { prove: async () => ({ path: '/usr/bin/wget', verify: async () => true }) },
        refusals: { refused: () => undefined },
      }),
      imports: undefined as never,
      everyTerminal: new EveryTerminalMarks(
        new MemoryEveryTerminalStore(),
        async name => await new SecretVault(documents, cipher).openEntry(name),
        () => false,
      ),
      exports: undefined as never,
      limits,
      changed: () => undefined,
      callerFor: async () => ({}),
      projectOf: async () => undefined,
      scopeNoted: () => () => undefined,
    });

    // Act
    const failure = await refusal(
      handlers['POST /v1/secrets/use'](
        call(ownerStanding(), { command: ['wget'], cwd: '/srv/app', secrets: ['TOKEN'] }),
      ),
    );

    // Assert
    should(failure.status).equal(403);
    should(failure.code).equal('secret_limited');
    should(failure.message).containEql('TOKEN').and.containEql('/usr/bin/wget');
    should(failure.message).not.containEql(TOKEN);
    should(runner.spec).be.undefined();
  });

  it('W2-3 declares the limits route as the owner’s secrets.configure act', () => {
    should(descriptor(LIMITS)).containDeep({
      minimum: 'operator',
      caller: 'person',
      capability: { capability: 'secrets', axis: 'configure' },
    });
  });
});

describe('the secret routes: limits of a scoped secret', () => {
  const LIMITS = 'PUT /v1/secrets/:name/limits';
  const SCOPED = 'project:shop-1:GROQ_API_KEY';

  it('W2-1+3 sets the limits of the project secret by its stored key; the machine’s same-named secret keeps none', async () => {
    const { directory, handlers } = subsystem();
    await directory.put('GROQ_API_KEY', TOKEN);
    await directory.put(SCOPED, 'project-value-0002');

    const set = await handlers[LIMITS](call(ownerStanding(), { hosts: ['api.groq.com'] }, { name: SCOPED }));
    const listing = JSON.parse((await handlers['GET /v1/secrets']()).body);

    should(JSON.parse(set.body)).deepEqual({
      name: 'GROQ_API_KEY',
      scope: 'project',
      scopeId: 'shop-1',
      hosts: ['api.groq.com'],
      programs: [],
      held: [],
    });
    should(listing.limits).deepEqual([
      { name: 'GROQ_API_KEY', hosts: [], programs: [], suggestedHosts: ['api.groq.com'] },
      {
        name: 'GROQ_API_KEY',
        scope: 'project',
        scopeId: 'shop-1',
        hosts: ['api.groq.com'],
        programs: [],
        suggestedHosts: [],
      },
    ]);
    should(set.body + JSON.stringify(listing)).not.containEql('project-value-0002');
  });

  it('W2-1+3 refuses limits for a scoped secret that does not exist, and a key that is not a stored key', async () => {
    const { directory, handlers } = subsystem();
    await directory.put('GROQ_API_KEY', TOKEN);

    should((await refusal(handlers[LIMITS](call(ownerStanding(), { hosts: [] }, { name: SCOPED })))).status).equal(404);
    should(
      (await refusal(handlers[LIMITS](call(ownerStanding(), { hosts: [] }, { name: 'other:x:GROQ_API_KEY' })))).status,
    ).equal(400);
  });
});

describe('the secret listing: a ferret sees only what it can reach', () => {
  const A = 'proj-a';
  const B = 'proj-b';
  const callerFor = async (ferret: string | undefined) => (ferret === undefined ? {} : { ferret, project: A });

  async function held() {
    const made = subsystem(undefined, undefined, callerFor);
    await made.directory.put('TOKEN', 'machine-value-0001');
    await made.directory.put(`project:${A}:TOKEN`, 'project-a-value-0002');
    await made.directory.put(`project:${B}:B_ONLY`, 'project-b-value-0003');
    await made.directory.put('ferret:F1:OWN', 'ferret-one-value-0004');
    await made.directory.put('ferret:F2:OTHER', 'ferret-two-value-0005');
    await made.handlers['PUT /v1/secrets/:name/limits'](
      call(ownerStanding(), { hosts: ['b.example'] }, { name: `project:${B}:B_ONLY` }),
    );
    return made;
  }
  const names = (body: string): string[] =>
    JSON.parse(body).secrets.map((row: { name: string; scope?: string; scopeId?: string }) =>
      [row.scope ?? 'machine', row.scopeId ?? '', row.name].join(':'),
    );

  it('ferret F1 in project A is shown the machine, its project and itself — not project B or ferret F2, names or limits', async () => {
    const { handlers } = await held();

    const listing = await handlers['GET /v1/secrets'](call(FERRET));

    should(names(listing.body).sort()).deepEqual([`ferret:F1:OWN`, `machine::TOKEN`, `project:${A}:TOKEN`]);
    should(listing.body).not.containEql('B_ONLY').and.not.containEql('OTHER').and.not.containEql('b.example');
    should(
      JSON.parse(listing.body)
        .limits.map((view: { name: string }) => view.name)
        .sort(),
    ).deepEqual(['OWN', 'TOKEN', 'TOKEN']);
  });

  it('the owner is shown every scope, limits included', async () => {
    const { handlers } = await held();

    const listing = await handlers['GET /v1/secrets'](call(ownerStanding()));

    should(names(listing.body)).have.length(5);
    should(listing.body).containEql('b.example');
  });

  it('a ferret the project of which Ferrets cannot say is shown the machine and its own ferret scope only', async () => {
    const made = subsystem(undefined, undefined, async ferret => (ferret === undefined ? {} : { ferret }));
    await made.directory.put('TOKEN', 'machine-value-0001');
    await made.directory.put(`project:${A}:TOKEN`, 'project-a-value-0002');

    const listing = await made.handlers['GET /v1/secrets'](call(FERRET));

    should(names(listing.body)).deepEqual(['machine::TOKEN']);
  });
});

describe('the listing’s reach is the resolver’s, state by state', () => {
  const mix = async (caller: { ferret?: string; project?: string }) => {
    const made = subsystem(undefined, undefined, async () => caller);
    await made.directory.put('TOKEN', 'machine-value-0001');
    await made.directory.put('project:proj-a:TOKEN', 'project-a-value-0002');
    await made.directory.put('project:unfiled:TOKEN', 'unfiled-value-0003');
    await made.directory.put('ferret:F1:TOKEN', 'ferret-one-value-0004');
    await made.directory.put('ferret:F2:TOKEN', 'ferret-two-value-0005');
    await made.handlers['PUT /v1/secrets/:name/limits'](
      call(ownerStanding(), { hosts: ['a.example'] }, { name: 'project:proj-a:TOKEN' }),
    );
    const listing = JSON.parse((await made.handlers['GET /v1/secrets'](call(FERRET))).body);
    return {
      rows: listing.secrets.map(
        (row: { scope?: string; scopeId?: string }) => `${row.scope ?? 'machine'}:${row.scopeId ?? ''}`,
      ),
      hides: listing.secrets.map((row: { hides?: string[] }) => row.hides ?? []),
      limits: JSON.stringify(listing.limits),
    };
  };

  it('a ferret whose project is unknown reaches its own ferret scope and the machine: no project row, note or limit', async () => {
    const shown = await mix({ ferret: 'F1' });

    should(shown.rows.sort()).deepEqual(['ferret:F1', 'machine:']);
    should(shown.hides.flat()).not.containEql('project');
    should(shown.limits).not.containEql('a.example');
  });

  it('the unfiled sentinel and a malformed project reach no project row either', async () => {
    for (const project of ['unfiled', 'not a valid id!']) {
      const shown = await mix({ ferret: 'F1', project });

      should(shown.rows.sort()).deepEqual(['ferret:F1', 'machine:']);
      should(shown.limits).not.containEql('a.example');
    }
  });

  it('a ferret in project A reaches its project and itself, its project’s limit and the notes about those only', async () => {
    const shown = await mix({ ferret: 'F1', project: 'proj-a' });

    should(shown.rows.sort()).deepEqual(['ferret:F1', 'machine:', 'project:proj-a']);
    should(shown.limits).containEql('a.example');
  });

  it('a caller with no ferret at all (the machine itself) reaches the machine’s rows only', async () => {
    const shown = await mix({});

    should(shown.rows).deepEqual(['machine:']);
  });
});

describe('the secret routes: copying accounts (W4-4b)', () => {
  const ACCOUNTS_MARKER = 'accounts-route-marker-5d1e';
  const ASK = { ids: ['GITHUB'], seeds: true };
  const hook: SecretCloneAccounts = {
    seal: async (_ask, sealer) => await sealer.seal(new TextEncoder().encode(ACCOUNTS_MARKER)),
    file: async (_opened, ask) => ({ imported: [...ask.ids], skipped: [] }),
  };

  async function machines() {
    const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity, undefined, undefined, hook);
    const target = subsystem(new MemorySecretDocuments(), targetIdentity, undefined, undefined, hook);
    const opened = await target.handlers['POST /v1/secrets/imports'](
      call(ownerStanding(), openBody(sourceIdentity, [])),
    );
    const offer = JSON.parse(opened.body) as { readonly importId: string };
    return { source, target, offer };
  }
  /** A paired device over a remote session holding secrets.configure AND fleet.configure, with Gate's real grant rule. */
  function governed(
    claim: (act?: unknown, bound?: unknown) => boolean,
  ): (body: unknown, importId: string) => CallContext {
    return (body, importId) => {
      const standing = governedDeviceStanding('phone', {});
      const base = call({ ...standing, claimFreshStepUp: claim as never }, body, { importId });
      const principal = standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined;
      return { ...base, request: { ...base.request, arrival: testArrival(testDevice('phone')), principal } };
    };
  }

  it('asks a governed device for the passkey for this act before it seals any account, every time', async () => {
    const { source, offer } = await machines();
    const asked: unknown[] = [];

    const answer = await source.handlers['POST /v1/secrets/exports/:importId'](
      governed((act, bound) => {
        asked.push([act, bound]);
        return false;
      })({ offer, names: [], accounts: ASK }, offer.importId),
    );

    should(answer.status).equal(403);
    const { demand } = JSON.parse(answer.body) as { demand: { act: string; subject: string } };
    should(demand.act).equal('copy-accounts');
    should(asked).deepEqual([['copy-accounts', demand.subject]]);
    should(source.seals()).equal(0);
  });

  it('answers ciphertext only, and the target files it and relays handles', async () => {
    const { source, target, offer } = await machines();

    const sealed = await source.handlers['POST /v1/secrets/exports/:importId'](
      governed(act => act === 'copy-accounts')({ offer, names: [], accounts: ASK }, offer.importId),
    );
    const { bundle } = JSON.parse(sealed.body) as { bundle: unknown };
    const filed = await target.handlers['POST /v1/secrets/imports/:importId'](
      governed(act => act === 'import-accounts')({ bundle }, offer.importId),
    );

    should(sealed.status).equal(200);
    should(sealed.body).not.containEql(ACCOUNTS_MARKER);
    should(JSON.parse(filed.body)).match({ accounts: { imported: ['GITHUB'], skipped: [] } });
  });

  it('never lets a ferret start or answer a copy of accounts', async () => {
    const { source, target, offer } = await machines();

    const start = await refusal(target.handlers['POST /v1/secrets/imports'](call(FERRET)));
    const seal = await refusal(
      source.handlers['POST /v1/secrets/exports/:importId'](
        call(FERRET, { offer, names: [], accounts: ASK }, { importId: offer.importId }),
      ),
    );

    should([start.status, seal.status]).deepEqual([403, 403]);
    should(source.seals()).equal(0);
  });

  // BLOCKER 2 of the review of #4121: the TARGET files accounts and 2FA seeds only with its own passkey (import-accounts), one
  // per machine, claimed BEFORE the import is spent.
  describe('the target files accounts only with its own passkey', () => {
    const IMPORT_SUBJECT = /^imp_[0-9a-f]{64}$/u;

    async function sealedFor(ask: { ids: string[]; seeds: boolean }) {
      const { source, target, offer } = await machines();
      const sealed = await source.handlers['POST /v1/secrets/exports/:importId'](
        governed(act => act === 'copy-accounts')({ offer, names: [], accounts: ask }, offer.importId),
      );
      return {
        target,
        offer,
        bundle: (JSON.parse(sealed.body) as { bundle: { accounts: { seeds: boolean } } }).bundle,
      };
    }
    const file = (target: Awaited<ReturnType<typeof machines>>['target'], context: CallContext) =>
      target.handlers['POST /v1/secrets/imports/:importId'](context);

    it('refuses the admin token: it holds no passkey, so nothing is filed and the import stays usable', async () => {
      const { target, offer, bundle } = await sealedFor(ASK);

      const refused = await refusal(file(target, call(ownerStanding(), { bundle }, { importId: offer.importId })));
      const later = await file(target, governed(act => act === 'import-accounts')({ bundle }, offer.importId));

      should(refused.status).equal(403);
      should(later.status).equal(200);
      should(JSON.parse(later.body)).match({ accounts: { imported: ['GITHUB'] } });
    });

    it('asks a governed device for import-accounts bound to this import, these accounts and these seeds, before the import is spent', async () => {
      const { target, offer, bundle } = await sealedFor(ASK);
      const asked: unknown[] = [];

      const answer = await file(
        target,
        governed((act, bound) => {
          asked.push([act, bound]);
          return false;
        })({ bundle }, offer.importId),
      );

      should(answer.status).equal(403);
      const { demand } = JSON.parse(answer.body) as { demand: { act: string; subject: string; summary: string } };
      should(demand.act).equal('import-accounts');
      should(demand.subject).match(IMPORT_SUBJECT);
      should(demand.summary).containEql('1 account');
      should(demand.summary).containEql('with 2FA codes');
      should(asked).deepEqual([['import-accounts', demand.subject]]);
      // A refused passkey leaves the import usable until it expires.
      const later = await file(target, governed(act => act === 'import-accounts')({ bundle }, offer.importId));
      should(later.status).equal(200);
    });

    it('a proof for one list or for "no seeds" cannot pay for another, and a carrier that edits the list is not filed', async () => {
      const { target, offer, bundle } = await sealedFor(ASK);
      const first = await file(target, governed(() => false)({ bundle }, offer.importId));
      const { subject } = (JSON.parse(first.body) as { demand: { subject: string } }).demand;
      const edited = { ...bundle, accounts: { ...bundle.accounts, seeds: false } };

      const answer = await file(
        target,
        governed((act, bound) => act === 'import-accounts' && bound === subject)({ bundle: edited }, offer.importId),
      );

      should(answer.status).equal(403);
      should(JSON.parse(answer.body).demand.subject).not.equal(subject);
      const later = await file(
        target,
        governed((act, bound) => act === 'import-accounts' && bound === subject)({ bundle }, offer.importId),
      );
      should(later.status).equal(200);
    });

    it('a copy of secrets alone asks no passkey on the target', async () => {
      const [sourceIdentity, targetIdentity] = await Promise.all([makeIdentity(), makeIdentity()]);
      const source = subsystem(new MemorySecretDocuments(), sourceIdentity, undefined, undefined, hook);
      const target = subsystem(new MemorySecretDocuments(), targetIdentity, undefined, undefined, hook);
      await source.directory.put('API_KEY', TOKEN);
      const opened = await target.handlers['POST /v1/secrets/imports'](
        call(ownerStanding(), openBody(sourceIdentity, ['API_KEY'])),
      );
      const offer = JSON.parse(opened.body) as { importId: string };
      const sealed = await source.handlers['POST /v1/secrets/exports/:importId'](
        governed(act => act === 'clone-secrets')({ offer, names: ['API_KEY'] }, offer.importId),
      );
      const { bundle } = JSON.parse(sealed.body) as { bundle: unknown };

      const filed = await file(target, call(ownerStanding(), { bundle }, { importId: offer.importId }));

      should(filed.status).equal(200);
      should(JSON.parse(filed.body).imported).deepEqual(['API_KEY']);
    });
  });
});

/**
 * BLOCKER 1 of the review of #4121: a copy that carries accounts hands the target every account value (and seeds), so it is
 * the owner's value-returning act, not "copy secrets". Run on the real handlers, with offers signed by real identities.
 */
describe('the secret routes: copying accounts is the owner’s act (copy-accounts)', () => {
  const MARKER = 'accounts-owner-marker-77c2';
  const hook: SecretCloneAccounts = {
    seal: async (_ask, sealer) => await sealer.seal(new TextEncoder().encode(MARKER)),
    file: async (_opened, ask) => ({ imported: [...ask.ids], skipped: [] }),
  };
  const SUBJECT = /^cpa_[0-9a-f]{64}$/u;

  type Standing = ReturnType<typeof ownerStanding>;
  type Claim = NonNullable<Standing['claimFreshStepUp']>;
  interface Offer {
    readonly importId: string;
    readonly daemonId: string;
    readonly publicKey: string;
  }

  /** One source machine, and fresh offers from targets the caller made up (any identity can mint one). */
  async function sourceAndOffers(count = 1, names: readonly string[] = []) {
    const sourceIdentity = await makeIdentity();
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity, undefined, undefined, hook);
    await source.directory.put('API_KEY', TOKEN);
    const offers: Offer[] = [];
    for (let at = 0; at < count; at += 1) {
      const target = subsystem(new MemorySecretDocuments(), await makeIdentity(), undefined, undefined, hook);
      const opened = await target.handlers['POST /v1/secrets/imports'](
        call(ownerStanding(), openBody(sourceIdentity, names)),
      );
      offers.push(JSON.parse(opened.body) as Offer);
    }
    return { source, offers };
  }
  type Source = Awaited<ReturnType<typeof sourceAndOffers>>['source'];

  /** A paired device over a remote session, with Gate's real grant rule, holding whatever `claim` accepts. */
  function deviceCall(
    options: { secrets?: boolean; fleet?: boolean; claim?: Claim },
    body: unknown,
    importId: string,
  ): CallContext {
    const grants = {
      ...FULL_DEVICE_GRANTS,
      secrets: { use: true, configure: options.secrets ?? true },
      fleet: { use: true, configure: options.fleet ?? true },
    };
    const standing = governedDeviceStanding('phone', { grants });
    const base = call({ ...standing, claimFreshStepUp: options.claim ?? ((() => false) as Claim) }, body, { importId });
    const principal = standing.credential?.tokenClass === 'device' ? standing.credential.principal : undefined;
    return { ...base, request: { ...base.request, arrival: testArrival(testDevice('phone')), principal } };
  }
  const seal = (source: Source, context: CallContext) => source.handlers['POST /v1/secrets/exports/:importId'](context);

  /** The subject the daemon names for one exact request (asked with no proof, so nothing is sealed). */
  async function demandOf(source: Source, offer: Offer, ask: { ids: string[]; seeds: boolean }) {
    const answer = await seal(source, deviceCall({}, { offer, names: [], accounts: ask }, offer.importId));
    return (JSON.parse(answer.body) as { demand: { subject: string; summary: string; act: string } }).demand;
  }

  it('a self-made offer is refused to the admin token: no passkey, no accounts', async () => {
    const { source, offers } = await sourceAndOffers();
    const offer = offers[0]!;

    const refused = await refusal(
      seal(
        source,
        call(
          ownerStanding(),
          { offer, names: [], accounts: { ids: ['GITHUB'], seeds: true } },
          { importId: offer.importId },
        ),
      ),
    );

    should(refused.code).equal('owner_device_only');
    should(source.seals()).equal(0);
  });

  it('a self-made offer from a device that holds no proof is answered a demand that names that machine, and seals nothing', async () => {
    const { source, offers } = await sourceAndOffers();
    const offer = offers[0]!;
    const asked: unknown[] = [];

    const answer = await seal(
      source,
      deviceCall(
        {
          claim: ((act: unknown, bound: unknown) => {
            asked.push([act, bound]);
            return false;
          }) as Claim,
        },
        { offer, names: [], accounts: { ids: ['GITHUB'], seeds: true } },
        offer.importId,
      ),
    );

    should(answer.status).equal(403);
    const { demand } = JSON.parse(answer.body) as { demand: { act: string; subject: string; summary: string } };
    should(demand.act).equal('copy-accounts');
    should(demand.subject).match(SUBJECT);
    should(demand.summary).containEql(offer.daemonId);
    should(demand.summary).containEql('1 account');
    should(demand.summary).containEql('with 2FA codes');
    should(asked).deepEqual([['copy-accounts', demand.subject]]);
    should(source.seals()).equal(0);
  });

  it('refuses a paired device that holds secrets.configure but not fleet.configure, whatever it proved', async () => {
    const { source, offers } = await sourceAndOffers();
    const offer = offers[0]!;

    const refused = await refusal(
      seal(
        source,
        deviceCall(
          { fleet: false, claim: (() => true) as Claim },
          { offer, names: [], accounts: { ids: ['GITHUB'], seeds: true } },
          offer.importId,
        ),
      ),
    );

    should(refused.code).equal('owner_value_not_granted');
    should(source.seals()).equal(0);
  });

  it('a proof for list A, or for "no seeds", cannot pay for list B or for "seeds"', async () => {
    const { source, offers } = await sourceAndOffers();
    const offer = offers[0]!;
    const forA = (await demandOf(source, offer, { ids: ['FORUM'], seeds: false })).subject;
    const forB = (await demandOf(source, offer, { ids: ['BANK', 'FORUM'], seeds: true })).subject;
    should(forA).not.equal(forB);
    should((await demandOf(source, offer, { ids: ['FORUM', 'BANK'], seeds: true })).subject).equal(forB);
    should((await demandOf(source, offer, { ids: ['BANK', 'FORUM'], seeds: false })).subject).not.equal(forB);

    const attack = await seal(
      source,
      deviceCall(
        { claim: ((act: unknown, bound: unknown) => act === 'copy-accounts' && bound === forA) as Claim },
        { offer, names: [], accounts: { ids: ['BANK', 'FORUM'], seeds: true } },
        offer.importId,
      ),
    );

    should(attack.status).equal(403);
    should(source.seals()).equal(0);
  });

  it('a proof for machine X cannot pay for machine Y, and a proof for the secrets-only act never pays for accounts', async () => {
    const { source, offers } = await sourceAndOffers(2);
    const [x, y] = [offers[0]!, offers[1]!];
    const ask = { ids: ['BANK'], seeds: false };
    const forX = (await demandOf(source, x, ask)).subject;
    should((await demandOf(source, y, ask)).subject).not.equal(forX);

    const attack = await seal(
      source,
      deviceCall(
        { claim: ((act: unknown, bound: unknown) => act === 'copy-accounts' && bound === forX) as Claim },
        { offer: y, names: [], accounts: ask },
        y.importId,
      ),
    );
    const secretsOnlyProof = await seal(
      source,
      deviceCall(
        { claim: ((act: unknown) => act === 'clone-secrets') as Claim },
        { offer: y, names: [], accounts: ask },
        y.importId,
      ),
    );

    should([attack.status, secretsOnlyProof.status]).deepEqual([403, 403]);
    should(source.seals()).equal(0);
  });

  it('seals when the proof is exactly the one for this machine, these accounts and these seeds, and claims nothing else', async () => {
    const { source, offers } = await sourceAndOffers();
    const offer = offers[0]!;
    const ask = { ids: ['BANK'], seeds: false };
    const { subject } = await demandOf(source, offer, ask);
    const claimed: unknown[] = [];

    const sealed = await seal(
      source,
      deviceCall(
        {
          claim: ((act: unknown, bound: unknown) => {
            claimed.push([act, bound]);
            return act === 'copy-accounts' && bound === subject;
          }) as Claim,
        },
        { offer, names: [], accounts: ask },
        offer.importId,
      ),
    );

    should(sealed.status).equal(200);
    should(claimed).deepEqual([['copy-accounts', subject]]);
    should(sealed.body).not.containEql(MARKER);
  });

  it('a copy of secrets alone still asks clone-secrets and needs no fleet.configure', async () => {
    const { source, offers } = await sourceAndOffers(1, ['API_KEY']);
    const offer = offers[0]!;
    const asked: unknown[] = [];

    const answer = await seal(
      source,
      deviceCall(
        {
          fleet: false,
          claim: ((act: unknown) => {
            asked.push(act);
            return false;
          }) as Claim,
        },
        { offer, names: ['API_KEY'] },
        offer.importId,
      ),
    );

    should(answer.status).equal(403);
    should(JSON.parse(answer.body)).match({ demand: { act: 'clone-secrets' } });
    should(asked).deepEqual(['clone-secrets']);
  });

  it('the id shown, the id in the digest and the key sealed to come from one verified offer: an edited offer is refused before any demand', async () => {
    const { source, offers } = await sourceAndOffers(2);
    const [real, other] = [offers[0]!, offers[1]!];
    const asked: unknown[] = [];
    // The offer's id edited to another machine's: the signature and the key no longer belong to the id it names.
    const edited = { ...real, daemonId: other.daemonId };

    const refused = await refusal(
      seal(
        source,
        deviceCall(
          {
            claim: ((act: unknown) => {
              asked.push(act);
              return true;
            }) as Claim,
          },
          { offer: edited, names: [], accounts: { ids: ['BANK'], seeds: false } },
          real.importId,
        ),
      ),
    );

    should(refused.code).equal('offer_invalid');
    should(asked).deepEqual([]);
    should(source.seals()).equal(0);
  });

  it('refuses a target that is this machine itself, before any demand', async () => {
    const sourceIdentity = await makeIdentity();
    const source = subsystem(new MemorySecretDocuments(), sourceIdentity, undefined, undefined, hook);
    await source.directory.put('API_KEY', TOKEN);
    // This machine opens an import of its own (for some other source): its offer names this machine as the target.
    const opened = await source.handlers['POST /v1/secrets/imports'](
      call(ownerStanding(), { sourceDaemonId: `fy_daemon_${'S'.repeat(43)}`, names: [] }),
    );
    const offer = JSON.parse(opened.body) as Offer;

    const refused = await refusal(
      seal(
        source,
        deviceCall(
          { claim: (() => true) as Claim },
          { offer, names: [], accounts: { ids: ['BANK'], seeds: false } },
          offer.importId,
        ),
      ),
    );

    should(refused.code).equal('same_machine');
    should(source.seals()).equal(0);
  });

  it('names no Git account: one asked for by its own id is refused in words that say where its token and keys stay', async () => {
    const { source, offers } = await sourceAndOffers();
    const offer = offers[0]!;

    const refused = await refusal(
      seal(
        source,
        deviceCall(
          { claim: (() => true) as Claim },
          { offer, names: [], accounts: { ids: ['github-kirin'], seeds: false } },
          offer.importId,
        ),
      ),
    );

    should(refused.status).equal(400);
    should(refused.message).containEql('Git account');
    should(refused.message).containEql('connected again on the other machine');
    should(source.seals()).equal(0);
  });
});
