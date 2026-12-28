import type { RuntimeView } from '../../../../contract/index.ts';
import { besideSentences } from '../../../lib/beside-words.ts';

/** What of the profile does not count beside this runtime's login, under the runtime (`beside-words.ts`). */
export function BesideLine({ runtime }: { readonly runtime: Pick<RuntimeView, 'name' | 'beside'> }) {
  const sentences = besideSentences(runtime);
  if (sentences.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-runtime-beside={runtime.name}>
      {sentences.map(sentence => (
        <p key={sentence} className="m-0 break-words text-meta leading-base text-muted">
          {sentence}
        </p>
      ))}
    </div>
  );
}
