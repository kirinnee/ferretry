import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { DesignComment, DesignContent, DesignRead, DesignView, Task, TaskId } from '../../contract/index.ts';
import type { BoardCaller } from '../../daemon/lib/board/index.ts';
import type {
  CommentChange,
  DesignChange,
  DesignHeard,
  DesignClose,
  DesignItem,
  DesignRecord,
  DesignRequest,
  DesignRow,
  DesignStore,
  DesignTold,
  HeldPart,
} from '../../daemon/lib/work/design-ports.ts';
import { DesignComments } from '../../daemon/lib/work/design-comments.ts';
import { DesignService } from '../../daemon/lib/work/design-service.ts';
import type { SeenNow } from '../../daemon/lib/work/seen-words.ts';
import { workWorld } from './work.ts';

export const shaOf = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const pngPart = (name: string, data: Uint8Array): Buffer => {
  const body = Buffer.concat([Buffer.from(name), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};
/** A real picture, whole: one grey dot. */
export const PNG = new Uint8Array(
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngPart('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])),
    pngPart('IDAT', deflateSync(new Uint8Array([0, 128]))),
    pngPart('IEND', new Uint8Array()),
  ]),
);

/** The designs in memory, with the same guards as the database: a version changes only from the state it is in. */
class MemoryDesigns implements DesignStore {
  readonly versions = new Map<string, DesignRecord[]>();
  readonly parts = new Map<
    string,
    HeldPart & { readonly at: string; readonly named: boolean; readonly data: Uint8Array }
  >();
  readonly requests = new Map<string, number>();
  /** Every method fails, as when the file is damaged. */
  broken = false;

  private look(): void {
    if (this.broken) throw new Error('the designs cannot be read');
  }
  private of(task: TaskId): DesignRecord[] {
    return this.versions.get(task) ?? [];
  }
  async rows(task: TaskId): Promise<readonly DesignRow[]> {
    this.look();
    return this.of(task).toReversed();
  }
  async record(task: TaskId, version: number): Promise<DesignRecord | undefined> {
    this.look();
    return this.of(task).find(each => each.version === version);
  }
  async madeBy(request: DesignRequest): Promise<number | undefined> {
    this.look();
    return this.requests.get(`${request.caller} ${request.id}`);
  }
  async add(
    task: TaskId,
    made: DesignRecord,
    replaced: readonly DesignChange[],
    request: DesignRequest,
  ): Promise<number> {
    const key = `${request.caller} ${request.id}`;
    const before = this.requests.get(key);
    if (before !== undefined) return before;
    if (!(await this.change(task, replaced, made.at))) throw new Error('stale');
    this.versions.set(task, [...this.of(task), made]);
    for (const { sha } of [...made.body.content.pages, ...made.body.content.pictures]) {
      const part = this.parts.get(`${task} ${sha}`);
      if (part !== undefined) this.parts.set(`${task} ${sha}`, { ...part, named: true });
    }
    this.requests.set(key, made.version);
    return made.version;
  }
  async change(task: TaskId, changes: readonly DesignChange[], at: string): Promise<boolean> {
    this.look();
    const rows = this.of(task);
    if (changes.some(change => rows.find(row => row.version === change.version)?.state !== change.from)) return false;
    this.versions.set(
      task,
      rows.map(row => {
        const change = changes.find(each => each.version === row.version);
        if (change === undefined) return row;
        const body = {
          ...row.body,
          ...(change.words === undefined ? {} : { words: change.words }),
          ...(change.to === 'approved' ? { since: at } : {}),
        };
        if (change.judged === undefined) return { ...row, state: change.to, at, body };
        const { approver, reasons } = change.judged;
        return { ...row, state: change.to, at, approver, body: { ...body, reasons } };
      }),
    );
    return true;
  }
  /** Sets since when a version counts: the clock of a test stands still. */
  countsSince(task: TaskId, version: number, since: string): void {
    this.versions.set(
      task,
      this.of(task).map(row =>
        row.version === version ? { ...row, body: { ...row.body, since: since as never } } : row,
      ),
    );
  }
  async held(task: TaskId, shas: readonly string[]): Promise<readonly HeldPart[]> {
    this.look();
    return shas.flatMap(sha => {
      const part = this.parts.get(`${task} ${sha}`);
      return part === undefined
        ? []
        : [{ sha, bytes: part.bytes, kind: part.kind, ...(part.type === undefined ? {} : { type: part.type }) }];
    });
  }
  async keep(task: TaskId, part: HeldPart, data: Uint8Array, at: string): Promise<void> {
    this.parts.set(`${task} ${part.sha}`, { ...part, at, named: false, data });
  }
  async part(task: TaskId, sha: string): Promise<{ readonly part: HeldPart; readonly bytes: Uint8Array } | undefined> {
    const part = this.parts.get(`${task} ${sha}`);
    return part?.named === true ? { part, bytes: part.data } : undefined;
  }
  async bytes(task: TaskId, sha: string): Promise<Uint8Array> {
    const part = this.parts.get(`${task} ${sha}`);
    if (part === undefined) throw new Error(`no part ${sha}`);
    return part.data;
  }
  readonly noted = new Map<string, readonly DesignComment[]>();
  async comments(task: TaskId): Promise<readonly DesignComment[]> {
    this.look();
    return this.noted.get(task) ?? [];
  }
  async putComments(
    task: TaskId,
    changes: readonly CommentChange[],
    _at: string,
    request?: DesignRequest,
  ): Promise<void> {
    const kept = (this.noted.get(task) ?? []).filter(each => !changes.some(change => change.number === each.number));
    const put = changes.flatMap(change => change.comment ?? []);
    this.noted.set(
      task,
      [...kept, ...put].toSorted((one, other) => one.number - other.number),
    );
    if (request !== undefined) this.requests.set(`${request.caller} ${request.id}`, changes[0]?.number ?? 0);
  }
  readonly read = new Map<string, DesignRead>();
  async reads(task: TaskId): Promise<readonly DesignRead[]> {
    this.look();
    return [...this.read].filter(([key]) => key.startsWith(`${task} `)).map(([, read]) => read);
  }
  async noteRead(task: TaskId, read: DesignRead): Promise<void> {
    this.read.set(`${task} ${read.page}`, read);
  }
  async clearLoose(before: string): Promise<void> {
    for (const [key, part] of this.parts) if (!part.named && part.at < before) this.parts.delete(key);
  }
}

/** The design service over the board's in-memory world, wired to the stage moves and the spec as the daemon wires it. */
export const designWorld = (tasks: readonly Task[], options: Parameters<typeof workWorld>[1] = {}) => {
  const designs = new MemoryDesigns();
  const world = workWorld(tasks, {
    ...options,
    designGo: async (task, to, said) => await service.requireGo(task, to, said),
    designUnsettled: async id => await service.specAsks(id),
  });
  const items: DesignItem[] = [];
  const closed: { version: number; reason: DesignClose }[] = [];
  const told: DesignTold[] = [];
  const warned: string[] = [];
  /** What a test makes go wrong, once or for good. */
  const fail: { move?: Error; told?: Error; raise?: Error; close?: Error; busy?: true; seen?: SeenNow } = {};
  const open = (version: number): boolean =>
    items.some(item => item.version === version) && !closed.some(each => each.version === version);
  let minted = 0;
  /** What the task's ferret heard; a test sets how the line came out. */
  const heard: { how: DesignHeard } = { how: 'told' };
  const tell = async (event: DesignTold): Promise<DesignHeard> => {
    if (fail.told !== undefined) throw fail.told;
    told.push(event);
    return heard.how;
  };
  const comments = new DesignComments({
    work: world.workPorts,
    host: world.board,
    designs,
    told: tell,
    mint: () => {
      minted += 1;
      return `comment-${String(minted)}`;
    },
  });
  const service: DesignService = new DesignService({
    comments,
    work: world.workPorts,
    host: world.board,
    designs,
    approvals: {
      judge: async (task, pages, text, fresh) =>
        await world.spec.judgeDesign(
          task,
          (async function* () {
            for (const page of pages) yield await text(page);
          })(),
          fresh,
        ),
      requireMaySay: async (task, judged, caller) => await world.spec.requireMaySayDesign(task, judged, caller),
      topicOf: async task => await world.spec.topicOf(task),
    },
    asks: {
      raise: async item => {
        if (fail.raise !== undefined) throw fail.raise;
        const last = closed.findLastIndex(each => each.version === item.version);
        // As Asks has it: a question taken back for its lead's yes is asked once more only when that yes does not stand.
        if (item.again === true && closed[last]?.reason === 'withdrawn') closed.splice(last, 1);
        else if (!items.some(each => each.version === item.version)) items.push(item);
      },
      open: async (_task, version) => (open(version) ? `A${String(version)}` : undefined),
      seen: async () => fail.seen ?? options.seen,
      close: async (_task, version, reason) => {
        if (fail.close !== undefined) throw fail.close;
        if (open(version)) closed.push({ version, reason });
      },
      takeBack: async (_task, version) => {
        if (fail.busy === true) return 'busy';
        if (!open(version)) return 'none';
        closed.push({ version, reason: 'withdrawn' });
        return 'taken';
      },
    },
    move: async (task, to, caller, requestId) => {
      if (fail.move !== undefined) throw fail.move;
      await world.work.move(
        task.id,
        {
          stage: to,
          reason: 'its design',
          ...(to === 'spec' ? { discovery: { settle: [], add: [], outcome: { outcome: 'clear' } } } : {}),
        },
        caller,
        requestId,
      );
    },
    holds: async task => await world.work.discoveryHolds(task),
    told: tell,
    warn: message => void warned.push(message),
    mint: () => {
      minted += 1;
      return `mint-${String(minted)}`;
    },
  });

  /** Sends the pages of a design (id → words) and answers the list that names them. */
  const send = async (
    id: TaskId,
    pages: Readonly<Record<string, string>>,
    caller: BoardCaller,
  ): Promise<DesignContent> => {
    const listed: DesignContent['pages'] = [];
    for (const [page, text] of Object.entries(pages)) {
      const sha = shaOf(text);
      const { bytes } = await service.keepPart(id, sha, { kind: 'page', text }, caller);
      listed.push({ id: page, title: `The ${page}`, sha, bytes });
    }
    return { pages: listed, pictures: [] };
  };
  const hand = async (
    id: TaskId,
    pages: Readonly<Record<string, string>>,
    caller: BoardCaller,
    more: { readonly draft?: true; readonly requestId?: string } = {},
  ) =>
    await service.hand(
      id,
      { content: await send(id, pages, caller), ...(more.draft === undefined ? {} : { draft: more.draft }) },
      caller,
      more.requestId,
    );
  const task = (id: TaskId): Task => {
    const found = world.store.cards.get(id);
    if (found === undefined) throw new Error(`no task ${id}`);
    return found;
  };
  const view = async (id: TaskId, caller: BoardCaller, version?: number): Promise<DesignView> => {
    const found = await service.view(id, caller, version);
    if (found === null) throw new Error(`no design of ${id}`);
    return found;
  };
  return { ...world, designs, service, comments, heard, items, closed, told, warned, fail, send, hand, task, view };
};
