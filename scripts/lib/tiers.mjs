import { BUILTIN, HARNESSES, builtin } from "./registry.mjs";
import { TIERS, tierIndex } from "./tier-names.mjs";

export { readAgySlugs } from "./harnesses/agy.mjs";
export { readCodexSlugs } from "./harnesses/codex.mjs";
export { TIERS, tierIndex };

// The map a backend runs on with no configuration, from its definition: families only, never a version.
// A tier in `backends.<name>.tiers` replaces that tier here.
export const DEFAULT_TIERS = Object.freeze(Object.fromEntries(BUILTIN.filter((def) => def.tiers).map((def) => [def.name, def.tiers])));

// definition: the backend's definition; without one, the built-in backend of that name.
export function tierMap(backend, cfg, definition = builtin(backend)) {
  const defaults = definition?.tiers;
  if (!defaults) return Object.hasOwn(cfg ?? {}, "tiers") ? cfg.tiers : null;
  return { ...defaults, ...cfg?.tiers };
}

export function parseEntry(value) {
  const [family, effort = null] = value.split("@");
  const entry = { family: family.toLowerCase(), effort };
  // Exact ids retain their spelling without changing the public parsed shape.
  Object.defineProperty(entry, "originalFamily", { value: family });
  return entry;
}

export function entriesFor(tiersMap, tier) {
  const start = tierIndex(tier);
  if (start < 0) return null;
  for (let i = start; i < TIERS.length; i++) {
    const entries = tiersMap?.[TIERS[i]];
    if (Array.isArray(entries) && entries.length) {
      return { tier: TIERS[i], entries: entries.map(parseEntry) };
    }
  }
  return null;
}

export function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function resolveSlug(slugs, entry, { effortInSlug }) {
  if (effortInSlug && !entry.effort) return null;
  const family = entry.family.toLowerCase().split("-");
  let newest = null;
  let newestVersion = null;
  for (const slug of slugs) {
    const tokens = slug.split("-");
    const version = tokens.find((token) => /^\d+(\.\d+)*$/.test(token));
    if (!version || (effortInSlug && tokens.at(-1) !== entry.effort)) continue;
    const lower = tokens.map((token) => token.toLowerCase());
    const matches = lower.some((_, i) => family.every((token, j) => lower[i + j] === token));
    if (matches && (newest === null || compareVersions(version, newestVersion) > 0)) {
      newest = slug;
      newestVersion = version;
    }
  }
  return newest;
}

export function ollamaTier(env = process.env) {
  return TIERS[tierIndex(env.OLLAMA_CODING_MODEL_TIER)] ?? null;
}

export function resolveTier(backend, cfg, tier, { listSlugs, saved = {}, definition = builtin(backend) }) {
  const unmapped = { serves: true, model: null, effort: null, note: "model unmapped" };
  const map = tierMap(backend, cfg, definition);
  if (!map) return unmapped;
  const served = entriesFor(map, tier);
  if (!served) return { serves: false };
  // Exact model ids run as written: no version resolution, no effort.
  if (definition?.models === "exact") {
    return { serves: true, tier: served.tier, model: served.entries[0].originalFamily, effort: null };
  }
  const slugs = listSlugs(backend);
  for (const entry of served.entries) {
    const key = `${backend}:${entry.family}@${entry.effort ?? ""}`;
    if (slugs === null) {
      return { serves: true, tier: served.tier, model: saved[key] ?? null, effort: entry.effort, key, note: "model list unreadable" };
    }
    const model = resolveSlug(slugs, entry, { effortInSlug: Boolean(HARNESSES[definition?.harness]?.effortInSlug) });
    if (model !== null) {
      return { serves: true, tier: served.tier, model, effort: entry.effort, key };
    }
  }
  // A built-in family the backend no longer lists must not switch the backend off: its CLI's own model runs.
  return Object.hasOwn(cfg?.tiers ?? {}, served.tier) ? { serves: false } : unmapped;
}
