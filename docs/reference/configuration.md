# Configuration

skynet reads one machine-local file: `$XDG_CONFIG_HOME/skynet/config.json`, default `~/.config/skynet/config.json`, mode `0600`. `/skynet:setup` writes it. It is never part of the repo.

```json
{
  "backends": {
    "codex":  { "enabled": true,  "billing": "subscription", "maxParallel": 2,
                "tiers": { "<tier>": ["<family>@<effort>", "<family>"] } },
    "agy":    { "enabled": true,  "billing": "subscription", "window": "Gemini Models" },
    "opencode-openrouter": {
      "enabled": false,
      "billing": "free",
      "models": { "reasoning": "<model id>", "coding": "<model id>", "decision": "<model id>", "fallback": "<model id>" }
    },
    "opencode-tokenlab": {
      "enabled": false,
      "billing": "free",
      "models": { "reasoning": "<model id>", "coding": "<model id>" }
    },
    "ollama": { "enabled": true,  "billing": "local" }
  }
}
```

| Key | Values | Default | Meaning |
|-----|--------|---------|---------|
| `backends.<name>.enabled` | `true`, `false` | `false` | A backend that is not enabled is never picked. Setup enables only the backends named in `--enable`. Keep the OpenCode providers off on a free tier: free models share a small daily request cap, and one job spends many requests. |
| `backends.<name>.billing` | `subscription`, `per-token`, `local`, `free` | `subscription`; `local` for ollama; `free` for the OpenCode providers | `per-token` backends rank after ollama. |
| `backends.opencode-openrouter.models.reasoning` | an openrouter.ai model id | `thinkingmachines/inkling-small:free` | Model for read jobs. |
| `backends.opencode-openrouter.models.coding` | an openrouter.ai model id | `poolside/laguna-s-2.1:free` | Model for write jobs. |
| `backends.opencode-openrouter.models.decision` | an openrouter.ai model id | `nvidia/nemotron-3.5-lightning:free` | Small, fast classifier model. Saved only; no job uses it yet. |
| `backends.opencode-openrouter.models.fallback` | an openrouter.ai model id | `openrouter/free` | A job that fails with a rate limit (`429`, "rate limit") retries once on this model. The free router picks a random free model per request. |
| `backends.opencode-tokenlab.models.reasoning` | an AMD Token Lab model id, as `opencode models` lists it after `amd-tokenlab/` | none | Model for read jobs. A job without one is refused (`opencode-tokenlab model not configured`). |
| `backends.opencode-tokenlab.models.coding` | an AMD Token Lab model id | none | Model for write jobs. Token Lab has no fallback: its rate limit counts per account, so another model gets the same answer. |
| `backends.agy.window` | a codexbar window name | none: every agy window | The Antigravity usage window that counts for routing. |
| `backends.<name>.tiers` | per tier (`haiku`, `sonnet`, `opus`, `fable`), an ordered list of `<family>` or `<family>@<effort>` | built in for codex and agy | Which model serves which tier; see [Tiers](#tiers). `setup --map` writes it. |
| `backends.<name>.priority` | an integer | `1` | The order inside one billing kind of a funnel: the lower number is asked first. Equal numbers keep the built-in order, then your own backends by name; among `subscription` backends, most room first. `setup --priority <backend>=<n\|first\|last>` writes it: `first` saves one less than the lowest priority of the other backends, `last` one more than the highest. |
| `backends.<name>.maxParallel` | a positive integer | `1` for `local` billing, else `2` | Jobs of this backend that may run at once, counted in every workspace. A backend at its limit is skipped; there is no queue. `setup --max-parallel` writes it. |

| `timeoutMinutes` | minutes | `60` | A job still running after this is killed and recorded as failed (`timed out`). `delegate --timeout-s` overrides it per job. |

Backend names: `codex`, `agy`, `opencode-openrouter`, `opencode-tokenlab`, `ollama`, and the name of each of [your own backends](#your-own-backends). A config saved before the OpenCode providers had these names keeps working: its `openrouter` entry loads as `opencode-openrouter`, and the next setup saves it under that name.

Delegation treats every worker as offline: a task that needs a remote host or service (ssh, HTTP, a package install, a git fetch or push), an MCP server, a connector, the browser or the session's credentials stays with Claude. Codex, Ollama and agy shells have no network. An OpenCode job has network but no sandbox, and its provider can log prompts, so it gets no remote work either.

Codex and Ollama jobs run in the codex sandbox (`-s read-only` or `workspace-write`, network off by default), so their shell has no network; codex itself still reaches the model, and for Ollama that is the local server, or the server `OLLAMA_SELECTOR` picks: `ssh` fails with "Could not resolve hostname" and a permission error on `/etc/ssh/ssh_config.d/*`, so a remote log read comes back as an access failure, not as "nothing matched". Fetch remote data into a local file first. A job is registered under the directory it was started from; `wait`, `result`, `status` and `cancel` run from another directory do not see it ("No job found").

Every write job gets a scratch dir, `$TMPDIR/skynet-job-<job id>` (`/tmp` when `TMPDIR` is unset), created before the worker starts. The prompt every backend receives tells the worker to put helper scripts, test harnesses and other scratch files there, never in the work tree, and to change only the files the brief asks for. Codex `workspace-write` includes the temp dir, agy's write settings allow `write_file(*)` (its sandbox shell still cannot write anywhere), and the OpenCode job config allows `$TMPDIR/skynet-job-*` and no other path outside the tree. skynet does not delete scratch dirs; `/tmp` clears them on reboot.

Ollama jobs run codex with its own empty `CODEX_HOME` (`<job state root>/codex-oss-home`), so the user's codex config, MCP servers, skills and `AGENTS.md` do not reach the local model.

agy jobs run `agy --sandbox --settings <file>`. The file is this plugin's own: `scripts/agy-settings-read.json` for read jobs, `scripts/agy-settings-write.json` for write jobs. It replaces the permissions in `~/.gemini/antigravity-cli/settings.json` for that run only; the project, and the model when no tier map names one, still come from that file, which skynet never writes. Read jobs may only read files; writes, shell, URL reads, MCP and leaving the sandbox are denied. Write jobs may read, write and run shell commands with `--mode accept-edits`; URL reads and MCP are denied, and a request to leave the sandbox ends the job (a `deny` rule for `unsandboxed` would also deny every sandboxed shell command). The sandbox shell is read-only and has no network, so builds and tests that write files fail: start those jobs with `--needs-shell`, which skips agy. agy's `search_web` tool cannot be turned off.

OpenCode is the harness for two providers, each its own backend: `opencode-openrouter` runs `-m openrouter/<model>` and `opencode-tokenlab` runs `-m amd-tokenlab/<model>`. Jobs run `opencode run --standalone --auto`, with `--agent build` for write and `--agent plan` for read. `opencode` reads the provider key from the environment: `OPENROUTER_API_KEY`, `AMD_TOKENLAB_API_KEY`. Setup reports `key set` when `opencode auth list` names the provider; it never reads the key. Each job sets `OPENCODE_CONFIG_CONTENT` to deny reads of `.env` files, paths outside the job's tree other than the job scratch dirs (`$TMPDIR/skynet-job-*`, below), and questions. Free endpoints can log prompts, so the brief and the files the model reads leave the machine. opencode has no sandbox: a write job runs shell commands as the user. A write job's fallback retry starts from the tree the first attempt left, partial edits included.

A provider that stays busy (HTTP 5xx, "at capacity") or rate-limited is retried by opencode for about 90 seconds; then the job fails with opencode's last error line as its summary, for example `Error: The model is at capacity. Please try again later.`

## Your own backends

A JSON file in `$XDG_CONFIG_HOME/skynet/backends/` (default `~/.config/skynet/backends/`) adds a backend for an OpenAI-compatible server: `<name>.json` is backend `<name>`. How to write one: [Add your own backend](../how-to/add-a-backend.md). The plugin never writes in that folder.

| Field | Required | Values | Default |
|-------|----------|--------|---------|
| `endpoint` | yes | `http://<host>:<port>/<path prefix>` | |
| `tiers` | yes | per tier, a list of model names, run as written | |
| `contextWindow` | yes | tokens, a positive integer | |
| `harness` | no | `opencode`, `codex` | `opencode` when it is installed, else `codex`; decided when the job starts |
| `billing` | no | `local`, `free`, `subscription`, `per-token` | `local` |
| `maxParallel` | no | a positive integer | `1` for `local`, else `2` |
| `apiKeyEnv` | no | the name of an environment variable | no key is sent |
| `startSeconds` | no | seconds, a positive integer | routing does not wait |

- A file with another key, without a required field, with a value that is not valid, or with a name that is not allowed is not used. `setup`, `route` and `delegate` print `skynet: backend <file>: <reason>` on stderr; the other backends still work. Not allowed as a name: a built-in backend name, `claude`, `self`, `openrouter`, `codexbar`.
- `backends.<name>` in `config.json` has the same keys as for a built-in backend. A saved `billing` or `maxParallel` replaces the one in the file, and a saved tier replaces that tier of the file.
- On `opencode` the job runs `-m skynet/<model>`, with the endpoint as provider `skynet` of the job configuration, next to the job permissions of every OpenCode job. opencode calls `<endpoint>/chat/completions`.
- On `codex` the job runs with the empty `CODEX_HOME` of Ollama jobs, the endpoint as model provider `skynet` (`-c model_providers.skynet.*`), `model_context_window` and a compact limit at 3/4 of it. codex calls `<endpoint>/responses`.
- skynet does not start or stop the server. `setup` shows `endpoint up` or `endpoint down`: any HTTP answer to `GET <endpoint>/models` in 2 seconds counts as up.
- It has no usage source, so it is never skipped on quota, and no GPU check. It does not change the hand-off level.

## Environment

| Variable | Meaning |
|----------|---------|
| `CLAUDE_PLUGIN_DATA` | Job state root. Default: `<tmpdir>/skynet`. |
| `CLAUDE_SCRATCHPAD` | Where `--parallel` worktrees go. Default: the system temp dir. |
| `OLLAMA_CODING_MODEL` | An `ollama list` name. The model that ollama jobs run (`codex exec --oss --local-provider ollama -c model_provider=ollama -m <model>`) and that the GPU-idle `ollama ps` check looks for. Required for ollama jobs. Set it in the `env` block of Claude Code `settings.json`. |
| `OLLAMA_CODING_MODEL_TIER` | The tier of `OLLAMA_CODING_MODEL`: `haiku`, `sonnet`, `opus` or `fable`. Ollama takes jobs of that tier and of every tier below it. Unset: ollama takes no job (`ollama skipped, no tier declared`). |
| `OLLAMA_SELECTOR` | Optional. The absolute path of an executable that picks the Ollama server for each ollama job; see [Ollama selector](#ollama-selector). Set it in the `env` block of Claude Code `settings.json`. Unset: the default server. |
| `SKYNET_SESSION_ID` | When set, `status`, `result` and `cancel` without a job id see only this session's jobs. |

## Tiers

A job asks for a tier: `haiku`, `sonnet`, `opus` or `fable`, in rising order. `delegate --tier` is required.

- codex and agy have a built-in map, by family:

  | Backend | haiku | sonnet | opus | fable |
  |---------|-------|--------|------|-------|
  | codex | `luna` | `terra` | `sol` | `astra@high` |
  | agy | `hydrogen@medium` | `hydrogen@high` | `neon@xhigh` | `neon@xhigh`, `carbon@high` |

- A tier in `backends.<name>.tiers` replaces that tier of the built-in map; the other tiers stay built in. `setup --map <backend>:<tier>=` with no entry removes the saved tier.
- A backend serves a job when its map has an entry for the job's tier or for a higher one; the lowest such tier is used.
- When the backend lists no model of a built-in family, its CLI's own model runs (`model unmapped` in its status). When it lists no model of a saved family, the backend does not serve the tier (`<backend> no <tier> model`).
- Ollama serves the tier `OLLAMA_CODING_MODEL_TIER` declares and every tier below it.
- One of your own backends serves the tiers its file names, with exact model names; a tier in `backends.<name>.tiers` replaces that tier of the file.
- An OpenCode provider is in a funnel only with a `tiers` key; its entries are exact model ids. Without one it runs only by `--backend <name>`, on `models.coding` or `models.reasoning`. Both are `free` by default; in the free group `opencode-openrouter` comes before `opencode-tokenlab`.

An entry names a family, not a version. codex and agy entries resolve at run time to the newest version the backend lists:

| Backend | List | Effort |
|---------|------|--------|
| codex | `models[].slug` of `$CODEX_HOME/models_cache.json` (default `~/.codex`), without hidden models | passed as `-c model_reasoning_effort=<effort>`; optional |
| agy | `agy models`, 10 seconds at most | the last part of the slug; an entry must name it |

A slug is split on `-`; the part that is a number (`6`, `6.2`) is its version, and the family must appear as consecutive parts. Entries of a tier are tried in order. When the list cannot be read, the slug the entry last resolved to runs (kept in `<state root>/resolved-models.json`), else the CLI's own model; the status says `model list unreadable`.

## Routing

A job walks the funnel of its role and takes the first step that is enabled, serves the tier and is not skipped. The kind of a backend is its `billing`. Backends of one kind are asked by `priority`, the lower number first.

| Role | Order |
|------|-------|
| `write` | local, free, subscription (most room first), calling session, per-token |
| `read` | free, subscription (most room first), calling session, per-token |
| `advisor` | calling session at `fable`, calling session at `opus`, subscription, per-token |

The calling session is `claude` in Claude Code (`CLAUDECODE` set) and `self` elsewhere. When it is picked, `delegate` starts no job, prints `→ claude <tier> (...)` and exits 4: the caller runs the piece. When every step of `write` or `read` is skipped, the calling session is the answer.

A step is skipped by the first of these that holds:

| # | Applies to | Skipped when | Status |
|---|-----------|--------------|--------|
| 1 | a backend | named in `--not` | `<backend> excluded` |
| 2 | ollama | `OLLAMA_CODING_MODEL` unset | `ollama skipped, no model set` |
| 3 | a backend | it does not serve the tier | `<backend> no <tier> model`, `ollama skipped, no tier declared` |
| 4 | a backend | `--needs-shell`, and its job shell cannot write (agy) | `<backend> shell read-only` |
| 5 | a backend | it has `maxParallel` jobs running | `<backend> at limit (<n> running)` |
| 6 | subscription | a counted window is full | `<backend> <window> <n>% full until <reset>` |
| 7 | a backend with an `endpoint` | the server does not answer | `<backend> skipped, endpoint down` |
| 8 | ollama, `OLLAMA_SELECTOR` set | the selector refuses | `ollama skipped, <reason>` |
| 9 | ollama, no selector | the amdgpu card is not idle | `ollama local, <gpu>, busy` |
| 10 | calling session | Claude's `week` or `5h` window is full | `claude <window> <n>%` |
| 11 | calling session at tier T | a Claude window named `<T> only` is above 80% | `claude <window> <n>%` |

- Full: a window of 300 minutes or less at 90% or more; any other window above 80%.
- Counted windows: `5h` and `week` for codex; for another backend the window `backends.<name>.window` names, else all of them.
- Usage that cannot be read skips nothing (`<backend> usage unknown`). A per-token backend is never skipped on quota.
- GPU idle: the amdgpu card with the most VRAM under 20% busy with under half its VRAM in use, or `ollama ps` lists `OLLAMA_CODING_MODEL`. A machine without an amdgpu card has no reading, and ollama is available.
- `--backend <name>` forces one backend. It skips the enabled flag and rules 1, 6 and 9, and keeps rules 2, 3, 4, 5, 7 and 8.

Hand-off level: how much of the current task leaves the session. `route` without flags prints it.

| Source | Level |
|--------|-------|
| Claude week below 70% | what was named |
| Claude week 70% or more | any part a worker can do alone |
| Claude week 90% or more | everything but orchestration and diff review |
| ollama idle, or its selector answers | at least "any part a worker can do alone" |
| a subscription backend that is not full has a weekly window at 80% or less | at least "any part a worker can do alone" |
| a subscription backend that is not full has a weekly window with more than 30% left that resets within 2 days | everything but orchestration and diff review |

The highest level wins. Design: [the spec](../specs/2026-11-22-tiered-funnels.md).

## Ollama selector

`OLLAMA_SELECTOR` lets a machine run more than one Ollama server and send each model to the server that runs it well. The model stays `OLLAMA_CODING_MODEL`; the selector only names the server. The same variable drives the review-board `codex-oss` seat (role `review`). Full contract: [the spec](../specs/2026-11-20-ollama-selector.md).

- Call: `$OLLAMA_SELECTOR coding <model>`, stdin empty, 10 seconds at most. It runs on every `route` and auto-routed `delegate` while ollama is enabled, and on `delegate --backend ollama`, so it must be quick and must not load, unload or pull models.
- Answer: print `host:port` (or `http://host:port`) to run there; print nothing for the default server; exit non-zero to keep the job off Ollama, with the reason on the last stderr line.
- With a server, codex gets `CODEX_OSS_BASE_URL=http://host:port/v1` and skynet's own `ollama` calls get `OLLAMA_HOST`. A server that cannot `ollama show` the model is a refusal.
- Any answer other than a refusal counts as an idle GPU for routing.
- The selector is the user's file, outside this plugin: plugin updates do not touch it.

```bash
#!/usr/bin/env bash
# ollama-select <role> <model>: print the server for this model; print nothing for the default server; exit 1 to skip Ollama.
case "$2" in
  *-big*) echo 127.0.0.1:11435 ;;
esac
```
