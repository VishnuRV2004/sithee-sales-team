/* Route print/search keys through the billing desk, including its existing guards. */
export function billingShortcut(event, doc) {
  if (event.defaultPrevented || event.isComposing || !doc.body.classList.contains("billing-focus")) return;
  const desk = doc.getElementById("view").querySelector(".billing-desk");
  if (!desk) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
    event.preventDefault();
    if (event.repeat || desk.querySelector("dialog[open]:not(#billing-print-area), .billing-overlay:not([hidden])") || doc.getElementById("modal-root").children.length) return;
    desk.querySelector(desk.querySelector("#billing-print-area").open ? "#billing-preview-print" : "#billing-print")?.click();
    return;
  }
  if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
  if (doc.querySelector("dialog[open], .billing-overlay:not([hidden])") || doc.getElementById("modal-root").children.length) return;
  const search = doc.getElementById("billing-product-search");
  if (!search || search.disabled || search.closest("fieldset:disabled")) return;
  event.preventDefault(); search.focus({ preventScroll: true });
}
