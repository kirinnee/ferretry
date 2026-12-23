import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { type ConfigDef, defineConfig, neverLoosens } from '../../../contract/index.ts';
import { checkConfigText } from '../../../host/config/check.ts';
import { rawTextHoldsSecret } from '@ferretry/std/credential-words';

/**
 * `ConfigDef.originKey`: a copied item's file names where it came from by an origin key. The check of a file whose def says
 * it may carry one takes exactly that field in exactly that form; everything else is refused as before.
 */
const digest = (of: string) => new Bun.CryptoHasher('sha256').update(of).digest();
const KEY = [...digest('an item')]
  .slice(0, 26)
  .map(byte => 'abcdefghijklmnopqrstuvwxyz234567'[byte % 32])
  .join('');
/** A made-up value that reads as a real key. */
const SECRET = digest('a made-up key')
  .toString('base64')
  .replaceAll(/[^A-Za-z0-9]/gu, '')
  .slice(0, 24);

const defOf = (originKey?: true): ConfigDef =>
  defineConfig({
    collection: 'things',
    name: /^[a-z]+$/,
    schema: z.record(z.string(), z.unknown()),
    axis: 'configure',
    loosens: neverLoosens,
    ...(originKey === undefined ? {} : { originKey }),
  }) as ConfigDef;

const verdict = (text: string, def = defOf(true)): string => {
  const checked = checkConfigText(def, 'things/one.yaml', text, 'fy');
  return checked.ok ? 'taken' : checked.reason;
};

describe('the origin key of a copied item', () => {
  test.each([
    ['plain', `clonedFromKey: ${KEY}\nharness: claude\n`],
    ['quoted', `harness: claude\nclonedFromKey: '${KEY}'\n`],
    ['as JSON', `{\n  "harness": "claude",\n  "clonedFromKey": "${KEY}"\n}\n`],
  ])('is taken at the top of a file that may carry one: %s', (_name, text) => {
    expect(verdict(text)).toBe('taken');
  });

  test('is refused in a file whose def does not say it carries one', () => {
    expect(verdict(`clonedFromKey: ${KEY}\n`, defOf())).toBe('raw_secret');
  });

  test.each([
    ['a real key in the field', `clonedFromKey: ${SECRET}\n`],
    ['a known key shape in the field', `clonedFromKey: sk-ant-api03-${KEY}\n`],
    ['one letter more', `clonedFromKey: ${KEY}a\n`],
    ['a capital letter', `clonedFromKey: K${KEY.slice(1)}\n`],
    ['a list', `clonedFromKey:\n  - ${KEY}\n`],
    ['a value over two lines', `clonedFromKey: >-\n  ${KEY}\napiKey: ${SECRET}\n`],
    ['another key in the long form', `clonedFromKey: ${KEY}\n? apiKey\n: ${SECRET}\n`],
    ['an odd blank before a key', `clonedFromKey: ${KEY}\u00a0sk-ant-api03-${SECRET}${SECRET}\n`],
    ['the field deeper down', `env:\n  clonedFromKey: ${KEY}\n`],
    ['the field deeper down, beside a right one', `clonedFromKey: ${KEY}\nenv:\n  clonedFromKey: ${KEY}\n`],
    ['another name that ends in key', `clonedFromKey: ${KEY}\napiKey: ${KEY}\n`],
    ['the key given on by an alias', `clonedFromKey: &k ${KEY}\nenv:\n  token: *k\n`],
    ['a key in a comment on its line', `clonedFromKey: ${KEY} # sk-ant-api03-${SECRET}${SECRET}\n`],
    ['a key in a comment on another line', `clonedFromKey: ${KEY}\n# sk-ant-api03-${SECRET}${SECRET}\n`],
    ['a key as a name', `clonedFromKey: ${KEY}\nenv:\n  sk-ant-api03-${SECRET}${SECRET}: a\n`],
  ])('nothing else is let through with it: %s', (_name, text) => {
    expect(verdict(text)).toBe('raw_secret');
  });

  test('text that is hidden from a reader is judged as before: the shared scan knows no such field', () => {
    expect(rawTextHoldsSecret(`clonedFromKey: ${KEY}\n`)).toBe(true);
  });
});
