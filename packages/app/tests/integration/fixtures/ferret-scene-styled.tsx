/**
 * The ferret scene WITH the app's real stylesheet. `ferret-asks-scene.tsx` imports no CSS (its other cases only read DOM text
 * and tab-bar boxes), so on its own every side panel is `display: block`, stacked under the one before, and a panel's box is
 * just its content's height: a number that says nothing about the real layout. The cases that measure a panel's box (an
 * instance-tab switch) load this entry instead: same app, same fake machine, the real styles.
 */
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import './ferret-asks-scene.tsx';
