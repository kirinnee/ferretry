import { type AuthenticatedCredential, ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import {
  ApiError,
  type CallContext,
  decodeParameter,
  type SocketAccept,
  type SocketDownstream,
  type SocketHandler,
} from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import {
  type CloseFinishedTerminalsResponse,
  type CloseTerminalResponse,
  type CreateTerminalRequest,
  type SurfaceOpener,
  type TerminalHoldersView,
  TerminalIdSchema,
  type TerminalListView,
  TerminalsEndpoints,
  type TerminalView,
} from '../../../../contract/index.ts';
import { restate } from './refusals.ts';
import { rowsOf } from './rows.ts';
import type { TerminalCloseTrigger } from '../../terminal/contracts.ts';
import { decideTerminalOpener, type TerminalOpenerCredential } from '../../terminal/ownership.ts';
import { terminalClosedBy, type TerminalClosedBy } from '../../terminal/closed-notice.ts';

/**
 * The credential the ownership decision reads, from Gate's standing (today's `context.credential`): a ferret's own
 * token names the ferret, a paired device its holder. Server-derived, never the request body.
 */
export function openerCredential(call: CallContext): TerminalOpenerCredential | undefined {
  const credential = (call as { readonly credential?: AuthenticatedCredential }).credential;
  if (credential === undefined) return undefined;
  if (credential.tokenClass === 'connector') return undefined;
  if (credential.tokenClass === 'ferret') return { tokenClass: 'session', sessionId: credential.ferret };
  if (credential.tokenClass === 'device') return { tokenClass: 'device', deviceId: credential.principal.holder };
  return { tokenClass: credential.tokenClass };
}

/**
 * Independent shell terminals attached to a session's working directory.
 *
 * The lifecycle service, the tmux runtime behind it and the sizing, titling and idle policies were
 * built and fully tested by PR #21, and nothing constructed them: the daemon could not open a
 * terminal at all. This mounts the LIFECYCLE — open one, list them, retitle one, close one — over
 * the routes the protocol's terminal contracts describe.
 *
 * INPUT AND OUTPUT ARE A SOCKET, and now that the API has a socket seam they are served here too —
 * see `terminalSocketRoutes`. They are NOT an HTTP endpoint: the protocol gives raw bytes their own
 * frame type and reserves JSON for the resize control frame, so a `POST …/input` route would have
 * been a second, slower, lossier input path that the protocol never described.
 *
 * SIZE AND TITLE ARE THE SERVICE'S TO DECIDE. The schemas below refuse a body outside the protocol's
 * bounds, and the service then normalises what survives — clamping a size, defaulting a title — so a
 * client that omits both still gets a usable terminal rather than an argument.
 */

/**
 * The terminal lifecycle as the routes need it.
 *
 * Declared here rather than imported because `ManagedTerminalService` is an ADAPTER and `src/lib`
 * may not import `src/adapters`. The service satisfies this structurally, so the composition root
 * hands one over behind a thin translation of its error taxonomy — see `TerminalMountError`.
 */
export interface TerminalSubsystem {
  /** Who holds the open terminals across every session, and how many slots remain. */
  holders(): Promise<TerminalHoldersView>;
  /** Closes the terminals of every finished or removed ferret; the live ones are never touched. */
  closeFinished(trigger: TerminalCloseTrigger): Promise<CloseFinishedTerminalsResponse>;
  list(sessionId: string): Promise<TerminalListView>;
  /**
   * Opens a terminal, recording the opener the MOUNT derived — not one the body
   * asked for. The request's `agentSessionId` never reaches the service; it is an
   * input to that derivation and nothing more.
   */
  create(
    sessionId: string,
    input: CreateTerminalRequest & { readonly folder?: string },
    openedBy?: SurfaceOpener,
  ): Promise<TerminalView>;
  get(sessionId: string, terminalId: string): Promise<TerminalView>;
  rename(sessionId: string, terminalId: string, title: string): Promise<TerminalView>;
  /** Closes one terminal. `closedBy`, when the route knows it, is who asked (from the credential, never the request). */
  close(sessionId: string, terminalId: string, closedBy?: TerminalClosedBy): Promise<void>;
  /** Types bytes into the terminal, exactly as a viewer's keystrokes would arrive. */
  write(sessionId: string, terminalId: string, bytes: Uint8Array): Promise<void>;
  /** The terminal's last `lines` lines as plain text. */
  text(sessionId: string, terminalId: string, lines: number): Promise<string>;
  /** The name of the program in the terminal's foreground — its shell when nothing is running. */
  foreground(sessionId: string, terminalId: string): Promise<string>;
  /**
   * Attaches one viewer socket to a terminal the caller has ALREADY been authorized for.
   *
   * It answers with a handler rather than doing the streaming, for the same reason the rest of this
   * interface is declared here: what drives a socket is `TerminalStreamBridge`, an adapter, and a
   * route in `src/lib` may not import one. The mount decides who may stream and which terminal; the
   * composition root supplies the thing that turns pane bytes into frames.
   */
  stream(sessionId: string, terminalId: string, downstream: SocketDownstream): Promise<SocketHandler>;
}

/**
 * The terminal a path or an id names.
 *
 * The id is PARSED against the protocol's own shape rather than passed through: a terminal id is a
 * twelve-character hex string, and anything else cannot name a terminal this daemon ever minted, so
 * it is refused as a bad request instead of being looked up and reported as a 404 the caller would
 * read as "it was closed".
 */
function terminalIdOf(raw: string): string {
  const parsed = TerminalIdSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'the terminalId in the path is not a terminal id', 'bad_request');
  return parsed.data;
}

/**
 * The route handlers of the terminal rows. `operator` throughout: a terminal is an unsupervised shell in the ferret's
 * working directory, which is the most powerful thing this API can hand out. `noStore` (the descriptor's) because the
 * list is what a person is looking at to decide whether to open another.
 */
export function terminalRouteHandlers(subsystem: TerminalSubsystem) {
  return serveEndpoints(
    rowsOf(TerminalsEndpoints, 'holders', 'closeFinished', 'list', 'create', 'detail', 'rename', 'close'),
    {
      /** Who holds the open terminals across every session. */
      holders: async () => await subsystem.holders(),
      /** Closes what finished ferrets left open, and says who held it. */
      closeFinished: async () => await subsystem.closeFinished('owner'),
      /** Every terminal the session owns, with the limits the caller is being held to. */
      list: async ({ params }) => await subsystem.list(params.ferretId),
      /**
       * Opens one terminal in the session's own working directory, and records who opened it.
       *
       * OWNERSHIP IS DECIDED HERE BECAUSE THIS IS WHERE THE CREDENTIAL IS. `call.credential` is server-derived — the
       * dispatcher sets it from the token that authenticated the request — so a class derived from it is evidence, while
       * anything read out of the body would be a claim. The refusal matters as much as the derivation: a paired device
       * that names an agent owner is answered 403 rather than silently recorded as a human, because a reader who consults
       * ownership before typing into a shell is owed a refusal instead of a plausible wrong answer.
       */
      create: async ({ call, params, body }) => {
        const decision = decideTerminalOpener(openerCredential(call), body.agentSessionId);
        if (decision.outcome === 'refused') throw new ApiError(403, decision.reason, 'forbidden');
        return decision.outcome === 'attributed'
          ? await subsystem.create(params.ferretId, body, decision.openedBy)
          : await subsystem.create(params.ferretId, body);
      },
      /** One terminal, as it stands now. */
      detail: async ({ params }) => await subsystem.get(params.ferretId, terminalIdOf(params.terminalId)),
      rename: async ({ params, body }) =>
        await subsystem.rename(params.ferretId, terminalIdOf(params.terminalId), body.title),
      /** Closes one terminal, killing the shell behind it. Who asked is read from Gate's standing, never the request. */
      close: async ({ call, params }) => {
        const terminalId = terminalIdOf(params.terminalId);
        const closedBy = terminalClosedBy({
          warden: call.credential?.tokenClass === 'warden',
          ferret: ferretOf(call),
          agent: isFerretCall(call),
          terminalOwner: params.ferretId,
        });
        await subsystem.close(params.ferretId, terminalId, closedBy);
        const closed: CloseTerminalResponse = { closed: true, id: terminalId };
        return closed;
      },
    },
    restate,
  );
}

/**
 * Terminal input and output, over the socket transport the protocol always described for them.
 *
 * AUTHORIZATION AND EXISTENCE ARE BOTH PROVEN BEFORE THE SWITCH. `accept` runs on the admitted call, and it reads the
 * terminal through `get` — the same lookup the detail route serves — so an upgrade aimed at a terminal that was never
 * opened, or at a ferret this daemon does not hold, is refused with the 404 a viewer can act on.
 */
export function terminalStreamAccept(subsystem: TerminalSubsystem): SocketAccept {
  /** A socket is not a row: it decodes its own path, with the refusal a row's would give. */
  const named = (call: CallContext, name: string, code: string): string => {
    const decoded = decodeParameter(call.params.get(name) ?? '');
    if (decoded === undefined || decoded === '') throw new ApiError(400, `the ${name} in the path is not usable`, code);
    return decoded;
  };
  return async call => {
    const sessionId = named(call, 'ferretId', 'invalid_ferret_id');
    const terminalId = terminalIdOf(named(call, 'terminalId', 'invalid_terminal_id'));
    await subsystem.get(sessionId, terminalId).catch((error: unknown) => {
      throw restate(error);
    });
    return async downstream => await subsystem.stream(sessionId, terminalId, downstream);
  };
}
