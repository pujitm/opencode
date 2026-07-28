# OpenCode Desktop

The OpenCode Desktop app, built with Electron.

## Development

```bash
bun install
bun dev
```

## Build

Run the `build` script to build the app's JS assets, then `package` to
bundle the assets as an application. The resulting app will be in `dist/`.

```bash
bun run build && bun run package
```

## Codex runtime

The desktop app can connect to the official Codex `app-server` over its
supported JSONL protocol. The runtime is discovered in this order:

1. `OPENCODE_CODEX_BINARY`
2. `CODEX_BINARY`
3. The Codex binary bundled with ChatGPT or the Codex macOS app
4. `codex` on `PATH`

The runtime is intentionally not copied into this repository or packaged with
the app. Install ChatGPT/Codex or point one of the environment variables at an
official Codex CLI binary.

The initial bridge exposes text turns plus command and file-change approvals.
It uses a granular approval policy that auto-rejects permission expansion, MCP
elicitation, and skill-approval prompts until those interaction UIs are
implemented. Codex currently gates that granular policy behind its experimental
API capability, so protocol compatibility is verified against the installed
runtime during development.
