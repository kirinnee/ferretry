import { ProcessedText, useViewPlace } from '@ferretry/app';
import type { PostProcessingTarget } from '@ferretry/kernel/manifest';

/** What a run of prose knows about its place in its message (`withPluginText` makes one for every run). */
export interface RunData {
  readonly target: PostProcessingTarget;
  /** This run's place in its message, and where it says which plugins changed it. */
  readonly run: number;
  readonly report: (run: number, by: readonly string[] | undefined) => void;
}

/**
 * ONE RUN OF PROSE THAT A PLUGIN MAY CHANGE ON SCREEN: the words as written, until a plugin of this machine has answered, then what
 * it made of them (`ProcessedText`). The original is what the message holds, what Copy copies and what a selection copies; a
 * plugin that is slow, silent or fails leaves these words exactly where they are. A run says which plugins changed it to the
 * message's one "Changed by" line (`report`), and writes nothing of its own into the sentence.
 *
 * This file is a CHUNK of its own (`plugin-text.tsx` loads it): the drawing, the asking and the reading of an answer are
 * fetched only when a plugin of this machine asked for the text, never for a first load that has none.
 */
export default function PluginRun({ text, data }: { readonly text: string; readonly data?: unknown }) {
  const daemon = useViewPlace()?.daemon;
  const own = data as RunData | undefined;
  if (own === undefined) return <>{text}</>;
  return (
    <ProcessedText daemon={daemon} onChanged={by => own.report(own.run, by)} target={own.target} text={text}>
      {text}
    </ProcessedText>
  );
}
