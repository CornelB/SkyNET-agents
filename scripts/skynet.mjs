#!/usr/bin/env node
// skynet CLI: setup, route, delegate, worker, status, result, cancel. Every line it prints is one item.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "./lib/args.mjs";
import { buildInvocation, jobScratchDir } from "./lib/backends.mjs";
import { configPath, detectBackends, loadConfig, saveConfig } from "./lib/config.mjs";
import { readStdinIfPiped } from "./lib/fs.mjs";
import { buildStatusSnapshot, formatElapsedDuration, readStoredJob, resolveCancelableJob, resolveResultJob } from "./lib/job-control.mjs";
import { gpuIdle } from "./lib/gpu.mjs";
import { runCommand } from "./lib/process.mjs";
import { HARNESSES, loadDefinitions, probeEndpoint, withDefinitionDefaults } from "./lib/registry.mjs";
import { handoffLevel, route } from "./lib/router.mjs";
import { ensureStateDir, generateJobId, resolveJobLogFile, resolveJobsDir, resolveStateDir, upsertJob, writeJobFile } from "./lib/state.mjs";
import { TIERS, parseEntry, resolveTier, tierIndex, tierMap } from "./lib/tiers.mjs";
import { appendLogLine, createJobRecord, nowIso, runTrackedJob } from "./lib/tracked-jobs.mjs";
import { readUsage } from "./lib/usage.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";
import { createWorkerTree, finishWorkerTree } from "./lib/worktree.mjs";

const SELF = fileURLToPath(import.meta.url);
// Every backend skynet knows: the built-in definitions, then the user's own (lib/registry.mjs).
const { definitions: DEFINITIONS, problems: DEFINITION_PROBLEMS } = loadDefinitions();
const BACKENDS = DEFINITIONS.map((def) => def.name);
const definitionOf = (name) => DEFINITIONS.find((def) => def.name === name);
// Every setup flag that names a role model: --opencode-openrouter-coding-model and so on.
const MODEL_FLAGS = DEFINITIONS.flatMap((def) => Object.keys(def.roles ?? {}).map((role) => `${def.name}-${role}-model`));
// A user's backend file that cannot be used is named once, and the other backends still work.
const reportDefinitionProblems = () => DEFINITION_PROBLEMS.forEach((problem) => process.stderr.write(`skynet: ${problem}\n`));
const RATE_LIMITED = /\b429\b|rate[ -]?limit/i;
// The calling session is "claude" in Claude Code and "self" anywhere else.
const inClaude = () => Boolean(process.env.CLAUDECODE);
// The model of a job no tier map gave one: the environment's model for a backend that takes it from
// there (skynet saves none), else the role model (write jobs the coding model, read jobs the
// reasoning model), else the one saved model.
const modelFor = (config, backend, mode) => {
  const cfg = config.backends[backend];
  const def = definitionOf(backend);
  if (def.modelEnv) return process.env[def.modelEnv] || undefined;
  return cfg?.models ? cfg.models[mode === "write" ? "coding" : "reasoning"] : cfg?.model;
};
const DEFAULT_TIMEOUT_S = 3600;
const ACTIVE = new Set(["queued", "running"]);
const ROLES = ["write", "read", "advisor"];
const TIER_USAGE = `--tier ${TIERS.join("|")}`;
// delegate's exit code when the funnel ends on the calling session: no job, the caller runs the piece.
const EXIT_CALLER = 4;

class UsageError extends Error {}

const print = (line) => process.stdout.write(`${line}\n`);
// Empty codex home for ollama and endpoint jobs, shared by all workspaces; codex fills it on first run.
const ossHome = () => {
  const dir = path.join(path.dirname(resolveStateDir(process.cwd())), "codex-oss-home");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const binaryInstalled = (command) => {
  const result = runCommand(command, ["--version"]);
  return !result.error && result.status === 0;
};
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const signalGroup = (pid, signal) => {
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
};

function patchJob(workspaceRoot, id, patch) {
  upsertJob(workspaceRoot, { id, ...patch });
  writeJobFile(workspaceRoot, id, { ...(readStoredJob(workspaceRoot, id) ?? {}), id, ...patch });
}

// A running job whose worker process is gone is failed; record it so it stops showing as running.
function settle(workspaceRoot, job) {
  if (ACTIVE.has(job.status) && job.pid && !isAlive(Number(job.pid))) {
    if (job.backendPid) signalGroup(Number(job.backendPid), "SIGKILL");
    const patch = { status: "failed", summary: "worker gone", pid: null, completedAt: nowIso() };
    patchJob(workspaceRoot, job.id, patch);
    return { ...job, ...patch };
  }
  return job;
}

const presentModels = (models) => Object.fromEntries(Object.entries(models).filter(([, id]) => id));
const list = (value) => (value ? String(value).split(",").map((s) => s.trim()).filter(Boolean) : []);

// --map <backend>:<tier>=<entry>[,<entry>...] -> [backend, tier, entries]. An empty list removes the tier.
function parseMap(value) {
  const match = /^([a-z][a-z0-9-]*):([a-z]+)=(.*)$/i.exec(value);
  if (!match) {
    throw new UsageError(`--map needs <backend>:<tier>=<family>[@<effort>][,...], got ${value}`);
  }
  const [, backend, tierName, rest] = match;
  const def = definitionOf(backend);
  if (!def || def.tierEnv) {
    throw new UsageError(def ? `${backend} takes its tier from ${def.tierEnv}` : `unknown backend ${backend}`);
  }
  const tier = parseTier(tierName, `--map needs a tier: ${TIERS.join(", ")}`);
  const entries = list(rest);
  // A slug that ends in its effort (agy): an entry without one can never resolve.
  const bare = HARNESSES[def.harness]?.effortInSlug ? entries.find((entry) => !parseEntry(entry).effort) : undefined;
  if (bare) {
    throw new UsageError(`${backend} entry ${bare} needs an effort: ${bare}@<effort>`);
  }
  return [backend, tier, entries];
}

function parseMaxParallel(value) {
  const [backend, count] = value.split("=");
  if (!BACKENDS.includes(backend) || !(Number.isInteger(Number(count)) && Number(count) > 0)) {
    throw new UsageError(`--max-parallel needs <backend>=<n>, got ${value}`);
  }
  return [backend, Number(count)];
}

// --priority <backend>=<n|first|last> -> [backend, n | "first" | "last"]
function parsePriority(value) {
  const [backend, rank] = value.split("=");
  if (!BACKENDS.includes(backend) || !(rank === "first" || rank === "last" || /^-?\d+$/.test(rank ?? ""))) {
    throw new UsageError(`--priority needs <backend>=<n|first|last>, got ${value}`);
  }
  return [backend, rank === "first" || rank === "last" ? rank : Number(rank)];
}

function setup(options) {
  const maps = (options.map ?? []).map(parseMap);
  const limits = (options["max-parallel"] ?? []).map(parseMaxParallel);
  const priorities = (options.priority ?? []).map(parsePriority);
  reportDefinitionProblems();
  if (!options.enable && !maps.length && !limits.length && !priorities.length) {
    const found = detectBackends();
    const config = loadConfig();
    const cfg = config.backends;
    const resolve = tierResolver(config);
    const roles = (models) => (models ? ` ${Object.entries(models).map(([role, id]) => `${role}=${id}`).join(" ")}` : "");
    // Each mapped tier with what it runs today: `sonnet=<entries> → <slug>`.
    const tiers = (name) => {
      const map = tierMap(name, cfg[name], definitionOf(name));
      if (!map) return "";
      const shown = TIERS.filter((tier) => map[tier]?.length).map((tier) => {
        const resolved = resolve(name, tier);
        const origin = cfg[name]?.tiers?.[tier] ? "" : definitionOf(name).user ? " (definition)" : " (built in)";
        return `${tier}=${map[tier].join(",")}${origin} → ${resolved.serves ? resolved.model ?? "own model" : "no model"}`;
      });
      return shown.length ? ` tiers: ${shown.join("; ")}` : "";
    };
    const limit = (name) => (cfg[name]?.maxParallel ? ` maxParallel=${cfg[name].maxParallel}` : "");
    const rank = (name) => (Number.isFinite(cfg[name]?.priority) ? ` priority=${cfg[name].priority}` : "");
    const state = (name) => (cfg[name] ? `${cfg[name].enabled ? "enabled" : "disabled"} ${cfg[name].billing ?? ""}${roles(cfg[name].models)}${tiers(name)}${limit(name)}${rank(name)}`.trim() : "not configured");
    // One line per backend: what was found (the program and its sign-in, or the server), then what is saved.
    for (const def of DEFINITIONS) {
      const name = def.name;
      const detected = def.endpoint ? `endpoint ${probeEndpoint(def) ? "up" : "down"}` : def.status(found[name]);
      // A backend with role models that is not saved yet shows the models setup would save.
      const defaults = def.roles && !cfg[name] ? presentModels(def.roles) : null;
      const unset = defaults && `not configured, ${Object.keys(defaults).length ? `defaults${roles(defaults)}` : "no default models"}`;
      print(`${name} ${detected}, ${unset || state(name)}`);
    }
    print(`codexbar ${found.codexbar.installed ? "installed" : "missing"}`);
    return 0;
  }
  // setup merges: a key it does not set keeps its saved value (tier maps, limits, anything hand-set).
  const config = loadConfig();
  const backends = config.backends;
  if (options.enable) {
    const enabled = list(options.enable);
    const unknown = enabled.filter((name) => !BACKENDS.includes(name));
    if (unknown.length) {
      throw new UsageError(`unknown backend: ${unknown.join(", ")}`);
    }
    const billing = Object.fromEntries(list(options.billing).map((pair) => pair.split("=")));
    for (const name of BACKENDS) {
      backends[name] = { ...backends[name], enabled: enabled.includes(name), billing: billing[name] ?? definitionOf(name).billing ?? "subscription" };
    }
    // A role keeps a flag's model, else the saved one, else the default; a role with none is left out.
    for (const def of DEFINITIONS.filter((item) => item.roles)) {
      const name = def.name;
      const saved = backends[name].models ?? {};
      backends[name].models = presentModels(Object.fromEntries(Object.entries(def.roles).map(([role, id]) => [role, options[`${name}-${role}-model`] ?? saved[role] ?? id])));
    }
    if (options["agy-window"]) backends.agy.window = options["agy-window"];
  }
  for (const [name, tier, entries] of maps) {
    backends[name] = { ...backends[name], tiers: { ...backends[name]?.tiers } };
    if (entries.length) {
      backends[name].tiers[tier] = entries;
    } else {
      delete backends[name].tiers[tier];
    }
  }
  for (const [name, count] of limits) {
    backends[name] = { ...backends[name], maxParallel: count };
  }
  // first: one less than the lowest priority of the other backends; last: one more than the highest.
  for (const [name, rank] of priorities) {
    const others = BACKENDS.filter((other) => other !== name).map((other) => (Number.isFinite(backends[other]?.priority) ? backends[other].priority : 1));
    const value = rank === "first" ? Math.min(...others) - 1 : rank === "last" ? Math.max(...others) + 1 : rank;
    backends[name] = { ...backends[name], priority: value };
  }
  saveConfig({ ...config, backends });
  print(`saved ${configPath()}`);
  return 0;
}

// State root shared by every workspace: job state dirs, the ollama codex home, the resolved-model file.
const stateRoot = () => path.dirname(resolveStateDir(process.cwd()));
const savedModelsFile = () => path.join(stateRoot(), "resolved-models.json");
function loadSavedModels() {
  try {
    return JSON.parse(fs.readFileSync(savedModelsFile(), "utf8"));
  } catch {
    return {};
  }
}
// The last slug an entry resolved to: what runs when the backend's model list cannot be read.
function saveResolvedModel(key, model) {
  const saved = loadSavedModels();
  if (saved[key] === model) return;
  fs.mkdirSync(stateRoot(), { recursive: true });
  fs.writeFileSync(savedModelsFile(), `${JSON.stringify({ ...saved, [key]: model }, null, 2)}\n`);
}

// resolve(backend, tier) for the router. A backend's model list is read once, and only when a walk reaches it.
function tierResolver(config) {
  const lists = {};
  const saved = loadSavedModels();
  const listSlugs = (backend) => {
    if (!(backend in lists)) {
      const def = definitionOf(backend);
      lists[backend] = def?.models === "family" ? HARNESSES[def.harness].listModels() : null;
    }
    return lists[backend];
  };
  return (backend, tier) => resolveTier(backend, config.backends[backend] ?? {}, tier, { listSlugs, saved, definition: definitionOf(backend) });
}

// Live jobs per backend, in every workspace under the state root. A job whose worker is gone is settled first.
function runningJobs() {
  const counts = {};
  let dirs = [];
  try {
    dirs = fs.readdirSync(stateRoot(), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return counts;
  }
  for (const dir of dirs) {
    let jobs = [];
    try {
      jobs = JSON.parse(fs.readFileSync(path.join(stateRoot(), dir.name, "state.json"), "utf8")).jobs ?? [];
    } catch {
      continue;
    }
    for (const job of jobs) {
      if (!ACTIVE.has(job.status) || !job.workspaceRoot) continue;
      if (ACTIVE.has(settle(job.workspaceRoot, job).status)) {
        counts[job.backend] = (counts[job.backend] ?? 0) + 1;
      }
    }
  }
  return counts;
}

// What routing may ask each backend (router.mjs assessBackend): the definition's own facts, and for
// a backend with an endpoint whether its server answers (it has startSeconds to do so). Read only when a walk gets that far.
const backendFacts = () => Object.fromEntries(DEFINITIONS.map((def) =>
  [def.name, def.facts ? def.facts() : def.endpoint ? { probe: () => probeEndpoint(def, { wait: true }) } : {}]));

function parseTier(value, usage) {
  if (tierIndex(value ?? "") < 0) {
    throw new UsageError(usage);
  }
  return TIERS[tierIndex(value)];
}

// Is a local server free to take work? Asked only of an enabled backend whose definition can tell
// (a selector or a GPU reading). A selector answer replaces the GPU read: the selector judges
// whether its server is free.
function localServerIdle(config) {
  return DEFINITIONS.some((def) => {
    if (!def.facts || !config.backends[def.name]?.enabled) return false;
    const fact = def.facts();
    const selection = fact.select?.();
    if (selection) return !selection.refused;
    const gpu = fact.readGpu?.();
    return gpu !== undefined && gpuIdle(gpu);
  });
}

// Without --role: the hand-off level only. With it: the pick for that role and tier, then the level. Starts nothing.
async function routeCommand(options) {
  reportDefinitionProblems();
  const usage = await readUsage();
  const config = withDefinitionDefaults(loadConfig(), DEFINITIONS);
  const handoff = () => handoffLevel(usage, { ollamaIdle: localServerIdle(config), config, definitions: DEFINITIONS }).line;
  if (!options.role) {
    print(handoff());
    return 0;
  }
  if (!ROLES.includes(options.role)) {
    throw new UsageError(`route needs --role ${ROLES.join("|")}`);
  }
  const tier = options.role === "advisor" ? "fable" : parseTier(options.tier, `route --role ${options.role} needs ${TIER_USAGE}`);
  const picked = route({
    role: options.role,
    tier,
    usage,
    config,
    inClaude: inClaude(),
    needsShell: Boolean(options["needs-shell"]),
    not: list(options.not),
    running: runningJobs(),
    facts: backendFacts(),
    resolve: tierResolver(config),
    definitions: DEFINITIONS
  });
  print(picked.line);
  print(handoff());
  return picked.step ? 0 : 1;
}

// The one prompt every backend gets: the codex harness reads it from the prompt file, agy and opencode take it as an argument.
function composePrompt(brief, { mode, paths, scratchDir }) {
  const parts = [brief.trim()];
  if (paths.length) parts.push(`Scope: work only in ${paths.join(", ")}.`);
  if (mode === "read") {
    parts.push("Do not edit files.");
  } else {
    parts.push("Do not commit. Leave your changes uncommitted.");
    parts.push(`Put helper scripts, test harnesses and other scratch files in ${scratchDir}, never in the work tree. Change only the files this task asks for.`);
  }
  parts.push("End with a summary of at most 5 lines.");
  return parts.join("\n\n");
}

async function delegate(options, positionals) {
  if (options.mode !== "write" && options.mode !== "read") {
    throw new UsageError("delegate needs --mode write|read");
  }
  const brief = positionals.join(" ") || readStdinIfPiped();
  if (!brief.trim()) {
    throw new UsageError("delegate needs a brief after --");
  }
  const tier = parseTier(options.tier, `delegate needs ${TIER_USAGE}`);
  const forced = options.backend ?? null;
  if (forced && !BACKENDS.includes(forced)) {
    throw new UsageError(`unknown backend ${forced}`);
  }
  reportDefinitionProblems();
  const cwd = process.cwd();
  const config = withDefinitionDefaults(loadConfig(), DEFINITIONS);
  // An override skips the quota rules, so it reads no usage; it keeps the tier map, the selector and the limit.
  const picked = route({
    role: options.mode,
    tier,
    usage: forced ? [] : await readUsage(),
    config,
    inClaude: inClaude(),
    needsShell: Boolean(options["needs-shell"]),
    not: list(options.not),
    forced,
    running: runningJobs(),
    facts: backendFacts(),
    resolve: tierResolver(config),
    definitions: DEFINITIONS
  });
  if (!picked.step) {
    if (forced) {
      process.stderr.write(`${picked.line.replace(/^no backend: /, "")}\n`);
    } else {
      print(picked.line);
    }
    return 1;
  }
  if (!picked.backend) {
    // The calling session runs this piece itself, at the tier the line names.
    print(picked.line);
    return EXIT_CALLER;
  }
  const backend = picked.backend;
  const definition = definitionOf(backend);
  // A definition that names no harness runs on opencode when it is installed, else on codex. Decided here, kept in the job.
  const harness = definition.harness ?? (binaryInstalled("opencode") ? "opencode" : "codex");
  // No mapped model: the environment's model, a role model, or the CLI's own (modelFor).
  const model = picked.model ?? modelFor(config, backend, options.mode) ?? null;
  const effort = picked.effort ?? null;
  const reason = forced ? `→ ${backend} ${model ?? "own model"} (override)` : picked.line;
  const ollamaHost = picked.ollamaHost ?? null;

  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const id = generateJobId("dlg");
  ensureStateDir(workspaceRoot);
  const jobsDir = resolveJobsDir(workspaceRoot);
  const promptFile = path.join(jobsDir, `${id}.prompt.md`);
  const outFile = path.join(jobsDir, `${id}.out.md`);
  const scratchDir = jobScratchDir(id);
  const prompt = composePrompt(brief, { mode: options.mode, paths: list(options.paths), scratchDir });
  // Fail before creating anything when the invocation cannot be built (e.g. a backend that needs a model has none).
  buildInvocation(backend, { definition, harness, mode: options.mode, cwd: workspaceRoot, promptFile, outFile, prompt, model, effort, ossHome: ossHome() });
  if (picked.key && picked.model && !picked.note) {
    saveResolvedModel(picked.key, picked.model);
  }
  const timeoutS = Number(options["timeout-s"] ?? (config.timeoutMinutes ? config.timeoutMinutes * 60 : DEFAULT_TIMEOUT_S));
  if (!(timeoutS > 0)) {
    throw new UsageError("--timeout-s must be a positive number");
  }
  const tree = options.parallel
    ? createWorkerTree({ repo: workspaceRoot, backend, scratchDir: process.env.CLAUDE_SCRATCHPAD || os.tmpdir(), jobId: id })
    : null;
  fs.writeFileSync(promptFile, prompt);
  if (options.mode === "write") {
    fs.mkdirSync(scratchDir, { recursive: true });
  }

  const job = createJobRecord({
    id,
    backend,
    mode: options.mode,
    status: "queued",
    title: brief.trim().split("\n")[0].slice(0, 80),
    workspaceRoot,
    cwd: tree?.path ?? workspaceRoot,
    promptFile,
    outFile,
    tier,
    model,
    effort,
    ollamaHost,
    ...(definition.harness ? {} : { harness }),
    fallbackModel: config.backends[backend]?.models?.fallback ?? null,
    timeoutS,
    tree,
    logFile: resolveJobLogFile(workspaceRoot, id)
  });
  writeJobFile(workspaceRoot, id, job);
  upsertJob(workspaceRoot, job);

  print(`${id} ${reason}`);
  if (options.wait) {
    await worker(id, workspaceRoot);
    result([id]);
    return readStoredJob(workspaceRoot, id)?.status === "completed" ? 0 : 1;
  }
  const child = spawn(process.execPath, [SELF, "worker", id], { cwd: workspaceRoot, detached: true, stdio: "ignore", env: process.env });
  // The pid makes a worker that dies before it starts the job visible, so it cannot hold a slot of the parallel limit.
  if (child.pid) patchJob(workspaceRoot, id, { pid: child.pid });
  child.unref();
  return 0;
}

// The backend gets its own process group so cancel and timeout can kill it and its children.
function runBackend(invocation, { cwd, logFile, timeoutS, onSpawn }) {
  return new Promise((resolve) => {
    const stdin = invocation.stdinFile ? fs.openSync(invocation.stdinFile, "r") : "ignore";
    const stdout = fs.openSync(invocation.stdoutFile ?? logFile, invocation.stdoutFile ? "w" : "a");
    let lastErr = "";
    let timedOut = false;
    const child = spawn(invocation.cmd, invocation.args, { cwd, stdio: [stdin, stdout, "pipe"], detached: true, env: { ...process.env, ...invocation.env } });
    if (child.pid) onSpawn(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup(child.pid, "SIGTERM");
      setTimeout(() => signalGroup(child.pid, "SIGKILL"), 5000).unref();
    }, timeoutS * 1000);
    child.stderr.on("data", (chunk) => {
      fs.appendFileSync(logFile, chunk);
      // Color codes are stripped: opencode prints its final `Error: <message>` in color, and that line becomes the job summary.
      const lines = String(chunk).replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length) lastErr = lines.at(-1);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 127, lastErr: error.message });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) resolve({ code: 124, lastErr: `timed out after ${timeoutS}s` });
      else resolve({ code: code ?? 1, lastErr: lastErr || (signal ? `killed by ${signal}` : "") });
    });
  });
}

async function worker(id, workspaceRoot = process.cwd()) {
  const job = readStoredJob(workspaceRoot, id);
  if (!job) {
    throw new UsageError(`no job ${id}`);
  }
  const definition = definitionOf(job.backend);
  if (!definition) {
    throw new UsageError(`unknown backend ${job.backend}`);
  }
  const prompt = fs.readFileSync(job.promptFile, "utf8");
  // The context the server gives the model: a number the definition states, or what its server says.
  const contextWindow = typeof definition.contextWindow === "function"
    ? (job.model ? definition.contextWindow(job.model, job.ollamaHost) : undefined)
    : definition.contextWindow;
  const attempt = (model) =>
    runBackend(buildInvocation(job.backend, { definition, harness: job.harness ?? definition.harness, mode: job.mode, cwd: job.cwd, promptFile: job.promptFile, outFile: job.outFile, prompt, model, effort: job.effort, ossHome: ossHome(), contextWindow, ollamaHost: job.ollamaHost }), {
      cwd: job.cwd,
      logFile: job.logFile,
      timeoutS: job.timeoutS ?? DEFAULT_TIMEOUT_S,
      onSpawn: (backendPid) => patchJob(workspaceRoot, id, { backendPid })
    });
  appendLogLine(job.logFile, `starting ${job.backend}`);
  await runTrackedJob(job, async () => {
    let { code, lastErr } = await attempt(job.model);
    // A rate-limited model gets one retry on the fallback. A write job's retry starts from the tree the
    // first attempt left, partial edits included.
    const output = () => `${fs.readFileSync(job.logFile, "utf8")}${fs.existsSync(job.outFile) ? fs.readFileSync(job.outFile, "utf8") : ""}`;
    const stopped = () => readStoredJob(workspaceRoot, id)?.status === "cancelled";
    if (code !== 0 && job.fallbackModel && job.fallbackModel !== job.model && !stopped() && RATE_LIMITED.test(output())) {
      appendLogLine(job.logFile, `${job.model} rate limited, retrying on ${job.fallbackModel}`);
      patchJob(workspaceRoot, id, { model: job.fallbackModel });
      ({ code, lastErr } = await attempt(job.fallbackModel));
    }
    let summary = code === 0 ? null : lastErr || `exit ${code}`;
    const cancelled = stopped();
    if (!cancelled && code !== 0 && job.tree) {
      summary = `${summary}, worktree kept at ${job.tree.path}`;
    }
    if (!cancelled && code === 0 && job.tree) {
      const finished = finishWorkerTree({ repo: workspaceRoot, backend: job.backend, ...job.tree });
      summary = finished.line;
      patchJob(workspaceRoot, id, { merge: finished.state });
    }
    return { exitStatus: code, summary, rendered: null, payload: null };
  }, { logFile: job.logFile });
  return 0;
}

// Write jobs carry their branch and merge state: merged, conflict, pending (not merged yet, or kept), none (main tree).
function statusLine(job) {
  const elapsed = formatElapsedDuration(job.startedAt ?? job.createdAt, job.completedAt ?? null);
  const merge = job.mode !== "write" ? null : job.tree ? `branch=${job.tree.branch} merge=${job.merge ?? "pending"}` : "merge=none";
  const title = job.title ? `"${job.title}"` : null;
  return [job.id, job.backend, job.mode, job.status, elapsed, merge, title, job.summary ?? job.errorMessage].filter(Boolean).join(" ");
}

function status(options, positionals) {
  const snapshot = buildStatusSnapshot(process.cwd(), { reference: positionals[0], all: options.all });
  const jobs = snapshot.jobs.map((job) => settle(snapshot.workspaceRoot, job));
  if (options.json) {
    print(JSON.stringify(jobs.length === 1 ? readStoredJob(resolveWorkspaceRoot(process.cwd()), jobs[0].id) ?? jobs[0] : jobs));
    return 0;
  }
  if (!jobs.length) {
    print("no jobs");
  }
  jobs.forEach((job) => print(statusLine(job)));
  return 0;
}

function result(positionals) {
  printResult(resolveResultJob(process.cwd(), positionals[0]).job);
  return 0;
}

function cancel(positionals) {
  const { workspaceRoot, job } = resolveCancelableJob(process.cwd(), positionals[0]);
  const stored = readStoredJob(workspaceRoot, job.id) ?? job;
  patchJob(workspaceRoot, job.id, { status: "cancelled", pid: null, completedAt: nowIso() });
  if (stored.backendPid) signalGroup(Number(stored.backendPid), "SIGTERM");
  if (stored.pid && Number(stored.pid) !== process.pid) {
    try {
      process.kill(Number(stored.pid), "SIGTERM");
    } catch {
      // already gone
    }
  }
  print(`${job.id} cancelled${stored.tree ? `, worktree kept at ${stored.tree.path}` : ""}`);
  return 0;
}

function printResult(job) {
  const output = fs.existsSync(job.outFile ?? "") ? fs.readFileSync(job.outFile, "utf8") : "";
  if (output) {
    process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
  }
  print(statusLine(job));
}

// Waits for one or more jobs and prints each one's output and status line as it ends.
// --any returns after the first ends. Exit 0 all completed, 1 any failed or cancelled, 3 any still running.
async function waitFor(options, positionals) {
  if (!positionals.length) {
    throw new UsageError("wait needs one or more job ids");
  }
  const workspaceRoot = resolveWorkspaceRoot(process.cwd());
  const ids = positionals.map((reference) => buildStatusSnapshot(workspaceRoot, { reference }).jobs[0].id);
  const deadline = Date.now() + Number(options["timeout-s"] ?? 540) * 1000;
  // The state list, not the job file, carries summary and merge state.
  const load = (id) => settle(workspaceRoot, buildStatusSnapshot(workspaceRoot, { reference: id }).jobs[0]);
  const pending = new Set(ids);
  const ended = [];
  for (;;) {
    for (const id of pending) {
      const job = load(id);
      if (!ACTIVE.has(job.status)) {
        printResult(job);
        pending.delete(id);
        ended.push(job);
      }
    }
    if (!pending.size || (options.any && ended.length) || Date.now() >= deadline) {
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  pending.forEach((id) => print(statusLine(load(id))));
  return pending.size ? 3 : ended.every((job) => job.status === "completed") ? 0 : 1;
}

async function main(argv) {
  const [command, ...rest] = argv;
  const { options, positionals } = parseArgs(rest, {
    valueOptions: ["mode", "paths", "backend", "enable", "billing", ...MODEL_FLAGS, "agy-window", "timeout-s", "tier", "role", "not"],
    listOptions: ["map", "max-parallel", "priority"],
    booleanOptions: ["parallel", "wait", "json", "all", "any", "needs-shell"]
  });
  switch (command) {
    case "setup": return setup(options);
    case "route": return routeCommand(options);
    case "delegate": return delegate(options, positionals);
    case "worker": return worker(positionals[0]);
    case "status": return status(options, positionals);
    case "result": return result(positionals);
    case "cancel": return cancel(positionals);
    case "wait": return waitFor(options, positionals);
    default: throw new UsageError("usage: skynet setup|route|delegate|status|wait|result|cancel");
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`skynet: ${error.message}\n`);
    process.exit(error instanceof UsageError ? 2 : 1);
  }
);
