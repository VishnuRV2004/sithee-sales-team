/* Keep the document in place until the browser finishes its print flow. */
export async function printDocument(root) {
  // Safari ignores page breaks inside flex boxes and open dialogs, so print a copy placed directly in the body.
  const copy = root.cloneNode(true), sheet = document.createElement("div");
  sheet.className = "print-root";
  sheet.append(copy);
  document.body.append(sheet);
  try {
    await Promise.all([...copy.querySelectorAll("img")].map(image => image.decode()));
    if (root.isConnected === false) throw new Error("The document was closed before printing");
    await new Promise((resolve, reject) => {
      const finished = () => { window.removeEventListener("afterprint", finished); resolve(); };
      window.addEventListener("afterprint", finished, { once: true });
      try { window.print(); }
      catch (error) { window.removeEventListener("afterprint", finished); reject(error); }
    });
  } finally { sheet.remove(); }
}

export function billingReturnUrl(bill, role) {
  if (!["l1", "l2"].includes(role)) return null;
  return bill.status === "posted" ? "#/new-bill" : `#/new-bill?id=${encodeURIComponent(bill.id)}&preview=1`;
}
