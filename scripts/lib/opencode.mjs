// OpenCode is the harness for these backends; each provider behind it is its own backend, so
// routing, billing, limits and tiers stay per provider. This table is the only place a provider is
// described.
//   prefix: OpenCode's provider id; the job runs `<prefix>/<model>`.
//   label:  the provider's name in `opencode auth list`, which prints one line per provider whose
//           key OpenCode sees, environment keys included, and never a key value.
//   roles:  the models setup saves (`--<backend>-<role>-model`). A null default means no default:
//           the role is unset until setup is given a model.
// OpenRouter defaults: free-tier picks (openrouter.ai, Oct 2026): best Intelligence Index score, the
// coding agent model, a small fast model for classification, and the free router for a rate-limited
// job's one retry. Token Lab has no defaults and no fallback: its rate limit counts per account, so
// another model on the same key gets the same answer.
export const OPENCODE_PROVIDERS = Object.freeze({
  "opencode-openrouter": Object.freeze({
    prefix: "openrouter",
    label: "OpenRouter",
    roles: Object.freeze({
      reasoning: "thinkingmachines/inkling-small:free",
      coding: "poolside/laguna-s-2.1:free",
      decision: "nvidia/nemotron-3.5-lightning:free",
      fallback: "openrouter/free"
    })
  }),
  "opencode-tokenlab": Object.freeze({
    prefix: "amd-tokenlab",
    label: "AMD Token Lab",
    roles: Object.freeze({ reasoning: null, coding: null })
  })
});

export const isOpencode = (backend) => Object.hasOwn(OPENCODE_PROVIDERS, backend);

// Every setup flag that names a provider model: --opencode-openrouter-coding-model and so on.
export const OPENCODE_MODEL_FLAGS = Object.freeze(Object.entries(OPENCODE_PROVIDERS)
  .flatMap(([name, provider]) => Object.keys(provider.roles).map((role) => `${name}-${role}-model`)));
