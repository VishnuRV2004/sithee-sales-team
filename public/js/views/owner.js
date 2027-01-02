/* Owner view — business priorities, reconciliation and GST compliance. */

import { get, downloadCsv } from "../api.js";
import { showRevisionDetails, historyForRole } from "../presentation.js";
import { barChart, emptyState, money, num, todayISO } from "../ui.js";
import { activityTimeline } from "../activity-timeline.js";
import { bindListSearch, esc, exported, icon, kpi, listSearchField, money2, qty, simpleHeader } from "../operations-ui.js";
import { activityPeriod } from "../operations-overview.js";
import { inventoryUrl } from "./inventory-dashboard.js";

function attentionCard(title, value, detail, href, symbol) {
  return `<a class="card owner-attention-card" href="${esc(href)}">
    <span class="owner-card-heading"><span class="icon-box">${icon(symbol)}</span>${esc(title)}${icon("chevron", 14, "owner-card-arrow")}</span>
    <strong class="owner-card-value">${esc(value)}</strong>
    <small>${esc(detail)}</small>
  </a>`;
}

function ownerPanel(title, body, { subtitle, href, link, search } = {}) {
  return `<section class="card owner-panel"${search ? ' data-search-section' : ''}>
    <header class="card-head">
      <div><h3 class="card-title">${esc(title)}</h3>${subtitle ? `<p class="card-sub">${esc(subtitle)}</p>` : ""}</div>
      ${href ? `<a class="ops-panel-link" href="${esc(href)}">${esc(link)} ${icon("chevron")}</a>` : ""}
    </header>
    ${search ? `<div class="record-search-bar">${listSearchField(search)}</div>` : ""}
    <div class="owner-panel-body">${body}</div>
  </section>`;
}

function detailLines(rows) {
  return rows.map(([label, value]) => `<div class="detail-line"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join("");
}

export async function render(root, ctx) {
  const requestedHash = location.hash;
  const today = todayISO();
  const reportPeriod = new URLSearchParams({ from: today, to: today });
  const [data, operations, incoming] = await Promise.all([
    get("/api/owner/summary"),
    get("/api/reports/operations?" + reportPeriod).catch(() => null),
    get("/api/purchases?status=draft").catch(() => null)
  ]);
  if (location.hash !== requestedHash) return;

  const { summary, series, topCustomers, pendingDocs } = data;
  const activity = historyForRole(data.activity, ctx.state.user.role);
  const stock = operations?.summary;
  const stockCount = stock?.lowStock === undefined ? "—" : qty(stock.lowStock);
  const coming = incoming?.purchases.length;
  const reportMoney = amount => amount === undefined ? "—" : money2(amount);
  const postedShare = summary.represented ? Math.max(0, Math.min(100, summary.taxable / summary.represented * 100)) : 0;

  const priorities = [
    attentionCard("Overdue customer bills", reportMoney(stock?.overdueReceivables),
      stock ? "Receipts to follow up" : "Balances unavailable", "#/accounts?type=customer&tab=bills&due=late", "arrowDown"),
    attentionCard("Overdue supplier bills", reportMoney(stock?.overduePayables),
      stock ? "Payments to review" : "Balances unavailable", "#/accounts?type=supplier&tab=bills&due=late", "arrowUp"),
    attentionCard("Products running low", stockCount,
      stock ? `${money2(stock.stockValue)} in current stock` : "Stock counts unavailable", inventoryUrl("stock", { status: "low" }), "building"),
    attentionCard("Incoming purchases", coming === undefined ? "—" : qty(coming),
      coming === undefined ? "Purchase count unavailable" : "Awaiting goods", "#/purchases?tab=bills&status=draft", "truck")
  ].join("");

  const reconciliation = `
    <p class="owner-amount">${money2(summary.represented)}</p>
    <p class="card-sub">Total of posted taxable sales and original values of bills still in the pipeline.</p>
    ${summary.represented > 0 ? `<div class="owner-reconciliation-bar" aria-hidden="true"><span style="width:${postedShare}%"></span></div>` : ""}
    ${detailLines([
      ["Posted taxable sales", money2(summary.taxable)],
      ["Original pipeline value", money2(summary.pipelineValue)],
      ["Credit notes issued", money2(summary.adjustments)]
    ])}`;

  const trend = barChart(series.map(month => ({
    label: month.label, value: month.total, short: num(month.total).replace(/\.00$/, "")
  })), { height: 185 }) + `<div class="legend owner-chart-legend">${series.map(month =>
    `<span>${esc(month.label)} <b>${money(month.total)}</b></span>`).join("")}</div>`;

  const gst = detailLines([
    ["Taxable value", money2(summary.taxable)],
    ["CGST", money2(summary.cgst)],
    ["SGST", money2(summary.sgst)],
    ["IGST", money2(summary.igst)],
    ...(summary.cess ? [["Cess", money2(summary.cess)]] : []),
    ["Total tax collected", money2(summary.taxCollected)]
  ]);

  const customers = topCustomers.length ? `<div class="top-cust">${topCustomers.map((customer, index) =>
    `<div class="row" data-list-row><span class="rank">${index + 1}</span><b>${esc(customer.name)}</b><span class="num strong">${money2(customer.value)}</span></div>`).join("")}</div>` : '<p class="muted">No posted sales yet.</p>';

  const documents = pendingDocs.length ? pendingDocs.map(doc => `<div class="activity-row" data-list-row>
    <span class="activity-dot ${doc.status === "posted" ? "ok" : "warn"}"></span>
    <div class="grow"><div><b class="mono">${esc(doc.invoice_no || doc.id)}</b> · ${esc(doc.customer_name)}</div>
      <small>${money2(doc.total)} · IRN ${doc.irn_status === "ACT" ? "issued" : "pending"} · E-way ${doc.ewb_status === "ACT" ? "issued" : "pending"}</small></div>
    <a class="btn btn-sm" href="#/bills/${encodeURIComponent(doc.id)}">Open</a>
  </div>`).join("") : emptyState("All documents issued", "Nothing pending for posted or approved sales.", "check");

  const history = activityTimeline(activity, { compact: true });

  root.innerHTML = `<div class="simple-page ops-workspace owner-workspace" data-workspace="owner">
    ${simpleHeader("Owner dashboard", "Review sales, cash, stock and compliance.", `
      <button type="button" class="btn" id="export-btn">${icon("download")} Export register</button>
      <a class="btn btn-primary" href="#/reports?tab=gst">${icon("reports")} GST report</a>
    `)}

    <section class="owner-section" aria-labelledby="owner-attention">
      <h2 id="owner-attention" class="section-title">Needs attention</h2>
      <div class="owner-attention-grid">${priorities}</div>
    </section>

    <section class="owner-section" aria-labelledby="owner-sales">
      <h2 id="owner-sales" class="section-title">Sales and reconciliation</h2>
      <div class="kpi-grid ops-metrics owner-kpis">
        ${kpi("Posted invoices", qty(summary.postedCount), money(summary.invoiceTotal) + " invoiced")}
        ${kpi("Net invoiced", money(summary.netInvoiced), "After credit notes")}
        ${kpi("GST liability", money(summary.taxCollected), "On posted sales")}
        ${kpi("Pipeline value", money(summary.pipelineValue), qty(summary.pipelineCount) + " unposted bills")}
        ${kpi("IRN compliance", summary.irnCompliance + "%", `${summary.irnIssued} of ${summary.irnRequired} issued`)}
      </div>
      <div class="owner-panel-grid">
        ${ownerPanel("Sales reconciliation", reconciliation)}
        ${ownerPanel("Monthly posted sales", trend, { subtitle: "Taxable sales · Last six months", href: "#/bills?status=posted", link: "Posted sales" })}
      </div>
      ${showRevisionDetails(ctx.state.user.role) ? '<p class="help-note mt-2">When a revised draft is posted, its official value replaces its original pipeline amount. The original remains in the bill history.</p>' : ""}
    </section>

    <section class="owner-section" aria-labelledby="owner-gst">
      <h2 id="owner-gst" class="section-title">Customers and GST</h2>
      <div class="owner-panel-grid">
        ${ownerPanel("Top customers", customers, { subtitle: "By posted taxable sales", href: "#/accounts?type=customer&tab=directory", link: "Customer accounts", search: topCustomers.length && "Search customers" })}
        ${ownerPanel("GST liability summary", gst, { href: "#/reports?tab=gst", link: "Detailed GST report" })}
      </div>
    </section>

    <section class="owner-section" aria-labelledby="owner-documents">
      <h2 id="owner-documents" class="section-title">Documents and activity</h2>
      <div class="owner-panel-grid">
        ${ownerPanel("Pending GST documents", documents, { href: "#/bills", link: "Sales register", search: pendingDocs.length && "Search pending documents" })}
        ${ownerPanel("Recent activity", history, { href: "#/reports?tab=audit", link: "Audit trail", search: activity.length && "Search activity" })}
      </div>
    </section>
  </div>`;

  bindListSearch(root);
  root.querySelector("#export-btn").onclick = () => exported(() =>
    downloadCsv("/api/reports/export", `sithee-owner-${today}.csv`));
}
