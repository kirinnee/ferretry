/** The Rules side tab and the chosen agenda item share the same rule boxes and actions. */
import { RulesBoxes, type RulesBoxesProps } from './rules-boxes.tsx';

export function RulesPanel(props: Omit<RulesBoxesProps, 'item'>) {
  return <RulesBoxes key={props.ferret} {...props} />;
}
