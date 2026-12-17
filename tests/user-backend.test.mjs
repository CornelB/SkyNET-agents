// A backend that exists only as a file in the user's configuration folder, and the priority setting.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildInvocation } from "../scripts/lib/backends.mjs";
import { BUILTIN, loadDefinitions, parseUserDefinition, probeEndpoint, withDefinitionDefaults } from "../scripts/lib/registry.mjs";
import { route } from "../scripts/lib/router.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "scripts", "skynet.mjs");
const fixtures = path.join(here, "fixtures", "bin");
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

const FILE = { endpoint: "http://127.0.0.1:9/v1", tiers: { sonnet: ["paper-model"] }, contextWindow: 32768 };
const parse = (data, name = "paper") => parseUserDefinition(name, JSON.stringify(data));
const definition = (extra = {}, name = "paper") => parse({ ...FILE, ...extra }, name).definition;

test("a user definition needs an endpoint, a tier map and a context window, and nothing else", () => {
  assert.deepEqual(definition(), { billing: "local", ...FILE, name: "paper", models: "exact", user: true });
  assert.equal(definition({ endpoint: "http://h:1/v1/" }).endpoint, "http://h:1/v1");
  for (const key of ["endpoint", "tiers", "contextWindow"]) {
    const { [key]: _dropped, ...rest } = FILE;
    assert.deepEqual(parse(rest), { problem: `${key} missing` });
  }
  assert.deepEqual(parse({ ...FILE, launch: "server --port 9" }), { problem: "unknown key launch" });
  assert.deepEqual(parseUserDefinition("paper", "{"), { problem: "not valid JSON" });
});

test("a user definition with a value that cannot be used is refused, naming the field", () => {
  const bad = {
    endpoint: "127.0.0.1:9", tiers: { huge: ["m"] }, contextWindow: "32768", harness: "agy",
    billing: "gift", maxParallel: 0, apiKeyEnv: "sk-secret value"
  };
  for (const [key, value] of Object.entries(bad)) {
    assert.deepEqual(parse({ ...FILE, [key]: value }), { problem: `${key} not valid` });
  }
  assert.equal(parse({ ...FILE, tiers: {} }).problem, "tiers not valid");
});

test("a user backend cannot take a built-in or reserved name", () => {
  for (const name of ["codex", "ollama", "opencode-tokenlab", "claude", "self", "openrouter", "codexbar"]) {
    assert.deepEqual(parse(FILE, name), { problem: `${name} is a reserved name` });
  }
  assert.match(parse(FILE, "My_Server").problem, /^name needs/);
});

test("definitions load from the backends folder next to the config; a bad file is skipped and named", () => {
  const env = { XDG_CONFIG_HOME: tmp("skynet-xdg-") };
  assert.deepEqual(loadDefinitions(env), { definitions: [...BUILTIN], problems: [] });
  const dir = path.join(env.XDG_CONFIG_HOME, "skynet", "backends");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "zeta.json"), JSON.stringify(FILE));
  fs.writeFileSync(path.join(dir, "alpha.json"), JSON.stringify(FILE));
  fs.writeFileSync(path.join(dir, "broken.json"), "{");
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a backend");
  const loaded = loadDefinitions(env);
  assert.deepEqual(loaded.definitions.map((def) => def.name), [...BUILTIN.map((def) => def.name), "alpha", "zeta"]);
  assert.deepEqual(loaded.problems, [`backend ${path.join(dir, "broken.json")}: not valid JSON`]);
});

test("a user backend that setup has not saved has its file's billing and limit; a saved value wins", () => {
  const defs = [...BUILTIN, definition({ billing: "free", maxParallel: 3 })];
  assert.deepEqual(withDefinitionDefaults({ backends: { codex: { enabled: true } } }, defs).backends,
    { codex: { enabled: true }, paper: { billing: "free", maxParallel: 3 } });
  assert.deepEqual(withDefinitionDefaults({ backends: { paper: { enabled: true, billing: "per-token" } } }, defs).backends.paper,
    { billing: "per-token", maxParallel: 3, enabled: true });
});

const io = { cwd: "/repo", promptFile: "/jobs/p.md", outFile: "/jobs/out.md", prompt: "do it", mode: "read" };

test("a user backend on opencode gets its endpoint as a provider of the job's configuration", () => {
  const def = definition({ apiKeyEnv: "PAPER_KEY" });
  const inv = buildInvocation("paper", { ...io, definition: def, harness: "opencode", model: "paper-model", contextWindow: 32768 });
  assert.deepEqual(inv.args, ["run", "--standalone", "-m", "skynet/paper-model", "--agent", "plan", "--auto", "--", "do it"]);
  const config = JSON.parse(inv.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(config.provider.skynet, {
    npm: "@ai-sdk/openai-compatible",
    options: { baseURL: "http://127.0.0.1:9/v1", apiKey: "{env:PAPER_KEY}" },
    models: { "paper-model": { limit: { context: 32768 } } }
  });
  // The job permissions of every opencode job still apply.
  assert.equal(config.permission.read["*.env"], "deny");
  assert.throws(() => buildInvocation("paper", { ...io, definition: def, harness: "opencode" }), /paper model not configured/);
});

test("a user backend on codex gets its endpoint as a model provider, an empty home and the context window", () => {
  const inv = buildInvocation("paper", { ...io, definition: definition({ harness: "codex" }), model: "paper-model", ossHome: "/data/oss", contextWindow: 32768 });
  assert.equal(inv.cmd, "codex");
  assert.deepEqual(inv.env, { CODEX_HOME: "/data/oss" });
  assert.deepEqual(inv.args.slice(inv.args.indexOf("/jobs/out.md") + 1), [
    "-c", "model_provider=skynet", "-c", 'model_providers.skynet.name="skynet"',
    "-c", 'model_providers.skynet.base_url="http://127.0.0.1:9/v1"', "-c", 'model_providers.skynet.wire_api="responses"',
    "-m", "paper-model", "-c", "model_context_window=32768", "-c", "model_auto_compact_token_limit=24576", "-"
  ]);
  // --oss needs an Ollama server, so an endpoint never runs through it.
  assert.equal(inv.args.includes("--oss"), false);
  const keyed = buildInvocation("paper", { ...io, definition: definition({ harness: "codex", apiKeyEnv: "PAPER_KEY" }), model: "m", ossHome: "/o" });
  assert.ok(keyed.args.includes('model_providers.skynet.env_key="PAPER_KEY"'));
});

// Routing with a user backend next to the built-in ones.
const enabled = (billing, extra = {}) => ({ enabled: true, billing, ...extra });
const resolved = (name) => ({ serves: true, model: `${name}-model`, effort: null });
const ask = (backends, extra = {}) => route({
  role: "write", tier: "sonnet", usage: [], config: { backends }, inClaude: true, resolve: resolved,
  definitions: [...BUILTIN, definition()], ollama: { model: "local-model", tier: "sonnet" }, ...extra
});

test("inside a billing group the lower priority is asked first; without one the built-in backend is", () => {
  assert.equal(ask({ ollama: enabled("local"), paper: enabled("local") }).step, "ollama");
  assert.equal(ask({ ollama: enabled("local"), paper: enabled("local", { priority: 0 }) }).step, "paper");
  assert.equal(ask({ ollama: enabled("local", { priority: 2 }), paper: enabled("local") }).step, "paper");
  // Priority does not move a backend out of its group: local still comes before free.
  assert.equal(ask({ ollama: enabled("local", { priority: 9 }), paper: enabled("free", { priority: -9 }) }).step, "ollama");
});

test("priority comes before room among subscription backends", () => {
  const window = (used_percent) => ({ name: "week", used_percent, window_minutes: 10080, resets_at: "2030-01-03T11:41:00Z" });
  const usage = [{ provider: "codex", windows: [window(10)] }, { provider: "antigravity", windows: [window(60)] }];
  const backends = { codex: enabled("subscription"), agy: enabled("subscription") };
  assert.equal(ask(backends, { usage }).step, "codex");
  assert.equal(ask({ ...backends, agy: enabled("subscription", { priority: 0 }) }, { usage }).step, "agy");
});

test("a user backend whose server does not answer is skipped, also when it is forced", () => {
  const backends = { paper: enabled("local") };
  const up = ask(backends, { facts: { paper: { probe: () => true } } });
  assert.equal(up.line, "→ paper paper-model (paper local)");
  const down = ask(backends, { facts: { paper: { probe: () => false } } });
  assert.equal(down.step, "claude");
  assert.match(down.line, /paper skipped, endpoint down/);
  const forced = ask(backends, { forced: "paper", facts: { paper: { probe: () => false } } });
  assert.equal(forced.line, "no backend: paper skipped, endpoint down");
});

// The CLI with one backend defined only by a file in the user's configuration folder.
function setup({ endpoint = "http://127.0.0.1:9/v1", file = {}, bin = fixtures } = {}) {
  const repo = tmp("skynet-user-");
  const git = (...a) => execFileSync("git", a, { cwd: repo });
  git("init", "-q", "-b", "feat/x");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const logs = tmp("skynet-logs-");
  const env = {
    ...(process.env.HOME === undefined ? {} : { HOME: process.env.HOME }),
    PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    CLAUDE_PLUGIN_DATA: tmp("skynet-data-"),
    XDG_CONFIG_HOME: tmp("skynet-xdg-"),
    CLAUDE_SCRATCHPAD: tmp("skynet-scratch-"),
    TMPDIR: tmp("skynet-tmp-"),
    CODEX_HOME: tmp("skynet-codex-home-"),
    FAKE_OPENCODE_CONFIG_LOG: path.join(logs, "opencode.config"),
    FAKE_CODEX_ARGS_LOG: path.join(logs, "codex.args")
  };
  const dir = path.join(env.XDG_CONFIG_HOME, "skynet", "backends");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "paper.json"), JSON.stringify({ ...FILE, endpoint, ...file }));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: "utf8" });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const saved = () => JSON.parse(fs.readFileSync(path.join(env.XDG_CONFIG_HOME, "skynet", "config.json"), "utf8")).backends;
  const log = (name) => (fs.existsSync(env[name]) ? fs.readFileSync(env[name], "utf8") : "");
  return { env, dir, run, saved, log };
}

// The fake model server as a child process, because the CLI runs synchronously here.
async function withServer(t) {
  const child = spawn(process.execPath, [path.join(here, "fixtures", "endpoint-server.mjs")], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const port = await new Promise((resolve) => child.stdout.once("data", (chunk) => resolve(String(chunk).trim())));
  return `http://127.0.0.1:${port}/v1`;
}

test("a backend defined only in the user's folder is found, enabled, routed to and run", async (t) => {
  const endpoint = await withServer(t);
  const { run, saved, log } = setup({ endpoint });
  const found = run("setup");
  assert.equal(found.code, 0, found.err);
  assert.match(found.out, /^paper endpoint up, not configured$/m);

  assert.equal(run("setup", "--enable", "codex,paper", "--priority", "paper=first").code, 0);
  assert.deepEqual(saved().paper, { enabled: true, billing: "local", priority: 0 });
  assert.match(run("setup").out, /^paper endpoint up, enabled local tiers: sonnet=paper-model \(definition\) → paper-model priority=0$/m);

  const picked = run("route", "--role", "write", "--tier", "haiku");
  assert.match(picked.out, /^→ paper paper-model \(paper local\)/);

  // A local backend is in the write funnel only.
  const job = run("delegate", "--tier", "haiku", "--mode", "write", "--wait", "--", "hi there");
  assert.equal(job.code, 0, job.err);
  assert.match(job.out, /^dlg-\S+ → paper paper-model \(paper local\)\nfake opencode: skynet\/paper-model\n/);
  const provider = JSON.parse(log("FAKE_OPENCODE_CONFIG_LOG").trim().split("\n").at(-1)).provider.skynet;
  assert.equal(provider.options.baseURL, endpoint);
  assert.deepEqual(provider.models, { "paper-model": { limit: { context: 32768 } } });
});

test("without opencode the user backend runs on codex, sent to its endpoint", async (t) => {
  const endpoint = await withServer(t);
  const bin = tmp("skynet-bin-");
  fs.symlinkSync(path.join(fixtures, "codex"), path.join(bin, "codex"));
  const { run, log } = setup({ endpoint, bin });
  const job = run("delegate", "--tier", "sonnet", "--backend", "paper", "--mode", "read", "--wait", "--", "hi there");
  assert.equal(job.code, 0, job.err);
  assert.match(job.out, /→ paper paper-model \(override\)\nfake codex: hi there\n/);
  const args = JSON.parse(log("FAKE_CODEX_ARGS_LOG").trim().split("\n").at(-1));
  assert.ok(args.includes(`model_providers.skynet.base_url="${endpoint}"`));
  assert.deepEqual(args.slice(args.indexOf("-m")), ["-m", "paper-model", "-c", "model_context_window=32768", "-c", "model_auto_compact_token_limit=24576", "-"]);
});

test("a definition that names its harness runs on it", async (t) => {
  const { run, log } = setup({ endpoint: await withServer(t), file: { harness: "codex" } });
  const job = run("delegate", "--tier", "sonnet", "--backend", "paper", "--mode", "read", "--wait", "--", "hi there");
  assert.match(job.out, /fake codex: hi there/);
  assert.equal(log("FAKE_OPENCODE_CONFIG_LOG"), "");
});

test("a user backend whose server is down takes no job", () => {
  const { run } = setup();
  assert.match(run("setup").out, /^paper endpoint down, not configured$/m);
  assert.equal(run("setup", "--enable", "paper").code, 0);
  assert.match(run("route", "--role", "write", "--tier", "sonnet").out, /^→ self sonnet \(self, paper skipped, endpoint down\)$/m);
  const forced = run("delegate", "--tier", "sonnet", "--backend", "paper", "--mode", "read", "--", "hi");
  assert.deepEqual(forced, { code: 1, out: "", err: "paper skipped, endpoint down" });
  assert.equal(run("status").out, "no jobs");
});

test("a tier the user backend's map does not reach is refused", async (t) => {
  const { run } = setup({ endpoint: await withServer(t) });
  const r = run("delegate", "--tier", "opus", "--backend", "paper", "--mode", "read", "--", "hi");
  assert.deepEqual(r, { code: 1, out: "", err: "paper no opus model" });
});

test("a backend file that cannot be used is named and the other backends still work", () => {
  const { dir, run } = setup();
  fs.writeFileSync(path.join(dir, "codex.json"), JSON.stringify(FILE));
  const r = run("setup");
  assert.equal(r.code, 0);
  assert.equal(r.err, `skynet: backend ${path.join(dir, "codex.json")}: codex is a reserved name`);
  assert.match(r.out, /^codex .*, not configured$/m);
  assert.match(r.out, /^paper endpoint down, not configured$/m);
});

test("setup saves a priority only for the backend --priority names, and keeps it afterwards", () => {
  const { run, saved } = setup();
  assert.equal(run("setup", "--enable", "codex,agy", "--priority", "agy=first", "--priority", "codex=last").code, 0);
  assert.equal(saved().agy.priority, 0);
  assert.equal(saved().codex.priority, 2);
  assert.equal(Object.hasOwn(saved().ollama, "priority"), false);
  assert.equal(run("setup", "--priority", "ollama=-3").code, 0);
  assert.equal(run("setup", "--enable", "codex").code, 0);
  assert.deepEqual([saved().agy.priority, saved().codex.priority, saved().ollama.priority], [0, 2, -3]);
  assert.match(run("setup").out, /^agy \S+, disabled subscription .* priority=0$/m);
  for (const bad of ["grok=1", "codex=soon", "codex="]) {
    const r = run("setup", "--priority", bad);
    assert.deepEqual([r.code, r.err], [2, `skynet: --priority needs <backend>=<n|first|last>, got ${bad}`]);
  }
});

test("a job waits startSeconds for a server that starts on its first connection; setup does not wait", async (t) => {
  // The server answers only 1.5 seconds after it starts, as one behind a socket unit does while it loads.
  const late = spawn(process.execPath, ["-e", `
    const s = require("node:http").createServer((_, res) => res.end("{}"));
    setTimeout(() => s.listen(0, "127.0.0.1", () => console.log(s.address().port)), 1500);`], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => late.kill());
  const free = await new Promise((resolve) => {
    const s = spawnSync(process.execPath, ["-e", `const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });`]);
    resolve(Number(s.stdout));
  });
  assert.equal(probeEndpoint(definition({ endpoint: `http://127.0.0.1:${free}/v1`, startSeconds: 10 })), false, "no wait without wait");
  const port = await new Promise((resolve) => late.stdout.once("data", (chunk) => resolve(Number(chunk))));
  assert.equal(probeEndpoint(definition({ endpoint: `http://127.0.0.1:${port}/v1`, startSeconds: 10 }), { wait: true }), true);
  assert.equal(parse({ ...FILE, startSeconds: 0 }).problem, "startSeconds not valid");
});

test("a server that never answers is skipped when startSeconds is over", () => {
  const started = Date.now();
  assert.equal(probeEndpoint(definition({ startSeconds: 2 }), { wait: true }), false);
  assert.ok(Date.now() - started >= 2000);
});
