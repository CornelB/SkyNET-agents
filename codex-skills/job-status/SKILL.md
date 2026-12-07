---
name: job-status
description: List SkyNET jobs in the current repository.
disable-model-invocation: true
---

Resolve the plugin root two directories above this skill. Run `node <plugin-root>/scripts/skynet.mjs status` in the repository where the jobs were started, using the arguments supplied by the user. Accept an optional job ID and `--all`. Report the CLI output verbatim.
