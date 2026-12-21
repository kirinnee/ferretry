import { REGISTRY_FIND_MAX_LIMIT, RegistryPublishedKindSchema } from '../../../contract/index.ts';
import type { IItemGateway, IItemOutput } from './ports.ts';
import { isReviewable, NOT_REVIEWABLE, renderFindItem, renderFindPage } from './render.ts';

/** One word, quoted so a POSIX shell reads it back as exactly that word (search text round-trips faithfully). */
const shellWord = (word: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'"'"'`)}'`;

export interface ItemListOptions {
  readonly type?: string;
  readonly search?: string;
  readonly list?: string;
  readonly downloaded?: boolean;
  readonly limit?: string;
  readonly cursor?: string;
  readonly json?: boolean;
}

const defined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

/**
 * `fy item ls | show | get`: the same search and the same item pages as the Find screen. Nothing here installs anything:
 * a download is reviewed in the app, and your passkey says yes there.
 */
export class ItemController {
  constructor(
    private readonly gateway: IItemGateway,
    private readonly out: IItemOutput,
    private readonly binaryName: string,
  ) {}

  async list(options: ItemListOptions): Promise<void> {
    const kind = options.type === undefined ? undefined : RegistryPublishedKindSchema.safeParse(options.type);
    if (kind !== undefined && !kind.success)
      throw new Error(`--type is one of ${RegistryPublishedKindSchema.options.join(', ')}`);
    if (
      options.limit !== undefined &&
      !(/^[1-9][0-9]{0,2}$/u.test(options.limit) && Number(options.limit) <= REGISTRY_FIND_MAX_LIMIT)
    )
      throw new Error(`--limit is a whole number from 1 to ${String(REGISTRY_FIND_MAX_LIMIT)}`);
    const answer = await this.gateway.find(
      defined({
        q: options.search,
        kind: kind?.data,
        list: options.list,
        installed: options.downloaded === true ? 'true' : undefined,
        limit: options.limit,
        cursor: options.cursor,
      }),
    );
    if (options.json === true) {
      this.out.report(JSON.stringify(answer, null, 2));
      return;
    }
    this.out.report(
      renderFindPage(
        answer,
        cursor => `${this.binaryName} item ls${this.#again(options)} --cursor ${shellWord(cursor)}`,
      ),
    );
  }

  async show(id: string, options: { readonly json?: boolean } = {}): Promise<void> {
    const opened = await this.gateway.open(id);
    this.out.report(options.json === true ? JSON.stringify(opened, null, 2) : renderFindItem(opened));
  }

  /** Says where to review and download the item. It changes nothing on this machine. */
  async get(id: string): Promise<void> {
    const opened = await this.gateway.open(id);
    const { item } = opened;
    if (!isReviewable(opened)) {
      this.out.report(NOT_REVIEWABLE);
      this.out.setExitCode(1);
      return;
    }
    this.out.report(
      `${item.name} is reviewed in the app: open Find, search ${JSON.stringify(item.name)} and choose Download. ` +
        'Nothing is installed until you say yes there with your passkey.',
    );
  }

  /** The options to carry into the "More:" line, so the next page asks the same question. */
  #again(options: ItemListOptions): string {
    const parts: string[] = [];
    if (options.type !== undefined) parts.push(`--type ${shellWord(options.type)}`);
    if (options.search !== undefined) parts.push(`--search ${shellWord(options.search)}`);
    if (options.list !== undefined) parts.push(`--list ${shellWord(options.list)}`);
    if (options.downloaded === true) parts.push('--downloaded');
    if (options.limit !== undefined) parts.push(`--limit ${options.limit}`);
    return parts.length === 0 ? '' : ` ${parts.join(' ')}`;
  }
}
