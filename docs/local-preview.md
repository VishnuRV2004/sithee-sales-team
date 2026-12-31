# Updating the local application

Use a clean checkout of `main` for team reviews. The default address is [http://127.0.0.1:3004](http://127.0.0.1:3004). A GitHub merge takes effect locally after refreshing the preview and reloading the browser.

With Node.js 24+ and Git available, run this in the chosen checkout:

```powershell
npm run preview
```

This fetches `origin/main`, checks for a safe fast-forward, backs up the configured SQLite database, stops only the preview started by this command in this checkout, updates the code and starts the server on `127.0.0.1:3004`. It prints the exact revision, source directory and database. Reload the page after saving unfinished work. The sidebar footer shows the server revision; `/api/version` exposes the revision, instance and whether changed files require a restart.

The command refuses local edits, feature branches, divergent commits and an unknown process using the port. It never resets a branch, deletes records or stops another project's server. A legacy server started manually must be stopped manually once before adopting this command. Keep using this command afterwards.

The sidebar shows **Team preview** and the running commit. Use `npm run preview -- --status` to compare that server with GitHub `main` without restarting it. When reporting a difference, share the revision, login role, page, and sample bill or record state. Each installation has its own database, so reproducing a workflow also requires equivalent sample records.

Use `npm run preview -- --no-update` on a separate port with a separate sandbox database to review an open PR or local edits. The sidebar labels this **Local preview**. Share the PR link and revision so teammates can review the same code. Stop a managed server with `npm run preview -- --stop`.

## Preserve an existing database

Configuration is local and ignored by Git: `data/preview.local.json`. Paths may be absolute or relative to the checkout. Defaults are port 3004 and `data/sithee.db`. For example:

```json
{
  "port": 3004,
  "database": "data/team-sandbox.db"
}
```

Existing uploads remain in `uploads/`. Consistent database backups are retained in `data/backups/`; review and archive them as needed. Logs are `data/localhost-preview.log` and `data/localhost-preview-errors.log`. Neither runtime data nor machine-specific paths are committed.

## Keep an open page safe

A page checks its server instance every 30 seconds and when focused. If the server is replaced, it offers Reload or Later. If application files change without a server restart, it asks for `npm run preview` first. It never reloads or discards a working bill automatically. Reopening another tab is not a substitute for reloading an old tab.

CI now checks Accounts navigation and overview links, Sales Register filters and document badges, and billing keyboard shortcuts in addition to the financial/API suites. These protect specific workflows that were previously removed by redesigns; future design changes still need a feature-preservation review.
