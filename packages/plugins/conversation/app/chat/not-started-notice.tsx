/**
 * WHY THE CHAT IS EMPTY: the ferret could not start. Its page would otherwise say "Stopped" over nothing. The sentence is the machine's own
 * (the one the New ferret form showed to whoever pressed Start), and it names the next step where there is one. The first message, which never
 * went out, stands beneath it (`not-sent-notice.tsx`).
 */
/** The machine's sentences are written to follow a colon: as a sentence of its own it begins big and ends with a stop. A path keeps its first letter. */
const sentence = (why: string): string => {
  const begun = /^[a-z]+(?:['’]s)?\s/u.test(why) ? `${why.charAt(0).toUpperCase()}${why.slice(1)}` : why;
  return /[.!?…]$/u.test(begun) ? begun : `${begun}.`;
};

export function NotStartedNotice({ why }: { readonly why?: string | undefined }) {
  return (
    <section
      aria-label="It did not start"
      className="mx-3 my-1 min-w-0 rounded-panel border border-err-border bg-err-bg px-panel py-row-y text-ui leading-base text-err [overflow-wrap:anywhere]"
      data-not-started=""
    >
      <p className="m-0 font-semibold">It did not start.</p>
      {why === undefined ? null : <p className="m-0 mt-1">{sentence(why)}</p>}
    </section>
  );
}
