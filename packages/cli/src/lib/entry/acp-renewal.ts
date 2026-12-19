/**
 * The key-renewal call `fy acp` composes for a ferret on a Sign-in-with-ChatGPT login (docs/chatgpt-sign-in.md, the second documented
 * exception). Plugins may not import one another's contracts, so the agent (Ferretry harness) takes only a `() => Promise<string | undefined>`
 * and this slim-root helper joins it to the sign-in's own client. The ferret's `fys_` credential lives inside the transport and is
 * never seen here; only an answer that is a token goes back, and no other result (a refusal, a sentence, a dead daemon) carries anything.
 * The sign-in's contract is loaded on the first renewal, never at start: thirty ferrets keep a slim root each.
 */
import type { DaemonReply, DaemonTransport } from '../client.ts';

/** The ferret's id and the transport that sends as that ferret; either missing means this ferret cannot renew. */
export function renewKeyOf(
  ferretId: string | undefined,
  transport: Pick<DaemonTransport, 'send'> | undefined,
): (() => Promise<string | undefined>) | undefined {
  if (ferretId === undefined || transport === undefined) return undefined;
  return async () => {
    const { chatgptRenewKey } = await import('@ferretry/plugin-chatgpt-signin/contract');
    const answer = await chatgptRenewKey(ferretId, {
      post: async (path, body) => {
        let reply: DaemonReply;
        try {
          reply = await transport.send({ method: 'POST', path, body }, { repeatable: false });
        } catch {
          return { status: 0, json: undefined };
        }
        return { status: reply.status, json: reply.body };
      },
    })();
    return answer.ok ? answer.token : undefined;
  };
}
