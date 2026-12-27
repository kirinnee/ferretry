import { ferretOf } from '@ferretry/core-gate/contract';
import type { ToolHandler, ToolResult } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import {
  INPUT_MAX_EXPIRY_SECONDS,
  INPUT_MAX_SECRET_ROWS,
  INPUT_PROMPT_MAX_LENGTH,
  InputRaiseSchema,
  SecretRowSchema,
} from '../../../../contract/index.ts';
import { InputRequestError } from '../../inputs/errors.ts';
import type { InputRequestService } from '../../inputs/service.ts';
import { AgendaIdSchema, type InputAgentView } from '../../inputs/wire.ts';
import {
  PHONE_APPROVAL_ID_PATTERN,
  PHONE_APPROVAL_UNAVAILABLE,
  type PhoneApprovalAgentView,
  type PhoneApprovalProvider,
} from '../../../../contract/index.ts';
import { ASK_REFERENCE_SIGIL, askReference, stripAskReferenceSigil } from '@ferretry/core-asks/contract/v2';

/** A request's own number (32 hex digits): what the raising tools hand back, so a ferret can wait on what it was told. */
const REQUEST_NUMBER = /^[0-9a-f]{32}$/u;

/** Today's agent-tool wait bounds (`AGENT_TOOL_DEFAULT_WAIT_MS`, `AGENT_TOOL_MAX_WAIT_MS`). */
const INPUT_WAIT_DEFAULT_MS = 10_000;
const INPUT_WAIT_MAX_MS = 25_000;

/**
 * Today's `input.wait` call, less the phone approval's `pa_` id (Accounts' now): the card raised by
 * `*.request_input`, written `^A7` (the older `!A7` still reads) or `A7`, and how long to wait in this call.
 */
const InputWaitInputSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .transform(stripAskReferenceSigil)
    .pipe(z.union([AgendaIdSchema, z.string().regex(PHONE_APPROVAL_ID_PATTERN), z.string().regex(REQUEST_NUMBER)])),
  timeoutMs: z.number().int().min(100).max(INPUT_WAIT_MAX_MS).optional(),
});

/** `secret_request`: ONE card of up to 12 rows, secret ones the owner types and ordinary ones the ferret reads. */
const SecretRequestInputSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(INPUT_PROMPT_MAX_LENGTH),
  rows: z.array(SecretRowSchema).min(1).max(INPUT_MAX_SECRET_ROWS),
  expiresInSeconds: z.number().int().min(30).max(INPUT_MAX_EXPIRY_SECONDS).optional(),
});

/** Where a phone approval stands, in one sentence a ferret can act on: never its number (today's `approvalSummary`). */
function approvalSummary(view: PhoneApprovalAgentView): string {
  switch (view.state) {
    case 'waiting':
      return `${view.id} is still waiting for the owner to approve on their phone. Wait again with input_wait; do not act on that page or terminal meanwhile.`;
    case 'moved-on':
      return view.secondFactor === 'push'
        ? `${view.id}: the sign-in went through after a push. Read the page or terminal and carry on.`
        : `${view.id}: the sign-in moved on. Read the page or terminal to see where it is.`;
    case 'timed-out':
      return `${view.id} ran out of time without the sign-in moving on. Ask again only if the site sent a new push.`;
    case 'refused':
      return `${view.id}: the owner did not expect this sign-in and said "Not me". Stop signing in there and do not ask again.`;
    case 'gone':
      return `${view.id} ended: the page or terminal closed.`;
  }
}

/**
 * A sign-in run's words: the run's own fixed sentences stand in the view's note, and a typed value or a page's text is in none
 * of them. Done is the one end that is the ferret's good news; every other end is its sentence, as the run said it.
 */
function signInSummary(view: InputAgentView, card: string): string {
  const note = view.note === undefined ? '' : ` ${view.note}`;
  switch (view.state) {
    case 'pending':
    case 'delivering':
      return `${card}:${note} Wait again with input_wait.`;
    case 'delivered':
      return `${card}: the sign-in is done and this browser profile is signed in. Read your page of the site, or open it with browser_open.`;
    default:
      return `${card}:${note === '' ? ` the sign-in ended (${view.state}).` : note}`;
  }
}

/** Today's `inputSummary`, word for word: where the card stands, never the value. */
function inputSummary(view: InputAgentView): string {
  const card = `${ASK_REFERENCE_SIGIL}${view.id}`;
  if (view.kind === 'sign-in') return signInSummary(view, card);
  // A page request says "the page": the owner typed into a page, there is no terminal to read.
  const surface = view.kind === 'page' ? 'page' : 'terminal';
  switch (view.state) {
    case 'pending':
      if (view.results !== undefined)
        return `${card} is still waiting for the owner: some rows are saved, the rest are not. Wait again with input_wait.`;
      return `${card} is still waiting for the owner. Wait again with input.wait; do not type there yourself.`;
    case 'delivering':
      return `${card}: the owner's value is being typed now. Wait again with input.wait.`;
    case 'delivered':
      if (view.results !== undefined) return view.note ?? `${card} was answered.`;
      if (view.source === 'sealed')
        return `${card}: the secure copy was pasted${view.submitted === true ? ' and Enter pressed' : ''}. Read the ${surface} at once.`;
      return `${card}: the owner typed the value${view.submitted === true ? ' and pressed Enter' : ''}. Read the ${surface} to see what happened.`;
    case 'refused':
      return `${card} was refused${view.reason === undefined ? '' : ` (${view.reason})`}: the value was not typed. Look at the ${surface}, then raise a new request if it is still needed.`;
    case 'expired':
      return `${card} expired without an answer.`;
    case 'cancelled':
      return `${card} was cancelled${view.reason === undefined ? '' : ` (${view.reason})`}.`;
  }
}

const refusal = (text: string): ToolResult => ({ text, isError: true });

/**
 * `input_wait`: the ferret waits for the owner to answer its own card. Today's handler kept `observed` only when it
 * could also name the pane; Vault cannot name a Terminals pane, so `observed` is always left out, as today's
 * unbound branch did.
 */
export function inputTools(
  service: InputRequestService,
  phone: () => PhoneApprovalProvider | undefined = () => undefined,
): { readonly input_wait: ToolHandler; readonly secret_request: ToolHandler } {
  return {
    secret_request: async (call, input) => {
      const ferret = ferretOf(call);
      if (ferret === undefined)
        return refusal('secret_request is a ferret’s own call: it asks for secrets for that ferret');
      const parsed = SecretRequestInputSchema.safeParse(input);
      if (!parsed.success) {
        const [issue] = parsed.error.issues;
        return refusal(
          `secret_request: ${issue === undefined ? 'the call is not valid' : `${issue.path.join('.')}: ${issue.message}`}`,
        );
      }
      const raise = InputRaiseSchema.safeParse({
        target: { kind: 'secrets', key: 'set', rows: parsed.data.rows },
        prompt: parsed.data.prompt,
        submit: 'offer-owner',
        ...(parsed.data.expiresInSeconds === undefined ? {} : { expiresInSeconds: parsed.data.expiresInSeconds }),
      });
      if (!raise.success)
        return refusal(`secret_request: ${raise.error.issues[0]?.message ?? 'the call is not valid'}`);
      try {
        const view = await service.raise(ferret, raise.data);
        const secrets = parsed.data.rows.filter(row => row.kind === 'secret').length;
        const others = parsed.data.rows.length - secrets;
        return {
          text: `${ASK_REFERENCE_SIGIL}${view.id} asks the owner for ${secrets} secret${secrets === 1 ? '' : 's'}${others === 0 ? '' : ` and ${others} question${others === 1 ? '' : 's'}`} on ONE request. Wait with input_wait; you never see a value. A saved name is used as \${secret:NAME}.`,
          data: view,
        };
      } catch (error) {
        if (error instanceof InputRequestError) return refusal(error.message);
        throw error;
      }
    },
    input_wait: async (call, input) => {
      const ferret = ferretOf(call);
      if (ferret === undefined)
        return refusal('input_wait is a ferret’s own call: it waits on an input that ferret raised');
      const parsed = InputWaitInputSchema.safeParse(input);
      if (!parsed.success)
        return refusal(
          `input_wait takes an input id like ${askReference('A7')} (or its request number) and an optional timeoutMs`,
        );
      const waitMs = parsed.data.timeoutMs ?? INPUT_WAIT_DEFAULT_MS;
      if (PHONE_APPROVAL_ID_PATTERN.test(parsed.data.id)) {
        // A phone approval is Accounts': its own service answers, and only for the ferret that raised it.
        const provider = phone();
        if (provider === undefined) return refusal(PHONE_APPROVAL_UNAVAILABLE);
        const waited = await provider.agentView(ferret, parsed.data.id, waitMs);
        if (!waited.ok) return refusal(waited.error);
        return { text: approvalSummary(waited.value), data: waited.value };
      }
      try {
        // The ^A id, or the request's own number: found among THIS ferret's requests only, so another ferret's answers as unknown.
        const view = await service.agentView(ferret, parsed.data.id, waitMs);
        const { observed: _unbound, ...unbound } = view;
        return { text: inputSummary(view), data: unbound };
      } catch (error) {
        if (error instanceof InputRequestError) return refusal(error.message);
        throw error;
      }
    },
  };
}
