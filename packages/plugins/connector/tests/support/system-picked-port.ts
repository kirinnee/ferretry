/**
 * A loopback port the system picked (port 0) and released at once.
 *
 * The connector's address is written into its config (the issuer URL names the port) before the daemon listens, so a test
 * cannot bind port 0 and read it back through the daemon. The system hands out a port nobody holds, so two
 * files side by side do not collide the way a fixed or per-process port did. The short window between the release and the
 * daemon's own bind is a declared residual; `mcp-real-daemon.test.ts` proves the daemon got the port and asks again if not.
 */
export async function systemPickedPort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  await probe.stop(true);
  return port;
}
