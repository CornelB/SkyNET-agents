import { describeGpu, gpuIdle } from "./gpu.mjs";
import { BUILTIN, HARNESSES } from "./registry.mjs";
import { TIERS } from "./tier-names.mjs";

// Routing reads backend definitions (registry.mjs). `definitions` is the built-in list unless the
// caller passes the list with the user's own backends.
export const BACKENDS = BUILTIN.map((def) => def.name);

// provider: the name in the usage data; a backend's is its own name unless its definition says otherwise.
function windowsFor(usage, provider) {
  const entry = usage.find((item) => item.provider === provider);
  return entry && !entry.error
    ? (entry.windows ?? []).filter((w) => Number.isFinite(w.used_percent))
    : [];
}

// The windows that count: the ones the definition names, else the one `backends.<name>.window` names, else all.
function countedWindows(usage, def, cfg) {
  const windows = windowsFor(usage, def.usage?.provider ?? def.name);
  const names = def.usage?.windows ?? (cfg.window ? [cfg.window] : null);
  return names ? windows.filter((w) => names.includes(w.name)) : windows;
}

function full(w) {
  return w.window_minutes <= 300 ? w.used_percent >= 90 : w.used_percent > 80;
}

function fullest(windows) {
  return windows.reduce((top, w) => !top || w.used_percent > top.used_percent ? w : top, null);
}

function windowStatus(backend, w) {
  return `${backend} ${w.name} ${Math.round(w.used_percent)}%`;
}

// Always include the date in UTC: routing has no implicit clock or local timezone.
function resetTime(iso) {
  const date = new Date(iso ?? "");
  if (Number.isNaN(date.getTime())) return "?";
  const day = date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
  return `${day} ${date.toISOString().slice(11, 16)}`;
}

// `backends.<name>.priority`: the lower number is asked first inside a billing group. Default 1.
const priority = (cfg) => (Number.isFinite(cfg?.priority) ? cfg.priority : 1);

function funnel(role, tier, usage, backends, inClaude, definitions) {
  // A backend whose models are exact names is in a funnel only with a tier map, its own or a saved one.
  const eligible = definitions.filter((def) => backends[def.name]?.enabled &&
    (def.models !== "exact" || def.tiers || Object.hasOwn(backends[def.name], "tiers")));
  const byPriority = (a, b) => priority(backends[a.name]) - priority(backends[b.name]);
  // The sort is stable: equal priorities keep the order of the definitions.
  const members = (billing) => eligible.filter((def) => backends[def.name].billing === billing).sort(byPriority);
  const group = (billing) => members(billing).map((def) => ({ step: def.name, tier }));
  // Sorting needs quota data only; resolving models belongs to the walk.
  const subscriptions = members("subscription").map((def) => ({
    step: def.name, tier, def, top: fullest(countedWindows(usage, def, backends[def.name]))
  })).sort((a, b) => byPriority(a.def, b.def) || Number(Boolean(b.top)) - Number(Boolean(a.top)) ||
    (a.top && b.top ? a.top.used_percent - b.top.used_percent : 0));
  const session = { step: inClaude ? "claude" : "self", tier };
  if (role === "advisor") {
    return [
      ...(inClaude ? [session, { step: "claude", tier: "opus" }] : []),
      ...subscriptions, ...group("per-token")
    ];
  }
  return [
    ...(role === "write" ? group("local") : []),
    ...group("free"), ...subscriptions, session, ...group("per-token")
  ];
}

// facts: what the backend's definition lets routing ask, read only when the walk gets that far:
//   model, tier   for a backend whose model comes from the environment (`modelEnv`)
//   select()      the server for the job, or a refusal
//   readGpu()     the GPU reading, when nothing selects a server
//   probe()       does the backend's `endpoint` answer
function assessBackend(def, tier, input) {
  const { usage, config, needsShell, not, forced, running, facts, resolve } = input;
  const name = def.name;
  const fact = facts[name] ?? {};
  const cfg = config.backends?.[name] ?? {};
  let modelInfo = {};
  const answer = (available, status, extra = {}) => ({
    step: name, tier, available, ...modelInfo, ...extra,
    // The model note explains a pick; a skipped step's status is its skip reason alone.
    status: `${status}${available && modelInfo.note ? `, ${modelInfo.note}` : ""}`
  });
  if (!forced && not.includes(name)) return answer(false, `${name} excluded`);
  if (def.modelEnv) {
    if (!fact.model) return answer(false, `${name} skipped, no model set`);
    const declared = TIERS.indexOf(fact.tier);
    if (declared < 0) return answer(false, `${name} skipped, no tier declared`);
    if (TIERS.indexOf(tier) > declared) return answer(false, `${name} no ${tier} model`);
    modelInfo = { model: fact.model };
  } else {
    modelInfo = resolve(name, tier);
    if (!modelInfo.serves) return answer(false, `${name} no ${tier} model`);
  }
  if (needsShell && HARNESSES[def.harness]?.shellReadOnly) return answer(false, `${name} shell read-only`);
  const count = running[name] ?? 0;
  const limit = cfg.maxParallel ?? (cfg.billing === "local" ? 1 : 2);
  if (count >= limit) return answer(false, `${name} at limit (${count} running)`);

  const windows = cfg.billing === "subscription" ? countedWindows(usage, def, cfg) : [];
  const blocked = !forced && windows.find(full);
  if (blocked) return answer(false, `${windowStatus(name, blocked)} full until ${resetTime(blocked.resets_at)}`);

  if (fact.probe && !fact.probe()) return answer(false, `${name} skipped, endpoint down`);
  if (def.modelEnv) {
    const selection = fact.select?.();
    if (selection) {
      if (selection.refused) return answer(false, `${name} skipped, ${selection.refused}`);
      return answer(true, `${name} ${selection.host ?? "default server"}, selected`, { ollamaHost: selection.host ?? null });
    }
    const gpu = fact.readGpu?.();
    if (!gpu) return answer(true, `${name} local`);
    const idle = gpuIdle(gpu);
    return answer(Boolean(forced) || idle, `${name} local, ${describeGpu(gpu)}, ${idle ? "idle" : "busy"}`);
  }
  if (cfg.billing === "per-token" || cfg.billing === "free" || cfg.billing === "local") {
    return answer(true, `${name} ${cfg.billing}`);
  }
  const top = fullest(windows);
  return answer(true, top ? windowStatus(name, top) : `${name} usage unknown`);
}

function assessSession(step, tier, usage, not) {
  const answer = (available, status) => ({ step, tier, available, status });
  if (not.includes(step)) return answer(false, `${step} excluded`);
  if (step === "self") return answer(true, "self");
  const windows = windowsFor(usage, "claude");
  const blocked = windows.find((w) => (w.name === "week" || w.name === "5h") && full(w)) ??
    windows.find((w) => w.name.toLowerCase() === `${tier} only` && w.used_percent > 80);
  if (blocked) return answer(false, windowStatus("claude", blocked));
  const week = windows.find((w) => w.name === "week");
  return answer(true, week ? windowStatus("claude", week) : "claude usage unknown");
}

// ollama: the facts of the `ollama` backend, for callers that pass them on their own.
export function route({
  role, tier, usage, config, inClaude, needsShell = false, not = [], forced = null,
  running = {}, ollama = {}, facts = {}, resolve, definitions = BUILTIN
}) {
  const requestedTier = role === "advisor" ? "fable" : tier;
  const input = { usage, config, needsShell, not, forced, running, facts: { ollama, ...facts }, resolve };
  const byName = (name) => definitions.find((def) => def.name === name);
  const steps = forced ? [{ step: forced, tier: requestedTier }] :
    funnel(role, requestedTier, usage, config.backends ?? {}, inClaude, definitions);
  const visited = [];
  const result = (pick, statuses, overLimit = false) => {
    const backend = pick && byName(pick.step) ? pick.step : null;
    const label = backend ? `${backend} ${pick.model ?? "own model"}` : `${pick?.step} ${pick?.tier}`;
    return {
      step: pick?.step ?? null, backend, tier: pick?.tier ?? requestedTier,
      model: backend ? pick.model ?? null : null, effort: backend ? pick.effort ?? null : null,
      key: backend ? pick.key ?? null : null, ollamaHost: backend ? pick.ollamaHost ?? null : null,
      overLimit, line: pick ? `→ ${label} (${statuses.join(", ")})` : `no backend: ${statuses.join(", ")}`
    };
  };
  for (const { step, tier: stepTier } of steps) {
    const def = byName(step);
    const assessed = def ? assessBackend(def, stepTier, input) : assessSession(step, stepTier, usage, not);
    if (assessed.available) return result(assessed, [assessed.status, ...visited.map((s) => s.status)]);
    visited.push(assessed);
  }
  const session = inClaude ? "claude" : "self";
  if (!forced && role !== "advisor" && !not.includes(session)) {
    const pick = visited.find((s) => s.step === session);
    return result(pick, [pick.status, ...visited.filter((s) => s !== pick).map((s) => s.status)], true);
  }
  return result(null, visited.map((s) => s.status));
}

const HANDOFF = {
  named: "hand off what was named",
  independent: "hand off any part a worker can do alone",
  all: "hand off everything but orchestration and diff review"
};
const LEVELS = ["named", "independent", "all"];

export function handoffLevel(usage, { ollamaIdle = false, config, now = new Date(), definitions = BUILTIN } = {}) {
  const week = windowsFor(usage, "claude").find((w) => w.name === "week");
  const used = week?.used_percent ?? null;
  let level = used === null ? "named" : used >= 90 ? "all" : used >= 70 ? "independent" : "named";
  let source = used === null ? "claude no usage data" : windowStatus("claude", week);
  if (ollamaIdle && level === "named") {
    level = "independent";
    source += ", GPU idle";
  }
  let raisedBy = null;
  for (const def of definitions) {
    const name = def.name;
    const cfg = config?.backends?.[name];
    if (!cfg?.enabled || cfg.billing !== "subscription") continue;
    const windows = countedWindows(usage, def, cfg);
    if (windows.some(full)) continue;
    for (const w of windows) {
      if (w.name !== "week" && w.window_minutes !== 10080) continue;
      if (w.used_percent > 80) continue;
      const untilReset = new Date(w.resets_at ?? "").getTime() - now.getTime();
      const candidate = w.used_percent < 70 && untilReset >= 0 && untilReset <= 2 * 86400_000 ? "all" : "independent";
      if (LEVELS.indexOf(candidate) > LEVELS.indexOf(level)) {
        level = candidate;
        raisedBy = windowStatus(name, w);
      }
    }
  }
  return { level, line: `${source}${raisedBy ? `, ${raisedBy}` : ""} → ${HANDOFF[level]}` };
}
