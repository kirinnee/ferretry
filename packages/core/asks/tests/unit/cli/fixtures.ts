import type {
  AgendaActionRequest,
  AgendaAsk,
  AgendaBrief,
  AgendaId,
  AgendaItem,
  AgendaReadItem,
  AgendaResponse,
  AgendaSnapshot,
  AskDocument,
  AskDocumentRead,
  ResolvedAgendaItem,
} from '@ferretry/core-asks/contract';
import type { OpenItems } from '../../../contract/v2/index.ts';
import type { DocumentPutResult, IAgendaGateway, IAgendaOutput, OpenCount } from '../../../cli/lib/ports.ts';

export const SESSION = 'ms8kkfyd-95b7037e';

/** An item a human raised. */
export function humanItem(id: AgendaId, subject: string, overrides: Partial<HumanItemFields> = {}): AgendaItem {
  return {
    id,
    source: 'question',
    sourceRef: null,
    subject,
    why: 'the release is blocked on it',
    howToResolve: 'say yes or no',
    waitingSince: '2026-07-31T09:00:00.000Z',
    raisedBy: 'human',
    raisedBySession: null,
    raisedByName: null,
    ...overrides,
  };
}

interface HumanItemFields extends AgendaBrief {
  stepsDone: number[];
  source: AgendaItem['source'];
  sourceRef: string | null;
  why: string;
  context: string | null;
  howToResolve: string;
  waitingSince: string;
  waitingOn: 'ferret';
  notice: true;
  ping: true;
  waitingFor: 'info' | 'discussion';
  askedAt: string;
  ask: AgendaAsk;
  title: string;
  kind: NonNullable<AgendaItem['kind']>;
  answers: NonNullable<AgendaItem['answers']>;
}

/** An item an agent raised, which is what the CLI's `add` produces. */
export function agentItem(
  id: AgendaId,
  subject: string,
  overrides: Partial<HumanItemFields & { raisedByName: string | null }> = {},
): AgendaItem {
  const { raisedByName = 'sol', ...rest } = overrides;
  return {
    id,
    source: 'agent-raised',
    sourceRef: null,
    subject,
    why: 'nothing else can proceed',
    howToResolve: 'answer on the board',
    waitingSince: '2026-07-31T09:05:00.000Z',
    raisedBy: 'agent',
    raisedBySession: 'agent-session',
    raisedByName,
    ...rest,
  };
}

export function resolvedItem(
  id: AgendaId,
  subject: string,
  overrides: Partial<{
    disposition: ResolvedAgendaItem['disposition'];
    resolvedAt: string;
    resolutionNote: string | null;
    response: AgendaResponse;
    ask: AgendaAsk;
    resolvedByName: string | null;
    resolvedBy: 'human' | 'agent';
  }> = {},
): ResolvedAgendaItem {
  const { resolvedBy = 'human', resolvedByName = null, ...rest } = overrides;
  const provenance =
    resolvedBy === 'human'
      ? { resolvedBy: 'human' as const, resolvedBySession: null, resolvedByName: null }
      : { resolvedBy: 'agent' as const, resolvedBySession: 'agent-session', resolvedByName };
  return {
    ...humanItem(id, subject),
    resolvedAt: '2026-07-31T10:00:00.000Z',
    resolutionNote: null,
    disposition: 'done',
    ...provenance,
    ...rest,
  };
}

export function snapshot(
  items: readonly AgendaItem[],
  overrides: Partial<{ resolved: readonly ResolvedAgendaItem[]; parseErrors: number; sessionId: string }> = {},
): AgendaSnapshot {
  const { resolved = [], parseErrors = 0, sessionId = SESSION } = overrides;
  return {
    v: 1,
    sessionId,
    items: [...items],
    resolved: [...resolved],
    count: items.length,
    parseErrors,
    updatedAt: '2026-07-31T10:05:00.000Z',
  };
}

/** Records every call so a test can assert the request the controller decided to send. */
export class RecordingAgendaGateway implements IAgendaGateway {
  readonly read: string[] = [];
  readonly counted: string[] = [];
  readonly listed: string[] = [];
  readonly applied: Array<{ sessionId: string; request: AgendaActionRequest }> = [];

  constructor(
    private readonly board: AgendaSnapshot,
    private readonly result: AgendaSnapshot = board,
    private readonly open: OpenCount | undefined = { open: 1, putOff: 0 },
    private readonly written: OpenItems['items'] = [],
  ) {}

  openItems(sessionId: string): Promise<OpenItems | undefined> {
    this.listed.push(sessionId);
    return Promise.resolve(this.open === undefined ? undefined : { items: this.written, ...this.open });
  }

  openCount(sessionId: string): Promise<OpenCount | undefined> {
    this.counted.push(sessionId);
    return Promise.resolve(this.open);
  }

  snapshot(sessionId: string): Promise<AgendaSnapshot> {
    this.read.push(sessionId);
    return Promise.resolve(this.board);
  }

  apply(sessionId: string, request: AgendaActionRequest): Promise<AgendaSnapshot> {
    this.applied.push({ sessionId, request });
    return Promise.resolve(this.result);
  }

  readItem(sessionId: string, id: string): Promise<AgendaReadItem> {
    this.read.push(sessionId);
    const found = [...this.board.items, ...this.board.resolved].find(item => item.id === id);
    return found === undefined ? Promise.reject(new Error('no such item')) : Promise.resolve(found as AgendaReadItem);
  }

  readDocument(_sessionId: string, _id: string): Promise<AskDocumentRead> {
    return Promise.reject(new Error('no document in this fixture'));
  }

  putDocument(_sessionId: string, _id: string, _document: AskDocument): Promise<DocumentPutResult> {
    return Promise.reject(new Error('no document in this fixture'));
  }
}

/** Captures what the controller printed. */
export class CapturingOutput implements IAgendaOutput {
  readonly messages: string[] = [];
  readonly diagnostics: string[] = [];

  success(message: string): void {
    this.messages.push(message);
  }

  diagnostic(message: string): void {
    this.diagnostics.push(message);
  }
}
