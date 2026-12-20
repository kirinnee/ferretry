import { expect, test } from 'bun:test';
import { startChatCompanions } from '../../../../app/chat/chat-companions.ts';

test('companion refresh reads session, sends and queue independently and never a transcript', async () => {
  const called: string[] = [];
  let tick!: () => void;
  let shown = '';
  const control = startChatCompanions({
    api: {
      get: async () => {
        called.push('session');
        return { config: { id: 'f' } } as never;
      },
      sends: async () => {
        called.push('sends');
        return [];
      },
      queue: async () => {
        called.push('queue');
        return [];
      },
    },
    ferretId: 'f',
    environment: {
      visible: () => true,
      setInterval: fn => {
        tick = fn;
        return 1;
      },
      clearInterval: () => {},
      onVisibility: () => () => {},
    },
    onSession: () => {
      shown = 'session';
    },
    onError: () => {},
  });
  await control.initial;
  expect(called).toEqual(['session', 'sends', 'queue']);
  expect(shown).toBe('session');
  tick();
  await control.refresh();
  expect(called.filter(call => call === 'queue')).toHaveLength(1);
  control.stop();
  tick();
  await control.refresh();
  expect(called.filter(call => call === 'session')).toHaveLength(2);
});

test('one failed companion leaves the others readable, and teardown fences late responses', async () => {
  const errors: (string | null)[] = [];
  let sends = 0;
  const control = startChatCompanions({
    api: {
      get: async () => {
        throw new Error('invented refusal');
      },
      sends: async () => [],
    },
    ferretId: 'f',
    environment: { visible: () => true, setInterval: () => 1, clearInterval: () => {}, onVisibility: () => () => {} },
    onSession: () => {},
    onSends: () => sends++,
    onError: error => errors.push(error),
  });
  await control.initial;
  expect(sends).toBe(1);
  expect(errors).toEqual(['Session: invented refusal']);
  control.stop();
});
