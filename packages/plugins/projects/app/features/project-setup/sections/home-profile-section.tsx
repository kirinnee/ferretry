/**
 * THE HOME PROFILE BODY (settings only): the browser profile a ferret started in this project signs in from. A picker over the
 * machine's own profiles; when the daemon cannot list them (Browsers off, or this device may not use the browser) the section
 * says why in words and falls back to a plain name field, so the choice can still be made.
 *
 * Controlled (`value` / `onChange`; `''` is the machine's default profile); the screen saves it.
 */
import { SelectBox } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { readBrowserProfiles } from '../../../lib/browser-profiles-api.ts';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { DEFAULT_PROFILE_NAME, HOME_PROFILE_SENTENCE, profileChoices, profileProblem } from '../home-profile-model.ts';

export interface HomeProfileSectionProps {
  readonly client: ProjectsClient;
  readonly value: string;
  readonly onChange: (profile: string) => void;
  /** The file is not read yet, or could not be: nothing is offered to change. */
  readonly disabled?: boolean;
}

type Reading =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly names: readonly string[] };

export function HomeProfileSection({ client, value, onChange, disabled = false }: HomeProfileSectionProps) {
  const [reading, setReading] = useState<Reading>({ phase: 'reading' });
  const typedId = useId();
  useEffect(() => {
    let stale = false;
    readBrowserProfiles(client).then(
      names => !stale && setReading({ phase: 'ready', names }),
      (cause: unknown) => !stale && setReading({ phase: 'failed', message: reasonOf(cause) }),
    );
    return () => {
      stale = true;
    };
  }, [client]);
  const problem = profileProblem(value);
  return (
    <div className="grid min-w-0 gap-sm" data-home-profile="">
      {reading.phase === 'reading' ? (
        <p className="m-0 text-meta text-muted" data-home-profile-reading="">
          Reading this machine’s browser profiles…
        </p>
      ) : reading.phase === 'ready' ? (
        <SelectBox
          label="Home profile"
          value={value}
          onChange={onChange}
          options={profileChoices(reading.names, value)}
          disabled={disabled}
        />
      ) : (
        <div className="grid min-w-0 gap-xs" data-home-profile-typed="">
          <p className="m-0 flex items-start gap-xs text-meta text-warn" role="status" data-home-profile-error="">
            <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
            {`Could not list the browser profiles: ${reading.message}`}
          </p>
          <label className="grid min-w-0 max-w-md gap-1 text-ui text-muted" htmlFor={typedId}>
            Home profile name
            <input
              id={typedId}
              className="kt-input min-h-control w-full"
              value={value}
              placeholder={DEFAULT_PROFILE_NAME}
              autoComplete="off"
              aria-invalid={problem === null ? undefined : true}
              disabled={disabled}
              onChange={event => onChange(event.target.value)}
            />
          </label>
          <p className="m-0 text-meta text-muted">
            Leave it empty for the machine’s default profile ({DEFAULT_PROFILE_NAME}).
          </p>
          {problem === null ? null : (
            <p className="m-0 text-meta text-err" role="alert" data-home-profile-problem="">
              {problem}
            </p>
          )}
        </div>
      )}
      <p className="m-0 text-ui text-fg" data-home-profile-sentence="">
        {HOME_PROFILE_SENTENCE}
      </p>
    </div>
  );
}
