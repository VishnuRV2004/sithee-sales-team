import { get, getSvg } from "./api.js";
import { invoiceMarkup } from "./views/invoice.js";
import { ewayBillMarkup } from "./views/eway-bill.js";

let pdfLoader;
function loadPdf() {
  if (!pdfLoader) pdfLoader = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/vendor/html2pdf-0.14.0.bundle.min.js";
    script.onload = () => {
      if (typeof window.html2pdf === "function") resolve(window.html2pdf);
      else reject(new Error("PDF export could not start"));
    };
    script.onerror = () => reject(new Error("PDF export could not load"));
    document.head.append(script);
  }).catch(error => { pdfLoader = undefined; throw error; });
  return pdfLoader;
}

async function qrPng(path) {
  const svg = new DOMParser().parseFromString(await getSvg(path), "image/svg+xml").documentElement;
  const [, , width, height] = (svg.getAttribute("viewBox") || "").trim().split(/\s+/).map(Number);
  if (!(width > 0 && height > 0)) throw new Error("The document QR is invalid");
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas.toDataURL("image/png");
}

function invoiceCompany(company, seller) {
  if (!seller) return company;
  return {
    ...company,
    legalName: seller.LglNm, address1: seller.Addr1 || "", address2: seller.Addr2 || "",
    city: seller.Loc, pin: seller.Pin, gstin: seller.Gstin, phone: seller.Ph || "",
    stateCode: String(seller.Stcd).padStart(2, "0"),
  };
}

export async function downloadBillDocument(id, kind, state) {
  const { bill } = await get(`/api/bills/${encodeURIComponent(id)}`);
  const eInvoice = kind === "irn";
  const eWay = kind === "ewb";
  if (bill.deletedAt) throw new Error("This bill has been deleted");
  if (eInvoice && (!bill.irnActive || !bill.signedQr)) throw new Error("An active e-invoice with a signed QR is required");
  if (eWay && !bill.ewbNo) throw new Error("Generate the e-way bill before downloading it");
  if (!eInvoice && !eWay && bill.status !== "posted") throw new Error("Post the sale before downloading the tax invoice");
  const stage = document.createElement("div");
  stage.className = "bill-pdf-stage";
  stage.setAttribute("aria-hidden", "true");
  const states = state.meta?.states || {};
  stage.innerHTML = eWay
    ? ewayBillMarkup(bill, states)
    : invoiceMarkup(bill, invoiceCompany(state.company, bill.irnPayload?.SellerDtls), states, "official",
      { eInvoice, sandbox: bill.irnSimulated || state.gstMode === "sandbox" });
  const sheet = stage.firstElementChild;
  sheet.classList.add("bill-pdf-sheet");
  const qr = sheet.querySelector('img[src^="/api/"]');
  if (qr) qr.src = await qrPng(qr.getAttribute("src"));
  const html2pdf = await loadPdf();
  document.body.append(stage);
  try {
    await Promise.all([...sheet.querySelectorAll("img")].map(image => image.decode()));
    await document.fonts.ready;
    const identifier = eWay ? bill.ewbNo : bill.invoiceNo || bill.id;
    const documentName = eInvoice ? "e-invoice" : eWay ? "e-way-bill" : "tax-invoice";
    await html2pdf().set({
      margin: 10,
      filename: `${documentName}-${String(identifier).replace(/[^a-z0-9._-]/gi, "_")}.pdf`,
      image: { type: "png" },
      html2canvas: { scale: 2, windowWidth: 1024, scrollY: 0, logging: false },
      jsPDF: { unit: "mm", format: "a4", orientation: "portrait", compress: true },
      pagebreak: { mode: ["css"], avoid: ["tr", ".inv-totals", ".inv-foot", ".inv-eway-summary", ".eway-transport"] },
      enableLinks: false,
    }).from(sheet).save();
  } finally { stage.remove(); }
}
