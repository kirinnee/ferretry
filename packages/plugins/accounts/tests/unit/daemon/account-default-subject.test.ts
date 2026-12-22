import { expect, test } from 'bun:test';
import type { PutAccountDefaultRequest } from '../../../contract/routes/index.ts';
import { accountDefaultSubject } from '../../../daemon/lib/account-default-subject.ts';

const line = {
  scope: 'project',
  within: 'one',
  key: 'example.com',
  account: 'WORK',
} as unknown as PutAccountDefaultRequest;
const changed = (part: object): PutAccountDefaultRequest => ({ ...line, ...part }) as PutAccountDefaultRequest;

test('an account default is bound to a whole SHA-256 that every single field changes', () => {
  const lines = [
    line,
    changed({ scope: 'folder' }),
    changed({ within: 'two' }),
    changed({ within: undefined }),
    changed({ key: 'other.example' }),
    changed({ account: 'HOME' }),
    changed({ account: null }),
  ];
  const subjects = lines.map(accountDefaultSubject);
  expect(new Set(subjects).size).toBe(lines.length);
  for (const subject of subjects) expect(subject).toMatch(/^ad_[0-9a-f]{64}$/u);
});
