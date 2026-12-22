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

/** Whether a list holds, at any depth, a named value that {@link componentSecret} refuses: `{"vault":[{"iv":"…"}]}`. */
export const listSecret = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(listSecret);
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, child]) =>
    typeof child === 'string' ? componentSecret(key, child) : listSecret(child),
  );
};
