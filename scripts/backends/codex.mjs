// The tier map names families only, never a version.
export default Object.freeze({
  name: "codex",
  harness: "codex",
  models: "family",
  tiers: Object.freeze({ haiku: ["luna"], sonnet: ["terra"], opus: ["sol"], fable: ["astra@high"] }),
  usage: Object.freeze({ windows: ["5h", "week"] }),
  status: (found) => (found.installed ? (found.loggedIn ? "logged in" : "not logged in") : "missing")
});
