import { post } from "./api.js";
import { esc, fmtDateTime, icon, money, openModal, setBusy, todayISO, toast } from "./ui.js";

export function openEwayGeneration(bill, defaultTransporter, onGenerated) {
  const t = bill.transporter || defaultTransporter || {};
  const { root: m, close } = openModal({
    title: "Generate e-way bill",
    subtitle: "Transport details are part of the e-way bill. Keep the vehicle number exact.",
    size: "modal-lg",
    body: `
      <div class="form-grid">
        <label class="field span-2"><span>Transporter name <span class="required">*</span></span><input class="input" name="name" value="${esc(t.name || "")}" placeholder="Sri Venkateswara Transport"></label>
        <label class="field"><span>Transporter GSTIN (optional)</span><input class="input mono" name="gstin" value="${esc(t.gstin || "")}" placeholder="33AAECS4871F1ZE" maxlength="15"></label>
        <label class="field"><span>Transport mode</span><select class="select" name="mode">
          <option value="1" ${String(t.mode) === "1" ? "selected" : ""}>Road</option>
          <option value="2" ${String(t.mode) === "2" ? "selected" : ""}>Rail</option>
          <option value="3" ${String(t.mode) === "3" ? "selected" : ""}>Air</option>
          <option value="4" ${String(t.mode) === "4" ? "selected" : ""}>Ship</option>
        </select></label>
        <label class="field"><span>Vehicle / vessel number <span class="required">*</span></span><input class="input mono" name="vehicle" value="${esc(t.vehicle || "")}" placeholder="TN01AB1234"></label>
        <label class="field"><span>Distance (km) <span class="required">*</span></span><input class="input num" type="number" min="1" max="5000" name="distance" value="${esc(t.distance || 120)}"><div class="hint">Validity is calculated at 200 km per day (minimum 1 day).</div></label>
        <label class="field"><span>Transport document no.</span><input class="input" name="docNo" value="${esc(t.docNo || "")}" placeholder="LR-4471"></label>
        <label class="field"><span>Document date</span><input class="input" type="date" name="docDate" value="${esc(t.docDate || todayISO())}"></label>
      </div>
      <div class="alert-strip mt-2">${icon("truck")}<div>Consignment value for e-way bill: <b>${money(bill.assessment.value)}</b> · IRN: ${bill.irn ? "available" : "not generated"} · validity <b>${Math.min(30, Math.max(1, Math.ceil(Number(t.distance || 120) / 200)))} day${Math.min(30, Math.max(1, Math.ceil(Number(t.distance || 120) / 200))) === 1 ? "" : "s"}</b>.</div></div>`,
    footer: `<button class="btn" data-cancel>Cancel</button><button class="btn btn-primary" data-ok>${icon("truck")} Generate e-way bill</button>`
  });
  m.querySelector("[data-cancel]").onclick = close;
  m.querySelector("[name=distance]").oninput = e => {
    const days = Math.min(30, Math.max(1, Math.ceil(Number(e.target.value || 1) / 200)));
    m.querySelector(".alert-strip div").innerHTML = `Consignment value for e-way bill: <b>${money(bill.assessment.value)}</b> · IRN: ${bill.irn ? "available" : "not generated"} · validity <b>${days} day${days === 1 ? "" : "s"}</b>.`;
  };
  m.querySelector("[data-ok]").onclick = async e => {
    const v = {};
    m.querySelectorAll("[name]").forEach(el => { v[el.name] = el.value; });
    setBusy(e.target, true, "Generating…");
    try {
      const res = await post(`/api/bills/${encodeURIComponent(bill.id)}/ewb`, { transporter: v });
      close();
      onGenerated(res.bill);
      toast("E-way bill generated", "ok", res.bill.ewbNo + " · valid till " + fmtDateTime(res.bill.ewbValidTill));
    } catch (err) { toast(err.message, "err"); setBusy(e.target, false); }
  };
}
