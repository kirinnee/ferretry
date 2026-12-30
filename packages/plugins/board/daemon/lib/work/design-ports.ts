/** WHAT THE DESIGN SERVICE NEEDS OF THE WORLD: where designs are kept, the owner's agenda, and the parts of the Board it does not own. */
import type {
  DesignComment,
  DesignRead,
  DesignApprover,
  DesignPage,
  DesignPart,
  DesignPictureType,
  DesignState,
  Task,
  TaskId,
} from '../../../contract/index.ts';
import type { StoredDesign } from '../../../contract/designs-db.ts';
import type { BoardCaller } from '../board/authority.ts';
import type { SeenNow } from './seen-words.ts';

/** One version as every look at a task reads it: without its pages. */
export interface DesignRow {
  readonly version: number;
  readonly state: DesignState;
  /** `owner`: they have to say yes to it. `none`: nobody. `null`: a draft, or one its lead decides about (`docs/board.md` "Who says yes to a plan"). */
  readonly approver: DesignApprover | null;
  /** When it was handed over, or answered. */
  readonly at: string;
}

export interface DesignRecord extends DesignRow {
  readonly body: StoredDesign;
}

/** A part as the daemon holds it for one task: what a version that names it must agree with. */
export interface HeldPart {
  readonly sha: string;
  readonly bytes: number;
  readonly kind: DesignPart['kind'];
  readonly type?: DesignPictureType;
}

/** A later state of a version. `words`: what the owner wrote, or why it was taken back. */
export interface DesignChange {
  readonly version: number;
  readonly from: DesignState;
  readonly to: DesignState;
  readonly words?: string;
  /** Whose yes it takes from now on, and why, where that changed: the owner said "Not now", or a rule of before asked them for it. */
  readonly judged?: { readonly approver: DesignApprover | null; readonly reasons: StoredDesign['reasons'] };
}

/** Who asks for a write, so that the same request sent twice is one write. */
export interface DesignRequest {
  readonly caller: string;
  readonly id: string;
  readonly asked: unknown;
}

export interface CommentChange {
  readonly number: number;
  readonly comment?: DesignComment | undefined;
}

/** Every method throws `BoardUnavailableError` when the designs cannot be read: never an empty answer in its place. */
export interface DesignStore {
  /** Every version of a task, the newest first. */
  rows(task: TaskId): Promise<readonly DesignRow[]>;
  record(task: TaskId, version: number): Promise<DesignRecord | undefined>;
  /** The version an earlier write of this same request made; `undefined` when there was none. */
  madeBy(request: DesignRequest): Promise<number | undefined>;
  /**
   * Writes a new version, moves the ones it replaces and marks its parts as named, all in one step. A replaced version that is no longer in its
   * `from` state writes nothing. The same request again answers the version it made the first time.
   */
  add(task: TaskId, made: DesignRecord, replaced: readonly DesignChange[], request: DesignRequest): Promise<number>;
  /** Moves versions from one state to another in one step; `false` when one of them is not in its `from` state: nothing was written then. */
  change(task: TaskId, changes: readonly DesignChange[], at: string): Promise<boolean>;
  /** Which of these parts the task has; the rest has to be sent. */
  held(task: TaskId, shas: readonly string[]): Promise<readonly HeldPart[]>;
  /** Keeps the bytes of a part, then notes that the task has it. */
  keep(task: TaskId, part: HeldPart, bytes: Uint8Array, at: string): Promise<void>;
  /** A part's bytes, only when a version of this task names it; checked against its sha. */
  part(task: TaskId, sha: string): Promise<{ readonly part: HeldPart; readonly bytes: Uint8Array } | undefined>;
  /** The bytes of a part the task has, a version naming it or not yet; checked against its sha. For the Board's own reading. */
  bytes(task: TaskId, sha: string): Promise<Uint8Array>;
  /** What the owner read last of each page. */
  reads(task: TaskId): Promise<readonly DesignRead[]>;
  noteRead(task: TaskId, read: DesignRead): Promise<void>;
  /** Every comment on the design of a task, by its number. */
  comments(task: TaskId): Promise<readonly DesignComment[]>;
  /** Puts these comments in one step; `comment` absent takes its row away. `request`: the write a repeated request is known by. */
  putComments(task: TaskId, changes: readonly CommentChange[], at: string, request?: DesignRequest): Promise<void>;
  /** Clears what was sent before `before` and named by no version. */
  clearLoose(before: string): Promise<void>;
}

/** Whether, and why, the owner is asked about a design: the Board's own rules (`whoApproves`), over all of its pages. */
export interface DesignJudgement {
  readonly approver: DesignApprover | 'lead';
  readonly reasons: readonly { readonly code: string; readonly text: string }[];
  /** What of the owner's cannot be read just now. */
  readonly unread?: string;
}

export interface DesignApprovals {
  /** `text` gives a page's words: they are read one after the other, never all at once. */
  judge(
    task: Task,
    pages: readonly DesignPage[],
    text: (page: DesignPage) => Promise<string>,
    newDecisions: boolean,
  ): Promise<DesignJudgement>;
  /** Refuses a yes `caller` may not say. */
  requireMaySay(task: Task, judged: DesignJudgement, caller: BoardCaller): Promise<void>;
  /** The topic the task lies on, for the question. */
  topicOf(task: Task): Promise<Task['work']['topic']>;
}

/** What the owner's item about one version says. Every word of it is read from THAT version. */
export interface DesignItem {
  /** `owner`: the ferret of the task. The question stands on its open item when that item shows the design. */
  readonly task: Pick<Task, 'id' | 'title'> &
    Partial<Pick<Task, 'owner'>> & { readonly work: Pick<Task['work'], 'kind' | 'triage'> };
  readonly topic: Task['work']['topic'];
  readonly version: number;
  readonly body: StoredDesign;
  /** The approved version it would take the place of. */
  readonly inForce?: number;
  /** The last question about it was taken back for its lead's yes, and that yes does not stand: ask once more. */
  readonly again?: true;
}

export type DesignClose = 'approved' | 'changes-asked' | 'not-now' | 'withdrawn' | 'superseded';

export interface DesignAsks {
  raise(item: DesignItem): Promise<void>;
  /** The open item about one version. */
  open(task: TaskId, version: number): Promise<string | undefined>;
  /** Where the owner sees that item now; `undefined`: it stands alone, or there is none. */
  seen(task: TaskId, version: number): Promise<SeenNow | undefined>;
  /** Ends the item about a version, or says how the one the owner answered came out. */
  close(task: TaskId, version: number, reason: DesignClose): Promise<void>;
  /** Takes the open item back, so that no yes can be given to it any more. `busy`: the owner is answering it. */
  takeBack(task: TaskId, version: number, note: string): Promise<'taken' | 'busy' | 'none'>;
}

/** What the owner decided about a design, for the line its ferret is told. */
export interface DesignTold {
  readonly verb: 'approve' | 'change' | 'park' | 'comments';
  readonly task: Task;
  readonly version: number;
  readonly words?: string;
  /** What the owner wrote with the yes. It stands on the task as well (`owner-note.ts`). */
  readonly note?: string;
  /** What the owner wrote on its pages and sends with this. */
  readonly comments?: readonly DesignComment[];
  /** How many comments were sent before and have no answer yet. */
  readonly open?: number;
  /** Why the task did not go on by itself after the yes. */
  readonly holds?: string;
  /** The task is past its spec: it did not move, and the spec is looked at again. */
  readonly later?: true;
  /** It came after the lead's own yes: nothing moved. */
  readonly late?: true;
  readonly requestId?: string;
  /** When the owner answered, where that is known. */
  readonly answeredAt?: string;
}

/** `waits`: its ferret does not run and is told when it does. `noted`: nobody could be told, the task's story says so. */
export type DesignHeard = 'told' | 'waits' | 'noted';
