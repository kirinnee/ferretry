/**
 * `durian-markdown/react/markdown` as we use it (see `./durian-markdown.d.ts`): the package's own code block, for a host that draws one kind of
 * code itself and leaves the others as they are. The shape is `src/react/markdown.tsx`.
 */
import type { ReactElement } from 'react';
import type { CodeSlotProps } from './durian-markdown-react-strict';

export declare function CodeBlock(props: CodeSlotProps): ReactElement;
