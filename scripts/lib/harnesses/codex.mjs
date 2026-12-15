import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ENDPOINT_PROVIDER } from "./shared.mjs";

export function readCodexSlugs({ env = process.env } = {}) {
  try {
    const home = env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex");
    const cache = JSON.parse(fs.readFileSync(path.join(home, "models_cache.json"), "utf8"));
    if (!Array.isArray(cache?.models)) return null;
    return cache.models.filter((model) => model?.visibility !== "hide" && typeof model?.slug === "string").map((model) => model.slug);
  } catch {
    return null;
  }
}

// codex assumes 272k for a model it does not know and never compacts before the server rejects the
// request. With the served window it compacts at 3/4 of it: codex's own 9/10 leaves too little room
// for a step's tool outputs plus the compaction request.
const windowArgs = (contextWindow) =>
  contextWindow ? ["-c", `model_context_window=${contextWindow}`, "-c", `model_auto_compact_token_limit=${Math.floor((contextWindow * 3) / 4)}`] : [];

// Three ways to run codex, by what the definition has:
//   oss       an Ollama server through `--oss` (which needs Ollama's own API, so no other server).
//   endpoint  an OpenAI-compatible server through a model_providers entry; codex calls <endpoint>/responses.
//   neither   codex's own service; a tier map picks the model and effort, else the CLI's own config decides.
// oss and endpoint jobs get an empty CODEX_HOME (ossHome): the user's codex config, MCP servers, skills
// and AGENTS.md swamp a local model, which then calls tools that do not exist.
export const codex = {
  name: "codex",
  shellReadOnly: false,
  effortInSlug: false,
  listModels: () => readCodexSlugs(),
  build(def, { mode, cwd, promptFile, outFile, model, effort, ossHome, contextWindow, ollamaHost }) {
    const args = ["exec", "--skip-git-repo-check", "-C", cwd, "-s", mode === "write" ? "workspace-write" : "read-only", "-o", outFile];
    if (def.oss || def.endpoint) {
      if (!model) {
        throw new Error(def.modelEnv ? `${def.modelEnv} not set` : `${def.name} model not configured`);
      }
      if (!ossHome) {
        throw new Error(`${def.name} needs ossHome`);
      }
    }
    if (def.oss) {
      // model_provider=ollama: --oss alone leaves the turn on the openai provider, and codex 0.166
      // refuses it with modelProviderMismatch, even in an empty CODEX_HOME.
      args.push("--oss", "--local-provider", "ollama", "-c", "model_provider=ollama", "-m", model, ...windowArgs(contextWindow));
      return { cmd: "codex", args: [...args, "-"], stdinFile: promptFile, env: { CODEX_HOME: ossHome, ...def.serverEnv?.(ollamaHost) } };
    }
    if (def.endpoint) {
      const provider = `model_providers.${ENDPOINT_PROVIDER}`;
      args.push("-c", `model_provider=${ENDPOINT_PROVIDER}`, "-c", `${provider}.name=${JSON.stringify(ENDPOINT_PROVIDER)}`,
        "-c", `${provider}.base_url=${JSON.stringify(def.endpoint)}`, "-c", `${provider}.wire_api="responses"`);
      if (def.apiKeyEnv) args.push("-c", `${provider}.env_key=${JSON.stringify(def.apiKeyEnv)}`);
      args.push("-m", model, ...windowArgs(contextWindow));
      return { cmd: "codex", args: [...args, "-"], stdinFile: promptFile, env: { CODEX_HOME: ossHome } };
    }
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${effort}`);
    return { cmd: "codex", args: [...args, "-"], stdinFile: promptFile };
  }
};
