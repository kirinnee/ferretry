/**
 * ENTER IN A BOX IS A PRESS ON SEND, never a way round it: the very button is pressed, so what holds for a finger holds for the key (a card that has just come
 * takes no press, and says so). Where the way to the unread end of the card stands in Send's place, Enter takes that way. What was typed stays in its box.
 */
export function pressSend(answers: ParentNode | null, held = false): void {
  // A key held down goes on repeating: one hold is one press, and never one on what comes next.
  if (held) return;
  const button = answers?.querySelector<HTMLButtonElement>('[data-input-send], [data-request-look]');
  if (button?.disabled === false) button.click();
}
