import type { RowsDescriptor } from '../../../contract/index.ts';

const IDENTIFIER = /^[a-z][a-z0-9_]{0,63}$/u;

/** The first identifier of the descriptor that is not a plain word, or `undefined`. A descriptor is checked before any SQL is built. */
export function badIdentifier(descriptor: RowsDescriptor): string | undefined {
  const names = [
    descriptor.session.table,
    descriptor.session.key,
    ...descriptor.session.columns,
    ...[descriptor.messages, descriptor.parts].flatMap(timed => [
      timed.table,
      timed.session,
      timed.time,
      timed.parent,
      ...timed.key,
      ...timed.columns,
    ]),
  ];
  return names.find(name => !IDENTIFIER.test(name));
}
