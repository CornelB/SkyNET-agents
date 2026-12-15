import { ENDPOINT_PROVIDER, SCRATCH_PREFIX } from "./shared.mjs";

// A provider may log prompts (free OpenRouter endpoints do), so secrets stay out of reach:
// outside the tree only the job scratch dirs are open, not the rest of /tmp (other tools' scratch files).
// The last matching rule wins.
const JOB_CONFIG = {
  permission: {
    read: { "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" },
    external_directory: { "*": "deny", [`${SCRATCH_PREFIX}*`]: "allow" },
    question: "deny"
  }
};

// An `endpoint` becomes a provider of the job's own configuration; opencode calls <endpoint>/chat/completions.
// The model must be declared, with its context limit: without one opencode asks for more output
// tokens than a small context holds.
function endpointProvider(def, model, contextWindow) {
  return {
    [ENDPOINT_PROVIDER]: {
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: def.endpoint, ...(def.apiKeyEnv ? { apiKey: `{env:${def.apiKeyEnv}}` } : {}) },
      models: { [model]: contextWindow ? { limit: { context: contextWindow } } : {} }
    }
  };
}

export const opencode = {
  name: "opencode",
  shellReadOnly: false,
  effortInSlug: false,
  listModels: () => null,
  build(def, { mode, outFile, prompt, model, contextWindow }) {
    if (!model) {
      throw new Error(`${def.name} model not configured`);
    }
    const config = def.endpoint ? { provider: endpointProvider(def, model, contextWindow), ...JOB_CONFIG } : JOB_CONFIG;
    // --standalone: a private server that sees this job's cwd and env, not the background service.
    // --auto approves "ask" rules, so the job config denies what must stay local: .env files, paths
    // outside the tree but the job scratch dirs, and questions nobody is there to answer.
    const args = ["run", "--standalone", "-m", `${def.endpoint ? ENDPOINT_PROVIDER : def.provider}/${model}`, "--agent", mode === "write" ? "build" : "plan", "--auto", "--", prompt];
    return { cmd: "opencode", args, stdoutFile: outFile, env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) } };
  }
};
