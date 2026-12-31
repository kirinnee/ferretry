import type { CodeSlotProps } from 'durian-markdown/react/strict';
import { CodeBlock } from 'durian-markdown/react/markdown';
import { useMemo } from 'react';
import { readMermaid } from './mermaid-parse.ts';
import { MermaidDiagram } from './mermaid-slot.tsx';

/** A ```mermaid fence of a rendered diff, drawn by our own renderer as in the chat (`mermaid-slot.tsx`), through the door the viewer lends. */
function Diagram({ text }: { readonly text: string }) {
  const data = useMemo(() => ({ ...readMermaid(text), generated: null }), [text]);
  return (
    <div className="dh-mermaid" data-dh-mermaid="host">
      <MermaidDiagram data={data} />
    </div>
  );
}

/** Every other code block is the package's own. */
export function DiffCode(props: CodeSlotProps) {
  return props.lang === 'mermaid' ? <Diagram text={props.text} /> : <CodeBlock {...props} />;
}
