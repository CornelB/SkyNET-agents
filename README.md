# skynet

A Claude Code plugin that delegates work to Codex, Antigravity (`agy`), OpenCode (OpenRouter, AMD Token Lab), local Ollama, or a model server of your own. It picks the backend from live usage (codexbar) and the machine's billing setup, so Claude and Codex quota lasts longer. Workers edit the tree directly and keep their own scratch files in a per-job temp dir (`$TMPDIR/skynet-job-<job id>`), so only the files a brief asks for change; the lead reviews the diff.

## Needs

- `node` 22+, `python3`, `git`
- [`codexbar`](https://github.com/steipete/CodexBar) for usage
- one or more of `codex`, `agy`, `opencode`, `ollama`. Ollama runs through `codex exec --oss`, so it needs `codex` too. OpenRouter (`opencode-openrouter`) and AMD Token Lab (`opencode-tokenlab`) run through `opencode run` and need `OPENROUTER_API_KEY` or `AMD_TOKENLAB_API_KEY`; Token Lab also needs its models named at setup.

## Install

```bash
claude plugin marketplace add CornelB/SkyNET-marketplace
```

```bash
claude plugin install SkyNET-agents@SkyNET-marketplace
```

Then run `/skynet:setup`.

## Use

| Command | Does |
|---------|------|
| `/skynet:setup` | Detect backends, save which may be used and how each is paid. |
| `/skynet:workflow <task>` | Plan a fan-out: each piece goes to you, a Claude subagent (model and effort set) or an external worker. |
| `/skynet:orchestrate <feature>` | Make this session the orchestrator of a feature built by worker sessions, one lane per repository: scope gate, worker briefs, five-line reports, state file. |
| `/skynet:delegate <task>` | Route, brief and start one or more jobs. |
| `/skynet:job-status [job]` | One line per job: backend, mode, status, branch and merge state for write jobs, title. A running job whose worker died shows as failed. |
| `/skynet:job-result [job]` | Show a finished job's output. |
| `/skynet:job-cancel [job]` | Stop a running job. |
| skill `skynet:usage` | Usage lines from codexbar. |
| agent `skynet:delegate` | The same delegation as a subagent type. |
| agent `skynet:git-summarizer` | Summarizes long git logs and diffs. Read-only, haiku. |
| agent `skynet:log-reader` | Returns only the relevant errors from a long log. Read-only, haiku. |
| agent `skynet:web-lookup` | Answers one factual question from the web, with sources. Haiku. |

Configuration and routing rules: [docs/reference/configuration.md](docs/reference/configuration.md).

## Your own backend

A server with an OpenAI-compatible API (llama.cpp `llama-server`, for example) becomes a backend with one JSON file in `~/.config/skynet/backends/`: its address, its models per tier and its context size. The job runs through `opencode` or `codex`. No plugin file changes: [docs/how-to/add-a-backend.md](docs/how-to/add-a-backend.md).

## Tiers

A job asks for a tier (`delegate --tier`), named after the Claude families. Each backend serves a tier with a model family, and skynet runs the newest version of that family the backend lists. The map below is built in, so a new install needs no setup for it; `setup --map` replaces a tier for one backend.

|                  | Haiku | Sonnet | Opus | Fable |
|------------------|-------|--------|------|-------|
| Claude           | Haiku | Sonnet | Opus | Fable |
| OpenAI (`codex`) | Luna  | Terra  | Sol  | Astra |
| Google (`agy`)   | Hydrogen | Hydrogen | Neon | Neon, then Carbon |
| OpenRouter       | -     | -      | -    | -     |
| AMD Token Lab    | -     | -      | -    | -     |
| Ollama           | -     | -      | -    | -     |

Ollama and OpenCode provider models vary per setup. Ollama serves the tier `OLLAMA_CODING_MODEL_TIER` declares, and every tier below it. An OpenCode provider joins a funnel only with a saved map. A backend of your own serves the tiers its file names.

A backend serves a job when it has a model of the job's tier or a higher one.

## Funnels

Each job walks the funnel of its role and takes the first step that serves its tier and is not skipped. A step is skipped when its weekly window is above 80% or its 5h window is at 90% or more; a per-token backend is never skipped on quota. A backend that already runs its limit of jobs (two by default, one for a local backend) is skipped too. Backends of one billing kind are asked in the order of their `priority` (`setup --priority`), the lower number first. When the Claude subagent step is the answer, skynet starts no job and the session runs the piece itself.

```mermaid
flowchart LR
  subgraph write
    direction LR
    W1[local backend] --> W2[subscription backend] --> W3[Claude subagent] --> W4[per-token backend]
  end
  subgraph read
    direction LR
    R1[subscription backend] --> R2[Claude subagent] --> R3[per-token backend]
  end
  subgraph advisor
    direction LR
    A1[Claude Fable] --> A2[Claude Opus] --> A3[subscription backend] --> A4[per-token backend]
  end
```

- A local backend takes write jobs only, when its server is free.
- A write job that must run builds or tests skips a backend whose shell is read-only.
- The advisor asks for the Fable tier; Claude Fable is skipped when its own weekly window is above 80%.

Every rule and status line: [docs/reference/configuration.md](docs/reference/configuration.md). Design: [docs/specs/2026-11-22-tiered-funnels.md](docs/specs/2026-11-22-tiered-funnels.md).

## License

MIT. Parts of `scripts/lib/` derive from [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) (Apache-2.0); see [NOTICE](NOTICE).
