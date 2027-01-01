/**
 * The line that keeps a new computer connected, below the one that adds it. It stands there once the person said whose yes the computer takes:
 * a worker that is started for commands and knows nobody's yes has nothing to offer and never connects. The lines for anything else are folded
 * away, and the one for `browser` says what it means: the owner's own browser identities open pages there without a yes.
 */
export function KeepConnected({
  commands,
}: {
  /** `asked`: the question about commands stands below and is open. `not-here`: this machine has nothing that asks it. */
  readonly commands: 'yes' | 'asked' | 'not-here';
}) {
  return (
    <div className="grid min-w-0" data-machine-keep="">
      <p className="m-0 text-ui text-muted">
        {commands === 'yes' ? (
          <>
            Then keep it connected with <code>fyw install --offer terminal</code>.
          </>
        ) : commands === 'asked' ? (
          'First answer the question about commands below. Then your line stands here.'
        ) : (
          'Then keep it connected with the line for what it is for.'
        )}
      </p>
      <details open={commands === 'not-here'}>
        <summary className="min-h-[44px] cursor-pointer py-2 text-ui text-muted">
          {commands === 'not-here' ? 'What it is for' : 'Something else'}
        </summary>
        <ul className="m-0 grid min-w-0 list-disc gap-1 pl-5 text-ui text-muted">
          <li>
            Android phones and emulators there: <code>fyw install --offer android</code>
          </li>
          <li>
            Your own browser profiles there: <code>fyw install --offer browser</code>. Pages then open on that computer
            without asking you.
          </li>
        </ul>
      </details>
    </div>
  );
}
