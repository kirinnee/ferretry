/** A mermaid fence is a part of ours since Durian has none: `app/hypermedia/mermaid-parse.ts`. It is never source text in a chat. */
import { describe, expect, it } from 'bun:test';
import { readMermaid } from '../../../../app/hypermedia/mermaid-parse.ts';
import { mustRead } from './must-read.ts';

const FENCE = '`'.repeat(3);
const fence = (info: string, ...body: readonly string[]): string => [`${FENCE}${info}`, ...body, FENCE].join('\n');

describe('readMermaid', () => {
  it('reads a diagram with no steps as its head', () => {
    expect(readMermaid('flowchart LR\n  A --> B')).toEqual({ head: 'flowchart LR\n  A --> B', steps: [] });
  });

  it('reads each @step line as a frame that adds to the ones before it', () => {
    expect(readMermaid('flowchart LR\n%% @step First\n  A --> B\n  %%@step Then\n  B --> C\n%% a note')).toEqual({
      head: 'flowchart LR',
      steps: [
        { title: 'First', added: '  A --> B' },
        { title: 'Then', added: '  B --> C\n%% a note' },
      ],
    });
  });

  it('drops a directive, which could change the renderer’s own settings', () => {
    const { head } = readMermaid('%%{init: {"securityLevel": "loose"}}%%\n  %% {init: {}}\nflowchart LR');
    expect(head).toBe('flowchart LR');
  });

  it('is one frame when it has more steps than a page can hold', () => {
    const body = [
      'flowchart LR',
      ...Array.from({ length: 201 }, (_, at) => `%% @step ${String(at)}\n  A${String(at)}`),
    ];
    expect(readMermaid(body.join('\n'))).toEqual({ head: body.join('\n'), steps: [] });
  });

  it('is one frame when its steps would draw more text than a page should hold', () => {
    const body = [
      'flowchart LR',
      `  A["${'a'.repeat(19_000)}"]`,
      ...Array.from({ length: 60 }, () => '%% @step more'),
    ].join('\n');
    expect(readMermaid(body)).toEqual({ head: body, steps: [] });
  });
});

describe('a mermaid fence in a message', () => {
  it('is a host block at every depth Durian reads one, never code', () => {
    const diagram = fence('mermaid', 'flowchart LR', '  A --> B');
    for (const text of [
      diagram,
      `Before.\n\n${diagram}\n\nAfter.`,
      [':::human', diagram, ':::'].join('\n'),
      '~~~mermaid\nflowchart LR\n~~~',
    ]) {
      const drawn = JSON.stringify(mustRead(text, 'p-').doc.blocks);
      expect(drawn).toContain('"name":"mermaid"');
      expect(drawn).not.toContain('"t":"code"');
      expect(drawn).not.toContain('"type":"error"');
    }
  });
});
