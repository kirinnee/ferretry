/**
 * Delivering one checked Codex callback address to Codex's own listener on this machine.
 *
 * This is the request the person's browser would have made if it had been running on this host: a GET
 * to `127.0.0.1:<port><path>?<query>`, where Codex's `codex login` is waiting. Codex redeems the code
 * with the PKCE verifier only it holds and writes its own login. This adapter redeems nothing.
 *
 * - **The host is fixed here.** The seam carries a port, a path and a query, never a host, so nothing a
 *   caller passes can point this anywhere but this machine's loopback address (and the kernel's fetch port refuses
 *   any host the manifest did not declare).
 * - **Codex's own last page is opened, and nothing else is.** Codex saves the login, answers with a redirect to
 *   `/success` on this same listener, and ENDS ONLY WHEN THAT PAGE IS ASKED FOR (read in its source at 0.156.1, 0.163.0
 *   and 0.170.0, and seen running at 0.170.0); a browser asks for it by itself. So a redirect that names exactly that page here is
 *   answered with one GET of it. No other redirect is followed. The address Codex names carries the person's identity
 *   token in its query: the request is built from this file's own host, the port Codex listens on and the fixed path,
 *   so the query is neither sent on nor kept. Codex does not look for it.
 * - **Nothing Codex answers is returned.** Its pages are for a browser. Whether the sign-in worked is told by how
 *   the child exits, which the service already watches; a last page that does not answer changes nothing here.
 * - **The address is not logged.** A failure is reported as a word, never with the URL it was sent to.
 */
import type { Clock, FetchPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HarnessLoginCallbackDeliver } from '../../lib/harness-login/ports.ts';

/**
 * How long Codex may take to answer: it redeems the code with the provider before it replies, and waits for the provider
 * without a limit of its own. As long as a sign-in may live; the service ends the child, and so this request, before then.
 */
const DELIVERY_TIMEOUT_MS = 10 * 60_000;

/** The page Codex ends on, and how long it may take to answer: it is a fixed page of its own. */
const LAST_PAGE_PATH = '/success';
const LAST_PAGE_TIMEOUT_MS = 5_000;

/**
 * Codex's own answers that mean "not this one, still waiting" (measured at codex-cli 0.145.0): a
 * mismatched `state` is `400 State mismatch`, and an unknown path is `404`.
 */
const NOT_WAITING_FOR_THIS: ReadonlySet<number> = new Set([400, 404]);

/** Whether Codex's answer sends the browser to Codex's own last page: this machine, this port, exactly that path. */
function namesLastPage(response: Response, port: number): boolean {
  const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
  if (location === null || !URL.canParse(location)) return false;
  const url = new URL(location);
  return (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
    url.port === String(port) &&
    url.pathname === LAST_PAGE_PATH
  );
}

/** Asks for Codex's last page, once. What it answers, or that it does not, says nothing about the sign-in. */
async function openLastPage(fetchPort: FetchPort, clock: Pick<Clock, 'after'>, port: number): Promise<void> {
  const controller = new AbortController();
  const cancel = clock.after(milliseconds(LAST_PAGE_TIMEOUT_MS), () => {
    controller.abort();
  });
  try {
    const page = await fetchPort.request(`http://127.0.0.1:${port}${LAST_PAGE_PATH}`, {
      redirect: 'manual',
      signal: controller.signal,
    });
    await page.body?.cancel();
  } catch {
    // Codex may be gone before its page is read to the end. The login was saved before it named this page.
  } finally {
    cancel();
  }
}

export function deliverCodexCallback(fetchPort: FetchPort, clock: Pick<Clock, 'after'>): HarnessLoginCallbackDeliver {
  return async delivery => {
    const controller = new AbortController();
    const cancel = clock.after(milliseconds(DELIVERY_TIMEOUT_MS), () => {
      controller.abort();
    });
    try {
      const response = await fetchPort.request(`http://127.0.0.1:${delivery.port}${delivery.path}?${delivery.query}`, {
        redirect: 'manual',
        signal: controller.signal,
      });
      await response.body?.cancel();
      if (namesLastPage(response, delivery.port)) await openLastPage(fetchPort, clock, delivery.port);
      return NOT_WAITING_FOR_THIS.has(response.status) ? 'refused' : 'delivered';
    } catch {
      // Nothing listening, or no answer in time: nobody can say whether the address arrived.
      return 'unreachable';
    } finally {
      cancel();
    }
  };
}
