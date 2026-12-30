import type { CallContext } from '@ferretry/kernel/contract';

/** A `POST /v1/voice/warm` as a page sends it: with the language its person speaks, or (an older page) without. */
export const warmCall = (language?: string): CallContext =>
  ({ request: { query: new Map(language === undefined ? [] : [['language', [language]]]) } }) as unknown as CallContext;
