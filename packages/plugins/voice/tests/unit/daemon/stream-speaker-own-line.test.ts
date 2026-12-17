import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame, encodeSpeakerFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, chat, started, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * The machine's OWN lines (the speaker lock's question and its re-learn sentence) are spoken but never counted in what the person
 * heard of a reply: cutting one makes no cut note, so a turn with no words never sends the ferret `[cut after: …]` for a line it
 * never said. A cut of the ferret's real reply still does.
 */

const askedRig = async () => {
  const voice = spoken();
  const made = await started(
    { reply: voice.reply, words: who => (who === CALLER ? 'please check the build' : 'noise') },
    { ...chat, reply: 'machine' },
  );
  await turn(made.r, made.fake, CALLER);
  await turn(made.r, made.fake, OTHER, 2_500);
  await turn(made.r, made.fake, OTHER, 2_500);
  return { ...made, voice };
};

const cutNotes = (sent: readonly string[]): string[] => sent.filter(message => message.includes('[cut after:'));

describe("a cut over the machine's own line", () => {
  test('the speaker question talked over, with no words after it: nothing reaches the ferret', async () => {
    const { r, voice } = await askedRig();
    expect(r.snapshot().speaker).toMatchObject({ ask: 0 });
    expect(voice.lines.length).toBeGreaterThan(0);
    const before = r.sent.length;
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 160 }));
    await r.talk(3_000);
    expect(cutNotes(r.sent)).toEqual([]);
    expect(r.sent).toHaveLength(before);
  });

  test('the re-learn sentence talked over, with no words after it: nothing reaches the ferret', async () => {
    const { r } = await askedRig();
    const before = r.sent.length;
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(400);
    r.stream.fromClient(encodeHushFrame({ id: 1, samples: 160 }));
    await r.talk(3_000);
    expect(cutNotes(r.sent)).toEqual([]);
    expect(r.sent).toHaveLength(before);
  });

  test("a cut of the ferret's real reply still goes alone as its note", async () => {
    const voice = spoken();
    const { r } = await started({ reply: voice.reply }, { ...chat, reply: 'machine' });
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: 'Almost there now.' }));
    await r.talk(400);
    r.stream.fromClient(encodeHushFrame({ id: 0, samples: 6 * 160 }));
    await r.talk(3_000);
    expect(cutNotes(r.sent)).toHaveLength(1);
  });
});
