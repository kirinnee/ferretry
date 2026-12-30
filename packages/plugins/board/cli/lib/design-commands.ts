/** `fy task design`: hands over what a Discovery put out, looks it over, takes it back, and gets it as files. The rules are the daemon's. */
import { createHash } from 'node:crypto';
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  DESIGN_LIMITS,
  type DesignContent,
  type DesignMissingAnswer,
  DesignMissingAnswerSchema,
  type DesignPart,
  type DesignPartRequest,
  DesignPartSchema,
  type DesignPicture,
  type DesignStateAnswer,
  DesignStateAnswerSchema,
  type DesignView,
  type DesignWithdrawRequest,
  type DesignWriteAnswer,
  DesignWriteAnswerSchema,
  type DesignWriteRequest,
  formatTaskRef,
  pictureFault,
  pictureTypeOf,
  type TaskId,
} from '../../contract/index.ts';
import { explainingRefusals } from './board-refusal.ts';
import { requireTaskRef } from './board-request.ts';
import {
  type DesignFolderReading,
  type FolderFile,
  PAGES_FILE,
  pagesYaml,
  pictureType,
  readDesignFolder,
} from './design-folder.ts';
import { refuse } from './errors.ts';
import type { BoardOutput } from './ports.ts';
import { noteRequest, writeYesNote, yesNote } from './yes-note.ts';

export interface DesignGateway {
  view(id: string, version?: number): Promise<DesignStateAnswer>;
  part(id: string, sha: string): Promise<DesignPart>;
  missing(id: string, shas: readonly string[]): Promise<DesignMissingAnswer>;
  send(id: string, sha: string, request: DesignPartRequest): Promise<void>;
  hand(id: string, request: DesignWriteRequest): Promise<DesignWriteAnswer>;
  withdraw(id: string, request: DesignWithdrawRequest): Promise<DesignWriteAnswer>;
  approve(id: string, version: number): Promise<DesignWriteAnswer>;
  note(id: string, text: string): Promise<void>;
}

export class ClientDesignGateway implements DesignGateway {
  constructor(private readonly client: PluginClient) {}

  async approve(id: string, version: number) {
    return DesignWriteAnswerSchema.parse(
      await this.client.call('POST /v1/board/tasks/:taskId/design/approve', {
        params: { taskId: id },
        body: { version },
      }),
    );
  }
  async note(id: string, text: string) {
    await this.client.call('POST /v1/board/tasks/:taskId', { params: { taskId: id }, body: noteRequest(text) });
  }

  async view(id: string, version?: number) {
    return DesignStateAnswerSchema.parse(
      await this.client.call('GET /v1/board/tasks/:taskId/design', {
        params: { taskId: id },
        ...(version === undefined ? {} : { query: { version: String(version) } }),
      }),
    );
  }
  async part(id: string, sha: string) {
    return DesignPartSchema.parse(
      await this.client.call('GET /v1/board/tasks/:taskId/design/parts/:sha', { params: { taskId: id, sha } }),
    );
  }
  async missing(id: string, shas: readonly string[]) {
    return DesignMissingAnswerSchema.parse(
      await this.client.call('POST /v1/board/tasks/:taskId/design/missing', { params: { taskId: id }, body: { shas } }),
    );
  }
  async send(id: string, sha: string, request: DesignPartRequest) {
    await this.client.call('PUT /v1/board/tasks/:taskId/design/parts/:sha', {
      params: { taskId: id, sha },
      body: request,
    });
  }
  async hand(id: string, request: DesignWriteRequest) {
    return DesignWriteAnswerSchema.parse(
      await this.client.call('PUT /v1/board/tasks/:taskId/design', { params: { taskId: id }, body: request }),
    );
  }
  async withdraw(id: string, request: DesignWithdrawRequest) {
    return DesignWriteAnswerSchema.parse(
      await this.client.call('POST /v1/board/tasks/:taskId/design/withdraw', { params: { taskId: id }, body: request }),
    );
  }
}

export interface DesignFolder {
  readonly files: readonly FolderFile[];
  read(relative: string): Promise<Uint8Array>;
}

export interface DesignDisk {
  folder(path: string): Promise<DesignFolder | { readonly refused: string }>;
  /** Makes the folder, or says why nothing may be written there. */
  emptyFolder(path: string): Promise<string | undefined>;
  write(folder: string, relative: string, bytes: Uint8Array): Promise<void>;
}

export interface DesignFlags {
  readonly from?: string | undefined;
  readonly draft?: boolean | undefined;
  readonly check?: string | undefined;
  readonly get?: string | undefined;
  readonly version?: string | undefined;
  readonly withdraw?: string | undefined;
  readonly json?: boolean | undefined;
}

export interface DesignDeps {
  readonly gateway: DesignGateway;
  readonly output: BoardOutput;
  readonly disk: DesignDisk;
  readonly binary: string;
}

const TEXT = /(?:\.md|^pages\.yaml)$/u;
const shaOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const pagesWord = (count: number): string => `${String(count)} page${count === 1 ? '' : 's'}`;

export class DesignController {
  constructor(private readonly deps: DesignDeps) {}

  async design(idText: string, flags: DesignFlags): Promise<void> {
    const asked = (['from', 'check', 'get', 'withdraw'] as const).filter(name => flags[name] !== undefined);
    if (asked.length > 1) refuse(`one thing at a time: --${asked[0] ?? ''} or --${asked[1] ?? ''}`);
    if (flags.draft === true && flags.from === undefined)
      refuse('--draft goes with --from: it hands a design over that asks nobody');
    if (flags.version !== undefined && (flags.from ?? flags.check ?? flags.withdraw) !== undefined)
      refuse('--version goes with --get, or alone');
    if (flags.check !== undefined) return await this.check(flags.check, idText);
    if (idText === '') refuse(`name the task: ${this.deps.binary} task design <id> --from <folder>`);
    const { id } = requireTaskRef(idText);
    if (flags.from !== undefined) return await this.from(id, flags.from, flags);
    if (flags.get !== undefined) return await this.get(id, flags.get, flags);
    if (flags.withdraw !== undefined) return await this.withdraw(id, flags.withdraw, flags);
    return await this.show(id, flags);
  }

  private async check(path: string, idText: string): Promise<void> {
    const { reading } = await this.read(path, idText === '' ? undefined : requireTaskRef(idText).id);
    this.deps.output.success(
      `${path} is good: ${pagesWord(reading.pages.length)}, ${String(reading.pictures.length)} pictures. Nothing was sent.`,
    );
  }

  private async from(id: TaskId, path: string, flags: DesignFlags): Promise<void> {
    const { folder, reading } = await this.read(path, id);
    const parts = new Map<string, () => Promise<DesignPartRequest>>();
    const pages = reading.pages.map(({ id: page, title, group, text }) => {
      const bytes = new TextEncoder().encode(text);
      const sha = shaOf(bytes);
      parts.set(sha, async () => ({ kind: 'page', text }));
      return { id: page, title, ...(group === undefined ? {} : { group }), sha, bytes: bytes.byteLength };
    });
    const pictures: DesignPicture[] = [];
    for (const picture of reading.pictures) {
      const type = pictureType(picture);
      if (type === undefined) return refuse(`${picture}: use png, jpeg, webp, gif or svg`);
      const bytes = await folder.read(picture);
      const sha = shaOf(bytes);
      parts.set(sha, async () => ({
        kind: 'picture',
        base64: Buffer.from(await folder.read(picture)).toString('base64'),
      }));
      pictures.push({ path: picture, sha, bytes: bytes.byteLength, type });
    }
    const content: DesignContent = { pages, pictures };
    const answer = await explainingRefusals(async () => {
      const { missing } = await this.deps.gateway.missing(id, [...parts.keys()]);
      for (const sha of missing) {
        const part = await parts.get(sha)?.();
        if (part !== undefined) await this.deps.gateway.send(id, sha, part);
      }
      return await this.deps.gateway.hand(id, { content, ...(flags.draft === true ? { draft: true } : {}) });
    });
    this.said(
      answer,
      flags,
      `${formatTaskRef({ id })} design version ${String(answer.design.version)} handed over (${pagesWord(pages.length)}).`,
    );
  }

  private async get(id: TaskId, path: string, flags: DesignFlags): Promise<void> {
    // Agreed words before newer ones: who builds from a design wants the one that counts.
    const design = await this.viewed(id, flags.version, view => view.inForce ?? view.newest);
    const refused = await this.deps.disk.emptyFolder(path);
    if (refused !== undefined) refuse(refused);
    const write = async (relative: string, bytes: Uint8Array): Promise<void> =>
      await this.deps.disk.write(path, relative, bytes);
    for (const page of design.pages) {
      const part = await explainingRefusals(async () => await this.deps.gateway.part(id, page.sha));
      if (part.kind === 'page') await write(`${page.id}.md`, new TextEncoder().encode(part.text));
    }
    for (const picture of design.pictures) {
      const part = await explainingRefusals(async () => await this.deps.gateway.part(id, picture.sha));
      if (part.kind === 'picture') await write(picture.path, new Uint8Array(Buffer.from(part.base64, 'base64')));
    }
    await write(PAGES_FILE, new TextEncoder().encode(pagesYaml(design.pages)));
    const newer =
      design.newest > design.version
        ? ` There is a newer one, version ${String(design.newest)}: --version ${String(design.newest)} gets it.`
        : '';
    this.deps.output.success(
      `${formatTaskRef({ id })} design version ${String(design.version)} (${stateWord(design)}), ${pagesWord(design.pages.length)}, is in ${path}.${newer}`,
    );
  }

  private async withdraw(id: TaskId, reason: string, flags: DesignFlags): Promise<void> {
    if (reason.trim() === '') refuse('say why you take the design back: --withdraw "..."');
    const answer = await explainingRefusals(async () => await this.deps.gateway.withdraw(id, { reason }));
    this.said(
      answer,
      flags,
      `${formatTaskRef({ id })} design version ${String(answer.design.version)} was taken back.`,
    );
  }

  private async show(id: TaskId, flags: DesignFlags): Promise<void> {
    const design = await this.viewed(id, flags.version);
    if (flags.json === true) return this.deps.output.success(JSON.stringify({ design }, null, 2));
    this.deps.output.success(
      [
        `${formatTaskRef({ id })} design version ${String(design.version)}: ${stateWord(design)}`,
        ...(design.words === undefined || design.words === '' ? [] : [`The words: ${design.words}`]),
        ...design.pages.map(
          page =>
            `  ${formatTaskRef({ id })}/${page.id}  ${page.title}${page.group === undefined ? '' : `  (${page.group})`}`,
        ),
        `Read them: ${this.deps.binary} task design ${id} --get <new folder>`,
      ].join('\n'),
    );
  }

  /** For `fy task show`: that there is a design and how it stands. A daemon that cannot say it leaves the task's own words alone. */
  async line(id: TaskId): Promise<string | undefined> {
    const design = await this.deps.gateway.view(id).then(
      answer => answer.design,
      () => null,
    );
    if (design === null) return undefined;
    const { specOnOlder: older } = design;
    const read = `${this.deps.binary} task design ${id}`;
    return `design: version ${String(design.version)}, ${pagesWord(design.pages.length)}, ${stateWord(design)} (${read})${
      older === undefined
        ? ''
        : `\n  its spec was written on version ${String(older.version)}; changed since: ${older.pages.join(', ')}. Read those pages, and change the spec where it no longer fits.`
    }`;
  }

  /** The version asked for, else the one the daemon shows; `prefer` picks another by what that answer says. */
  private async viewed(
    id: TaskId,
    asked: string | undefined,
    prefer?: (view: DesignView) => number,
  ): Promise<DesignView> {
    const version = asked === undefined ? undefined : Number(asked);
    if (version !== undefined && (!Number.isInteger(version) || version < 1))
      refuse('--version is the number of a design version');
    const first = (await explainingRefusals(async () => await this.deps.gateway.view(id, version))).design;
    if (first === null) return refuse(`${formatTaskRef({ id })} has no design`);
    const wanted = version ?? prefer?.(first) ?? first.version;
    if (wanted === first.version) return first;
    const other = (await explainingRefusals(async () => await this.deps.gateway.view(id, wanted))).design;
    return other ?? first;
  }

  /** Reads the folder whole; every fault ends the command, all of them named. */
  private async read(path: string, task?: string): Promise<{ folder: DesignFolder; reading: DesignFolderReading }> {
    const folder = await this.deps.disk.folder(path);
    if ('refused' in folder) return refuse(folder.refused);
    const texts = new Map<string, string>();
    for (const file of folder.files)
      if (TEXT.test(file.path)) texts.set(file.path, new TextDecoder().decode(await folder.read(file.path)));
    const reading = readDesignFolder(folder.files, texts, task);
    for (const warning of reading.warnings) this.deps.output.diagnostic(`note: ${warning}`);
    const faults = [...reading.faults, ...(await this.pictureFaults(folder, reading.pictures))];
    if (faults.length > 0)
      refuse([`${path} is not ready, nothing was sent:`, ...faults.map(fault => `  ${fault}`)].join('\n'));
    return { folder, reading };
  }

  /** What only the bytes say: a picture that is cut off, or another kind than its name says. One that is too large has its fault already. */
  private async pictureFaults(folder: DesignFolder, pictures: readonly string[]): Promise<readonly string[]> {
    const small = new Set(folder.files.flatMap(file => (file.bytes <= DESIGN_LIMITS.pictureBytes ? [file.path] : [])));
    const faults: string[] = [];
    for (const path of pictures.filter(each => small.has(each))) {
      const bytes = await folder.read(path);
      const [named, type] = [pictureType(path), pictureTypeOf(bytes)];
      const fault =
        pictureFault(bytes) ?? (type === named ? undefined : `this file is ${type ?? ''}: give it that ending`);
      if (fault !== undefined) faults.push(`${path}: ${fault}`);
    }
    return faults;
  }

  /** The yes to the version that waits, or to the one named: a ferret's own, or the owner's at the machine. */
  async approve(idText: string, flags: DesignFlags & { readonly note?: string | undefined }): Promise<void> {
    const ref = requireTaskRef(idText);
    const named = flags.version === undefined ? undefined : Number(flags.version);
    if (named !== undefined && !Number.isInteger(named)) refuse('--version is the design version number you read');
    const words = yesNote(flags.note);
    let what = '';
    const answer = await explainingRefusals(async () => {
      const version = named ?? (await this.deps.gateway.view(ref.id)).design?.version;
      if (version === undefined) return refuse(`${formatTaskRef(ref)} has no design`);
      what = `design version ${String(version)}`;
      return await this.deps.gateway.approve(ref.id, version);
    });
    const unsaid = await writeYesNote(async text => await this.deps.gateway.note(ref.id, text), what, words);
    if (unsaid !== undefined) this.deps.output.diagnostic(unsaid);
    this.said(answer, flags, `${formatTaskRef(ref)} design: approved`);
  }

  private said(answer: DesignWriteAnswer, flags: DesignFlags, line: string): void {
    const plain = answer.next === undefined ? line : `${line}\n${answer.next}`;
    this.deps.output.success(flags.json === true ? JSON.stringify(answer, null, 2) : plain);
  }
}

const stateWord = (design: DesignView): string => {
  switch (design.state) {
    case 'approved':
      return design.approver === 'none' ? 'it counts, and needed no yes' : 'approved';
    case 'waits':
      return design.approver === null
        ? 'it waits for a yes, and the lead of the task decides who says it'
        : 'it waits for the owner’s yes';
    case 'changes':
      return 'the owner asked for changes';
    case 'withdrawn':
      return 'taken back';
    default:
      return design.state === 'draft' ? 'a draft' : 'an older one';
  }
};
