# AGENTS.md

- Platform: Windows x64 only. Default shell is PowerShell; avoid `$` / backtick / curly quotes inside PowerShell double-quoted strings when editing files (use the edit tool or a Node script instead).
- Line endings: `.ts/.vue/.cjs/.json/.md` use LF, `.ps1` uses CRLF (see `.gitattributes`).
- Formatting: Prettier (`.prettierrc.json`); run `npm run format` (or `npm run format:check`). Markdown, resources and generated files are ignored.
- Verify changes: `npx vue-tsc --noEmit` (typecheck), `npx vite build` (renderer build), `node --check electron/<file>.cjs` for main-process files.
- Run the desktop app: `npm run dev`. If the environment sets `ELECTRON_RUN_AS_NODE=1`, unset it first (`Remove-Item Env:ELECTRON_RUN_AS_NODE`), otherwise Electron runs as plain Node.
- There is no automated test suite; ad-hoc Electron scripts can `require` modules from `electron/` (e.g. `createOcrService`) for quick checks.
