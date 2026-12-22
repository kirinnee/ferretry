/**
 * The two ports of the "Sign in again" request (`lib/sign-in-asks`): the Asks port it is raised on (as the daemon, about the machine, the
 * way the evening ask is) and the recoverable index of request ids and generation suppressions.
 */
import {
  ASK_STATES,
  AskConflictError,
  AskIdSchema,
  type AsksApiV2,
  RaiseKeySchema,
} from '@ferretry/core-asks/contract/v2';
import type { StatePort } from '@ferretry/kernel/contract';
import { EMPTY_MCP_SIGN_IN_ASKS, MCP_SIGN_IN_ASKS_STATE, type McpSignInAsksFile } from '../../contract/index.ts';
import { SIGN_IN_ASK_PREFIX, type SignInAskPorts, type SignInAskRow } from '../lib/sign-in-asks/service.ts';

export class AsksSignIn implements Pick<SignInAskPorts, 'raise' | 'close' | 'recover' | 'open'> {
  /** `asks()` is the agenda's port (`undefined` stays a safe no-op: a machine without Asks asks nothing). */
  constructor(private readonly asks: () => Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show'> | undefined) {}

  async raise(request: Parameters<SignInAskPorts['raise']>[0]): Promise<string | undefined> {
    const asks = this.asks();
    if (asks === undefined) return undefined;
    const key = RaiseKeySchema.parse(request.key);
    try {
      return await asks.raise(
        {
          kind: 'task',
          raisedBy: 'daemon',
          about: { kind: 'machine' },
          title: request.title,
          why: request.why,
          context: JSON.stringify({ server: request.server }),
          howToResolve: request.howToResolve,
        },
        { requestId: request.key, raiseKey: key },
      );
    } catch (error) {
      // The same key again is the same request: find it instead of raising a second.
      if (!(error instanceof AskConflictError)) return undefined;
      const found = await asks.find({ key, state: [...ASK_STATES], limit: 1 }).catch(() => undefined);
      return found?.rows[0]?.id;
    }
  }

  async close(id: string, note: string): Promise<boolean> {
    const parsed = AskIdSchema.safeParse(id);
    const asks = this.asks();
    if (!parsed.success || asks === undefined) return false;
    try {
      await asks.close(parsed.data, { reason: 'withdrawn', note }, { requestId: `mcp.sign-in.close:${parsed.data}` });
      return true;
    } catch {
      return false;
    }
  }

  async recover(key: string): Promise<SignInAskRow | null | undefined> {
    const asks = this.asks();
    if (asks === undefined) return undefined;
    const page = await asks
      .find({ key: RaiseKeySchema.parse(key), state: [...ASK_STATES], limit: 1 })
      .catch(() => undefined);
    if (page === undefined) return undefined;
    const row = page.rows[0];
    return row === undefined
      ? null
      : { key, id: row.id, suppressed: row.state !== 'open' || row.waiting === 'snoozed' };
  }

  async open(): Promise<readonly SignInAskRow[] | undefined> {
    const asks = this.asks();
    if (asks === undefined) return undefined;
    try {
      const rows: SignInAskRow[] = [];
      let cursor: string | undefined;
      do {
        const page = await asks.find({
          keyPrefix: SIGN_IN_ASK_PREFIX,
          state: ['open'],
          limit: 200,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const row of page.rows) {
          const full = await asks.show(row.id);
          if (full?.raiseKey?.startsWith(SIGN_IN_ASK_PREFIX) === true)
            rows.push({ key: full.raiseKey, id: row.id, suppressed: row.waiting === 'snoozed' });
        }
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      return rows;
    } catch {
      return undefined;
    }
  }
}

/** `state/mcp/sign-in-asks.json` through the kernel's state port. A file that will not read raises (the ledger is then unknown). */
export class StateSignInAsks implements Pick<SignInAskPorts, 'read' | 'write'> {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<McpSignInAsksFile> {
    const read = await this.state.read(MCP_SIGN_IN_ASKS_STATE);
    if (!read.ok) throw new Error('sign-in-asks.json is not a document this daemon can read');
    return read.value ?? EMPTY_MCP_SIGN_IN_ASKS;
  }

  async write(file: McpSignInAsksFile): Promise<void> {
    await this.state.write(MCP_SIGN_IN_ASKS_STATE, file);
  }
}
