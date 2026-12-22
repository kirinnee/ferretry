/**
 * `docker-credential-<client>` for docker, without the command registry: the client binary run under that name by a link in
 * the daemon's private run folder. It reads docker's request on standard input and the daemon's socket path from
 * `FY_HELPER_SOCKET`, and prints what the daemon answered. No credential is stored here, and nothing else of the CLI loads.
 * The route that sends an invocation here is `src/lib/entry/route.ts`.
 */
import { askHelper } from '../src/adapters/docker-credential/socket.ts';
import { helperReply, helperRequest } from '../src/lib/entry/docker-credential.ts';

/** Runs the helper; `argv` is `process.argv`. Returns the exit code. */
export async function execute(argv: readonly string[]): Promise<number> {
  const request = helperRequest(argv[2], argv[2] === 'get' ? await Bun.stdin.text() : '');
  const socket = process.env.FY_HELPER_SOCKET;
  const answer =
    'ask' in request
      ? helperReply(socket === undefined || !socket.startsWith('/') ? undefined : await askHelper(socket, request.ask))
      : request;
  process.stdout.write(answer.out);
  process.stderr.write(answer.err);
  return answer.code;
}
