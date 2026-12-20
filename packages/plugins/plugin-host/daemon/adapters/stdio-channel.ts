import type { Cancel, ChildHandle, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type ChannelListener,
  encodeHostMessage,
  type HostMessage,
  LineSplitter,
  parseChildLine,
  type PluginChannel,
} from '../lib/channel.ts';

/**
 * A plugin's process as a {@link PluginChannel}: JSON lines on its stdin and stdout. A stdout line that is not a
 * protocol message is the plugin's own output and becomes a log line; stderr is log lines too. Leader exit immediately
 * ends the owned process group; a separate bounded pipe drain cannot hide that exit from the supervisor.
 */
export class StdioChannel implements PluginChannel {
  #listener: ChannelListener | undefined;
  #closed = false;
  #killed = false;
  readonly #readers: ReadableStreamDefaultReader<Uint8Array>[] = [];

  constructor(
    private readonly handle: ChildHandle,
    clock: Pick<Clock, 'after'>,
    onEnded?: () => Promise<void>,
  ) {
    const out = this.#read(handle.stdout, line => {
      const message = parseChildLine(line);
      this.#listener?.message(message ?? { t: 'log', line: line.slice(0, 2000) });
    });
    const err = this.#read(handle.stderr, line => this.#listener?.message({ t: 'log', line: line.slice(0, 2000) }));
    void handle.exited.then(async code => {
      this.close();
      let cancel: Cancel = () => {};
      await Promise.race([
        Promise.all([out, err]),
        new Promise<void>(resolve => {
          cancel = clock.after(milliseconds(1000), resolve);
        }),
      ]);
      cancel();
      this.#closed = true;
      // Cancellation may itself wait for a pipe; it cannot delay the lifecycle notification.
      for (const reader of this.#readers) void reader.cancel().catch(() => undefined);
      // The leader has exited and close() has ended its owned group before its private cwd is reclaimed.
      void onEnded?.().catch(() => undefined);
      this.#listener?.closed(
        code === null ? 'the process was stopped' : `the process exited with code ${String(code)}`,
      );
    });
  }

  async #read(stream: ReadableStream<Uint8Array>, line: (text: string) => void): Promise<void> {
    const decoder = new TextDecoder();
    const splitter = new LineSplitter();
    const reader = stream.getReader();
    this.#readers.push(reader);
    for (;;) {
      const next = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (next.done) return;
      for (const text of splitter.push(decoder.decode(next.value, { stream: true }))) line(text);
    }
  }

  listen(listener: ChannelListener): void {
    this.#listener = listener;
  }

  send(message: HostMessage): void {
    if (!this.#closed) this.handle.write(encodeHostMessage(message));
  }

  close(): void {
    if (this.#killed) return;
    this.#killed = true;
    this.handle.kill('SIGKILL');
  }
}
