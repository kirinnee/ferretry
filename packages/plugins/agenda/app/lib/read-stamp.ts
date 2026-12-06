/**
 * A device-wide ORDER for "this began before that": each roll-up read takes a stamp as it starts, and a refusal (`4403`)
 * takes one as it lands. A read whose stamp is lower than the refusal's began before it, so what it read says nothing of
 * whether the machine accepts this device now (`features/offline-copy`).
 */
let stamp = 0;

/** The next stamp: strictly greater than every one handed before. */
export const nextReadStamp = (): number => (stamp += 1);
