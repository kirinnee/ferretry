/**
 * The two core plugins Tools needs, as stand-ins for a real kernel host: Ferrets (who works in which folder, and the launch
 * hook) and the Vault (an in-memory store, its masking and the handle the kernel opens). Fake values only.
 */
import { AsksPortV2, type RaiseInput } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FerretsPort, LaunchParts, WorkFoldersPort } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, FakeWorkFolders, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { VaultPort, type SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction, FakeVault, fakeChildEnvironmentValues } from '@ferretry/core-vault/contract/testing';
import { ChildEnvironmentPort, RedactionPort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';

const ferretsManifest = definePlugin({
  id: 'ferrets',
  title: 'Ferrets',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { ferrets: FerretsPort, workFolders: WorkFoldersPort },
  hooks: { offers: [{ hook: LaunchParts }] },
});

const vaultManifest = definePlugin({
  id: 'vault',
  title: 'Vault',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { vault: VaultPort, redaction: RedactionPort, childEnvironments: ChildEnvironmentPort },
});

/** The hooks of the Ferrets stand-in, kept so a test can ask what a launch would add. */
export const launchHooks: { current: { contributions(hook: unknown): readonly { item: unknown }[] } | undefined } = {
  current: undefined,
};

export function ferretsStandIn(folder: string) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder });
  return implementDaemon(ferretsManifest, {
    build: ctx => {
      launchHooks.current = ctx.hooks as never;
      // The real roots fence a ferret's folder by this: a run for a ferret starts only inside the work folder it names.
      return { provides: { ferrets, workFolders: new FakeWorkFolders(new Map([[ferretId('f1'), folder]])) } };
    },
  });
}

export function vaultStandIn(vault: FakeVault, masked: ReadonlyMap<SecretName, string>) {
  return implementDaemon(vaultManifest, {
    build: () => ({
      provides: {
        vault,
        redaction: new FakeRedaction(masked),
        childEnvironments: { open: env => fakeChildEnvironmentValues(env), searchPathOf: () => undefined },
      },
    }),
  });
}

const asksManifest = definePlugin({
  id: 'asks',
  title: 'Asks',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  provides: { asks: AsksPortV2 },
});

/** The owner's agenda (the stub store the contract ships): what Tools raises, and the owner's answer, are real calls on it. */
export function asksStandIn(store: StubAsksV2Store) {
  const view = store.view('tools');
  // The stub keeps the words of a question but not its options, so the options each raise carried are noted here, by the ask's id.
  const api = new Proxy(view, {
    get: (target, name) => {
      if (name === 'raise')
        return async (input: Parameters<typeof view.raise>[0], meta: Parameters<typeof view.raise>[1]) => {
          const ref = await view.raise(input, meta);
          optionsRaised.set(String(ref), input.options ?? []);
          return ref;
        };
      // The stub's agenda lives at a fixed date and the host's clock is the real one: every row is read as raised just now, or a question would be
      // taken as long expired the moment it is pressed.
      if (name === 'show')
        return async (...args: Parameters<typeof view.show>) => {
          const row = await view.show(...args);
          return row === undefined ? row : justNow(row);
        };
      if (name === 'find')
        return async (...args: Parameters<typeof view.find>) => {
          const found = await view.find(...args);
          return { ...found, rows: found.rows.map(justNow) };
        };
      const member: unknown = Reflect.get(target, name, target);
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
  return implementDaemon(asksManifest, { build: () => ({ provides: { asks: api } }) });
}

/** A row of the stub's agenda as the host's own clock reads it: raised and closed just now. */
const justNow = <Row extends { at: string; closedAt?: string | undefined }>(row: Row): Row => {
  const now = new Date().toISOString();
  return { ...row, at: now, ...(row.closedAt === undefined ? {} : { closedAt: now }) };
};

/** The options every question raised through {@link asksStandIn} carried, by the ask's id. */
export const optionsRaised = new Map<string, NonNullable<RaiseInput['options']>>();
