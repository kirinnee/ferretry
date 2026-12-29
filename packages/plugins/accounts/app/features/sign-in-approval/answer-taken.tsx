/** How long an answered card still says what came of it before the window closes by itself. */
export const ANSWERED_STAYS_MS = 3_000;

/** What stands in place of the buttons once an answer was taken: nothing is left that looks as if it could be pressed. */
export const AnswerTaken = ({ words }: { readonly words: string }) => (
  <p className="m-0 min-w-0 break-words text-ui text-muted" data-request-taken="" role="status">
    {words}
  </p>
);

/** Why a press did not go through. It stands WITH the buttons (inside `RequestButtons`), for on an item the card's end may lie out of sight below them. */
export const AnswerNotice = ({ words }: { readonly words: string | null }) =>
  words === null ? null : (
    <p className="m-0 mb-2 min-w-0 break-words text-ui text-err" data-answer-notice="" role="alert">
      {words}
    </p>
  );
