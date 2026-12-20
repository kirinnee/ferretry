import type { PluginClient } from '@ferretry/kernel/manifest';
import type {
  AddRegistryItemRequest,
  RegistryItemPreview,
  RegistryItemPreviewRequest,
  CreateRegistryRequest,
  DeletedRegistry,
  ExportRegistryRequest,
  OwnedRegistry,
  OwnedRegistryList,
  OwnedSharedItem,
  OwnedSharedItemList,
  PublishRegistryVersionRequest,
  PublishedRegistryItem,
  SharedRegistryFile,
  UpdateRegistryRequest,
  WithdrawnRegistryItem,
} from '../../../contract/wire/index.ts';

/** Presentation port for `fy registry` — the narrowest slice of the shipped `ConsoleIo` adapter. */
export interface IRegistryOutput {
  success(message: string): void;
  warn(message: string): void;
  /** Uncoloured stderr for JSON evidence that must not corrupt the final stdout payload. */
  diagnostic(message: string): void;
}

/** Typed y/N input, injected so a test never blocks on a terminal. */
export interface IRegistryPrompt {
  ask(message: string): Promise<string>;
}

/** The owner routes of the daemon (docs/registry.md § The publisher side). */
export interface IRegistryGateway {
  /** With `sourceState`, the daemon also re-reads every source to say whether it changed. */
  list(options?: { readonly sourceState: boolean }): Promise<OwnedRegistryList>;
  /** Every item this machine keeps, whichever registries list it. */
  listItems(): Promise<OwnedSharedItemList>;
  /** One kept item, with every version it has. */
  getItem(itemId: string): Promise<OwnedSharedItem>;
  create(request: CreateRegistryRequest): Promise<OwnedRegistry>;
  update(registryId: string, request: UpdateRegistryRequest): Promise<OwnedRegistry>;
  remove(registryId: string): Promise<DeletedRegistry>;
  preview(registryId: string, request: RegistryItemPreviewRequest): Promise<RegistryItemPreview>;
  add(registryId: string, request: AddRegistryItemRequest): Promise<PublishedRegistryItem>;
  publishVersion(
    registryId: string,
    itemId: string,
    request: PublishRegistryVersionRequest,
  ): Promise<PublishedRegistryItem>;
  withdraw(registryId: string, itemId: string): Promise<WithdrawnRegistryItem>;
  export(registryId: string, request: ExportRegistryRequest): Promise<SharedRegistryFile>;
}

/** Where an exported registry file is written. */
export interface IRegistryFileWriter {
  exists(path: string): Promise<boolean>;
  /**
   * Writes the whole file; with `overwrite` false it fails rather than replace one that is there. Replacing goes through a
   * temporary file beside it and a rename, and refuses a path that is a symbolic link.
   */
  write(path: string, text: string, overwrite: boolean): Promise<void>;
}

/** The only client capability the registry gateway consumes. */
export type RegistryApiClient = Pick<PluginClient, 'call'>;
