import { describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AcpCommandRegistrationSchema, AcpHarnessEntrySchema } from '../../contract/harness-entry.ts';

const input = {
  key: 'new-agent',
  title: 'New Agent',
  version: '1.2.3',
  command: ['new-agent', '--stdio'] as [string, ...string[]],
};

describe('a registry ACP harness entry', () => {
  test('is data with an argv and a default resume method', () => {
    expect(AcpHarnessEntrySchema.parse(input)).toEqual({ ...input, resume: 'session/resume' });
    expect(
      AcpHarnessEntrySchema.parse({
        ...input,
        command: ['/opt/agent', 'acp'],
        quirk: 'agent-home',
        resume: 'session/load',
      }),
    ).toMatchObject({ quirk: 'agent-home', resume: 'session/load' });
  });

  test.each([
    { command: 'agent --stdio' },
    { command: [] },
    { command: ['../agent'] },
    { command: ['/opt/../agent'] },
    { command: ['/opt//agent'] },
    { command: ['/agent/'] },
    { command: ['/'] },
    { command: ['sh -c agent'] },
    { command: ['agent', 'bad\nword'] },
    { command: ['agent', 'bad\0word'] },
    { command: Array(129).fill('agent') },
    { key: 'Bad Key' },
    { key: 'x'.repeat(41) },
    { title: '' },
    { version: 'latest' },
    { quirk: 'https://example.invalid/plugin.ts' },
    { resume: 'auto' },
    { source: 'run()' },
  ])('refuses malformed entry %j', change => {
    expect(AcpHarnessEntrySchema.safeParse({ ...input, ...change }).success).toBe(false);
  });

  test('a command registration requires the resolved program and a harness key', () => {
    expect(
      AcpCommandRegistrationSchema.parse({
        harness: 'acp:new-agent',
        ferret: 'f1',
        command: ['/opt/agent', '--stdio'],
      }),
    ).toEqual({ harness: 'acp:new-agent', ferret: ferretId('f1'), command: ['/opt/agent', '--stdio'] });
    expect(
      AcpCommandRegistrationSchema.safeParse({
        harness: 'acp:new-agent',
        ferret: 'f1',
        command: ['agent', '--stdio'],
      }).success,
    ).toBe(false);
    expect(AcpCommandRegistrationSchema.safeParse({ command: ['/opt/agent'] }).success).toBe(false);
  });
});
