/* Never reload a working bill automatically. Offer an explicit refresh instead. */
export function startVersionMonitor(doc = document, win = window, request = fetch) {
  const label = doc.getElementById("app-version");
  const banner = doc.getElementById("version-update");
  const message = doc.getElementById("version-update-message");
  let loaded, checking = false, dismissed = "", stopped = false;
  const revision = build => (build.commit || build.sourceHash).slice(0, 7) + (build.modified ? "+local" : "");
  async function check() {
    if (checking || stopped || doc.hidden) return;
    checking = true;
    try {
      const response = await request("/api/version", { cache: "no-store" });
      if (!response.ok) throw Error("Version check unavailable");
      const current = await response.json();
      if (stopped) return;
      loaded ||= current;
      const preview = loaded.previewMode === "main" ? "Team preview" : loaded.previewMode === "branch" ? "Local preview" : `v${loaded.version}`;
      label.textContent = `${preview} · ${revision(loaded)}`;
      label.title = `Version: ${current.version}\nServer commit: ${current.commit || "local copy"}\nPage loaded from: ${revision(loaded)}\nStarted: ${current.startedAt}`;
      const needsReload = current.instanceId !== loaded.instanceId;
      const key = current.instanceId + (current.restartRequired ? ":restart" : "");
      banner.hidden = !current.restartRequired && !needsReload || dismissed === key;
      banner.dataset.version = key;
      message.textContent = current.restartRequired
        ? "Application files changed. Restart with npm run preview to load a consistent version."
        : "The app was updated or restarted. Save your work, then reload this page.";
      doc.getElementById("version-reload").hidden = current.restartRequired;
    } catch {
      if (!loaded) label.textContent = "Version unavailable";
    } finally { checking = false; }
  }
  doc.getElementById("version-reload").onclick = () => win.location.reload();
  doc.getElementById("version-later").onclick = () => { dismissed = banner.dataset.version; banner.hidden = true; };
  const visible = () => { if (!doc.hidden) void check(); };
  win.addEventListener("focus", visible);
  doc.addEventListener("visibilitychange", visible);
  const timer = win.setInterval(visible, 30000);
  void check();
  return { check, stop() { stopped = true; win.clearInterval(timer); win.removeEventListener("focus", visible); doc.removeEventListener("visibilitychange", visible); } };
}
