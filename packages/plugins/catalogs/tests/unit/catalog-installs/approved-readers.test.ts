import { expect, test } from 'bun:test';
import { CatalogApprovedReaders } from '../../../daemon/lib/catalog-installs/approved-readers.ts';
import type { CatalogApprovedPart, CatalogPartProvider } from '../../../contract/items/parts.ts';
const item = (kind: string) => ({ part: { kind } }) as CatalogApprovedPart;
const provider = (kind: string, bind: NonNullable<CatalogPartProvider['approvedReader']>) =>
  ({ kind, approvedReader: bind }) as CatalogPartProvider;

test('each provider gets one reader of only its own kind, refreshed on each call', async () => {
  let reader: (() => Promise<readonly CatalogApprovedPart[]>) | undefined;
  let binds = 0;
  let rows = [item('harness'), item('tool')];
  const source = provider('harness', read => {
    binds += 1;
    reader = read;
  });
  const providers = new Map([['harness', source]]);
  const kinds: string[] = [];
  const subject = new CatalogApprovedReaders(
    () => providers,
    async kind => {
      kinds.push(kind);
      return rows;
    },
    () => true,
  );
  subject.wire();
  subject.wire();
  expect(subject.provider('harness')).toBe(source);
  expect(binds).toBe(1);
  expect(await reader?.()).toEqual([item('harness')]);
  rows = [];
  expect(await reader?.()).toEqual([]);
  expect(kinds).toEqual(['harness', 'harness']);
});

test('registry stop or provider replacement invalidates retained readers, including during the last await', async () => {
  let live = true;
  let reader: (() => Promise<readonly CatalogApprovedPart[]>) | undefined;
  let during: () => void = () => undefined;
  const source = provider('harness', read => {
    reader = read;
  });
  const providers = new Map([['harness', source]]);
  const subject = new CatalogApprovedReaders(
    () => providers,
    async () => {
      during();
      return [item('harness')];
    },
    () => live,
  );
  subject.wire();
  live = false;
  await expect(reader?.()).rejects.toThrow('unavailable');
  live = true;
  during = () => {
    live = false;
  };
  await expect(reader?.()).rejects.toThrow('unavailable');
  live = true;
  providers.clear();
  await expect(reader?.()).rejects.toThrow('unavailable');
});

test('providers without a reader are unchanged; a mismatched kind is never bound', () => {
  let binds = 0;
  const providers = new Map([
    [
      'wrong',
      provider('other', () => {
        binds += 1;
      }),
    ],
    ['plain', { kind: 'plain' } as CatalogPartProvider],
  ]);
  const subject = new CatalogApprovedReaders(
    () => providers,
    async () => [],
    () => true,
  );
  subject.wire();
  expect(binds).toBe(0);
  expect(subject.provider('missing')).toBeUndefined();
});
