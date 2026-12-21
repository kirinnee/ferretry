/** Obtains fresh public bytes; installation and held-preview lifetime remain the existing installer's jobs. */
import { canonicalJson } from '@ferretry/std';
import type { PublicWebPort, PublicWebResponse } from '@ferretry/kernel/contract';
import type { RegistryFindSource, RegistryFindRead } from '../../../contract/find.ts';
import { GitHubCommitSchema, GitHubReadRequestSchema, GitHubResolveRequestSchema } from '../../../contract/github.ts';
import {
  RegistryItemNameSchema,
  RegistryMcpSetupSchema,
  RegistrySkillSchema,
  SharedRegistryFileSchema,
  RegistryProvenanceSchema,
  registryItemReview,
  type RegistryPublicLocator,
  type RegistryReviewEntry,
  type RegistryReviewItem,
  type RegistryPublicProvenance,
  type RegistryPublicOpened,
  RegistryPublicOpenedSchema,
} from '../boundary.ts';
import { verifySharedRegistryFile, type RelayCrypto } from '../relay-wire/index.ts';
import type { GitHubIntake } from '../share/github.ts';
import { GitHubIntakeError } from '../share/github-shapes.ts';
import { RegistryInstallRefusalError } from './ports.ts';
import type { SiteAddress } from '../sites/address.ts';
import { readSiteEntry } from '../sites/reader.ts';
import { sourceAddress, sourceQueryNotice, type RegistryPublicRead, type RegistryPublicReader } from './public-read.ts';

/** A repository read without a named branch: what the default branch holds today is not what it held when this was listed. */
const DEFAULT_BRANCH_NOTICE: RegistryReviewEntry = {
  label: 'Source branch',
  text: 'Read from the default branch; it can change.',
  document: false,
};

interface PublicIntakeDeps {
  readonly web: PublicWebPort;
  readonly github: Pick<GitHubIntake, 'resolve' | 'read'>;
  readonly crypto: RelayCrypto;
  /** A marketplace site the person added, by its list id: read only from its own host. */
  site?(id: string): SiteAddress | undefined;
  /** Absent includes a list provided by an added plugin: it has no compiled-in host authority. */
  list(id: string): { readonly source: RegistryFindSource; readonly hosts: readonly string[] } | undefined;
}
const refuse = (message: string): never => {
  throw new RegistryInstallRefusalError('registry_not_installable', message);
};
const bytesOf = (text: string) => new TextEncoder().encode(text);
const active = (source: RegistryFindSource): boolean => {
  try {
    return source.active?.() !== false;
  } catch {
    return false;
  }
};
/** A list's date as the one spelling the wire takes, or nothing when it is not a date. */
const instantOf = (value: string | undefined): string | undefined => {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
};
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export class RegistryPublicIntake implements RegistryPublicReader {
  constructor(private readonly deps: PublicIntakeDeps) {}

  async #digest(bytes: Uint8Array): Promise<string> {
    return `sha256:${hex(await this.deps.crypto.sha256(bytes))}`;
  }
  async #provenance(
    item: RegistryReviewItem,
    source: { url: string; namespace: string; revision: string },
    identity: readonly string[],
    find?: RegistryPublicProvenance['find'],
  ): Promise<RegistryPublicProvenance> {
    const canonical = canonicalJson(item);
    if (!canonical.ok) return refuse('This item cannot be represented exactly, so nothing was installed.');
    const parsed = RegistryProvenanceSchema.safeParse({
      source: 'public',
      url: source.url,
      namespace: source.namespace,
      revision: source.revision,
      signedByPerson: false,
      kind: item.kind,
      name: item.name,
      sourceKey: await this.#digest(bytesOf(JSON.stringify([...identity, item.kind, item.name]))),
      digest: await this.#digest(bytesOf(canonical.text)),
      ...(find === undefined ? {} : { find }),
    });
    if (!parsed.success || parsed.data.source !== 'public')
      return refuse('This public item does not carry a valid source and full pin.');
    return parsed.data;
  }

  async read(locator: RegistryPublicLocator): Promise<RegistryPublicRead> {
    if (locator.type === 'list') return await this.#list(locator);
    if (locator.type === 'github') {
      try {
        return await this.#github(locator);
      } catch (error) {
        if (error instanceof RegistryInstallRefusalError) throw error;
        if (
          error instanceof GitHubIntakeError &&
          ['github_ref_unknown', 'github_not_found', 'github_folder_empty'].includes(error.code)
        )
          return refuse(
            'This branch or folder was not found. For a branch with a slash in its name, paste the address at a commit.',
          );
        return refuse('This GitHub folder could not be read completely at its full commit; nothing changed.');
      }
    }
    return await this.#https(locator);
  }

  /** Select an item and its target without granting authority to install the returned metadata. */
  async open(locator: RegistryPublicLocator): Promise<RegistryPublicOpened> {
    const read = await this.read(locator);
    const items =
      read.kind === 'selection' ? read.file.items : read.kind === 'registry' ? [read.signed.item] : [read.item];
    const resolved =
      locator.type === 'github' && read.kind === 'public' ? { ...locator, ref: read.provenance.revision } : locator;
    const fetched = sourceAddress(read.kind === 'public' ? read.provenance.url : read.fetchedFrom);
    const original = locator.type === 'https' ? sourceAddress(locator.url) : undefined;
    const queryOmitted = read.queryOmitted === true || fetched.queryOmitted || original?.queryOmitted === true;
    return RegistryPublicOpenedSchema.parse({
      locator: resolved.type === 'https' ? { ...resolved, url: sourceAddress(resolved.url).url } : resolved,
      source: read.kind === 'public' ? 'public' : 'registry',
      fetchedFrom: fetched.url,
      ...(queryOmitted ? { queryOmitted: true } : {}),
      items: items.map(item => ({
        ...('itemId' in item ? { itemId: item.itemId } : {}),
        kind: item.kind,
        name: item.name,
        summary: item.summary,
      })),
    });
  }

  async #list(locator: Extract<RegistryPublicLocator, { type: 'list' }>): Promise<RegistryPublicRead> {
    const site = this.deps.site?.(locator.list);
    if (site !== undefined) return await this.#site(site, locator);
    const owner = this.deps.list(locator.list);
    if (owner === undefined)
      return refuse('This public list is unavailable or comes from an added plugin; choose a compiled-in list.');
    const { source, hosts } = owner;
    if (!active(source) || source.read === undefined) return refuse('This list is off or cannot open an exact setup.');
    let answer: PublicWebResponse;
    let requestedQuery = false;
    try {
      const address = source.read.address(locator.key, locator.version);
      requestedQuery = sourceAddress(address).queryOmitted;
      answer = await this.deps.web.get(address, {
        maxBytes: 2 * 1024 * 1024,
        maxHeaderBytes: 16_384,
        timeoutMs: 20_000,
        allowedHosts: hosts,
        accept: 'application/json',
      });
    } catch {
      return refuse(
        'This version could not be read from its public list; nothing changed, so try again when it is reachable.',
      );
    }
    if (!active(source)) return refuse('This list was switched off while the version was being read.');
    if (answer.status === 404 || answer.status === 410)
      return refuse('This version was removed, so it cannot be installed.');
    if (answer.status !== 200) return refuse('This public version is unreachable; nothing changed.');
    let read: RegistryFindRead;
    try {
      read = source.read.parse(answer.body);
    } catch {
      return refuse('This public entry cannot be read as one exact setup.');
    }
    return await this.#opened(read, source.name, locator, answer.url, requestedQuery);
  }

  async #site(
    site: SiteAddress,
    locator: Extract<RegistryPublicLocator, { type: 'list' }>,
  ): Promise<RegistryPublicRead> {
    // The reader's own sentence (a refused or unreachable read), never a thrown error.
    const read = await readSiteEntry(this.deps.web, site, locator.key, locator.version).catch((error: Error) =>
      refuse(error.message),
    );
    return await this.#opened(
      read,
      site.name,
      locator,
      site.listUrl,
      false,
      site.listUrl.includes('/HEAD/') ? [DEFAULT_BRANCH_NOTICE] : [],
    );
  }

  /** The one place an exact setup read from a public list or a marketplace site becomes a review: same checks, same pin. */
  async #opened(
    read: RegistryFindRead,
    listName: string,
    locator: Extract<RegistryPublicLocator, { type: 'list' }>,
    answerUrl: string,
    requestedQuery: boolean,
    notices: readonly RegistryReviewEntry[] = [],
  ): Promise<RegistryPublicRead> {
    if (read.kind !== 'setup') return refuse(read.sentence);
    if (read.name !== locator.key || read.version !== locator.version || read.source.revision !== locator.version)
      return refuse(
        'The public entry changed from the name or version you opened; open it again to review the current entry.',
      );
    const setup = RegistryMcpSetupSchema.safeParse(read.setup);
    const name = RegistryItemNameSchema.safeParse(read.itemName);
    if (!setup.success || !name.success) return refuse('This entry cannot be expressed as one ordinary MCP setup.');
    const item: RegistryReviewItem = {
      kind: 'mcp',
      name: name.data,
      summary: `MCP setup from ${listName}`,
      mcp: setup.data,
    };
    const provenance = await this.#provenance(
      item,
      { ...read.source, url: answerUrl },
      ['list', locator.list, locator.key],
      { list: locator.list, name: listName, key: locator.key },
    );
    const queryOmitted = requestedQuery || sourceAddress(answerUrl).queryOmitted;
    return {
      kind: 'public',
      item,
      provenance,
      ...(queryOmitted ? { queryOmitted: true } : {}),
      ...(instantOf(read.publishedAt) === undefined ? {} : { publishedAt: instantOf(read.publishedAt) }),
      review: [...registryItemReview(item), ...read.review, ...notices, ...(queryOmitted ? [sourceQueryNotice()] : [])],
    };
  }

  async #github(locator: Extract<RegistryPublicLocator, { type: 'github' }>): Promise<RegistryPublicRead> {
    const repository = `${locator.owner}/${locator.repo}`;
    const direct = GitHubCommitSchema.safeParse(locator.ref);
    const resolved = direct.success
      ? undefined
      : GitHubResolveRequestSchema.safeParse({ repository, ref: locator.ref });
    if (resolved !== undefined && !resolved.success)
      return refuse('Choose a GitHub repository, skill folder and named ref or full commit.');
    const commit = direct.success
      ? direct.data
      : (await this.deps.github.resolve(repository, resolved?.data?.ref)).commit;
    const request = GitHubReadRequestSchema.safeParse({ repository, commit, path: locator.path, kind: 'skill' });
    if (!request.success) return refuse('This is not a supported GitHub skill folder at a full commit.');
    const folder = await this.deps.github.read(request.data);
    const name = RegistryItemNameSchema.safeParse(locator.name ?? (locator.path.split('/').at(-1) || locator.repo));
    if (!name.success)
      return refuse('Choose a short name using letters, digits, dashes or underscores for this skill.');
    const item: RegistryReviewItem = {
      kind: 'skill',
      name: name.data,
      summary: `Skill from ${folder.source.namespace}`,
      skill: RegistrySkillSchema.parse({ files: folder.files }),
    };
    const provenance = await this.#provenance(item, folder.source, ['github', repository.toLowerCase(), locator.path]);
    const queryOmitted = sourceAddress(folder.source.url).queryOmitted;
    return {
      kind: 'public',
      item,
      provenance,
      ...(queryOmitted ? { queryOmitted: true } : {}),
      review: [...folder.review, ...(queryOmitted ? [sourceQueryNotice()] : [])],
    };
  }

  async #https(locator: Extract<RegistryPublicLocator, { type: 'https' }>): Promise<RegistryPublicRead> {
    let answer: PublicWebResponse;
    try {
      answer = await this.deps.web.get(locator.url, {
        maxBytes: 8 * 1024 * 1024,
        maxHeaderBytes: 16_384,
        timeoutMs: 20_000,
        accept: 'application/json, text/markdown, text/plain',
      });
    } catch {
      return refuse('This public address could not be read; nothing changed, so try again when it is reachable.');
    }
    if (answer.status !== 200) return refuse('This public address did not return an item; nothing changed.');
    const fetched = sourceAddress(answer.url);
    const queryOmitted = fetched.queryOmitted || sourceAddress(locator.url).queryOmitted;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(answer.body);
    } catch {
      return refuse('This address did not return a text item.');
    }
    const mime = (answer.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (mime === 'text/html' || /^\s*(?:<!doctype\s+html|<html[\s>])/iu.test(text))
      return refuse('A public address must hold a signed export file or one SKILL.md, not a web page.');
    if (/^\s*[{[]/u.test(text) || mime === 'application/json') {
      let document: unknown;
      try {
        document = JSON.parse(text);
      } catch {
        return refuse('This signed export file is incomplete or invalid; it cannot be treated as unsigned content.');
      }
      const file = SharedRegistryFileSchema.safeParse(document);
      if (!file.success)
        return refuse('This is not a complete supported signed export file; it cannot be treated as unsigned content.');
      const verified = await verifySharedRegistryFile(this.deps.crypto, file.data);
      if (!verified.ok) throw new RegistryInstallRefusalError('registry_signature_invalid', verified.reason);
      if (locator.itemId === undefined && file.data.items.length > 1)
        return {
          kind: 'selection',
          file: file.data,
          fetchedFrom: fetched.url,
          ...(queryOmitted ? { queryOmitted: true } : {}),
        };
      const item =
        locator.itemId === undefined
          ? file.data.items.length === 1
            ? file.data.items[0]
            : undefined
          : file.data.items.find(item => item.itemId === locator.itemId);
      if (item === undefined) return refuse('Choose one item from this signed export before reviewing an install.');
      return {
        kind: 'registry',
        signed: { signedManifest: file.data.signedManifest, item },
        fetchedFrom: fetched.url,
        ...(queryOmitted ? { queryOmitted: true } : {}),
      };
    }
    const url = new URL(answer.url);
    if (!url.pathname.endsWith('/SKILL.md'))
      return refuse('A public address must hold a signed export file or one SKILL.md, not a guessed document.');
    const name = RegistryItemNameSchema.safeParse(locator.name ?? url.pathname.split('/').at(-2));
    if (!name.success)
      return refuse('Choose a short name using letters, digits, dashes or underscores for this skill.');
    const skill = RegistrySkillSchema.safeParse({ files: [{ path: 'SKILL.md', content: text }] });
    if (!skill.success) return refuse('This SKILL.md exceeds the skill limits or contains unsupported text.');
    const item: RegistryReviewItem = {
      kind: 'skill',
      name: name.data,
      summary: `Skill from ${url.host}`,
      skill: skill.data,
    };
    return {
      kind: 'public',
      item,
      provenance: await this.#provenance(
        item,
        { url: answer.url, namespace: url.host, revision: await this.#digest(answer.body) },
        ['https', new URL(locator.url).href],
      ),
      ...(queryOmitted ? { queryOmitted: true, review: [...registryItemReview(item), sourceQueryNotice()] } : {}),
    };
  }
}
