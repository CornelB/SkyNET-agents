---
name: skynet
description: Set up delegation backends, plan parallel work, orchestrate repository workers, delegate tasks, inspect job status or results, cancel jobs, check usage, summarize git history, read logs or look up facts through the SkyNET plugin in Codex.
---

Resolve the plugin root as two directories above this skill's directory. Read the matching source file below in full, then follow it with the Codex adaptations below. Paths are relative to the plugin root.

| Request | Source instructions |
| --- | --- |
| Detect backends and configure billing or enabled providers | `codex-skills/setup/SKILL.md` |
| Plan and execute delegated work | `codex-skills/workflow/SKILL.md` |
| Orchestrate a feature across repositories | `codex-skills/orchestrate/SKILL.md` |
| Delegate a task | `codex-skills/delegate/SKILL.md` |
| Inspect jobs | `codex-skills/job-status/SKILL.md` |
| Read job results | `codex-skills/job-result/SKILL.md` |
| Cancel a job | `codex-skills/job-cancel/SKILL.md` |
| Check provider usage | `skills/usage/SKILL.md` |
| Act as the delegation agent | `agents/delegate.md` |
| Summarize git history or diffs | `agents/git-summarizer.md` |
| Extract relevant errors from logs | `agents/log-reader.md` |
| Look up a fact with sources | `agents/web-lookup.md` |

## Codex adaptations

Treat the user's requested operation and task as `$ARGUMENTS`. Replace `${CLAUDE_PLUGIN_ROOT}` in source instructions with the resolved plugin root before running commands. Resolve source-relative paths from that root, including the usage script.

Use Codex file, shell, web, tool-discovery and agent tools for the corresponding Claude tools. Tool allowlists in source frontmatter describe intended access; the active Codex permissions remain authoritative. Ask setup questions through the available user-input tool or conversation, preserving the user's provider and billing choices.

For in-session workers, use fresh Codex agents with bounded briefs and the source's access constraints. Use available Codex models and effort settings and report the actual choices. The tier names remain valid arguments to the SkyNET CLI. They are not Codex agent model IDs. External workers follow the CLI's funnels, tier map, usage and permission rules. A delegate exit of 4 with `→ self <tier>` means no external job started. Run the piece in this session or with a Codex subagent when applicable. When using the CLI's `route` output, treat its Claude quota signal as backend guidance and use Codex usage information for decisions about this session.

Pass multiline briefs on standard input, for example by redirecting from a brief file. Run `wait --any` through the shell's background session and poll its session ID. Keep the same repository working directory for start, wait and result. Preserve the source's job tracking, exit-code handling, result checks, offline-worker restrictions and read-only requirements for git summaries, log reading and factual lookups.
