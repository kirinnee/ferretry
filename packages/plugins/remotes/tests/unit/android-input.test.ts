import { describe, expect, test } from 'bun:test';
import {
  avdNameOf,
  COORDINATE_MAX,
  keyWord,
  KEYS,
  pointWords,
  serialOf,
  swipeWords,
  textWord,
} from '../../agent/drivers/android/input.ts';
import { readTree } from '../../agent/drivers/android/tree.ts';

describe('what may be typed on a phone', () => {
  test('plain text becomes one single-quoted word, spaces as %s', () => {
    expect(textWord('hello world')).toEqual({ ok: true, value: "'hello%sworld'" });
  });

  test.each([
    ['a quote closes and reopens the quoting', "it's", `'it'\\''s'`],
    [
      'shell syntax stays inside the quotes',
      '$(reboot); `id` | cat & ls > x',
      "'$(reboot);%s`id`%s|%scat%s&%sls%s>%sx'",
    ],
    ['a double quote and a backslash are data', 'a"b\\c', `'a"b\\c'`],
  ])('%s', (_name, typed, word) => {
    expect(textWord(typed)).toEqual({ ok: true, value: word });
  });

  test.each([
    ['nothing', ''],
    ['a newline', 'a\nb'],
    ['a tab', 'a\tb'],
    ['a character outside plain keyboard text', 'caf\u00e9'],
    ['a NUL', 'a\u0000b'],
    ['a %s that Android would turn into a space', '50%show'],
    ['more than the limit', 'x'.repeat(201)],
  ])('refuses %s with one sentence', (_name, typed) => {
    const done = textWord(typed);
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.sentence).toMatch(/^[A-Z].*[.]$/);
  });
});

describe('what may name a phone, a key or a place', () => {
  test.each(['emulator-5554', '0123456789ABCDEF', '192.168.1.5:5555'])('serial %s is accepted', serial => {
    expect(serialOf(serial)).toEqual({ ok: true, value: serial });
  });

  test.each(['', '-e', '--help', 'a b', 'a;b', '$(id)', 'a\nb', 'x'.repeat(65)])('serial %p is refused', serial => {
    expect(serialOf(serial).ok).toBe(false);
  });

  test.each(['Pixel_8', 'api-34.x'])('emulator name %s is accepted', name => expect(avdNameOf(name).ok).toBe(true));
  test.each(['-avd', 'a b', 'a/b', '../x', ''])('emulator name %p is refused', name =>
    expect(avdNameOf(name).ok).toBe(false),
  );

  test('a key is a name from the table, sent as its number', () => {
    expect(keyWord('home')).toEqual({ ok: true, value: String(KEYS.home) });
    const refused = keyWord('4; reboot');
    expect(refused.ok).toBe(false);
  });

  test('positions are whole numbers inside the screen bound', () => {
    expect(pointWords(10, 20)).toEqual({ ok: true, value: ['10', '20'] });
    for (const bad of [-1, 1.5, Number.NaN, COORDINATE_MAX + 1, Number.POSITIVE_INFINITY]) {
      expect(pointWords(bad, 0).ok).toBe(false);
    }
    expect(swipeWords([1, 2], [3, 4], 300)).toEqual({ ok: true, value: ['1', '2', '3', '4', '300'] });
    expect(swipeWords([1, 2], [3, 4], 5).ok).toBe(false);
  });
});

const DUMP = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc="" clickable="false" bounds="[0,0][1080,2400]">
<node index="0" text="Sign &lt;in&gt; &amp; go" resource-id="com.app:id/go" class="android.widget.Button" content-desc="" clickable="true" bounds="[10,10][200,80]" />
<node index="1" text="" resource-id="" class="android.widget.ImageView" content-desc="Logo" clickable="false" bounds="[0,0][50,50]" />
<node index="2" text="" resource-id="" class="android.view.View" content-desc="" clickable="false" bounds="[0,0][1,1]" />
</node></hierarchy>UI hierchary dumped to: /dev/tty`;

describe("the screen's text tree", () => {
  test('keeps only nodes that say or do something, as plain data', () => {
    expect(readTree(DUMP)).toEqual({
      ok: true,
      value: [
        {
          text: 'Sign <in> & go',
          description: '',
          id: 'com.app:id/go',
          kind: 'Button',
          bounds: '[10,10][200,80]',
          clickable: true,
        },
        { text: '', description: 'Logo', id: '', kind: 'ImageView', bounds: '[0,0][50,50]', clickable: false },
      ],
    });
  });

  test('a dump that is not a hierarchy is one sentence', () => {
    const read = readTree('ERROR: null root node returned by UiTestAutomationBridge.');
    expect(read.ok).toBe(false);
  });
});
