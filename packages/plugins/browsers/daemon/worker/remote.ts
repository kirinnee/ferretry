import type { ChildHandle } from '@ferretry/kernel/contract';
import type { RemoteProcess } from '@ferretry/plugin-remotes/contract';

/**
 * A process on a worker machine, as the browser worker client drives a child it started itself: lines in, record text out, a
 * stop, an exit. Nothing here knows a link exists; a drop is just the child ending, and the client already treats that as a
 * browser that is gone.
 */
export function remoteChild(process: RemoteProcess): ChildHandle {
  const decoder = new TextDecoder();
  return {
    // No pid on this machine: the process is not here. Nothing signals or reads a pid the client was not given.
    pid: 0,
    stdout: process.output,
    stderr: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
    write: chunk => process.write(typeof chunk === 'string' ? chunk : decoder.decode(chunk)),
    // Every signal is the same ask: stop it. The far end escalates on its own machine.
    kill: () => process.close(),
    exited: process.ended.then(end => end.code),
    pipes: [],
    closePipes: () => undefined,
  };
}
