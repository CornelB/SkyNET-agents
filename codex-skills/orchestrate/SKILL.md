---
name: orchestrate
description: Coordinate work across repositories or environments in Codex.
---

Read `commands/orchestrate.md` for scope, orders, state, worker briefs, gates and verification. Apply these Codex substitutions to both the orchestrator and its briefs.

- Use Codex collaboration agents for lanes within this chat. Assign explicit repository ownership and pass absolute paths and access prerequisites in each brief. Start idle agents on new orders with `followup_task` and use `send_message` for active agents. Use completion notifications or `wait_agent` instead of Claude idle subscriptions, watchers and `/loop`.
- When the user explicitly requests separate Codex chats, resolve their projects with `list_projects`, create them with `create_thread`, and record their returned thread and host IDs. Use `wait_threads` for progress and `read_thread` for history. Send follow-ups only with direct user authorization. If a lane needs a follow-up that cannot be sent, keep its order in the state file and report the blocker.
- Record the actual agent or thread ID per lane. On resume, read the orders and snapshot, check live agents or chats, and verify remote heads and PR gates before dispatching. Recreate a missing lane from its compact brief when authorized. Never rely on an idle notice or a worker claim to verify a gate.
- Discover and probe prerequisites with the available Codex tools and CLIs. If a prerequisite is missing, record the blocker and continue independent lanes. If the required worker capability is unavailable, report it.
