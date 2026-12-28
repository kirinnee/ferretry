/**
 * Settings › This device › "PICTURE IN BROWSER": how the browser tab is drawn on THIS device. One choice, one short line each; the
 * number of pictures a second comes of the choice and the live way (`contract/wire/picture-wish.ts`) and is sent to the daemon by the
 * display itself. Like "Open links in", it reads and writes only this device, so it needs no machine.
 */
import { Segmented, SettingGroup, SettingRow } from '@ferretry/app';
import type { ReactNode } from 'react';
import { PICTURE_CHOICES, PICTURE_CHOICE_WORDS, pictureChoice } from '../../lib/picture-choice.ts';

export function BrowserPicturePanel(): ReactNode {
  const choice = pictureChoice.use();
  return (
    <SettingGroup label="Browser">
      <SettingRow
        settingId="browser-picture"
        name="Picture in Browser"
        hint="Changes at once on an open page"
        explanation={
          <ul className="m-0 list-none space-y-1 p-0" data-browser-picture-notes="">
            {PICTURE_CHOICES.map(id => (
              <li key={id}>
                <strong className="font-semibold text-fg">{PICTURE_CHOICE_WORDS[id].label}.</strong>{' '}
                {PICTURE_CHOICE_WORDS[id].line}
              </li>
            ))}
          </ul>
        }
        wide
        control={() => (
          <Segmented
            label="Picture in Browser"
            value={choice}
            options={PICTURE_CHOICES.map(id => ({ id, label: PICTURE_CHOICE_WORDS[id].label }))}
            onChange={next => pictureChoice.write(next)}
          />
        )}
      />
    </SettingGroup>
  );
}
