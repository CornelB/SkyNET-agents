// OpenCode is the harness; each provider behind it is its own backend, so routing, billing, limits
// and tiers stay per provider.
//   provider: OpenCode's provider id; the job runs `<provider>/<model>`.
//   label:    the provider's name in `opencode auth list`, which prints one line per provider whose
//             key OpenCode sees, environment keys included, and never a key value.
//   roles:    the models setup saves (`--<backend>-<role>-model`). A null default means no default:
//             the role is unset until setup is given a model.
// Defaults: free-tier picks (openrouter.ai, Oct 2026): best Intelligence Index score, the coding agent
// model, a small fast model for classification, and the free router for a rate-limited job's one retry.
export const opencodeStatus = (found) => (found.installed ? (found.keySet ? "opencode, key set" : "opencode, no key") : "opencode missing");

export default Object.freeze({
  name: "opencode-openrouter",
  harness: "opencode",
  models: "exact",
  billing: "free",
  provider: "openrouter",
  label: "OpenRouter",
  roles: Object.freeze({
    reasoning: "thinkingmachines/inkling-small:free",
    coding: "poolside/laguna-s-2.1:free",
    decision: "nvidia/nemotron-3.5-lightning:free",
    fallback: "openrouter/free"
  }),
  status: opencodeStatus
});
