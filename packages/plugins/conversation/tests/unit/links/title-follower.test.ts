import { describe, expect, test } from 'bun:test';
import { HarnessTranscriptReplaced, type HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { assignedTaskDocument, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import type { ScrubBatch } from '../../../daemon/links/lib/conversation-index.ts';
import { readFromHandle, TICK_READ_MAX_BYTES, TitleFollower } from '../../../daemon/links/lib/title-follower.ts';
import { claudeRecord, codexRollout, PARSERS } from '../../support/history-tree.ts';

/**
 * B214 W1-1: the title sweep reads only a running ferret's OWN transcript, forward from a cursor, and never lists a tree. The
 * follower's only input is `readFrom`, built here over a fake proved handle that counts what it is asked. Every secret is fake.
 */

const AT = '2026-02-01T09:00:00.000Z';
const SECRET = 'hunter2-prod-deploy';
const encoder = new TextEncoder();
const rec = (value: Record<string, unknown>) => `${JSON.stringify(value)}\n`;
const talk = (user: string) => `${claudeRecord('user', user, AT)}\n${claudeRecord('assistant', 'done', AT)}\n`;
const aiTitle = (title: string) => rec({ type: 'ai-title', aiTitle: title });
const customTitle = (title: string) => rec({ type: 'custom-title', customTitle: title });
const codexName = (name: string) =>
  rec({ type: 'event_msg', payload: { type: 'thread_name_updated', thread_name: name } });

/** One ferret's transcript as a proved handle: the bytes, a token that changes when the file is replaced, and what was asked. */
class Transcript {
  text = '';
  token = 'file-1';
  format = 'claude';
  opened = 0;
  closed = 0;
  readBytes = 0;
  replacedUnderRead = false;
  failRead: Error | undefined;
  append(text: string): void {
    this.text += text;
  }
  /** The file is replaced by another with new content (a new token). */
  replace(text: string): void {
    this.text = text;
    this.token = `file-${Number(this.token.slice(5)) + 1}`;
  }
  open = async (): Promise<HarnessTranscriptBytes> => {
    this.opened += 1;
    const bytes = encoder.encode(this.text);
    return {
      format: this.format,
      file: this.token,
      size: bytes.length,
      mtimeMs: 1,
      read: async (offset, length) => {
        if (this.replacedUnderRead) throw new HarnessTranscriptReplaced();
        if (this.failRead !== undefined) throw this.failRead;
        const part = bytes.slice(offset, offset + length);
        this.readBytes += part.length;
        return part;
      },
      stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
      close: async () => {
        this.closed += 1;
      },
    };
  };
}

const vault: ScrubBatch = async work => work(text => text.split(SECRET).join('[redacted:KEY]'));

const setup = (
  transcript = new Transcript(),
  adopt?: (ferret: string, title: string) => Promise<'adopted' | 'kept'>,
  documents?: ReadonlyMap<number, string>,
) => {
  const offered: string[] = [];
  const follower = new TitleFollower({
    readFrom: readFromHandle(async () => await transcript.open()),
    parsers: PARSERS,
    scrubbing: vault,
    adoptTitle:
      adopt ??
      (async (ferret, title) => {
        offered.push(`${ferret}:${title}`);
        return 'adopted';
      }),
    ...(documents === undefined
      ? {}
      : {
          handoffDocument: async (_ferret, pointer) =>
            pointer.kind === 'turn' ? documents.get(pointer.turn) : undefined,
        }),
  });
  const tick = async () => await follower.follow(new Set(['ms-1']));
  return { transcript, follower, offered, tick };
};

describe('the title follower reads only the ferret’s own transcript, forward', () => {
  test('a tick with nothing new reads no byte; a late ai-title is offered once, reading only what was appended', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('please fix the login page'));
    await tick();
    expect(offered).toHaveLength(1);
    const first = transcript.readBytes;
    expect(first).toBe(encoder.encode(transcript.text).length);

    await tick();
    expect(transcript.readBytes).toBe(first);
    expect(offered).toHaveLength(1);

    const appended = aiTitle('Fix flaky login test');
    transcript.append(appended);
    await tick();
    expect(transcript.readBytes).toBe(first + encoder.encode(appended).length);
    expect(offered).toEqual([offered[0] as string, 'ms-1:Fix flaky login test']);
    await tick();
    expect(offered).toHaveLength(2);
    // Every look opens the handle and lets it go again.
    expect(transcript.closed).toBe(transcript.opened);
  });

  test('the owner’s /rename outranks a later generated title', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('hello') + aiTitle('Generated one') + customTitle('Ship The Deploy Fix'));
    await tick();
    transcript.append(aiTitle('Generated two'));
    await tick();
    expect(offered).toEqual(['ms-1:Ship The Deploy Fix']);
  });

  test('with no title from the CLI, the one made from the first message is offered', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('can you look at why the deploy script fails on mac?'));
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*deploy/iu);
  });

  test('a first message that arrives in a later tick still titles the ferret', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(`${claudeRecord('assistant', 'ready', AT)}\n`);
    await tick();
    expect(offered).toEqual([]);
    transcript.append(talk('rewrite the release notes for the mobile app'));
    await tick();
    expect(offered).toHaveLength(1);
  });

  test('a file replaced under the ferret (a new token) is read again from its start', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('hello') + aiTitle('Old title'));
    await tick();
    transcript.replace(talk('hello') + aiTitle('New title for the new file'));
    await tick();
    expect(offered).toEqual(['ms-1:Old title', 'ms-1:New title for the new file']);
  });

  test('a file that got shorter under the same token is read again from its start', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('hello') + aiTitle('A long enough first title'));
    await tick();
    transcript.text = talk('hello') + aiTitle('Short');
    await tick();
    expect(offered).toEqual(['ms-1:A long enough first title', 'ms-1:Short']);
  });

  test('a Codex rename written as thread_name_updated in the rollout IS followed (session_index.jsonl is not read)', async () => {
    const transcript = new Transcript();
    transcript.format = 'codex';
    const { offered, tick } = setup(transcript);
    transcript.append(codexRollout('5c1e0e3a-0000-4000-8000-0000000000aa', '/work/app', 'fix the build please'));
    await tick();
    expect(offered).toHaveLength(1);
    transcript.append(codexName('Repair the build pipeline'));
    await tick();
    expect(offered.at(-1)).toBe('ms-1:Repair the build pipeline');
    transcript.append(codexName('Repair the CI pipeline'));
    await tick();
    expect(offered.at(-1)).toBe('ms-1:Repair the CI pipeline');
    expect(offered).toHaveLength(3);
  });

  test('a record that is not written out yet waits for the next tick', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('hello'));
    await tick();
    const whole = aiTitle('Fix flaky login test');
    transcript.append(whole.slice(0, 20));
    await tick();
    expect(offered).toHaveLength(1);
    transcript.append(whole.slice(20));
    await tick();
    expect(offered.at(-1)).toBe('ms-1:Fix flaky login test');
  });

  test('one tick reads at most 4 MiB; the rest is read by the next ticks, and a title at the end is found', async () => {
    const { transcript, offered, tick } = setup();
    const filler = claudeRecord('assistant', 'x'.repeat(100_000), AT) + '\n';
    transcript.append(talk('hello'));
    while (transcript.text.length < TICK_READ_MAX_BYTES * 2 + 1000) transcript.append(filler);
    transcript.append(aiTitle('The title at the very end'));
    await tick();
    expect(transcript.readBytes).toBeLessThanOrEqual(TICK_READ_MAX_BYTES);
    expect(offered.at(-1)).not.toBe('ms-1:The title at the very end');
    for (let more = 0; more < 4; more += 1) await tick();
    expect(offered.at(-1)).toBe('ms-1:The title at the very end');
  });

  test('a transcript replaced while it is read, or not proved yet, offers nothing and does not throw', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('hello') + aiTitle('Fix flaky login test'));
    transcript.replacedUnderRead = true;
    await tick();
    expect(offered).toEqual([]);
    expect(transcript.closed).toBe(transcript.opened);

    const none = new TitleFollower({
      readFrom: readFromHandle(async () => undefined),
      parsers: PARSERS,
      scrubbing: vault,
      adoptTitle: async () => 'adopted',
    });
    await expect(none.follow(new Set(['ms-1']))).resolves.toBeUndefined();
    const unsupported = readFromHandle(async () => 'unsupported');
    expect(await unsupported('ms-1', undefined)).toBeUndefined();
  });

  test('a read that fails for any other reason is reported, the handle is let go, and the next tick tries again', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(talk('hello') + aiTitle('Fix flaky login test'));
    transcript.failRead = new Error('disk gone');
    await expect(tick()).rejects.toThrow('disk gone');
    expect(transcript.closed).toBe(transcript.opened);
    transcript.failRead = undefined;
    await tick();
    expect(offered).toEqual(['ms-1:Fix flaky login test']);
  });

  test('a ferret no longer watched is forgotten: when it is watched again its transcript is read from the start', async () => {
    const { transcript, follower, offered } = setup();
    transcript.append(talk('hello') + aiTitle('Fix flaky login test'));
    await follower.follow(new Set(['ms-1']));
    await follower.follow(new Set());
    await follower.follow(new Set(['ms-1']));
    expect(offered).toEqual(['ms-1:Fix flaky login test', 'ms-1:Fix flaky login test']);
  });

  test('a failing offer is not remembered as made: the next tick offers it again; another ferret is still followed', async () => {
    const asked: string[] = [];
    let refuse = true;
    const transcript = new Transcript();
    transcript.append(talk('hello') + aiTitle('Fix flaky login test'));
    const follower = new TitleFollower({
      readFrom: readFromHandle(async () => await transcript.open()),
      parsers: PARSERS,
      scrubbing: vault,
      adoptTitle: async (ferret, title) => {
        asked.push(`${ferret}:${title}`);
        if (refuse) throw new Error('ferret is busy');
        return 'adopted';
      },
    });
    await expect(follower.follow(new Set(['ms-1', 'ms-2']))).rejects.toThrow('ferret is busy');
    // Both ferrets were tried: the first one's failure did not stop the second.
    expect(asked).toEqual(['ms-1:Fix flaky login test', 'ms-2:Fix flaky login test']);
    refuse = false;
    // A failed look is forgotten: the next tick reads the transcript again and offers the title again.
    await follower.follow(new Set(['ms-1']));
    expect(asked.at(-1)).toBe('ms-1:Fix flaky login test');
    expect(asked).toHaveLength(3);
  });
});

describe('every title is scrubbed before it is offered to the ferret', () => {
  test('a CLI title, an owner /rename and a first message that hold a vault value never reach adoptTitle', async () => {
    for (const written of [aiTitle(`Deploy with ${SECRET} today`), customTitle(`Deploy with ${SECRET} today`), '']) {
      const { transcript, offered, tick } = setup();
      transcript.append(talk(`please deploy with ${SECRET} to production`) + written);
      await tick();
      expect(offered.join('\n')).not.toContain(SECRET);
      expect(offered.join('\n')).not.toContain('hunter2');
    }
  });

  test('a credential-shaped generated title is dropped whole, and a first message naming a token gets the plain fallback', async () => {
    const generated = setup();
    generated.transcript.append(talk('hello there') + aiTitle('Log in, the password is zxcvb12 so fix it'));
    await generated.tick();
    expect(generated.offered.join('\n')).not.toContain('zxcvb12');

    const first = setup();
    first.transcript.append(talk('the token is ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0dF3hJ6, deploy it'));
    await first.tick();
    expect(first.offered).toEqual(['ms-1:Conversation']);
  });

  test('a vault that cannot be read offers nothing and says so', async () => {
    const transcript = new Transcript();
    transcript.append(talk('hello') + aiTitle('Fix flaky login test'));
    const offered: string[] = [];
    const follower = new TitleFollower({
      readFrom: readFromHandle(async () => await transcript.open()),
      parsers: PARSERS,
      scrubbing: async () => Promise.reject(new Error('vault locked')),
      adoptTitle: async (ferret, title) => {
        offered.push(`${ferret}:${title}`);
        return 'adopted';
      },
    });
    await expect(follower.follow(new Set(['ms-1']))).rejects.toThrow('vault locked');
    expect(offered).toEqual([]);
  });
});

describe('a voice marker never names a ferret', () => {
  const ENTRY = '(voice mode on) Speak a short reply first, before any tool or long work. I am listening.';

  test('a CLI title made from the voice-on marker alone is not offered; the real message then titles the ferret', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(`${claudeRecord('user', ENTRY, AT)}\n${aiTitle('Voice Mode on Speak First')}`);
    await tick();
    expect(offered).toEqual([]);
    transcript.append(talk('rewrite the release notes for the mobile app'));
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*release/iu);
    expect(offered[0]).not.toMatch(/voice/iu);
  });

  test('a marker first, then a real message: the title comes from the real message, never the marker', async () => {
    const { transcript, offered, tick } = setup();
    transcript.append(
      `${claudeRecord('user', ENTRY, AT)}\n${talk('can you look at why the deploy script fails on mac?')}`,
    );
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*deploy/iu);
  });
});

describe('a first message that reached the CLI as a turn-file pointer', () => {
  const POINTER = turnFileInstruction('/home/x/.ferretry/state/sessions/ms-1/turns/turn-001.md');
  const TASK = 'migrate the billing tables to the new ledger schema';
  const documents = new Map([[1, assignedTaskDocument(TASK)]]);

  test('Claude: the title is made from the document, not from the CLI’s title of the wrapper', async () => {
    const { transcript, offered, tick } = setup(undefined, undefined, documents);
    transcript.append(`${claudeRecord('user', POINTER, AT)}\n${aiTitle('Turn-001.md instructions')}`);
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*(billing|ledger)/iu);
    expect(offered[0]).not.toMatch(/turn-001/iu);
  });

  test('Codex: the title is made from the document', async () => {
    const { transcript, offered, tick } = setup(undefined, undefined, documents);
    transcript.format = 'codex';
    transcript.append(codexRollout('5c1e0e3a-0000-4000-8000-0000000000aa', '/work/app', POINTER));
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*(billing|ledger)/iu);
  });

  test('a document that cannot be read says nothing, and is asked for again on the next tick', async () => {
    const late = new Map<number, string>();
    const { transcript, offered, tick } = setup(undefined, undefined, late);
    transcript.append(claudeRecord('user', POINTER, AT) + '\n');
    await tick();
    expect(offered).toEqual([]);
    late.set(1, assignedTaskDocument(TASK));
    transcript.append(claudeRecord('assistant', 'on it', AT) + '\n');
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*(billing|ledger)/iu);
  });

  test('a paraphrased wrapper title never wins over the document', async () => {
    const { transcript, offered, tick } = setup(undefined, undefined, documents);
    transcript.append(`${claudeRecord('user', POINTER, AT)}\n${aiTitle('Read and Execute Assigned Task')}`);
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*(billing|ledger)/iu);
    expect(offered[0]).not.toMatch(/assigned|execute/iu);
  });

  test('generated titles never change the name: valid, other, then wrapper over three ticks', async () => {
    const { transcript, offered, tick } = setup(undefined, undefined, documents);
    transcript.append(`${claudeRecord('user', POINTER, AT)}\n${aiTitle('Ledger Migration Plan')}`);
    await tick();
    transcript.append(aiTitle('Fix flaky billing script'));
    await tick();
    transcript.append(aiTitle('Turn-001.md instructions'));
    await tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatch(/^ms-1:.*(billing|ledger)/iu);
    expect(offered.join('\n')).not.toMatch(/turn-001|flaky/iu);
  });

  test('an owner rename after a file-backed opening still wins', async () => {
    const { transcript, offered, tick } = setup(undefined, undefined, documents);
    transcript.append(claudeRecord('user', POINTER, AT) + '\n');
    await tick();
    transcript.append(customTitle('My Chosen Name'));
    await tick();
    expect(offered.at(-1)).toBe('ms-1:My Chosen Name');
  });

  test('the owner’s own name still outranks the document, and an inline first message is unchanged', async () => {
    const named = setup(undefined, undefined, documents);
    named.transcript.append(`${claudeRecord('user', POINTER, AT)}\n${customTitle('My Chosen Name')}`);
    await named.tick();
    expect(named.offered).toEqual(['ms-1:My Chosen Name']);

    const inline = setup(undefined, undefined, documents);
    inline.transcript.append(talk('can you look at why the deploy script fails on mac?'));
    await inline.tick();
    expect(inline.offered[0]).toMatch(/^ms-1:.*deploy/iu);
  });
});
