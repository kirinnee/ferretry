/**
 * The credit and licence of a model that is fetched (the speaker recognition model, a TinyASR pack), kept behind the (i) of the
 * row or card that names it. The words are their owner's own (`speaker.notice` of the engine view, which the daemon takes from
 * `SPEAKER_NOTICE`; `TINYASR_NOTICE` for TinyASR): this renders them and retypes nothing. Every `https://` address in it becomes a
 * link that opens in a new tab; the rest stays text.
 */

const ADDRESS = /(https:\/\/[^\s)]+[^\s).,;])/gu;

interface Piece {
  /** Where the piece starts in the notice: unique, so it is the key. */
  readonly start: number;
  readonly text: string;
  readonly link: boolean;
}

/** The notice cut into plain text and addresses, in order (splitting on one capturing group puts every address at an odd index). */
function piecesOf(notice: string): readonly Piece[] {
  let start = 0;
  return notice.split(ADDRESS).map((text, at) => {
    const piece = { start, text, link: at % 2 === 1 };
    start += text.length;
    return piece;
  });
}

/** A notice as text and links, with no box of its own (a paragraph of a card's details draws it inside its own `<p>`). */
export function NoticeText({ notice }: { readonly notice: string }) {
  return (
    <>
      {piecesOf(notice).map(piece =>
        piece.link ? (
          <a
            key={piece.start}
            href={piece.text}
            target="_blank"
            rel="noreferrer noopener"
            className="break-all text-accent underline"
          >
            {piece.text}
          </a>
        ) : (
          piece.text
        ),
      )}
    </>
  );
}

export function ModelNotice({ notice, whose }: { readonly notice: string; readonly whose: string }) {
  return (
    <p className="m-0 break-words" data-voice-model-notice={whose}>
      <NoticeText notice={notice} />
    </p>
  );
}
