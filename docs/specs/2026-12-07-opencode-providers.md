# OpenCode providers: OpenRouter and AMD Token Lab

Applies to SkyNET-agents: `scripts/lib/opencode.mjs`, `scripts/skynet.mjs`, `scripts/lib/backends.mjs`, `scripts/lib/config.mjs`, `scripts/lib/router.mjs`, `scripts/lib/tiers.mjs`, `commands/setup.md`, `README.md`, `docs/reference/configuration.md`, the `delegate` agent and command descriptions, `tests/`.

Companion change: SkyNET-review spec `docs/specs/2026-12-07-opencode-seats.md` (tribunal seats per OpenCode provider, same names).

## Problem

The `openrouter` backend was the only one that ran through OpenCode, and its code assumed OpenRouter: the `openrouter/` model prefix in `buildInvocation`, the `/openrouter/i` match in `detectBackends`, the `name !== "openrouter"` funnel rule in `router.mjs`, the exact-id rule in `resolveTier`, the `--openrouter-<role>-model` setup flags. OpenCode also has AMD Token Lab built in (provider `amd-tokenlab`, key `AMD_TOKENLAB_API_KEY`, OpenAI-compatible, a free beta with a small points quota, 30 requests a minute, shared capacity that often answers HTTP 5xx). Adding Token Lab would have meant copying every one of those places.

## Goal

OpenCode is the harness. OpenRouter and Token Lab are two providers behind it, each its own backend, so routing, billing, limits and tiers stay per provider. One code path builds, detects, routes and resolves every OpenCode provider. A provider runs only when setup enables it and it has a model: holding a key turns nothing on.

## Names

`opencode-openrouter` and `opencode-tokenlab`, the same names as the SkyNET-review seats. A saved `backends.openrouter` entry loads as `backends["opencode-openrouter"]` (models, tiers, billing, limit carried over); when both exist, the new one wins and the old one is dropped. Setup flags: `--opencode-<provider>-<role>-model`.

## Provider table

One table in `scripts/lib/opencode.mjs`, the only place a provider is described:

| Backend | OpenCode prefix | `opencode auth list` label | Default billing | Default models |
|---------|-----------------|----------------------------|-----------------|----------------|
| `opencode-openrouter` | `openrouter` | `OpenRouter` | `free` | reasoning, coding, decision, fallback: the existing free-tier picks |
| `opencode-tokenlab` | `amd-tokenlab` | `AMD Token Lab` | `free` | none; roles reasoning and coding only |

`opencode auth list` prints one line per provider whose key it sees, including keys from the environment (verified 2026-12-07: `AMD Token Lab (Global)  AMD_TOKENLAB_API_KEY  environment`, `OpenRouter  OPENROUTER_API_KEY  environment`). It prints no key values.

## Behaviour per provider backend

1. **Invocation.** `opencode run --standalone -m <prefix>/<model> --agent build|plan --auto -- <prompt>` with the existing job config. Missing model: delegate refuses before a job exists, `<backend> model not configured`.
2. **Models.** `backends.<name>.models`: `reasoning` (read jobs), `coding` (write jobs); OpenRouter also `decision` (saved only) and `fallback`. Setup keeps, per role, the flag's model, else the saved one, else the default; a role with none is not saved. The Token Lab models are a setup value with no default.
3. **Detection.** `detectBackends` returns `{ installed, keySet }` per provider, `keySet` from the provider's label in `opencode auth list`. `setup` prints one line per provider; a provider not configured shows its defaults, or `no default models`.
4. **Routing.** A provider backend joins a funnel only with a `tiers` key; without one it runs only by `--backend <name>`. `billing` puts it in a funnel group; in the free group OpenRouter comes before Token Lab.
5. **Tiers.** Entries are exact model ids run as written, no version resolution, no effort.
6. **Fallback.** A job that fails with `429` or "rate limit" retries once on `models.fallback`. Token Lab has none: its rate limit counts per account.
7. **Usage.** No usage source; never skipped on quota.

## Busy provider

A busy shared model answers HTTP 5xx. OpenCode retries for about 90 s, then exits 1 with `Error: <message>` as the last stderr line, in color (verified 2026-12-07 against a fake endpoint, default output format: exit 1 after 90 s, 13 requests). The job fails with that line as its summary; skynet strips color codes from it. A 5xx is not a rate limit, so no fallback retry runs.

## Tests (node, fake `opencode`, no network)

- `buildInvocation("opencode-tokenlab", ...)` builds `-m amd-tokenlab/<model>` with the job config; no model throws.
- `detectBackends` reads each provider's key on its own from one fake `opencode auth list`.
- Config: a saved `openrouter` entry loads as `opencode-openrouter`.
- Setup: Token Lab saves no models until a flag names one; a later setup keeps saved models; the status lists both providers; `--map` takes a hyphenated backend.
- Delegate: a Token Lab job without a model is refused with no job; with one it runs `amd-tokenlab/<model>`; a provider at capacity fails with opencode's message and no color codes.
- Router: unmapped Token Lab is absent from every funnel but can be forced; both mapped providers sit in the free group, OpenRouter first.
- Tiers: Token Lab uses exact ids.

## Release

`chore: release 0.14.0`.
