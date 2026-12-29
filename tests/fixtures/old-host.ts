// A local program from before steps and priorities: it relays to the real one and, as 0.5.0 does,
// keeps a note without either. Chrome starts it in the place of dist/cli.js (see own-chrome.ts).

import { relay } from "./relay.ts";

relay<{ annotation?: { steps?: unknown; priority?: unknown } }>((message) => {
  delete message.annotation?.steps;
  delete message.annotation?.priority;
});
