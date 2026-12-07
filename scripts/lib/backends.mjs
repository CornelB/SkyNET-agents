import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runCommand } from "./process.mjs";
import { OPENCODE_PROVIDERS, isOpencode } from "./opencode.mjs";
import { ollamaHostEnv } from "./selector.mjs";

// argv for each backend. Ollama runs through codex --oss so it gets codex's harness and sandbox.
// agy takes the prompt as -p=<text> (it does not read stdin; the = keeps a leading "-" from reading as a flag).
// agy runs with --sandbox (read-only shell, no network) and this plugin's own permissions file per mode
// (--settings replaces the user's agy permissions for that run; the project, and the model when no tier map names one,
// still come from the user's file).
// Read jobs: read files only, the rest denied. Write jobs: read, write and shell; URL reads and MCP denied.
// A tool with no rule ends a headless run with no output, so leaving the sandbox (no rule) ends a write job.
// Never deny unsandboxed(*) in the write file: that rule also denies every sandboxed shell command.
// No --mode plan: it waits for a Proceed click and never does the task.
const AGY_SETTINGS = {
  read: fileURLToPath(new URL("../agy-settings-read.json", import.meta.url)),
  write: fileURLToPath(new URL("../agy-settings-write.json", import.meta.url))
};
// Ollama gets its own empty CODEX_HOME (ossHome): the user's codex config, MCP servers, skills
// and AGENTS.md swamp a local model, which then calls tools that do not exist.
// A write job's scratch files (helper scripts, test harnesses) go here, never in the work tree:
// the prompt names it and delegate creates it. codex workspace-write includes the temp dir, agy write
// settings allow write_file(*), opencode is allowed this prefix only.
const SCRATCH_PREFIX = path.join(os.tmpdir(), "skynet-job-");
export function jobScratchDir(jobId) {
  return `${SCRATCH_PREFIX}${jobId}`;
}

// OpenCode providers (opencode.mjs) run through opencode. A provider may log prompts (free OpenRouter
// endpoints do), so secrets stay out of reach:
// outside the tree only the job scratch dirs are open, not the rest of /tmp (other tools' scratch files).
// The last matching rule wins.
const OPENCODE_JOB_CONFIG = {
  permission: {
    read: { "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" },
    external_directory: { "*": "deny", [`${SCRATCH_PREFIX}*`]: "allow" },
    question: "deny"
  }
};

// The context ollama serves a model with, as stated: its num_ctx parameter, else OLLAMA_CONTEXT_LENGTH;
// never above the trained context length. undefined when nothing states it or ollama cannot show the
// model: ollama's own default depends on VRAM, and a guess passed to codex is worse than none.
// host: the server the selector picked (null or undefined = the default server).
export function ollamaContextWindow(model, { run = runCommand, env = process.env, host } = {}) {
  const result = host ? run("ollama", ["show", model], { env: { ...process.env, ...ollamaHostEnv(host) } }) : run("ollama", ["show", model]);
  if (result.error || result.status !== 0) {
    return undefined;
  }
  const field = (re) => Number((result.stdout ?? "").match(re)?.[1]) || undefined;
  const ctx = field(/^\s*num_ctx\s+(\d+)\s*$/m) ?? (Number(env.OLLAMA_CONTEXT_LENGTH) || undefined);
  const max = field(/^\s*context length\s+(\d+)\s*$/m);
  return ctx && max ? Math.min(ctx, max) : ctx;
}

// contextWindow (ollama): codex assumes 272k for a model it does not know and never compacts before
// ollama rejects the request. With the served window it compacts at 3/4 of it: codex's own 9/10 leaves
// too little room for a step's tool outputs plus the compaction request.
export function buildInvocation(backend, { mode, cwd, promptFile, outFile, prompt, model, effort, ossHome, contextWindow, ollamaHost }) {
  if (backend === "codex" || backend === "ollama") {
    const args = ["exec", "--skip-git-repo-check", "-C", cwd, "-s", mode === "write" ? "workspace-write" : "read-only", "-o", outFile];
    if (backend === "ollama") {
      if (!model) {
        throw new Error("OLLAMA_CODING_MODEL not set");
      }
      if (!ossHome) {
        throw new Error("ollama needs ossHome");
      }
      // model_provider=ollama: --oss alone leaves the turn on the openai provider, and codex 0.166
      // refuses it with modelProviderMismatch, even in an empty CODEX_HOME.
      args.push("--oss", "--local-provider", "ollama", "-c", "model_provider=ollama", "-m", model);
      if (contextWindow) {
        args.push("-c", `model_context_window=${contextWindow}`, "-c", `model_auto_compact_token_limit=${Math.floor((contextWindow * 3) / 4)}`);
      }
      return { cmd: "codex", args: [...args, "-"], stdinFile: promptFile, env: { CODEX_HOME: ossHome, ...ollamaHostEnv(ollamaHost) } };
    }
    // A tier map picks the model and effort; without one the CLI's own config decides.
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${effort}`);
    return { cmd: "codex", args: [...args, "-"], stdinFile: promptFile };
  }
  if (backend === "agy") {
    const write = mode === "write";
    const args = ["--output-format", "text", ...(write ? ["--mode", "accept-edits"] : []), "--print-timeout", "0s", "--sandbox", "--settings", AGY_SETTINGS[write ? "write" : "read"]];
    // The effort is part of an agy slug. Without a model the user's agy settings file decides.
    if (model) args.push("--model", model);
    return { cmd: "agy", args: [...args, `-p=${prompt}`], stdoutFile: outFile };
  }
  if (isOpencode(backend)) {
    if (!model) {
      throw new Error(`${backend} model not configured`);
    }
    // --standalone: a private server that sees this job's cwd and env, not the background service.
    // --auto approves "ask" rules, so the job config denies what must stay local: .env files, paths
    // outside the tree but the job scratch dirs, and questions nobody is there to answer.
    const args = ["run", "--standalone", "-m", `${OPENCODE_PROVIDERS[backend].prefix}/${model}`, "--agent", mode === "write" ? "build" : "plan", "--auto", "--", prompt];
    return { cmd: "opencode", args, stdoutFile: outFile, env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(OPENCODE_JOB_CONFIG) } };
  }
  throw new Error(`unknown backend ${backend}`);
}
