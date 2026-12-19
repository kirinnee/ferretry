/** The events Logins publishes: a sign-in finished, one login changed, a model catalog changed. */
import { LoginChanged, LoginSignedIn, ModelsChanged } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  data: {
    publishes: [LoginSignedIn, LoginChanged, ModelsChanged],
  },
});
