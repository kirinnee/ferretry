/** Who gets a server: every ferret, or the profiles the person picks. */
import { SegmentedChoice } from '@ferretry/app/ui';
import type { ReactNode } from 'react';

export interface Who {
  readonly layer: 'every' | 'some';
  readonly profiles: readonly string[];
}

export const EVERY_FERRET: Who = { layer: 'every', profiles: [] };

export function WhoChoice({
  name,
  profiles,
  who,
  onChange,
}: {
  readonly name: string;
  readonly profiles: readonly string[];
  readonly who: Who;
  readonly onChange: (next: Who) => void;
}): ReactNode {
  if (profiles.length === 0)
    return <p className="fy-mcp-stored-quiet">Every ferret gets it. There is no profile here to limit it to.</p>;
  return (
    <>
      <SegmentedChoice
        label={`Who gets ${name}`}
        layout="fit"
        value={who.layer}
        options={[
          { value: 'every', label: 'Every ferret' },
          { value: 'some', label: 'Some profiles' },
        ]}
        onChange={layer => onChange({ ...who, layer })}
      />
      {who.layer === 'some' ? (
        <div className="fy-mcp-stored-profiles">
          {profiles.map(profile => (
            <label key={profile} className="fy-mcp-stored-profile">
              <input
                type="checkbox"
                checked={who.profiles.includes(profile)}
                onChange={event =>
                  onChange({
                    ...who,
                    profiles: event.target.checked
                      ? [...who.profiles, profile]
                      : who.profiles.filter(other => other !== profile),
                  })
                }
              />
              {profile}
            </label>
          ))}
        </div>
      ) : null}
    </>
  );
}
