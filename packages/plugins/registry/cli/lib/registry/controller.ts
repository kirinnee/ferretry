import { resolve } from 'node:path';
import type { RegistryItemSource, OwnedRegistry } from '../../../contract/wire/index.ts';
import type { IRegistryFileWriter, IRegistryGateway, IRegistryOutput, IRegistryPrompt } from './ports.ts';
import {
  renderRegistryCreated,
  renderRegistryDefault,
  renderRegistryDeleted,
  renderRegistryList,
  renderRegistryUpdated,
  renderExported,
  renderListed,
  renderPreview,
  renderPublished,
  renderSigning,
  renderVersions,
  renderWithdrawn,
} from './render.ts';
import { registryFileSlug, resolveRegistry, resolveItem, resolveSharedItem } from './resolve.ts';

export interface RegistryCommandOptions {
  readonly json?: boolean;
}

/** Commands that change something ask first, unless `--yes` said so already. */
export interface RegistryConfirmedOptions extends RegistryCommandOptions {
  readonly yes?: boolean;
}

export interface RegistryCreateOptions extends RegistryCommandOptions {
  readonly description?: string;
}

export interface RegistryAddOptions extends RegistryConfirmedOptions {
  readonly skill?: string;
  readonly mcp?: string;
  readonly plugin?: string;
  readonly tool?: Extract<RegistryItemSource, { kind: 'tool' }>;
  /** An item this machine already keeps (id or name), listed here too. */
  readonly item?: string;
  readonly summary?: string;
}

export interface RegistryExportOptions extends RegistryConfirmedOptions {
  readonly item?: readonly string[];
  readonly out?: string;
  readonly force?: boolean;
}

/** What a typed answer must be to count as yes. */
const AFFIRMATIVE = /^y(?:es)?$/iu;

/**
 * Drives `fy registry …` on the publisher's side: make registries, freeze skills and MCP setups into them,
 * and export a signed file. Installing one is a different machine's job and a different command group.
 *
 * Adding and publishing print the WHOLE review before asking, and send the digest of what was printed
 * back with the write — so what the person read is what the daemon freezes.
 */
export class RegistryController {
  constructor(
    private readonly gateway: IRegistryGateway,
    private readonly out: IRegistryOutput,
    private readonly prompt: IRegistryPrompt,
    private readonly files: IRegistryFileWriter,
    private readonly interactive: boolean,
    /** Where this invocation is standing: an export lands here unless `--out` says otherwise. */
    private readonly cwd: string,
  ) {}

  async list(options: RegistryCommandOptions): Promise<void> {
    const list = await this.gateway.list({ sourceState: true });
    this.#report(list, options, () => renderRegistryList(list));
  }

  async create(name: string, options: RegistryCreateOptions): Promise<void> {
    const created = await this.gateway.create({
      name: name.trim(),
      ...(options.description === undefined ? {} : { description: options.description }),
    });
    this.#report(created, options, () => renderRegistryCreated(created));
  }

  async rename(registry: string, name: string, options: RegistryCommandOptions): Promise<void> {
    const found = await this.#registry(registry);
    const updated = await this.gateway.update(found.id, { name: name.trim() });
    this.#report(updated, options, () => renderRegistryUpdated(updated));
  }

  async describe(registry: string, description: string, options: RegistryCommandOptions): Promise<void> {
    const found = await this.#registry(registry);
    const updated = await this.gateway.update(found.id, { description });
    this.#report(updated, options, () => renderRegistryUpdated(updated));
  }

  /** Makes a registry the default, where one tap adds. Nothing a manifest says changes. */
  async makeDefault(registry: string, options: RegistryCommandOptions): Promise<void> {
    const found = await this.#registry(registry);
    const updated = await this.gateway.update(found.id, { role: 'default' });
    this.#report(updated, options, () => renderRegistryDefault(updated));
  }

  async remove(registry: string, options: RegistryConfirmedOptions): Promise<void> {
    const found = await this.#registry(registry);
    await this.#confirm(
      `Delete registry ${found.name} (${found.id}) and every version in it? This cannot be undone.`,
      options,
    );
    const deleted = await this.gateway.remove(found.id);
    this.#report(deleted, options, () => renderRegistryDeleted(found.name, deleted.registryId));
  }

  /** Previews the source, shows it in full, and freezes it as version 1 only if the person says yes. */
  async add(registry: string, options: RegistryAddOptions): Promise<void> {
    if (options.item !== undefined) return await this.#addExisting(registry, options.item, options);
    const source = requestedSource(options);
    const found = await this.#registry(registry);
    const summary = options.summary === undefined ? {} : { summary: options.summary };
    const preview = await this.gateway.preview(found.id, { source, ...summary });
    this.#showPreview(preview, options);
    if (preview.sameAsCurrent === true) {
      this.#report(
        { outcome: 'unchanged', registryId: found.id, itemId: preview.itemId, itemVersion: preview.sameAsVersion },
        options,
        () => preview.updateNotice!,
      );
      return;
    }
    await this.#confirm(
      preview.updateNotice === undefined
        ? `Add ${preview.kind} ${preview.name} to ${found.name} exactly as shown above?`
        : `${preview.updateNotice} Publish exactly as shown above?`,
      options,
    );
    const published = await this.gateway.add(found.id, { source, digest: preview.digest, ...summary });
    this.#report(published, options, () => renderPublished(published));
  }

  /** Shows the frozen current version of an item this machine already keeps, and lists it here if the person says yes. */
  async #addExisting(registry: string, item: string, options: RegistryAddOptions): Promise<void> {
    if (
      options.skill !== undefined ||
      options.mcp !== undefined ||
      options.tool !== undefined ||
      options.plugin !== undefined ||
      options.summary !== undefined
    )
      throw new Error('pass --item alone: --skill, --mcp, --tool, --plugin and --summary are for something new');
    const found = await this.#registry(registry);
    const target = resolveSharedItem((await this.gateway.listItems()).items, item);
    if (found.items.some(listed => listed.itemId === target.itemId && listed.withdrawnAt === undefined))
      throw new Error(`${found.name} already lists ${target.name}`);
    const preview = await this.gateway.preview(found.id, { itemId: target.itemId });
    this.#showPreview(preview, options);
    await this.#confirm(`Add ${preview.kind} ${preview.name} to ${found.name} exactly as shown above?`, options);
    const published = await this.gateway.add(found.id, { itemId: target.itemId, version: preview.version });
    this.#report(published, options, () => renderListed(published, found.name));
  }

  /** Previews the next version of an item from the source it remembers, and publishes it if the person says yes. */
  async publish(registry: string, item: string, options: RegistryConfirmedOptions): Promise<void> {
    const found = await this.#registry(registry);
    const target = resolveItem(found, item);
    if (target.withdrawnAt !== undefined) throw new Error(`${target.name} was withdrawn and cannot get a new version`);
    const preview = await this.gateway.preview(found.id, { itemId: target.itemId });
    if (preview.sameAsVersion !== undefined) {
      const current = target.current ?? Math.max(...target.versions.map(version => version.version));
      if (preview.sameAsVersion !== current)
        throw new Error(
          `${target.name} is exactly version ${preview.sameAsVersion} again; making an older version current is not built yet — nothing was changed`,
        );
      this.out.success(
        `${target.name} has not changed since version ${preview.sameAsVersion}; there is nothing to publish.`,
      );
      return;
    }
    this.#showPreview(preview, options);
    await this.#confirm(`Publish version ${preview.version} of ${target.name} exactly as shown above?`, options);
    const published = await this.gateway.publishVersion(found.id, target.itemId, { digest: preview.digest });
    this.#report(published, options, () => renderPublished(published));
  }

  /** Every version of an item a registry lists, with the one installers get marked. Reads only. */
  async versions(registry: string, item: string, options: RegistryCommandOptions): Promise<void> {
    const found = await this.#registry(registry);
    const target = resolveItem(found, item);
    const kept = await this.gateway.getItem(target.itemId);
    this.#report(kept, options, () => renderVersions(kept));
  }

  async withdraw(registry: string, item: string, options: RegistryConfirmedOptions): Promise<void> {
    const found = await this.#registry(registry);
    const target = resolveItem(found, item);
    await this.#confirm(
      `Withdraw ${target.name} (${target.itemId}) from ${found.name}? Installers are told it is gone.`,
      options,
    );
    const withdrawn = await this.gateway.withdraw(found.id, target.itemId);
    this.#report(withdrawn, options, () => renderWithdrawn(withdrawn, target.name));
  }

  /**
   * Writes the signed registry file. It refuses to replace a file that is there unless `--force`, and says
   * so BEFORE asking the daemon to sign anything.
   *
   * The signature covers EVERY live item (`--item` only chooses which are carried in the file), so the list printed
   * and asked about is every live item, and the signed file is checked against it before it is written: what a
   * program on this machine put in the store since is the one thing the printout can show.
   */
  async export(registry: string, options: RegistryExportOptions): Promise<void> {
    const found = await this.#registry(registry);
    const path = resolve(this.cwd, options.out ?? `${registryFileSlug(found.name)}.registry.json`);
    const overwrite = options.force === true;
    if (!overwrite && (await this.files.exists(path))) {
      throw new Error(`${path} already exists — pass --force to replace it, or --out to write somewhere else`);
    }
    const itemIds = (options.item ?? []).map(wanted => resolveItem(found, wanted).itemId);
    const shown = signedLines(found);
    for (const item of found.items.filter(item => item.withdrawnAt === undefined && item.kind === 'tool')) {
      const current = item.current ?? item.versions.at(-1)?.version;
      const preview = await this.gateway.preview(found.id, { itemId: item.itemId });
      if (preview.sameAsVersion !== current)
        throw new Error('This tool source changed; review and publish its new version before signing.');
      this.#showPreview({ ...preview, version: current! }, options);
    }
    this.#showSigning(found, shown, options);
    await this.#confirm(`Sign ${found.name} with the items listed above?`, options);
    const file = await this.gateway.export(found.id, {
      revision: found.revision,
      ...(itemIds.length === 0 ? {} : { itemIds }),
    });
    const signed = file.signedManifest.manifest.items.map(entry => `${entry.name} v${entry.version} ${entry.digest}`);
    if (signed.length !== shown.length || signed.some((line, index) => line !== shown[index]))
      throw new Error('the daemon signed different items than the ones listed above — nothing was written');
    await this.files.write(path, `${JSON.stringify(file)}\n`, overwrite);
    this.#report({ path, file }, options, () => renderExported(found.name, file.items.length, path));
  }

  async #registry(wanted: string): Promise<OwnedRegistry> {
    return resolveRegistry((await this.gateway.list()).registries, wanted);
  }

  /** What the signature will cover. With `--json` it goes to stderr, like a preview. */
  #showSigning(registry: OwnedRegistry, lines: readonly string[], options: RegistryCommandOptions): void {
    if (options.json === true)
      this.out.diagnostic(JSON.stringify({ phase: 'sign', registry: registry.id, items: lines }));
    else this.out.success(renderSigning(registry, lines));
  }

  /** The preview in full. With `--json` it goes to stderr, so stdout stays one final payload. */
  #showPreview(preview: Parameters<typeof renderPreview>[0], options: RegistryCommandOptions): void {
    if (options.json === true) this.out.diagnostic(JSON.stringify({ phase: 'preview', preview }));
    else this.out.success(renderPreview(preview));
  }

  /**
   * A typed y/N, unless `--yes` waived it. Off a terminal there is nobody to answer, so an unattended
   * run must say `--yes` rather than have the review silently skipped.
   */
  async #confirm(question: string, options: RegistryConfirmedOptions): Promise<void> {
    if (options.yes === true) return;
    if (!this.interactive) throw new Error('nobody to ask on this terminal — pass --yes to go ahead');
    const answer = await this.prompt.ask(`${question} [y/N]`);
    if (!AFFIRMATIVE.test(answer.trim())) throw new Error('cancelled — nothing was changed');
  }

  #report(payload: unknown, options: RegistryCommandOptions, human: () => string): void {
    this.out.success(options.json === true ? JSON.stringify(payload, null, 2) : human());
  }
}

/** One line per live item: what the manifest will say about it, in the order it will say it. */
function signedLines(registry: OwnedRegistry): readonly string[] {
  return registry.items
    .filter(item => item.withdrawnAt === undefined)
    .flatMap(item => {
      const latest = item.versions.at(-1);
      return latest === undefined ? [] : [`${item.name} v${latest.version} ${latest.digest}`];
    });
}

/** One source, so a request never guesses what the person meant. */
function requestedSource(options: RegistryAddOptions): RegistryItemSource {
  if ([options.skill, options.mcp, options.tool, options.plugin].filter(value => value !== undefined).length > 1)
    throw new Error('pass only one of --skill, --mcp, --tool, --plugin');
  if (options.plugin !== undefined) return { kind: 'plugin', plugin: options.plugin };
  if (options.tool !== undefined) return options.tool;
  if (options.skill !== undefined) return { kind: 'skill', skill: options.skill };
  if (options.mcp !== undefined) return { kind: 'mcp', mcp: options.mcp };
  throw new Error(
    'say what to add: --skill <SKILL.md path or name>, --mcp <inventory id or name>, --tool <source.json> or --plugin <id>',
  );
}
