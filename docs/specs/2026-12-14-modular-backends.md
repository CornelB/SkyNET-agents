# Modular backends

Applies to SkyNET-agents: `scripts/skynet.mjs`, `scripts/lib/` (`backends.mjs`, `config.mjs`, `opencode.mjs`, `router.mjs`, `tiers.mjs`), new `scripts/lib/registry.mjs`, `scripts/lib/harnesses/`, `scripts/backends/`, `commands/setup.md`, `README.md`, `docs/reference/configuration.md`, new `docs/how-to/add-a-backend.md`, `tests/`.

## Problem

A backend is described in many places. To add one, a developer edits all of them:

| Concern | Where it is today | Specific to |
|---------|-------------------|-------------|
| Name and order in a funnel group | `BACKENDS` in `router.mjs` | all |
| Usage source and counted windows | `PROVIDERS`, `countedWindows` in `router.mjs` | agy (`antigravity`), codex (`5h`, `week`) |
| Detection | `detectBackends` in `config.mjs` | one probe block per CLI |
| Setup status line, default billing, model flags | `setup`, `DEFAULT_BILLING` in `skynet.mjs`; `OPENCODE_MODEL_FLAGS` | each backend |
| Built-in tier map | `DEFAULT_TIERS` in `tiers.mjs` | codex, agy |
| How a tier entry becomes a model | `resolveTier`, `tierResolver` | codex (family, list file), agy (family, `agy models`, effort in slug), OpenCode (exact id), ollama (model and tier from the environment) |
| Funnel entry rule | `funnel` in `router.mjs` | OpenCode providers need a tier map |
| Availability | `assessBackend` in `router.mjs` | ollama (model, selector, GPU), agy (read-only shell) |
| Command line | `buildInvocation` in `backends.mjs` | codex, codex `--oss`, agy, opencode |
| Step before launch | `worker` in `skynet.mjs` | ollama (context window) |
| Role models and rate-limit fallback | `modelFor`, `worker` | OpenCode providers |

Common to all backends, and not changed by this spec: the config entry (`enabled`, `billing`, `tiers`, `maxParallel`, `window`, `models`), the funnel by billing kind, the quota rules, the prompt, the job record and state, `runBackend`, worktrees, time limits, `status`, `result`, `cancel`, `wait`.

A user cannot add a backend at all: the names are a fixed list in plugin code.

## Goal

One definition describes one backend. Built-in definitions ship with the plugin. A user adds a definition in their own configuration folder, and the plugin routes to it, with no change to plugin code. Every backend, built in or not, goes through the same code path. The five existing backends keep their behaviour, names, config keys, flags and status lines, and every existing test passes unchanged.

## Two parts: harness and backend

skynet does not talk to a model. It starts an agent program that does (codex, agy, opencode). An OpenAI-compatible endpoint is a model server, not an agent, so a backend for it still runs through an agent program.

- **Harness**: how one agent program is run. Code, in `scripts/lib/harnesses/<name>.mjs`, one file per program: `codex`, `agy`, `opencode`. It builds the command line from a job and a backend definition, lists the program's models, and states its facts: the job shell can write or not, the effort is part of a model slug or not.
- **Backend**: a definition that names a harness and gives it parameters.

## User definition

One JSON file. Data only. A key that is not in this table makes the file invalid.

| Field | Required | Meaning |
|-------|----------|---------|
| `endpoint` | yes | Base URL of an OpenAI-compatible server, with its path prefix: `http://<host>:<port>/v1`. |
| `tiers` | yes | Per tier, a list of model names as the server knows them. They run as written: no version resolution, no effort. |
| `contextWindow` | yes | Tokens of context the server gives the model. The harness compacts by it. No value is guessed: without it opencode asks for more output tokens than a small context holds. |
| `harness` | no | `opencode` or `codex`. Absent: `opencode` when it is installed, else `codex`. Resolved once, when the job starts, and saved in the job. |
| `billing` | no | Billing kind used when setup is given none: `local`, `free`, `subscription`, `per-token`. Absent: `local`. |
| `maxParallel` | no | Default job limit. Absent: 1 for `local`, else 2, as for every backend. |
| `apiKeyEnv` | no | Name of the environment variable that holds the server's key. The harness reads it; skynet never reads or stores the key. Absent: no key is sent. |
| `startSeconds` | no | Seconds a job waits for `GET <endpoint>/models` to answer before the backend is skipped, for a server that starts on its first connection. Absent: no wait. `setup` never waits. |

The server must offer the API of the harness: `POST <endpoint>/chat/completions` for opencode, `POST <endpoint>/responses` for codex. A job on a server without it fails with the harness's error line as its summary.

- opencode runs `-m skynet/<model>` with the per-job configuration naming provider `skynet` (`@ai-sdk/openai-compatible`, the endpoint, the model with its context limit) next to the job permissions.
- codex runs with an empty `CODEX_HOME`, `-c model_provider=skynet` and a `model_providers.skynet` entry (`base_url`, `wire_api="responses"`, `env_key` when `apiKeyEnv` is set), `-m <model>`, `model_context_window` and the 3/4 compact limit. Not `--oss`: that mode needs an Ollama server.

## Built-in definitions

`scripts/backends/<name>.mjs`, one file per backend: `codex`, `agy`, `opencode-openrouter`, `opencode-tokenlab`, `ollama`. Same shape as a user definition, plus what data cannot say:

| Field or hook | Used by |
|---------------|---------|
| `tiers` as families (`models: "family"`) | codex, agy |
| `usage`: provider name, counted windows | codex, agy |
| `provider`, `label`, `roles` (role models with defaults, setup flags `--<name>-<role>-model`) | OpenCode providers |
| `modelEnv`, `tierEnv`: model and tier from the environment; `--map` is refused | ollama |
| `facts()`: selector answer, GPU reading | ollama |
| `contextWindow(model, server)` | ollama |
| `status(found)`: the detection part of the setup line | all |

ollama has no `endpoint`: its server stays the selector's answer, and it stays on `codex --oss`.

## Where definitions live

- User: `$XDG_CONFIG_HOME/skynet/backends/<name>.json`, next to `config.json`. The file name is the backend name. The plugin never writes there, and a plugin update does not touch it.
- Name: lower-case letters, digits and `-`, starting with a letter. Refused: the name of a built-in backend, `claude`, `self`, `openrouter`, `codexbar`.
- An invalid file is skipped with one line on stderr of `setup`, `route` and `delegate`: `skynet: backend <file>: <reason>`. The other backends still work.
- `config.json` keeps its shape. `backends.<name>` holds the same keys for a user backend as for a built-in one. A tier in `config.json` replaces that tier of the definition.

## Enabled and priority

Both are user settings in `config.json`, per backend, for built-in and user backends alike.

- `backends.<name>.enabled`: default `false`, as today.
- `backends.<name>.priority`: an integer, default `1`. Inside one billing group of a funnel the lower number is asked first. Equal numbers keep today's order: built-in backends in their list order, then user backends by name; in the subscription group, most room first. With no `priority` saved, every funnel is the same as today.
- `setup --priority <backend>=<n|first|last>`, repeatable, writes it for the named backend only. `first` saves one less than the lowest priority of the other backends, `last` one more than the highest.
- `/skynet:setup` asks, for each backend it finds, whether it is enabled and whether it goes first or last.

## Server and availability

- skynet uses a server that runs. It does not start or stop one.
- Probe: `GET <endpoint>/models`, 2 seconds at most. Any HTTP answer means the server runs.
- `setup` prints one line per user backend: `<name> endpoint up|down, <state>`.
- Routing probes only when the walk reaches the backend, after the tier, limit and quota rules. No answer: `<name> skipped, endpoint down`. `--backend <name>` keeps this rule.
- A user backend has no GPU check and does not raise the hand-off level.
- A backend whose models are exact names (a user backend, an OpenCode provider) is in a funnel only with a tier map, from its definition or from `config.json`.

## One code path

`scripts/lib/registry.mjs` loads built-in and user definitions into one list of the same shape. Routing, tier resolution, the command line, setup and the worker read the definition and the harness; no branch tests a backend name. The functions that tests and other code import today (`buildInvocation`, `route`, `handoffLevel`, `resolveTier`, `tierMap`, `DEFAULT_TIERS`, `detectBackends`, `BACKENDS`, `OPENCODE_PROVIDERS`) keep their names and signatures; they work on the built-in definitions unless they are given others.

Kept as they are: the `openrouter` to `opencode-openrouter` rename in `loadConfig`, the `--agy-window` flag, the `codexbar` line of `setup`.

## Worked example: a local llama.cpp server

`~/.config/skynet/backends/<name>.json`, from the template in `docs/how-to/add-a-backend.md`:

```json
{
  "endpoint": "http://127.0.0.1:<port>/v1",
  "tiers": { "<tier>": ["<model name the server serves>"] },
  "contextWindow": <tokens>
}
```

Then `setup --enable ...,<name> --priority <name>=first`. A write job at `<tier>` or lower asks `<name>` first in the `local` group; `delegate --backend <name>` forces it.

## Tests (node, fake programs, a fake server on 127.0.0.1)

- Every existing test passes unchanged.
- Registry: a valid file loads; a file that is not JSON, has an unknown key, lacks a required field or has a refused name is skipped with its reason, and the others load.
- Command line: a user backend on opencode and on codex carries the endpoint, the model and the context window.
- CLI: a definition in a temp `XDG_CONFIG_HOME` shows in `setup`, is enabled, is picked by `route` in its billing group, and `delegate --backend <name>` runs the fake harness with the definition's endpoint and model. With `opencode` absent from `PATH` the fake `codex` runs.
- An endpoint that does not answer: skipped with `endpoint down`; a forced job is refused with no job.
- Priority: of two enabled backends in one billing group the lower number is picked; `first` and `last` save the numbers above; a setup run without `--priority` saves none.

## Not in this spec

SkyNET-review seats. New harnesses. Starting or stopping a server. A GPU check for user backends.
