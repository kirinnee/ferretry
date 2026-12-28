/**
 * Settings controls for how the composer EDITS text: the Markdown
 * syntax-highlight overlay, and optional Vim-style modal keys — and how the
 * message box is sized, Compact or Large (`composer-size.ts`).
 *
 * Ported from kteam `ui/src/components/MarkdownComposerSettings.tsx`. The
 * original deliberately keeps this separate from the contended settings page;
 * the PWA likewise exports a composable settings surface rather than coupling
 * it to a particular route host.
 *
 * Both switches share one promise, which is why they share one surface: the
 * native textarea remains the input owner. Highlighting paints behind it and
 * Vim keys reinterpret keystrokes inside it — neither swaps in an editor
 * component, and neither takes over the draft, the selection, dictation or
 * autocomplete. Their storage owners differ (the display preference has its own
 * key; the Vim preference is a device control) and that is deliberate: this
 * surface reads both and owns neither.
 */
import { ChoiceCards, SettingRow, SettingSwitch } from '@ferretry/app';
import { useLayoutMode } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import { type ComposerSize, useComposerSize, writeComposerSize } from './composer-size.ts';
import { type MdComposePref, useMdComposePref, writeMdComposePref } from '@ferretry/app';
import { ComposerSizeSample, EditorStyleSample } from './previews/index.ts';
import './markdown-composer-settings.css';

export const MARKDOWN_COMPOSER_EXPLANATION =
  'Whichever style, what you send is markdown, and the @ / : suggestions and Vim keys work in all three. In Markdown style the text formats as you type — # headings at their real size, - and 1. lists that continue on Enter, [ ] checklists, > quotes, ``` code and --- dividers, with **bold** bold and *italic* slanted — and the markers kept faintly visible. Rich text formats the same way, hides the markers except on the line you are editing, and adds a formatting toolbar. ⌘B, ⌘I and ⌘E wrap the selection; ⌘⇧8 and ⌘⇧7 make lists.';

/** The editor styles this build offers, and what each is called on screen. */
const EDITOR_STYLES: readonly { readonly pref: MdComposePref; readonly label: string; readonly detail: string }[] = [
  { pref: 'on', label: 'Markdown, Notion-style', detail: 'Formats as you type, markers kept faintly visible' },
  {
    pref: 'rich',
    label: 'Rich text',
    detail: 'Formats as you type, markers hidden, with a toolbar; still sends markdown',
  },
  { pref: 'off', label: 'Plain text box', detail: 'No formatting and no list continuation' },
];

/** The two sizes of the message box, and what each is called on screen. */
const COMPOSER_SIZES: readonly { readonly value: ComposerSize; readonly label: string; readonly detail: string }[] = [
  {
    value: 'compact',
    label: 'Compact',
    detail:
      'One row: attach, the text and Send. A phone box with two lines of text becomes Large until it is empty again.',
  },
  {
    value: 'large',
    label: 'Large',
    detail:
      'The text over the whole width, at least 38 px high, and all the keys in one row under it, also while the box is empty.',
  },
];

export const COMPOSER_SIZE_EXPLANATION =
  'Large puts the text over the whole width with all the keys in their own row under it; Compact keeps one row of keys and text, and a phone makes it Large once the text takes two lines. A phone starts Large and a computer Compact. Changing it moves nothing else: your draft, the cursor, the keyboard and the files stay. The box of an open item follows it. Kept on this device.';

export const VIM_COMPOSER_EXPLANATION =
  'Modal Vim keys — normal and insert — in every editor style, with the mode shown under the message box. Off by default. Leaving insert mode is Escape, which a phone’s on-screen keyboard does not offer, so this is only useful with a physical keyboard (the mode indicator also switches modes).';

/** The cards' options, and the one line under them that says what the chosen card does (only what is selected). */
const EDITOR_OPTIONS = EDITOR_STYLES.map(style => ({
  id: style.pref,
  title: style.label,
  demo: <EditorStyleSample pref={style.pref} />,
}));
const SIZE_OPTIONS = COMPOSER_SIZES.map(size => ({
  id: size.value,
  title: size.label,
  demo: <ComposerSizeSample size={size.value} />,
}));

/** The group's one-paragraph intro, which was the section's description and now sits behind the Style row's (i). */
const EDITOR_STYLE_INTRO =
  'Markdown, Notion-style (the default) formats as you type — headings at their real size, bold, lists that continue on Enter, checklists, quotes, code — with the markers kept faintly visible; Rich text hides the markers and adds a toolbar; or choose a plain text box. Whichever style, you send markdown. Optional Vim-style modal keys live here too.';

/** The cards (one row, each with its own sample) and the line for the chosen one under them. */
function CardsBody({
  caption,
  captionAttribute,
  children,
}: {
  readonly caption: string;
  readonly captionAttribute: `data-${string}`;
  readonly children: ReactNode;
}) {
  return (
    <div className="fy-cm-body">
      <div className="fy-cm-main">
        <div className="fy-cm-cards">{children}</div>
        <p className="fy-cm-caption" {...{ [captionAttribute]: '' }}>
          {caption}
        </p>
      </div>
    </div>
  );
}

export function MarkdownComposerSettings({
  vimEnabled,
  onChangeVim,
}: {
  /** Device-local Vim preference, read by the host from the controls store. */
  readonly vimEnabled: boolean;
  readonly onChangeVim: (enabled: boolean) => void;
}) {
  const pref = useMdComposePref();
  const size = useComposerSize(useLayoutMode() === 'drawer');
  const style = EDITOR_STYLES.find(candidate => candidate.pref === pref);
  const sized = COMPOSER_SIZES.find(candidate => candidate.value === size);

  return (
    <>
      <SettingRow
        name="Style"
        hint="Formats as you type; you always send markdown."
        explanation={
          <>
            <p className="m-0">{EDITOR_STYLE_INTRO}</p>
            <p className="m-0 mt-2">{MARKDOWN_COMPOSER_EXPLANATION}</p>
          </>
        }
      >
        <CardsBody caption={style?.detail ?? ''} captionAttribute="data-editor-style-detail">
          <ChoiceCards
            label="Editor style"
            onChange={next => writeMdComposePref(next as MdComposePref)}
            options={EDITOR_OPTIONS}
            value={pref}
          />
        </CardsBody>
      </SettingRow>
      <SettingRow
        name="Size of the box"
        hint="How big the message box is on this device."
        explanation={COMPOSER_SIZE_EXPLANATION}
      >
        <CardsBody caption={sized?.detail ?? ''} captionAttribute="data-composer-size-detail">
          <ChoiceCards
            label="Size of the box"
            onChange={next => writeComposerSize(next as ComposerSize)}
            options={SIZE_OPTIONS}
            value={size}
          />
        </CardsBody>
      </SettingRow>
      <SettingRow
        name="Vim-style editing"
        hint="Physical keyboard only"
        explanation={
          <>
            <p className="m-0">NORMAL and INSERT shown under the box.</p>
            <p className="m-0 mt-2">{VIM_COMPOSER_EXPLANATION}</p>
          </>
        }
        control={labelId => <SettingSwitch checked={vimEnabled} labelledBy={labelId} onChange={onChangeVim} />}
      />
    </>
  );
}
