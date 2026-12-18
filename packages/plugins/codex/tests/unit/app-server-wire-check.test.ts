import { expect, test } from 'bun:test';
import { z } from 'zod';
import type {
  ThreadStatusChangedNotification,
  TurnStartedNotification,
} from '../../contract/app-server/generated/0.174.0/index.ts';
import { reads } from '../../daemon/lib/app-server/wire-check.ts';

// The checks are COMPILE-TIME: `task check` types this file, and each `@ts-expect-error` fails the build if the
// reader it marks is ever accepted. The runtime assertion only proves `reads` hands the schema back untouched.

test('a reader that covers the generated type is returned as it is', () => {
  const schema = z.looseObject({ threadId: z.string(), status: z.looseObject({ type: z.string() }) });
  expect(reads<ThreadStatusChangedNotification>()(schema)).toBe(schema);
});

test('a field the generated type does not have is refused at compile time', () => {
  // @ts-expect-error `threadID` is not a field of the notification (a rename would look exactly like this)
  reads<ThreadStatusChangedNotification>()(z.looseObject({ threadID: z.string() }));
  // @ts-expect-error an OPTIONAL reader of a field that does not exist would silently never match: refused too
  reads<ThreadStatusChangedNotification>()(z.looseObject({ gone: z.string().optional() }));
});

test('a reader narrower than what the generator can produce is refused at compile time', () => {
  // @ts-expect-error a literal accepts one thread id; the generated type is any string
  reads<TurnStartedNotification>()(z.looseObject({ threadId: z.literal('only-this-thread') }));
  // @ts-expect-error a number where the generated type says string
  reads<TurnStartedNotification>()(z.looseObject({ threadId: z.number() }));
  expect(true).toBe(true);
});
