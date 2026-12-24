/** The words the agenda puts on screen after an answer or a Later, in one place so a rename is one edit (the deck and the item page both say them). */

/** A pressed answer the machine has. */
const WITH_YOUR_FERRET = 'With your ferret';
/** A form the machine has. */
const SENT_TO_YOUR_FERRET = 'Sent to your ferret.';
/** The label a form is sent with: it says "Sent to your ferret.", never "With your ferret: Answers". */
export const FORM_SENT_LABEL = 'form';

/** The line a sent answer leaves behind, for the deck's bar and the place the page goes back to. */
export const sentLine = (label: string | undefined): string =>
  label === undefined || label === ''
    ? WITH_YOUR_FERRET
    : label === FORM_SENT_LABEL
      ? SENT_TO_YOUR_FERRET
      : `${WITH_YOUR_FERRET}: ${label}`;
/** A Later or an answer nobody knows arrived: never the words of a refusal. */
export const NOT_SURE = 'Not sure this arrived. Look at the item before you try again.';
