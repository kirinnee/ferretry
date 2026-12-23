/** The one quiet fact at the foot of a computer's first page, drawn with the page's own part. */
import { QuietFact } from '@ferretry/app';
import type { ConnectionFootFact } from './connection-home.ts';

export function ConnectionFootView({ fact, to }: { readonly fact: ConnectionFootFact; readonly to: string }) {
  return (
    <QuietFact tone={fact.tone} to={to}>
      {fact.words}
    </QuietFact>
  );
}
