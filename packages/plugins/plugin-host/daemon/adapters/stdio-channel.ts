import type { ChildHandle } from '@ferretry/kernel/contract';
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
 * protocol message is the plugin's own output and becomes a log line; stderr is log lines too. When the process has ended
 * and both streams are read to their end, the channel says so once.
 */
export class StdioChannel implements PluginChannel {
  #listener: ChannelListener | undefined;
  #closed = false;

  constructor(private readonly handle: ChildHandle) {
    const out = this.#read(handle.stdout, line => {
      const message = parseChildLine(line);
      this.#listener?.message(message ?? { t: 'log', line: line.slice(0, 2000) });
    });
    const err = this.#read(handle.stderr, line => this.#listener?.message({ t: 'log', line: line.slice(0, 2000) }));
    void Promise.all([out, err, handle.exited]).then(([, , code]) => {
      this.#closed = true;
      this.#listener?.closed(
        code === null ? 'the process was stopped' : `the process exited with code ${String(code)}`,
      );
    });
  }

  async #read(stream: ReadableStream<Uint8Array>, line: (text: string) => void): Promise<void> {
    const decoder = new TextDecoder();
    const splitter = new LineSplitter();
    const reader = stream.getReader();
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
    this.handle.kill('SIGKILL');
  }
}
