import { esc, icon } from "./ui.js";
import { prefixSearch } from "./list-search.js";

export function bindSelectSearch(root) {
  function open(event, initial = "") {
    const select = event.target.closest("select[data-search-options]");
    if (!select || select.matches(":disabled")) return;
    event.preventDefault();
    if (root.querySelector(".select-search-dialog[open]")) return;
    select.focus();
    const dialog = document.createElement("dialog");
    const label = select.dataset.searchOptions;
    dialog.className = "select-search-dialog";
    dialog.setAttribute("aria-label", label);
    dialog.innerHTML = `<header><h2>${esc(label)}</h2><button class="btn btn-ghost icon-btn" type="button" aria-label="Close search">${icon("x")}</button></header>
      <input class="input" type="search" aria-label="${esc(label)}" placeholder="${esc(label)}" autocomplete="off" autofocus>
      <p class="select-search-empty muted" role="status" hidden>No matching options.</p><ul class="select-search-results"></ul>`;
    const search = dialog.querySelector("input");
    const results = dialog.querySelector("ul");
    const empty = dialog.querySelector("[role=status]");
    const options = [...select.options].filter(option => !option.hidden && !option.matches(":disabled") && (option.value || !select.required));
    const rows = options.map(option => {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn";
      button.textContent = option.label;
      if (option.selected) button.setAttribute("aria-current", "true");
      button.onclick = () => {
        dialog.close();
        if (select.value === option.value) return;
        select.value = option.value;
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      };
      row.append(button);
      results.append(row);
      return row;
    });
    search.oninput = () => {
      const match = prefixSearch(search.value);
      rows.forEach((row, index) => { row.hidden = !match(options[index].label, options[index].dataset.searchText); });
      empty.hidden = rows.some(row => !row.hidden);
    };
    dialog.onkeydown = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        return;
      }
      const buttons = [...results.querySelectorAll("li:not([hidden]) > button")];
      const current = buttons.indexOf(event.target);
      if (event.target === search && event.key === "Enter") {
        event.preventDefault();
        buttons[0]?.click();
      } else if (["ArrowDown", "ArrowUp"].includes(event.key) && (event.target === search || current >= 0)) {
        event.preventDefault();
        const next = current + (event.key === "ArrowDown" ? 1 : -1);
        (next < 0 ? search : buttons[Math.min(next, buttons.length - 1)])?.focus();
      }
    };
    dialog.querySelector("header button").onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    (select.closest("dialog, .billing-desk, .modal-backdrop") || document.getElementById("view")).append(dialog);
    search.value = initial;
    search.oninput();
    dialog.showModal();
  }

  root.addEventListener("pointerdown", event => {
    if (event.button === 0 && event.target.closest("select[data-search-options]:enabled")) event.preventDefault();
  });
  root.addEventListener("click", event => open(event));
  root.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey) return;
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) open(event);
    else if (!event.altKey && /^[\p{L}\p{N}]$/u.test(event.key)) open(event, event.key);
  });
}
