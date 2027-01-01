/** The one reply every fake provider answers with: a test looks for it in the pane the daemon reports. */
export const FAKE_REPLY = 'FAKE-PROVIDER-REPLY-OK';

/** What the fake provider saw of one request. Names and a verdict only: the token's value is never recorded. */
interface SeenRequest {
  readonly method: string;
  readonly path: string;
  /** Which auth header carried something: `authorization` (a Bearer) and/or `x-api-key`. */
  readonly authHeaders: readonly string[];
  /** Whether the value (after `Bearer `) equals the one fake token this provider was given. */
  readonly tokenMatches: boolean;
}

export interface FakeProvider {
  /** Its address, with a first part of the path that only those who were given the address know. */
  readonly url: string;
  /** Every request that came to {@link url}. A call to the bare port is a stranger's and is not in here. */
  readonly seen: SeenRequest[];
  stop(): void;
}

const anthropicMessage = (text: string) => ({
  id: 'msg_fake',
  type: 'message',
  role: 'assistant',
  model: 'fake-model',
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 1, output_tokens: 1 },
});

const openAiResponse = (text: string) => ({
  id: 'resp_fake',
  object: 'response',
  status: 'completed',
  model: 'fake-model',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
});

/**
 * A loopback provider speaking the Anthropic Messages shape (`POST /v1/messages`) and the OpenAI Responses shape
 * (`POST /v1/responses`) with one fixed reply. With `strict`, only a request carrying the expected token gets that reply; any other gets a 401. Port 0, so the operating system picks; fake values only.
 */
export function startFakeProvider(expectedToken: string, options: { readonly strict?: boolean } = {}): FakeProvider {
  const seen: SeenRequest[] = [];
  // Port 0 is any free port, and on a full computer somebody may still call the one who had it before: seen were a proxy's CONNECT and a GET.
  const own = `/${crypto.randomUUID()}`;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const asked = new URL(request.url).pathname;
      if (!asked.startsWith(`${own}/`)) return new Response(null, { status: 404 });
      const path = asked.slice(own.length);
      const bearer = request.headers.get('authorization');
      const apiKey = request.headers.get('x-api-key');
      const authHeaders = [bearer === null ? '' : 'authorization', apiKey === null ? '' : 'x-api-key'].filter(
        name => name !== '',
      );
      const presented = bearer?.replace(/^Bearer /u, '') ?? apiKey;
      seen.push({ method: request.method, path, authHeaders, tokenMatches: presented === expectedToken });
      // Strict: answer ONLY a request that carries the signed-in login's credential, so a signed-out launch gets no reply.
      if (options.strict === true && presented !== expectedToken)
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      if (path === '/v1/messages') return Response.json(anthropicMessage(FAKE_REPLY));
      if (path === '/v1/responses') return Response.json(openAiResponse(FAKE_REPLY));
      return Response.json({});
    },
  });
  return { url: `http://127.0.0.1:${String(server.port)}${own}`, seen, stop: () => void server.stop(true) };
}
