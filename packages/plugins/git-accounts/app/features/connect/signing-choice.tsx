import type { GitKeyFormat } from '../../../contract/index.ts';

export function SigningChoice({
  value,
  onChange,
  name,
  disabled = false,
}: {
  readonly value: GitKeyFormat;
  readonly onChange: (value: GitKeyFormat) => void;
  readonly name: string;
  readonly disabled?: boolean;
}) {
  return (
    <fieldset className="m-0 flex flex-wrap gap-x-4 gap-y-1 border-0 p-0" disabled={disabled}>
      <legend className="mb-2 text-cell font-semibold text-fg">Commit signing</legend>
      {(['ssh', 'gpg'] as const).map(format => (
        // No border of its own: this sits inside a bordered panel, and one level of surface is the rule.
        <label key={format} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-cell text-fg">
          <input type="radio" name={name} value={format} checked={value === format} onChange={() => onChange(format)} />
          {format === 'ssh' ? 'SSH' : 'GPG'}
        </label>
      ))}
    </fieldset>
  );
}
