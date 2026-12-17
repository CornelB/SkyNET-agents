# Add your own backend

skynet can send jobs to a model server that you run, for example a llama.cpp `llama-server` or any other server with an OpenAI-compatible API. You describe the server in one JSON file in your configuration folder. You do not change the plugin, and a plugin update does not touch your file.

## Before you start

- The server runs, or starts on its first connection (see `startSeconds`). skynet does not start or stop it.
- One of the agent programs is installed: `opencode` or `codex`. skynet does not talk to the server itself; the agent program does.
- The server has the API that the agent program uses:

  | Agent program | The server must answer |
  |---------------|------------------------|
  | `opencode` | `POST <endpoint>/chat/completions` |
  | `codex` | `POST <endpoint>/responses` |

## 1. Write the definition

Create `~/.config/skynet/backends/<name>.json` (`$XDG_CONFIG_HOME/skynet/backends/<name>.json` when that variable is set). The file name is the name of the backend: lower-case letters, digits and `-`, starting with a letter.

```json
{
  "endpoint": "http://<host>:<port>/v1",
  "tiers": { "<tier>": ["<model name>"] },
  "contextWindow": <tokens>
}
```

| Field | Required | Meaning |
|-------|----------|---------|
| `endpoint` | yes | The base URL of the server, with its path prefix. |
| `tiers` | yes | Which model serves which tier. The tiers are `haiku`, `sonnet`, `opus` and `fable`, in rising order. A model name is the name the server knows; it is sent as written. The backend takes jobs of a tier it names and of every tier below it. |
| `contextWindow` | yes | The tokens of context that the server gives the model. The agent program compacts the conversation by this number, so give the value the server runs with. |
| `harness` | no | The agent program: `opencode` or `codex`. Without it, skynet uses `opencode` when it is installed, else `codex`. |
| `billing` | no | How the server is paid: `local`, `free`, `subscription` or `per-token`. Without it: `local`. It decides the place of the backend in a funnel; see [Routing](../reference/configuration.md#routing). |
| `maxParallel` | no | The jobs that may run at once. Without it: 1 for `local`, else 2. |
| `apiKeyEnv` | no | The name of the environment variable that holds the key of the server. Put the name here, never the key. Without it no key is sent. |
| `startSeconds` | no | For a server that starts on its first connection (for example a systemd socket unit): the seconds a job waits for it to answer before the backend is skipped. Without it a job does not wait. `setup` never waits. |

A file with any other key is not used.

## 2. Check that skynet finds it

Run `/skynet:setup`, or:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/skynet.mjs" setup
```

The backend has its own line:

```
<name> endpoint up, not configured
```

- `endpoint down`: the server did not answer `GET <endpoint>/models` in 2 seconds. A server that starts on its first connection shows `down` here until it is up.
- A line `skynet: backend <file>: <reason>` instead: the file is not used. The reason names the field.

## 3. Enable it

`/skynet:setup` asks if the backend is enabled and if it goes first or last. The same with flags:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/skynet.mjs" setup --enable <the backends to use, with yours> --priority <name>=first
```

`--enable` names every backend that skynet can use; a backend that is not in the list is turned off. `--priority <name>=first` puts your backend before the other backends of the same billing kind, `last` after them; see [Configuration](../reference/configuration.md).

## 4. Run a job on it

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/skynet.mjs" delegate --backend <name> --mode read --tier <tier> --wait -- "List the files in this folder."
```

Without `--backend`, a job goes to your backend when the funnel of its role gets to it: a `local` backend takes write jobs only.

## What a job on your backend can do

- On `opencode` the job has no sandbox: a write job runs shell commands as you, with network. It cannot read `.env` files or paths outside the work tree.
- On `codex` the job runs in the codex sandbox with no network, and with an empty codex home, so your codex configuration, MCP servers and skills do not reach the model.
- A server that does not answer is skipped (`<name> skipped, endpoint down`). There is no check of the GPU.
