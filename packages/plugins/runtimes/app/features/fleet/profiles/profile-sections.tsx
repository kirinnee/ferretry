/**
 * What a profile holds, in plain words: Model, Instructions, Tools, Settings and hooks, and what is taken
 * from another profile. Each section is a heading, one line saying what it is for, what is in it now and
 * one Add. Order, layers and overrides are the fold under it; this is the first view of the editor.
 */

import { Plus } from 'lucide-react';
import { Button } from '../../../ui.ts';
import { type ProfileSectionDef, quietWords, type SectionView } from './profile-model.ts';

const ROW = 'flex min-h-[44px] min-w-0 items-center gap-x-3';
// 44 px on the control, whatever the density: a person has to hit it with a thumb.
const TARGET = 'min-h-[44px] min-w-[44px]';

export interface ProfileSectionsProps {
  readonly views: readonly SectionView[];
  /** "‹A› wins over ‹B› for ‹key›", one per pair; none when nothing is set twice. */
  readonly wins: readonly string[];
  readonly onAdd: (section: ProfileSectionDef) => void;
  /** Takes out the item at this place in the contents. */
  readonly onRemove: (index: number) => void;
}

export function ProfileSections({ views, wins, onAdd, onRemove }: ProfileSectionsProps) {
  return (
    <div className="kt-panel flex min-w-0 flex-col" data-profile-sections="">
      {views.map(({ section, rows }) => (
        <section className="fy-profile-part" key={section.key} data-setup-section={`profile-${section.key}`}>
          <div className="fy-profile-part__head" data-section-head={section.key}>
            <h4 className="m-0 text-ui font-semibold text-fg">{section.title}</h4>
            <p className="m-0 text-meta text-muted">{section.blurb}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            className={`fy-profile-part__add ${TARGET}`}
            aria-label={section.addLabel}
            data-section-add={section.key}
            onClick={() => onAdd(section)}
          >
            <Plus size={14} aria-hidden="true" /> Add
          </Button>
          <ul className="fy-profile-part__rows">
            {rows.length === 0 ? (
              <li className={ROW} data-section-empty={section.key}>
                <span className="text-ui text-muted">{section.empty}</span>
              </li>
            ) : (
              rows.map(({ item, index }) => {
                const quiet = quietWords(item);
                return (
                  <li key={item.reference} className={ROW} data-section-item={item.reference}>
                    <span className="min-w-0 flex-[1_1_10rem] break-words text-ui text-fg">
                      {item.name}
                      {quiet === '' ? null : <span className="text-meta text-muted"> · {quiet}</span>}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      className={TARGET}
                      aria-label={`Remove ${item.name}`}
                      data-section-remove={item.reference}
                      onClick={() => onRemove(index)}
                    >
                      Remove
                    </Button>
                  </li>
                );
              })
            )}
          </ul>
        </section>
      ))}
      {wins.length === 0 ? null : (
        <ul className="fy-profile-wins" data-profile-wins="">
          {wins.map(line => (
            <li key={line} className="break-words text-ui text-muted">
              {line}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
