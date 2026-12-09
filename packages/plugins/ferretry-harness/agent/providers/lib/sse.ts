// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (iter_sse) — MIT, Copyright (c) Microsoft Corporation. Changes: incremental over text chunks instead of a byte-line iterator.

/** One server-sent event: its `event:` name (if any) and its joined `data:` lines. */
export interface SseEvent {
  readonly event: string | undefined;
  readonly data: string;
}

export interface SseParser {
  /** Feed the next piece of text; returns the events it completed. */
  push(chunk: string): SseEvent[];
  /** The stream ended: returns a last event that had no closing blank line. */
  flush(): SseEvent[];
}

/** A server-sent-events parser. Lines end in \n, \r\n or \r; `:` lines are comments; a blank line ends an event. */
export function createSseParser(): SseParser {
  let pending = '';
  let event: string | undefined;
  let data: string[] = [];
  let sawCr = false;

  const line = (raw: string, out: SseEvent[]): void => {
    if (raw === '') {
      if (data.length > 0) out.push({ event, data: data.join('\n') });
      event = undefined;
      data = [];
      return;
    }
    if (raw.startsWith(':')) return;
    const at = raw.indexOf(':');
    const field = at < 0 ? raw : raw.slice(0, at);
    let value = at < 0 ? '' : raw.slice(at + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };

  return {
    push(chunk) {
      const out: SseEvent[] = [];
      let text = pending + chunk;
      pending = '';
      if (sawCr && text.startsWith('\n')) text = text.slice(1);
      sawCr = false;
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c !== '\n' && c !== '\r') continue;
        line(text.slice(start, i), out);
        if (c === '\r') {
          if (text[i + 1] === '\n') i++;
          else if (i + 1 >= text.length) sawCr = true;
        }
        start = i + 1;
      }
      pending = text.slice(start);
      return out;
    },
    flush() {
      const out: SseEvent[] = [];
      if (pending !== '') line(pending, out);
      pending = '';
      if (data.length > 0) out.push({ event, data: data.join('\n') });
      event = undefined;
      data = [];
      return out;
    },
  };
}
