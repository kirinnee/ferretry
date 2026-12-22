/**
 * THE PARENT HALF of `serve-scene.ts`: ONE real-app scene server (Vite) per test process, for every scene the process draws.
 *
 * Starting it (Vite, then compiling the modules an entry reaches) cost 15-40 s PER FILE, more than most files' tests, and each
 * server held 1.9-3.4 GB (a CI job was killed with exit 137 on six shards). Now the first `sceneOrigin(entry)` of a process starts
 * the child and every later one only adds its entry to it: the child gives each entry an origin of its own on the same Vite
 * instance, so the app's URLs are unchanged, its shared modules compile once, and memory stays about one server's.
 *
 * The child stops after the LAST file, in the global teardown that closes the shared Browser (`chromium.ts`), never when a file
 * ends: a sibling file may be about to open it. It is killed outright: Vite answers a polite stop by waiting for its open
 * connections, and a child that outlived the tests kept a finished run from exiting (stall-watch, 2026-12-21).
 */
import { closeAfterLastFile } from './chromium.ts';
import { sceneServerCommand } from './index.ts';

interface Answer {
  readonly entry: string;
  readonly origin?: string;
  readonly error?: string;
}

interface Running {
  readonly child: ReturnType<typeof Bun.spawn>;
  readonly waiting: Map<string, { resolve: (origin: string) => void; reject: (error: Error) => void }>;
}

let running: Running | undefined;
const origins = new Map<string, Promise<string>>();

/** How long the first scene may take to compile; the server's own start is part of it. */
const START_BUDGET_MS = 150_000;

const startChild = (): Running => {
  const child = Bun.spawn(sceneServerCommand(), { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
  const waiting: Running['waiting'] = new Map();
  child.unref();
  process.once('exit', () => child.kill('SIGKILL'));
  void (async () => {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
      pending += decoder.decode(chunk, { stream: true });
      for (let end = pending.indexOf('\n'); end !== -1; end = pending.indexOf('\n')) {
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        if (line === '') continue;
        const answer = JSON.parse(line) as Answer;
        const asked = waiting.get(answer.entry);
        waiting.delete(answer.entry);
        if (answer.origin !== undefined) asked?.resolve(answer.origin);
        else asked?.reject(new Error(answer.error ?? 'the scene server refused the entry'));
      }
    }
    for (const asked of waiting.values()) asked.reject(new Error('the scene server stopped'));
    waiting.clear();
    if (running?.child === child) running = undefined;
  })();
  return { child, waiting };
};

const stopChild = async (): Promise<void> => {
  const child = running?.child;
  running = undefined;
  origins.clear();
  if (child === undefined) return;
  child.kill('SIGKILL');
  await child.exited;
};

/** The origin that draws `entry` (an absolute path), on the process's one scene server. Asking twice answers the same origin. */
export const sceneOrigin = (entry: string): Promise<string> => {
  const known = origins.get(entry);
  if (known !== undefined) return known;
  running ??= startChild();
  closeAfterLastFile(stopChild);
  const server = running;
  const answered = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the scene server did not answer for ${entry}`)), START_BUDGET_MS);
    server.waiting.set(entry, {
      resolve: origin => {
        clearTimeout(timer);
        resolve(origin);
      },
      reject: error => {
        clearTimeout(timer);
        reject(error);
      },
    });
    (server.child.stdin as unknown as { write: (text: string) => void; flush: () => void }).write(
      `${JSON.stringify({ entry })}\n`,
    );
    (server.child.stdin as unknown as { flush: () => void }).flush();
  });
  origins.set(entry, answered);
  // A failed entry is not remembered: the next file asks again.
  answered.catch(() => origins.delete(entry));
  return answered;
};
