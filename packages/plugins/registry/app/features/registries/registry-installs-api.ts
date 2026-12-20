/**
 * The browser's half of the install routes (docs/registry.md, "Installing"). Each scope has its own
 * routes because a project write and a runtime write are governed by different capabilities.
 *
 * The apply asks for a fresh passkey through the carrier on its own (`403 grant_step_up_required`).
 * Nothing here handles one.
 */

import {
  REGISTRY_INSTALL_TARGETS_PATH,
  REGISTRY_INSTALLS_PATH,
  type RegistryInstallTargets,
  RegistryInstallTargetsSchema,
  type RegistryInstall,
  type RegistryInstallList,
  RegistryInstallListSchema,
  type RegistryInstallPrefsRequest,
  RegistryInstallPrefsRequestSchema,
  type RegistryInstallPreview,
  type RegistryInstallPreviewRequest,
  RegistryInstallPreviewRequestSchema,
  RegistryInstallPreviewSchema,
  type RegistryInstallRemoved,
  RegistryInstallRemovedSchema,
  type RegistryInstallRequest,
  RegistryInstallRequestSchema,
  RegistryInstallSchema,
  type RegistryInstallScope,
  type RegistryInstalled,
  RegistryInstalledSchema,
  registryInstallPath,
  registryInstallsPath,
} from '../../../contract/wire/index.ts';
import type { RegistryClient } from './registries-api.ts';

const jsonBody = (body: unknown): RequestInit => ({
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** Reads and verifies the item for this target. Writes nothing. */
export async function previewRegistryInstall(
  client: RegistryClient,
  scope: RegistryInstallScope,
  request: RegistryInstallPreviewRequest,
): Promise<RegistryInstallPreview> {
  return await client.request(registryInstallsPath(scope, true), RegistryInstallPreviewSchema, {
    method: 'POST',
    ...jsonBody(RegistryInstallPreviewRequestSchema.parse(request)),
  });
}

/** Applies exactly one preview with the person's choice for every secret. */
export async function applyRegistryInstall(
  client: RegistryClient,
  scope: RegistryInstallScope,
  request: RegistryInstallRequest,
): Promise<RegistryInstalled> {
  return await client.request(registryInstallsPath(scope), RegistryInstalledSchema, {
    method: 'POST',
    ...jsonBody(RegistryInstallRequestSchema.parse(request)),
  });
}

export async function listRegistryInstalls(client: RegistryClient): Promise<RegistryInstallList> {
  return await client.request(REGISTRY_INSTALLS_PATH, RegistryInstallListSchema);
}

/** The runtimes an item can be installed into on THIS machine, each with the profile it launches with. */
export async function listRegistryInstallTargets(client: RegistryClient): Promise<RegistryInstallTargets> {
  return await client.request(REGISTRY_INSTALL_TARGETS_PATH, RegistryInstallTargetsSchema);
}

export async function removeRegistryInstall(
  client: RegistryClient,
  scope: RegistryInstallScope,
  installId: string,
): Promise<RegistryInstallRemoved> {
  return await client.request(
    `${registryInstallsPath(scope)}/${encodeURIComponent(installId)}`,
    RegistryInstallRemovedSchema,
    { method: 'DELETE' },
  );
}

/** Stay on a version or skip one. Touches no file, and asks for no passkey. */
export async function setRegistryInstallPrefs(
  client: RegistryClient,
  scope: RegistryInstallScope,
  installId: string,
  prefs: RegistryInstallPrefsRequest,
): Promise<RegistryInstall> {
  return await client.request(registryInstallPath(scope, installId), RegistryInstallSchema, {
    method: 'PATCH',
    ...jsonBody(RegistryInstallPrefsRequestSchema.parse(prefs)),
  });
}
