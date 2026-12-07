---
description: Detect delegation backends and save which ones skynet may use and how each is paid
allowed-tools: Bash(node:*), AskUserQuestion
---

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/skynet.mjs" setup` and show its lines as they are.
2. Ask in one AskUserQuestion call, only about backends that are installed:
   - which backends skynet may use (multi-select: codex, agy, opencode-openrouter, opencode-tokenlab, ollama). Offer an `opencode-*` backend only when its line in step 1 says `key set`. Leave them unselected unless the user picks them: free models share a small daily request cap, and one delegated job spends many requests;
   - for each chosen cloud backend, how it is paid: `subscription` (plan quota) or `per-token` (API key);
   - for each chosen `opencode-*` backend: how it is paid, `free` or `per-token`. opencode-openrouter's four models (reasoning, coding, decision, fallback) default to free-tier picks that step 1 shows; ask to change them only if the user wants to. opencode-tokenlab has no default models: ask for its reasoning and coding model ids (as `opencode models amd-tokenlab` lists them, without the `amd-tokenlab/` prefix).
   Do not ask about the tier map: codex and agy have one built in, and step 1 shows it with the model each tier runs today. Change a tier only when the user asks, with `--map`, in the user's words.
3. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/skynet.mjs" setup --enable <list> --billing <name=billing,...> [--map <backend>:<tier>=<family>[@<effort>][,<family>...]]... [--max-parallel <backend>=<n>]... [--opencode-openrouter-<reasoning|coding|decision|fallback>-model <id>]... [--opencode-tokenlab-<reasoning|coding>-model <id>]...`. One `--map` per backend and tier. setup keeps every saved key it is not given, so a map survives a later run without `--map`.
   Ollama has no map: its tier is `OLLAMA_CODING_MODEL_TIER` in the `env` block of Claude Code `settings.json`, next to `OLLAMA_CODING_MODEL`. Without it ollama takes no job.
4. Run step 1 again and show its lines. Say nothing else.
