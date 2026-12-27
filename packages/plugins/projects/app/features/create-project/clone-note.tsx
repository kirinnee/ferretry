/** The one honest line on the clone half (dominik, 7:12 PM): the clone uses this computer's own git setup; the account picked on the step after it is for pushes. */
export const CLONE_NOTE =
  "Uses this computer's own git setup. The GitHub account you pick next is for your ferrets' pushes.";

export function CloneNote() {
  return (
    <p className="m-0 text-meta text-muted" data-clone-note="">
      {CLONE_NOTE}
    </p>
  );
}
