import { clipText } from '../../../contract/v2/text.ts';
import { MAX_AGENDA_ASK_OPTION_DETAIL_LENGTH } from '../../../contract/snapshot/agenda.ts';

interface Option {
  readonly label: string;
  readonly description?: string | undefined;
}

/**
 * The options of a raised choice with their words. The CLI sends each option's words as `optionDetails` (`--option "Label: words"`,
 * `--option-detail`), which the store never kept, so the page showed bare labels. Words an option already carries win; the rest come
 * from `optionDetails` by label (exact, edge spaces ignored: 'US' and 'us' are two options), as one line cut to the option description's length.
 */
export function describedOptions(
  options: readonly Option[],
  details: readonly { readonly label: string; readonly detail: string }[] | undefined,
): Option[] {
  const words = new Map((details ?? []).map(each => [each.label.trim(), each.detail]));
  return options.map(option => {
    const own = option.description;
    const given = words.get(option.label.trim());
    if (own !== undefined || given === undefined) return { ...option };
    const line = given.replaceAll(/\s+/gu, ' ').trim();
    return {
      ...option,
      description:
        line.length > MAX_AGENDA_ASK_OPTION_DETAIL_LENGTH
          ? `${clipText(line, MAX_AGENDA_ASK_OPTION_DETAIL_LENGTH - 1).trimEnd()}…`
          : line,
    };
  });
}
