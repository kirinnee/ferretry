import type { PluginClient } from '@ferretry/kernel/manifest';
import type {
  RegistryInstalled,
  RegistryInstallList,
  RegistryInstallPreview,
  RegistryInstallPreviewRequest,
  RegistryInstallRemoved,
  RegistryInstallRequest,
  RegistryInstallScope,
} from '../../../contract/wire/index.ts';

/** Today's four installer calls of the protocol client, each validated. */
export interface IRegistryInstallGateway {
  /** Verify a signed registry item and answer its review. Writes nothing. */
  previewRegistryInstall(
    scope: RegistryInstallScope,
    request: RegistryInstallPreviewRequest,
  ): Promise<RegistryInstallPreview>;
  /** Install exactly one reviewed preview, binding each placeholder to one of the caller's own secrets or to nothing. */
  applyRegistryInstall(scope: RegistryInstallScope, request: RegistryInstallRequest): Promise<RegistryInstalled>;
  /** What this machine installed from registries. */
  registryInstalls(): Promise<RegistryInstallList>;
  /** Remove exactly what one install wrote. */
  removeRegistryInstall(scope: RegistryInstallScope, installId: string): Promise<RegistryInstallRemoved>;
}

/** The only client capability the install gateway consumes. */
export type RegistryInstallApiClient = Pick<PluginClient, 'call'>;

/**
 * Reading a registry file: its size first, so an oversized file is never read at all. The read is bounded
 * too (at most `maxBytes`, refused if the file is longer), because the size can change after it was asked.
 */
export interface IRegistryFileReader {
  size(path: string): Promise<number>;
  read(path: string, maxBytes: number): Promise<string>;
}

/** Terminal output used by `fy registry install`. */
export interface IRegistryInstallOutput {
  report(message: string): void;
  success(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  /** Uncoloured stderr for JSON evidence (the preview) that must not corrupt the final stdout payload. */
  diagnostic(message: string): void;
  setExitCode(code: number): void;
}

/** Asking a person a question at a terminal. */
export interface IRegistryInstallPrompt {
  ask(message: string): Promise<string>;
}
