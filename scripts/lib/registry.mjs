import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import agyBackend from "../backends/agy.mjs";
import codexBackend from "../backends/codex.mjs";
import ollamaBackend from "../backends/ollama.mjs";
import openrouterBackend from "../backends/opencode-openrouter.mjs";
import tokenlabBackend from "../backends/opencode-tokenlab.mjs";
import { agy } from "./harnesses/agy.mjs";
import { codex } from "./harnesses/codex.mjs";
import { opencode } from "./harnesses/opencode.mjs";
import { TIERS } from "./tier-names.mjs";

// Every backend is one definition: built in (scripts/backends/<name>.mjs) or the user's own
// (<config dir>/backends/<name>.json). Contract: docs/how-to/add-a-backend.md.
// The built-in order is the order inside a billing group: in the free group OpenRouter comes before Token Lab.
export const BUILTIN = Object.freeze([codexBackend, agyBackend, openrouterBackend, tokenlabBackend, ollamaBackend]);
export const HARNESSES = Object.freeze({ codex, agy, opencode });
export const builtin = (name) => BUILTIN.find((def) => def.name === name);

export function configDir(env = process.env) {
  return path.join(env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), ".config"), "skynet");
}

const BILLING = ["local", "free", "subscription", "per-token"];
// A user backend needs an `endpoint`, and only these harnesses can be sent to one.
const ENDPOINT_HARNESSES = ["opencode", "codex"];
// The name goes into branch names, paths and `a=b,c` flag lists. The session steps, the old
// OpenRouter name and the usage tool are not backends.
const NAME = /^[a-z][a-z0-9-]*$/;
const RESERVED = new Set([...BUILTIN.map((def) => def.name), "claude", "self", "openrouter", "codexbar"]);
const positiveInteger = (value) => Number.isInteger(value) && value > 0;

const FIELDS = {
  endpoint: (value) => typeof value === "string" && /^https?:\/\/[^\s/]+(\/\S*)?$/.test(value),
  tiers: (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0 &&
    Object.entries(value).every(([tier, models]) => TIERS.includes(tier) && Array.isArray(models) && models.length > 0 &&
      models.every((model) => typeof model === "string" && model.trim())),
  contextWindow: positiveInteger,
  harness: (value) => ENDPOINT_HARNESSES.includes(value),
  billing: (value) => BILLING.includes(value),
  maxParallel: positiveInteger,
  startSeconds: positiveInteger,
  apiKeyEnv: (value) => typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
};
const REQUIRED = ["endpoint", "tiers", "contextWindow"];

// -> {definition} or {problem}. A user definition is data only.
export function parseUserDefinition(name, text) {
  if (!NAME.test(name)) return { problem: "name needs lower-case letters, digits and -, starting with a letter" };
  if (RESERVED.has(name)) return { problem: `${name} is a reserved name` };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: "not valid JSON" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { problem: "not a JSON object" };
  const unknown = Object.keys(data).find((key) => !Object.hasOwn(FIELDS, key));
  if (unknown) return { problem: `unknown key ${unknown}` };
  const missing = REQUIRED.find((key) => !Object.hasOwn(data, key));
  if (missing) return { problem: `${missing} missing` };
  const bad = Object.keys(data).find((key) => !FIELDS[key](data[key]));
  if (bad) return { problem: `${bad} not valid` };
  // Model names run as written. `local` unless the file says how the server is paid.
  return { definition: Object.freeze({ billing: "local", ...data, endpoint: data.endpoint.replace(/\/+$/, ""), name, models: "exact", user: true }) };
}

// -> {definitions: built-in then the user's by name, problems: one line per file that was skipped}
export function loadDefinitions(env = process.env) {
  const dir = path.join(configDir(env), "backends");
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
  } catch {
    // no folder: built-in backends only
  }
  const definitions = [...BUILTIN];
  const problems = [];
  for (const file of files) {
    let parsed;
    try {
      parsed = parseUserDefinition(file.slice(0, -".json".length), fs.readFileSync(path.join(dir, file), "utf8"));
    } catch (error) {
      parsed = { problem: error.message };
    }
    if (parsed.definition) definitions.push(parsed.definition);
    else problems.push(`backend ${path.join(dir, file)}: ${parsed.problem}`);
  }
  return { definitions, problems };
}

// A user backend that setup has not saved yet still has the billing kind and the limit its file states.
export function withDefinitionDefaults(config, definitions) {
  const backends = { ...config.backends };
  for (const def of definitions.filter((item) => item.user)) {
    backends[def.name] = { billing: def.billing, ...(def.maxParallel ? { maxParallel: def.maxParallel } : {}), ...backends[def.name] };
  }
  return { ...config, backends };
}

const PROBE = fileURLToPath(new URL("./probe-endpoint.mjs", import.meta.url));

// Does the backend's server run? Synchronous, because routing is: a child asks GET <endpoint>/models.
// wait: give a server that starts on its first connection the definition's startSeconds to answer.
export function probeEndpoint(def, { spawn = spawnSync, wait = false } = {}) {
  const seconds = wait ? def.startSeconds ?? 0 : 0;
  return spawn(process.execPath, [PROBE, `${def.endpoint}/models`, String(seconds)],
    { stdio: "ignore", timeout: (seconds + 5) * 1000, killSignal: "SIGKILL" }).status === 0;
}
