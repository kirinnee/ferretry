import { looksSecret } from '@ferretry/std/credential-words';

/** A sealed vault field's `iv` or `ciphertext` key: the whole name, or its last dotted, dashed or underscored word. */
const SEALED_NAME = /(?:^|[._-])(?:iv|ciphertext)$/iu;

/** Base64 of 16 or more characters: a sealed field's 96-bit AES-GCM IV is 16, shorter than the 32-character unnamed rule. */
const BASE64_VALUE = /^[A-Za-z0-9+/]{16,}={0,2}$/u;

/**
 * Whether a component's value is a secret: the fleet's {@link looksSecret}, or the base64 value of a sealed field's
 * `iv` / `ciphertext`, which no credential word names and no unnamed-run rule reaches.
 */
export const componentSecret = (name: string, value: string): boolean =>
  looksSecret(name, value) || (SEALED_NAME.test(name) && BASE64_VALUE.test(value));
