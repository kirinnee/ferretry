import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type {
  ConversationStageSource,
  FerretId,
  FerretReading,
  FerretsApi,
  HarnessKey,
} from '@ferretry/core-ferrets/contract';
import { ApiError, type KernelPorts, type RouteHandler } from '@ferretry/kernel/contract';
import type { ToolHandler } from '@ferretry/kernel/manifest';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import {
  type ConversationApi,
  type ConversationRefusal,
  type LaunchRecord,
  type PendingToolUse,
  pendingToolUseIn,
  type RenderBody,
  type RenderMeta,
} from '../contract/index.ts';
import { buildAttachments } from './attachments/index.ts';
import { AttachmentError } from './attachments/lib/index.ts';
import { buildLinks, keepInSyncFrom } from './links/index.ts';
import type { FerretConversationNames, IndexSource } from './links/index.ts';
import { ferretConversationNames, startTitleSweep, titleOffer, titleWatch } from './links/lib/ferret-names.ts';
import { indexSourcesOf } from './links/lib/history-groups.ts';
import { readFromHandle } from './links/lib/title-follower.ts';
import type { LinkKeeper } from './links/lib/service.ts';
import { ContextEventsError } from './reader/lib/context-events.ts';
import { openWorkIn } from './reader/lib/open-work.ts';
import type { TranscriptOpener } from './reader/adapters/file-reads.ts';
import type { HarnessTranscripts } from './reader/adapters/entries-source.ts';
import { registerReader } from './reader/index.ts';
import { TranscriptReadError, type TranscriptReadRedactor } from './reader/lib/reads.ts';
import type { TranscriptParser } from './reader/lib/transcript/types.ts';
import { messageTokenCodec } from './reader/adapters/message-token-key.ts';
import { buildRenders } from './renders/index.ts';
import { RenderError } from './renders/lib/types.ts';
import { buildSearch, WORK_SEARCH_WARM_DELAY_MS, type WorkSource } from './search/index.ts';
import { QUESTION_TAIL_EVENTS } from './questions/lib/watch.ts';
import { tryParseSessionId } from './seams/ferret-id.ts';
import { pacedMask } from './seams/paced-mask.ts';
import { harnessFamily } from './seams/harness-family.ts';
import type { TranscriptEvent } from './seams/transcript-types.ts';

/**
 * The ONE sentence said by everything that needs the conversations a harness holds: the Conversations screen (its list
 * and preview), keeping one as a ferret, and the harness history. Fixed wording (owner decision lizzette 2026-11-11), so
 * the app draws it as it is and never a raw error. A ferret's own transcript is not behind it: that reads the harness's
 * bytes.
 */
const HARNESS_PENDING =
  'Not in 5.0 yet: keeping your Claude Code and Codex conversations as ferrets. It waits on Ferrets starting a ferret from a conversation a harness holds.';

const KEEP_PENDING = HARNESS_PENDING;

/**
 * How many of the newest transcript RECORDS the pending tool call is looked for in. The count is of raw records (reasoning,
 * usage and the rest are dropped after it), so the window is wider than it reads; the contract answers only when it holds the
 * start of the assistant message that made the call (`pendingToolUseIn`: an earlier model message in view). Parser issues,
 * trailing partial records and a read that did not reach the end refuse; a message that reaches further back than this
 * window is simply refused.
 */
const PENDING_TOOL_TAIL = 200;

/**
 * How many RAW records are read to say whether a ferret at rest has work of its own open: the widest tail a read may take. Only a
 * read that began at the start of the file and holds fewer raw records than this is the whole transcript (`openWorkIn`).
 */
const OPEN_WORK_TAIL = 2_000;

/** How far before the latest resume line a ferret's process is taken to have started: the line is written after the launch succeeded. */
const START_MARGIN_MS = 5 * 60_000;

/** How long after start the conversation index starts reading: after the daemon is answering, before anyone asks. */
const INDEX_WARM_DELAY_MS = 2_000;

/**
 * Structured data with every string masked — the NAMES of its properties too. A secret used as an object key is serialised
 * next, and one with a quote, backslash or newline is then spelled in a way the final text pass cannot match, so a key is
 * masked as the original string, before any serialising. One string at a time, so a record of up to 64 MiB is never one
 * hold of the main thread; a throw ends the walk and nothing unmasked leaves it.
 */
const scrubData = async (value: unknown, text: (s: string) => Promise<string>): Promise<unknown> => {
  if (typeof value === 'string') return await text(value);
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) items.push(await scrubData(item, text));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const entries: [string, unknown][] = [];
    for (const [name, each] of Object.entries(value)) entries.push([await text(name), await scrubData(each, text)]);
    return Object.fromEntries(entries);
  }
  return value;
};

/** Read-scoped masking: every answer is cut from masked text, the values opened for that read only. */
export function readRedactor(kernel: KernelPorts): TranscriptReadRedactor {
  return {
    redact: async text => await kernel.redaction.read(async scope => await pacedMask(scope)(text)),
    batch: async work =>
      await kernel.redaction.read(async scope => {
        const text = pacedMask(scope);
        return await work({ text, data: async v => await scrubData(v, text) });
      }),
  };
}

const refusalOf = (error: unknown): ConversationRefusal => {
  if (error instanceof AttachmentError) return { code: error.failure, message: error.message };
  if (error instanceof RenderError) return { code: error.code, message: error.message };
  if (error instanceof ApiError) return { code: error.code ?? 'failed', message: error.message };
  // No transcript this daemon can prove is the ferret's reads as "no such transcript"; the rest keep their own word.
  if (error instanceof ContextEventsError)
    return { code: error.failure === 'no_transcript' ? 'not_found' : error.failure, message: error.message };
  if (error instanceof TranscriptReadError)
    return { code: error.failure === 'no_transcript' ? 'not_found' : error.failure, message: error.message };
  return { code: 'failed', message: error instanceof Error ? error.message : String(error) };
};
const guarded = async <T>(work: () => Promise<T>): Promise<Result<T, ConversationRefusal>> => {
  try {
    return ok(await work());
  } catch (error) {
    return err(refusalOf(error));
  }
};

type ReadingApi = Pick<
  ConversationApi,
  | 'transcript'
  | 'transcriptEvents'
  | 'events'
  | 'transcriptStamp'
  | 'pendingToolUse'
  | 'openWork'
  | 'transcriptLog'
  | 'addAttachment'
  | 'attachment'
  | 'unlockAttachment'
  | 'relockAttachment'
  | 'saveRender'
  | 'renderMeta'
  | 'render'
  | 'searchWork'
  | 'related'
  | 'links'
  | 'previewLink'
  | 'keep'
>;

export interface ReadingHalf {
  /**
   * The parsed tail of a Codex or Claude Code ferret's transcript, for the question watch (Codex's `request_user_input` is
   * in the transcript while the form is open; Claude's call lands with its result, so its tail is what says a form on the
   * pane is over): `'unreadable'` when it cannot be read, `undefined` for any other harness.
   */
  questionEvents(ferret: string, limit?: number): Promise<readonly TranscriptEvent[] | 'unreadable' | undefined>;
  /** The harness's own id of the conversation the ferret's transcript holds now (a rename keeps it, another conversation has another); `undefined` when unknown. */
  questionConversation(ferret: string): Promise<string | undefined>;
  readonly routes: Readonly<Record<string, RouteHandler>>;
  readonly tools: { readonly search_work: ToolHandler };
  readonly api: ReadingApi;
  /** `conversation.stage` (Ferrets' start asks it): one indexed conversation's transcript staged where its harness resumes it. */
  readonly stage: ConversationStageSource['stage'];
  /** Manifest metadata only: no original bytes are read. */
  lookupAttachment(
    ferret: string,
    id: string,
  ): Promise<{ readonly id: string; readonly filename: string; readonly mime: string }>;
  /** Every stored file of THIS ferret, by metadata only (where a short token in a send's words is looked up). */
  listAttachments(ferret: string): Promise<readonly { readonly id: string; readonly filename: string }[]>;
  /**
   * A stored original of THIS ferret, its digest re-checked: what a send hands to the agent. Rejects with an
   * {@link AttachmentError} for an id that is not this ferret's, a missing or altered original, or an unknown ferret.
   */
  download(
    ferret: string,
    id: string,
  ): Promise<{
    readonly attachment: { readonly id: string; readonly filename: string; readonly mime: string };
    readonly bytes: Uint8Array;
  }>;
  /**
   * A fork's selection, proved against the conversation as it reads now: the number of owner turns up to and including the
   * chosen message. Rejects with a `TranscriptReadError` (`selection_stale`, `not_a_turn`) and writes nothing.
   */
  forkTurn(ferret: string, point: string, selectionBinding: string): Promise<number>;
  /** A fork's attachments: every one `from` holds, copied into `to` with Conversation's own store; the number copied. */
  copyAttachments(from: string, to: string): Promise<number>;
  /** The large files (above 32 MiB) `from` holds: a fork copies none of them, and says so. */
  largeFiles(from: string): Promise<{ readonly count: number; readonly bytes: number }>;
  /** A ferret stopped or is gone: its attachment plaintext is zeroed and forgotten, and its transcript handle is closed. */
  release(ferret: string): void;
  /** The daemon is stopping: nothing more is scheduled. */
  stop(): void;
}

/**
 * Part b's slices (reader, links, attachments, renders, work search) over the kernel's ports and the declared needs. A
 * ferret's transcript is read from its harness's proved bytes (Ferrets' `transcriptBytes`). What only a harness plugin
 * can still say (the conversations a harness holds, starting a ferret from one) refuses with the sentence at
 * {@link HARNESS_PENDING} until Ferrets offers it.
 */
export function buildReading(deps: {
  readonly kernel: KernelPorts;
  readonly ferrets: FerretsApi;
  readonly asks: Pick<AsksApiV2, 'find' | 'show'>;
  readonly onKept: (ferret: FerretId, link: string) => void;
  /** The work other plugins hand the work search through `search.sources` (Board's cards), asked on every use. */
  readonly workSources?: () => readonly WorkSource[];
  /** The transcript parsers harness plugins declare (`transcript.parsers`), asked on the first read. */
  readonly parsers?: () => readonly TranscriptParser[];
  /**
   * What Codex's record of the ferret's CURRENT launch says (its route, identity and starting position), never the runtime's
   * current preference; absent or unproved means no pane candidate.
   */
  readonly codexLaunch?: (ferret: FerretId) => Promise<LaunchRecord | undefined>;
}): ReadingHalf {
  const { kernel, ferrets, asks } = deps;

  /**
   * The door to a ferret's transcript: Ferrets' READ-ONLY one (`reading`), which for an archived ferret answers from its
   * record on disk and brings nothing back to the live list. `harness` is the door that does everything, and as a write it
   * revives an archived ferret, so a read through it would bring back every session Context, the chat or the commands filler
   * looked at. There is no fallback to `harness`: a Ferrets that offers no `reading` offers no transcript.
   */
  const transcriptDoor = async (id: FerretId): Promise<FerretReading | undefined> => await ferrets.reading?.(id);

  /**
   * The ferret's own harness transcript as RAW bytes (G162): `undefined` while no transcript is proved, `unsupported`
   * for a harness that offers entries only. Rejects with the seam's 503 `plugin_unavailable` while the harness is off.
   * Conversation is the ONE consumer; every answer cut from these bytes is masked by the reader (`readRedactor`).
   */
  const bytes: TranscriptOpener = async ferret => {
    const id = tryParseSessionId(ferret);
    const harness = id === undefined ? undefined : await transcriptDoor(id);
    if (harness === undefined) return undefined;
    return harness.transcriptBytes === undefined ? 'unsupported' : await harness.transcriptBytes();
  };
  /** What a read falls back to when the harness offers no bytes: its masked entries. */
  const entries: HarnessTranscripts = async ferret => {
    const id = tryParseSessionId(ferret);
    const summary = id === undefined ? undefined : await ferrets.get(id);
    const harness = id === undefined ? undefined : await transcriptDoor(id);
    // The format the harness declares for its own entries: Claude Code and Codex by family, any other harness by its facts.
    const family =
      summary === undefined
        ? undefined
        : (harnessFamily(summary.harness) ?? ferrets.harnessFacts(summary.harness)?.transcriptFormat);
    if (family === undefined || harness === undefined) return undefined;
    // The seam's reader is bound to this ferret; the entries source names the ferret itself, so the binding drops it.
    const bound = harness.transcript;
    return {
      harness: family,
      reader: {
        read: async (_ferret, after, limit) => await bound.read(after, limit),
        follow: (_ferret, signal) => bound.follow(signal),
        find: async (_ferret, entry) => await bound.find(entry),
      },
    };
  };
  const reader = registerReader({
    bytes,
    transcripts: entries,
    ...(deps.parsers === undefined ? {} : { parsers: deps.parsers }),
    exists: async ferret => {
      const id = tryParseSessionId(ferret);
      return id !== undefined && (await ferrets.get(id)) !== undefined;
    },
    codec: messageTokenCodec(kernel.state),
    redactor: readRedactor(kernel),
    // Hands the loop back between parse slices, so a long transcript never blocks the daemon (v4 paced the same way).
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
    sleep: async (delay: number) => await kernel.clock.sleep(milliseconds(delay)),
    instant: () => kernel.clock.now(),
    now: () => kernel.clock.nowMs(),
  });

  // The transcripts the index reads: every tree each harness plugin hands over through Ferrets (the owner's own home, each
  // ferret's home, later the pool), read-only. A harness that FAILS offers none and its rows stay as they were; one that answers with none (its owner-history switch is off) has them removed.
  const sources = async (): Promise<readonly IndexSource[]> =>
    indexSourcesOf((await ferrets.historySources?.()) ?? [], harnessFamily);
  // Which ferret runs each harness conversation, and its name now (Ferrets' registry, not its files): a rename shows on the
  // next listing.
  const ferretNames = async (): Promise<FerretConversationNames> => ferretConversationNames(await ferrets.list());
  const keeper: LinkKeeper = {
    keep: async () => ({ ok: false, error: { code: 'unavailable', reason: KEEP_PENDING } }),
  };
  const links = buildLinks({
    state: kernel.state,
    sources,
    ferretNames,
    // A refresh clears a ferret's name or an owner's title only from a roster Ferrets says is whole (loaded, every record read);
    // a Ferrets that cannot say is never taken as complete.
    rosterComplete: async () => (await ferrets.rosterComplete?.()) ?? false,
    // Every title is scrubbed with the vault's values before it is stored or offered to a ferret (one read per batch).
    scrubbing: async work => await kernel.redaction.read(scope => work(text => scope.text(text))),
    // r11 S11: a ferret's conversation title is offered to Ferrets (in-process; it keeps an owner's title).
    adoptTitle: titleOffer(ferrets),
    importer: async (harness, input) =>
      (await ferrets.importConversation?.(harness as HarnessKey, input)) ??
      err({ reason: 'No harness is offering to keep a copy of that conversation.' }),
    keeper,
    now: () => kernel.clock.now(),
    clockMs: () => kernel.clock.nowMs(),
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    yieldToLoop: async () => await kernel.clock.sleep(milliseconds(0)),
    warn: message => kernel.log.warn(message),
    kept: deps.onKept,
    // The version of conversation.yaml in effect, asked on every listing: an edit is live for the next one.
    keepInSync: keepInSyncFrom(kernel.config),
    readFrom: readFromHandle(async ferret => {
      const id = tryParseSessionId(ferret);
      return id === undefined ? undefined : await bytes(id);
    }),
    // A ferret's first message reaches its CLI as a pointer to a turn file: its title is made from that file's words.
    handoffDocument: async (ferret, pointer) => {
      const id = tryParseSessionId(ferret);
      const turns = id === undefined ? undefined : await ferrets.turns?.(id);
      if (turns === undefined) return undefined;
      if (pointer.kind === 'queued') return await turns.readQueued?.(pointer.sendId);
      return (await turns.list()).find(document => document.turn === pointer.turn)?.text;
    },
  });

  const attachments = buildAttachments({
    state: kernel.state,
    workers: kernel.workers,
    clock: kernel.clock,
    ferrets,
  });
  const renders = buildRenders({ state: kernel.state, clock: kernel.clock });
  const search = buildSearch({
    asks,
    redaction: kernel.redaction,
    ...(deps.workSources === undefined ? {} : { sources: deps.workSources }),
    now: () => kernel.clock.nowMs(),
    warn: message => kernel.log.warn(message),
  });
  // Today's warm-up: the index is built a little after start, so the first search rarely waits for it.
  const cancelWarm = kernel.clock.after(milliseconds(WORK_SEARCH_WARM_DELAY_MS), () => search.service.warm());
  // The conversation index is read a little after start, in the background, so the first link listing finds most of it done.
  const cancelIndexWarm = kernel.clock.after(milliseconds(INDEX_WARM_DELAY_MS), () => void links.index.refresh());
  // A title the CLI writes later (Claude Code's `ai-title` comes after the first exchange) reaches the drawer without anyone opening the
  // Conversations list: while a ferret can still take one, its own transcript is followed forward (no tree is walked).
  const cancelTitleSweep = startTitleSweep({
    every: (intervalMs, tick) => kernel.clock.every(milliseconds(intervalMs), tick),
    watching: async () => titleWatch(await ferrets.list()),
    follow: async watching => await links.follower.follow(watching),
    warn: message => kernel.log.warn(message),
  });

  /** The ferret must exist, as the routes' `known` requires; the same 404 for every port member. */
  const knownFerret = async (ferret: FerretId): Promise<void> => {
    if ((await ferrets.get(ferret)) === undefined) throw new ApiError(404, `no ferret ${ferret}`, 'not_found');
  };
  /**
   * A Codex PANE ferret's pending call. It is live only if THIS launch's process wrote it, and a rollout alone cannot say so
   * (a stopped ferret keeps its record and its unanswered call; a cold resume leaves the dead process's call as the newest),
   * so the proof is the launch's own record, which names the position of the conversation file where the launch began:
   * - the ferret is RUNNING (a stopped or starting one has no live process to be waiting), before the tail is read AND after it
   *   (a stop in between leaves a call nobody waits on);
   * - the record is for a typed launch with an identity and a position, and is the SAME launch before and after the tail is
   *   read (a relaunch in between replaces it, so the tail may belong to the new process, the position to the old);
   * - the file read is the conversation the record began in (when it names one), and the call starts at or after the position.
   * Any doubt is `undefined`, which the Warden treats as "no call".
   */
  const running = async (ferret: FerretId): Promise<boolean> => {
    const state = (await ferrets.get(ferret))?.state;
    return state === 'working' || state === 'idle';
  };
  const codexPending = async (ferret: FerretId, state: string): Promise<PendingToolUse | undefined> => {
    if (state !== 'working' && state !== 'idle') return undefined;
    const before = await deps.codexLaunch?.(ferret);
    if (before?.channel !== 'typed' || before.launchId === undefined || before.rollout === undefined) return undefined;
    const tail = await reader.reads.transcriptEvents(ferret, PENDING_TOOL_TAIL, true);
    const after = await deps.codexLaunch?.(ferret);
    if (after?.launchId !== before.launchId) return undefined;
    // A stop after the first look leaves a tail whose call no process is waiting on: running is judged again, last.
    if (!(await running(ferret))) return undefined;
    const { conversation, position } = before.rollout;
    if (conversation !== undefined && tail.conversation !== conversation) return undefined;
    return pendingToolUseIn(tail.events, { since: position });
  };
  const api: ReadingApi = {
    // The same reader the routes use: every answer is cut from the harness's bytes and masked by `readRedactor`.
    // The newest messages (a tail) unless a cursor continues forward; `through` ends the page at a message.
    transcript: async (ferret, options) =>
      await guarded(async () => {
        await knownFerret(ferret);
        const backward =
          options?.cursor === undefined
            ? { ...(options?.through === undefined ? {} : { through: options.through }) }
            : undefined;
        return await reader.reads.messages(ferret, options?.cursor, options?.limit, backward);
      }),
    transcriptEvents: async (ferret, options) =>
      await guarded(async () => {
        await knownFerret(ferret);
        return await reader.reads.transcriptEvents(ferret, options?.limit, options?.strict);
      }),
    // Numbers and masked short names only, a bounded page from a byte (`reader.contextEvents`).
    events: async (ferret, options) =>
      await guarded(async () => {
        await knownFerret(ferret);
        return await reader.contextEvents.page(ferret, options);
      }),
    transcriptStamp: async ferret => await reader.stamp(ferret).catch(() => undefined),
    // The one shell call a ferret waits on, from the masked tail of its own transcript; any failure is "none" (Warden refuses).
    pendingToolUse: async ferret => {
      try {
        const summary = await ferrets.get(ferret);
        if (summary === undefined) return undefined;
        if (harnessFamily(summary.harness) !== 'codex')
          return pendingToolUseIn((await reader.reads.transcriptEvents(ferret, PENDING_TOOL_TAIL, true)).events);
        return await codexPending(ferret, summary.state);
      } catch {
        return undefined;
      }
    },
    // Whether the ferret's own transcript PROVES it left no work of its own open; any failure, or a harness it cannot read, is "unknown".
    openWork: async ferret => {
      try {
        const summary = await ferrets.get(ferret);
        if (summary === undefined || harnessFamily(summary.harness) === 'codex') return undefined;
        const { tail, whole } = await reader.reads.transcriptEventsWhole(ferret, OPEN_WORK_TAIL, true);
        // The start of the process that died: the latest resume line, written AFTER its launch, so less a margin (too early is
        // always safe, too late never). No such line is the first start, and only a whole transcript proves anything then.
        const resumed = await ferrets.lastResumedAt?.(ferret).catch(() => undefined);
        const start = resumed === undefined ? Number.NaN : Date.parse(resumed) - START_MARGIN_MS;
        // Older work is dead only for a ferret that has SPOKEN since its last start: the newest event is its own answer and it is
        // LATER than the resume line itself (no margin). One cut twice before it said a word still knows nothing of the work it
        // began before the first cut, so it ignores nothing and only a whole transcript proves anything.
        const answered = tail.events.at(-1)?.timestamp;
        const spoke = resumed !== undefined && answered !== undefined && Date.parse(answered) > Date.parse(resumed);
        const oldest = tail.events.find(event => event.timestamp !== undefined)?.timestamp;
        const oldestAt = oldest === undefined ? Number.NaN : Date.parse(oldest);
        const known = spoke && Number.isFinite(start);
        const reaches = known && Number.isFinite(oldestAt) && oldestAt < start;
        return openWorkIn(tail.events, whole || reaches, known ? start : undefined);
      } catch {
        return undefined;
      }
    },
    // Today's `operatorReads.logs`: every event kind, rendered and masked as the log is.
    transcriptLog: async (ferret, options) =>
      await guarded(async () => {
        await knownFerret(ferret);
        return { v: 1 as const, ferret, log: await reader.reads.logs(ferret, options?.limit) };
      }),

    addAttachment: async (ferret, upload) =>
      await guarded(async () =>
        attachments.scoped.upload(ferret, {
          filename: upload.filename,
          mime: upload.mime,
          bytes: Uint8Array.from(Buffer.from(upload.base64, 'base64')),
        }),
      ),
    attachment: async (ferret, id) =>
      await guarded(async () => {
        const found = await attachments.scoped.download(ferret, id);
        return { attachment: found.attachment, base64: Buffer.from(found.bytes).toString('base64') };
      }),
    unlockAttachment: async (ferret, id, password) =>
      await guarded(async () => attachments.scoped.unlock(ferret, id, password)),
    relockAttachment: async (ferret, id) => await guarded(async () => attachments.scoped.lock(ferret, id)),

    saveRender: async (ferret, request) => await guarded(async () => renders.service.save(request, ferret)),
    renderMeta: async id =>
      await renders.service.meta(id).then(
        (meta: RenderMeta) => meta,
        () => undefined,
      ),
    render: async id =>
      await renders.service.body(id).then(
        (body: RenderBody) => body,
        () => undefined,
      ),

    // read-scoped: none — the work search service scrubs every hit through the kernel redaction before it leaves.
    searchWork: async query => await search.service.search(query),
    related: async request => await search.service.related(request),

    links: async query => await links.service.list(query),
    previewLink: async (harness, id) => {
      const found = await links.service.preview(harness, id).catch(refusalOf);
      if (found === undefined) return err({ code: 'not_found', message: 'No such conversation is on this machine.' });
      return 'code' in found ? err(found) : ok(found);
    },
    keep: async request => await links.service.keep(request),
  };

  const questionEvents: ReadingHalf['questionEvents'] = async (ferret, limit = QUESTION_TAIL_EVENTS) => {
    const id = tryParseSessionId(ferret);
    const summary = id === undefined ? undefined : await ferrets.get(id);
    if (summary === undefined || harnessFamily(summary.harness) === undefined) return undefined;
    const read = await reader.tail(ferret, limit).catch(() => undefined);
    return read?.kind === 'read' ? read.events : 'unreadable';
  };
  const questionConversation: ReadingHalf['questionConversation'] = async ferret => {
    const read = await reader.tail(ferret, QUESTION_TAIL_EVENTS).catch(() => undefined);
    return read?.kind === 'read' ? read.conversation : undefined;
  };

  return {
    questionEvents,
    questionConversation,
    routes: {
      ...reader.routes,
      ...links.routes,
      ...attachments.routes,
      ...renders.routes,
      ...search.routes,
    },
    tools: search.tools,
    api,
    stage: async ({ harness, conversation, source }) => await links.service.stage(harness, conversation, source),
    lookupAttachment: async (ferret, id) => await attachments.lookup(ferret, id),
    listAttachments: async ferret => await attachments.list(ferret),
    download: async (ferret, id) => await attachments.scoped.download(ferret, id),
    forkTurn: async (ferret, point, binding) => await reader.reads.forkTurn(ferret, point, binding),
    copyAttachments: async (from, to) => await attachments.scoped.copy(from, to),
    largeFiles: async from => await attachments.larges(from),
    release: ferret => {
      // Attachments first (their plaintext is the case worth failing closed for), then the ferret's transcript handle.
      try {
        attachments.release(ferret);
      } finally {
        reader.release(ferret);
      }
    },
    stop: () => {
      cancelWarm();
      cancelIndexWarm();
      cancelTitleSweep();
      attachments.stop();
      // Every transcript handle the reader opened is closed with the daemon (a harness would close an idle one in a
      // minute; the one consumer does not wait for that).
      void reader.close();
    },
  };
}
