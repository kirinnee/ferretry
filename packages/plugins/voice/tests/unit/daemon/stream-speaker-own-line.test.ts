import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame, encodeSpeakerFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, type Rig, chat, started, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * The machine's OWN lines (the speaker lock's question and its re-learn sentence) are spoken but never counted in what the person
 * heard of a reply: cutting one makes no cut note, so a turn with no words never sends the ferret `[cut after: …]` for a line it
 * never said, and the reply lines the machine tracks are left as they were. The device cuts the line it was playing by ITS id, so
 * the machine's own lines carry ids no device line can have. A cut of the ferret's real reply still goes as its note.
 */

const askedRig = async (deviceLines: readonly string[] = []) => {
  const voice = spoken();
  const made = await started(
    { reply: voice.reply, words: who => (who === CALLER ? 'please check the build' : 'noise') },
    { ...chat, reply: 'machine' },
  );
  await turn(made.r, made.fake, CALLER);
  // The ferret has spoken since the person's last message (the usual case): the device's own counter, from 0, names these lines.
  for (const [id, text] of deviceLines.entries()) made.r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id, text }));
  // The reply has played out (and its echo tail passed) before the other voice talks: a turn heard over or near the reply never opens the question.
  await made.r.talk(deviceLines.length === 0 ? 1_500 : 8_000);
  await turn(made.r, made.fake, OTHER, 2_500);
  await turn(made.r, made.fake, OTHER, 2_500);
  return { ...made, voice };
};

/** The id of the sound the device last heard: the machine's own line, when nothing was said by the device since. */
const lastSoundId = (r: Rig): number => {
  const ids = r.snapshots().flatMap(one => [one.audio?.id, one.audio?.next?.id]);
  return ids.filter((id): id is number => id !== undefined).at(-1) as number;
};

const cutNotes = (sent: readonly string[]): string[] => sent.filter(message => message.includes('[cut after:'));
const REPLY = ['Almost there now.', 'The build is green.'];

describe("a cut over the machine's own line", () => {
  test('the speaker question talked over, with no words after it: nothing reaches the ferret', async () => {
    const { r, voice } = await askedRig();
    expect(r.snapshot().speaker).toMatchObject({ ask: 0 });
    expect(voice.lines.length).toBeGreaterThan(0);
    const before = r.sent.length;
    r.stream.fromClient(encodeHushFrame({ id: lastSoundId(r), samples: 160 }));
    await r.talk(3_000);
    expect(cutNotes(r.sent)).toEqual([]);
    expect(r.sent).toHaveLength(before);
  });

  test('the question talked over after the ferret spoke: no "[cut after: nothing]" and the reply lines are kept', async () => {
    const { r } = await askedRig(REPLY);
    const before = r.sent.length;
    r.stream.fromClient(encodeHushFrame({ id: lastSoundId(r), samples: 160 }));
    await r.talk(3_000);
    expect(cutNotes(r.sent)).toEqual([]);
    expect(r.sent).toHaveLength(before);
    // The reply lines the machine tracks were not forgotten: a later cut of the reply is still read against them.
    r.stream.fromClient(encodeHushFrame({ id: 1, samples: 160 }));
    await r.talk(3_000);
    const notes = cutNotes(r.sent);
    expect(notes).toHaveLength(1);
    expect(notes[0]).not.toContain('nothing');
  });

  test('the re-learn sentence talked over, with no words after it: nothing reaches the ferret', async () => {
    const { r, voice } = await askedRig(REPLY);
    const before = r.sent.length;
    const spokenBefore = voice.lines.length;
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(400);
    // The sentence was really spoken (the question and then it), so the cut below is over a line that existed.
    expect(voice.lines.length).toBeGreaterThan(spokenBefore);
    r.stream.fromClient(encodeHushFrame({ id: lastSoundId(r), samples: 160 }));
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
