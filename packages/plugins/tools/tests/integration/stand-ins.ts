/**
 * The two core plugins Tools needs, as stand-ins for a real kernel host: Ferrets (who works in which folder, and the launch
 * hook) and the Vault (an in-memory store, its masking and the handle the kernel opens). Fake values only.
 */
import { AsksPortV2 } from '@ferretry/core-asks/contract/v2';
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
  return implementDaemon(asksManifest, { build: () => ({ provides: { asks: store.view('tools') } }) });
}
