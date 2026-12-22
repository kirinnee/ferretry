import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { T0 } from './context-fixtures.ts';

/** Events at invented seconds. The offset is the order they were written in, whatever their time says. */
export class Scenario {
  #offset = 0;
  readonly events: ContextEvent[] = [];
  #at(seconds: number) {
    this.#offset += 100;
    return { at: new Date(T0 + seconds * 1_000).toISOString(), offset: this.#offset, length: 100 };
  }
  person(seconds: number, from: 'person' | 'ferret' | 'harness' = 'person', extra: object = {}): this {
    this.events.push({
      kind: 'message',
      ...this.#at(seconds),
      role: 'user',
      bytes: 50,
      harness: from === 'harness',
      from,
      ...extra,
    } as ContextEvent);
    return this;
  }
  reply(seconds: number, extra: object = {}): this {
    this.events.push({
      kind: 'usage',
      ...this.#at(seconds),
      messageId: `r${String(this.#offset)}`,
      model: 'sonnet-x',
      input: 10,
      output: 20,
      cacheRead: 100,
      cacheWrite: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      reasoning: 0,
      cachePolicy: 'write-ttl',
      ...extra,
    } as ContextEvent);
    return this;
  }
  call(seconds: number, id: string, tool: string, extra: object = {}): this {
    this.events.push({
      kind: 'tool-call',
      ...this.#at(seconds),
      callId: id,
      tool,
      inputBytes: 20,
      ...extra,
    } as ContextEvent);
    return this;
  }
  result(seconds: number, id: string, extra: object = {}): this {
    this.events.push({
      kind: 'tool-result',
      ...this.#at(seconds),
      callId: id,
      bytes: 30,
      isError: false,
      ...extra,
    } as ContextEvent);
    return this;
  }
}
