---
name: job-result
description: Show the output of a finished SkyNET job.
disable-model-invocation: true
---

Resolve the plugin root two directories above this skill. Run `node <plugin-root>/scripts/skynet.mjs result` in the repository where the jobs were started, using the arguments supplied by the user. Use the job ID supplied by the user. Report the CLI output verbatim.
