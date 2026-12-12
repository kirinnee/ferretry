/**
 * THE NAME BODY (settings only; the wizard names a project when it registers it): the project's name in one field, and what a
 * rename does and does not touch. Controlled: the screen holds the typed value and saves it (`PATCH /v1/projects/:id`),
 * so this body writes nothing.
 */
import { useId } from 'react';
import { type NameVerdict, RENAME_NOTE } from '../settings-model.ts';

export interface NameSectionProps {
  readonly value: string;
  readonly onChange: (name: string) => void;
  readonly verdict: NameVerdict;
  /** Pressing Enter sends it, as Save does. */
  readonly onSubmit: () => void;
  readonly disabled?: boolean;
}

export function NameSection({ value, onChange, verdict, onSubmit, disabled = false }: NameSectionProps) {
  const id = useId();
  return (
    <form
      className="grid min-w-0 gap-xs"
      data-settings-name=""
      onSubmit={event => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label className="grid min-w-0 max-w-md gap-1 text-ui text-muted" htmlFor={id}>
        Project name
        <input
          id={id}
          className="kt-input min-h-control w-full"
          value={value}
          autoComplete="off"
          aria-invalid={verdict.problem === null ? undefined : true}
          disabled={disabled}
          onChange={event => onChange(event.target.value)}
        />
      </label>
      {verdict.problem === null ? (
        <p className="m-0 text-meta text-muted" data-settings-rename-note="">
          {RENAME_NOTE}
        </p>
      ) : (
        <p className="m-0 text-meta text-err" role="alert" data-settings-name-problem="">
          {verdict.problem}
        </p>
      )}
    </form>
  );
}
