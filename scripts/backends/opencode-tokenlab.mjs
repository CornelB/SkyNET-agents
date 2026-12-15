import { opencodeStatus } from "./opencode-openrouter.mjs";

// Token Lab has no default models and no fallback: its rate limit counts per account, so another
// model on the same key gets the same answer. Fields: see opencode-openrouter.mjs.
export default Object.freeze({
  name: "opencode-tokenlab",
  harness: "opencode",
  models: "exact",
  billing: "free",
  provider: "amd-tokenlab",
  label: "AMD Token Lab",
  roles: Object.freeze({ reasoning: null, coding: null }),
  status: opencodeStatus
});
