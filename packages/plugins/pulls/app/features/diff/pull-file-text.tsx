import { Button } from '@ferretry/app/ui';
import { memo, useMemo, useState } from 'react';
import { parseVisible } from '../pr-page/prose-model.ts';
import { GithubText } from '../pr-page/safe-prose.tsx';
import { fileParts } from './file-parts.ts';

/** One part. Its blocks are read from the file as it is: a comment (`<!-- … -->`) stands there, for whoever reviews the file. */
const Part = memo(function Part({ text }: { readonly text: string }) {
  const blocks = useMemo(() => parseVisible(text), [text]);
  return <GithubText blocks={blocks} text={text} />;
});

/** A Markdown file of a pull request, drawn like its comments (`GithubText`). A long one says how much of it stands there, and goes on by a press. */
export function PullFileText({ text }: { readonly text: string }) {
  const [count, setCount] = useState(1);
  const parts = useMemo(() => fileParts(text, count), [text, count]);
  const end = parts.at(-1)?.end ?? 0;
  return (
    <div className="min-w-0 break-words" data-pull-file-text="">
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a file's parts never change their order
        <Part key={index} text={part.text} />
      ))}
      {end < text.length && (
        <p className="m-0 flex flex-wrap items-center gap-sm py-1 text-meta text-muted" data-pull-file-more="">
          <span>
            The first {end.toLocaleString('en-US')} of {text.length.toLocaleString('en-US')} characters of this file.
          </span>
          <Button onClick={() => setCount(shown => shown + 1)} size="sm" type="button">
            Show more
          </Button>
        </p>
      )}
    </div>
  );
}
