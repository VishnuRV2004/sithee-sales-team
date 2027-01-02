"use strict";
/* Demo seed data — realistic, internally consistent records. */

const { get, run, transaction } = require("./db");
const { hashPassword } = require("./auth");
const { computeInvoice } = require("./gst/tax");
const { makeGstin, isoNow } = require("./util");
const crypto = require("node:crypto");
const { getCompany } = require("./settings");

function seedIfEmpty() {
  const users = get("SELECT COUNT(*) AS c FROM users");
  if (users && users.c > 0) return false;
  seed();
  return true;
}

function seed() {
  if (process.env.NODE_ENV === "production") throw new Error("Demo data is only available in sandbox");
  const company = getCompany();
  const fy = "26-27";

  const users = [
    { username: "main", name: "K. Ramesh", role: "l1", pass: "main123" },
    { username: "prep", name: "S. Priya", role: "l2", pass: "prep123" },
    { username: "owner", name: "V. Sithee", role: "l3", pass: "owner123" }
  ];

  const customers = [
    {
      name: "Sri Balaji Stores", legal: "Sri Balaji Stores", gstin: makeGstin("33", "AAECS1234F"),
      pan: "AAECS1234F", billing: "12, Anderson Road, Coimbatore, Tamil Nadu 641001",
      shipping: "12, Anderson Road, Coimbatore, Tamil Nadu 641001", state: "33", pin: 641001, city: "Coimbatore",
      phone: "9843011223", email: "purchase@sribalaji.in", registered: 1
    },
    {
      name: "Ravi Traders", legal: "Ravi Traders", gstin: "", pan: "", billing: "4, Bazaar Street, Erode, Tamil Nadu 638001",
      shipping: "4, Bazaar Street, Erode, Tamil Nadu 638001", state: "33", pin: 638001, city: "Erode",
      phone: "9443720145", email: "", registered: 0
    },
    {
      name: "Murugan Hotel", legal: "Murugan Hotel", gstin: "", pan: "", billing: "22, Lodge Street, Madurai, Tamil Nadu 625001",
      shipping: "22, Lodge Street, Madurai, Tamil Nadu 625001", state: "33", pin: 625001, city: "Madurai",
      phone: "9486355712", email: "", registered: 0
    },
    {
      name: "Annamalai Supermarket", legal: "Annamalai Super Market Pvt Ltd", gstin: makeGstin("33", "AACCA2211F"),
      pan: "AACCA2211F", billing: "88, NSK Salai, Chennai, Tamil Nadu 600106",
      shipping: "88, NSK Salai, Chennai, Tamil Nadu 600106", state: "33", pin: 600106, city: "Chennai",
      phone: "9444987120", email: "ap@annamalaisupermarket.in", registered: 1
    },
    {
      name: "Kerala Spices Wholesale", legal: "Kerala Spices Wholesale Company", gstin: makeGstin("32", "AAKCS7788Q"),
      pan: "AAKCS7788Q", billing: "41, Market Road, Kochi, Kerala 682001",
      shipping: "41, Market Road, Kochi, Kerala 682001", state: "32", pin: 682001, city: "Kochi",
      phone: "9496012330", email: "buy@keralaspices.in", registered: 1
    }
  ];

  const products = [
    { name: "Sithee Instant Noodles Masala 70g", hsn: "19023090", unit: "PCS", rate: 12, gst: 12, desc: "Instant noodles, masala flavour, 70g single pack" },
    { name: "Sithee Cup Noodles Chicken 90g", hsn: "19023090", unit: "PCS", rate: 35, gst: 12, desc: "Ready-to-eat cup noodles, chicken flavour, 90g" },
    { name: "Sithee Family Pack Noodles 280g", hsn: "19023090", unit: "PCS", rate: 45, gst: 12, desc: "Family pack instant noodles, 280g" },
    { name: "Sithee Atta Noodles 200g", hsn: "19023090", unit: "PCS", rate: 20, gst: 12, desc: "Whole-wheat atta noodles, 200g" },
    { name: "Sithee Masala Paste 50g", hsn: "21033090", unit: "PCS", rate: 10, gst: 12, desc: "Noodle masala paste sachet, 50g" },
    { name: "Sithee Fried Gram Snack 100g", hsn: "21069090", unit: "PCS", rate: 25, gst: 12, desc: "Packaged fried gram snack, 100g" }
  ];

  const hex64 = () => crypto.randomBytes(32).toString("hex");
  const fakeJwt = claims => {
    const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
    const head = b64({ alg: "HS256", typ: "JWT" });
    const body = b64(claims);
    const sig = crypto.createHmac("sha256", "sithee-seed-key").update(head + "." + body).digest("base64url");
    return `${head}.${body}.${sig}`;
  };

  const billDefs = [
    {
      id: "TXN-1042", invoiceNo: "SN2627-0012", date: "2026-12-16", customer: customers[0],
      items: [
        { description: "Sithee Cup Noodles Chicken 90g", hsn: "19023090", unit: "PCS", qty: 2000, rate: 35, gstRate: 12 },
        { description: "Sithee Family Pack Noodles 280g", hsn: "19023090", unit: "PCS", qty: 2000, rate: 40, gstRate: 12 }
      ],
      discount: 0, status: "posted", approved: 1, source: 150000, payment: "30 days credit",
      irn: hex64(),
      ackNo: "112004120014567", ackDt: "2026-12-16 11:06:42", irnStatus: "ACT",
      ewbNo: "331234567890", ewbDt: "2026-12-16 11:07:15", ewbValidTill: "2026-12-19 11:07:15", ewbStatus: "ACT",
      transporter: { name: "Sri Venkateswara Transport", gstin: "33AAECS4871F1ZE", mode: "1", vehicle: "TN01AB1234", distance: 420, docNo: "LR-4471", docDate: "2026-12-14" },
      postedAt: "2026-12-16T05:37:00.000Z", reviewedAt: "2026-12-16T05:35:00.000Z", createdBy: "prep",
      hist: [
        ["16 Dec, 10:02", "Original bill uploaded (₹1,50,000)", "Login 2"],
        ["16 Dec, 10:20", "Draft submitted for review", "Login 2"],
        ["16 Dec, 11:05", "Draft approved", "Login 1"],
        ["16 Dec, 11:06", "E-invoice generated via IRP", "System"],
        ["16 Dec, 11:07", "E-way bill generated", "System"],
        ["16 Dec, 11:07", "Sale posted — record locked", "System"],
        ["18 Dec, 09:40", "Credit note CN2627-0009 linked (−₹20,000)", "Login 1"]
      ],
      creditNotes: [{ id: "CN-09", amount: 20000, reason: "Documented return — 4 cases damaged in transit", irn: null }]
    },
    {
      id: "TXN-1046", invoiceNo: "SN2627-0013", date: "2026-12-17", customer: customers[4],
      items: [
        { description: "Sithee Family Pack Noodles 280g", hsn: "19023090", unit: "PCS", qty: 800, rate: 100, gstRate: 12 },
        { description: "Sithee Cup Noodles Chicken 90g", hsn: "19023090", unit: "PCS", qty: 200, rate: 150, gstRate: 12 }
      ],
      discount: 0, status: "posted", approved: 1, source: 110000, payment: "30 days credit",
      irn: hex64(),
      ackNo: "112005120015678", ackDt: "2026-12-17 12:21:03", irnStatus: "ACT",
      ewbNo: "331234567891", ewbDt: "2026-12-17 12:22:40", ewbValidTill: "2026-12-21 12:22:40", ewbStatus: "ACT",
      transporter: { name: "Kochi Coastal Carriers", gstin: "31AAKCC2201F1ZG", mode: "1", vehicle: "KL07CD4567", distance: 610, docNo: "LR-9902", docDate: "2026-12-15" },
      postedAt: "2026-12-17T06:53:00.000Z", reviewedAt: "2026-12-17T06:45:00.000Z", createdBy: "prep",
      hist: [
        ["17 Dec, 09:12", "Original bill uploaded (₹1,10,000)", "Login 2"],
        ["17 Dec, 09:30", "Draft submitted for review", "Login 2"],
        ["17 Dec, 12:15", "Draft approved", "Login 1"],
        ["17 Dec, 12:21", "E-invoice generated via IRP (inter-state, IGST)", "System"],
        ["17 Dec, 12:22", "E-way bill generated", "System"],
        ["17 Dec, 12:23", "Sale posted — record locked", "System"]
      ],
      creditNotes: []
    },
    {
      id: "TXN-1043", invoiceNo: null, date: "2026-12-16", customer: customers[1],
      items: [
        { description: "Sithee Family Pack Noodles 280g", hsn: "19023090", unit: "PCS", qty: 1500, rate: 40, gstRate: 12 },
        { description: "Sithee Cup Noodles Chicken 90g", hsn: "19023090", unit: "PCS", qty: 1000, rate: 60, gstRate: 12 },
        { description: "Sithee Fried Gram Snack 100g", hsn: "21069090", unit: "PCS", qty: 1000, rate: 25, gstRate: 12 }
      ],
      discount: 7150, status: "awaiting", approved: 0, source: 145000,
      ai: { reason: "Volume discount agreed on 1,000 cartons — supported by purchase order PO-8841", reviewer: "S. Priya (Login 2)" },
      payment: "30 days credit", createdBy: "prep",
      hist: [
        ["16 Dec, 09:12", "Original bill uploaded (₹1,45,000)", "Login 2"],
        ["16 Dec, 09:13", "Flagged — unregistered bill above ₹1,00,000", "System"],
        ["16 Dec, 09:26", "AI-assist proposed revised draft (₹1,37,850 + GST)", "AI assist"],
        ["16 Dec, 09:31", "Draft submitted for review", "Login 2"]
      ],
      creditNotes: []
    },
    {
      id: "TXN-1045", invoiceNo: null, date: "2026-12-17", customer: customers[3],
      items: [
        { description: "Sithee Instant Noodles Masala 70g", hsn: "19023090", unit: "PCS", qty: 500, rate: 90, gstRate: 12 },
        { description: "Sithee Family Pack Noodles 280g", hsn: "19023090", unit: "PCS", qty: 400, rate: 120, gstRate: 12 }
      ],
      discount: 0, status: "awaiting", approved: 0, source: 93000, payment: "15 days credit",
      createdBy: "prep",
      hist: [
        ["17 Dec, 08:55", "Original bill uploaded (₹93,000)", "Login 2"],
        ["17 Dec, 08:58", "Draft submitted for review", "Login 2"]
      ],
      creditNotes: []
    },
    {
      id: "TXN-1044", invoiceNo: null, date: "2026-12-18", customer: customers[2],
      items: [
        { description: "Sithee Cup Noodles Chicken 90g", hsn: "19023090", unit: "PCS", qty: 1200, rate: 35, gstRate: 12 },
        { description: "Sithee Atta Noodles 200g", hsn: "19023090", unit: "PCS", qty: 1200, rate: 25, gstRate: 12 }
      ],
      discount: 0, status: "preparing", approved: 0, source: 72000, payment: "Cash on delivery",
      createdBy: "prep",
      hist: [
        ["18 Dec, 08:55", "Original bill uploaded (₹72,000)", "Login 2"]
      ],
      creditNotes: []
    }
  ];

  transaction(() => {
    run("INSERT INTO settings(key,value) VALUES('sandbox_seeded','true') ON CONFLICT(key) DO NOTHING");
    for (const u of users) {
      const { hash, salt } = hashPassword(u.pass);
      run(`INSERT INTO users(username,name,role,password_hash,salt,active,created_at) VALUES(?,?,?,?,?,?,?)`,
        u.username, u.name, u.role, hash, salt, 1, isoNow());
    }
    const customerIds = {};
    for (const c of customers) {
      const res = run(`INSERT INTO customers(name,legal_name,gstin,pan,billing_address,shipping_address,state_code,pin,phone,email,is_registered,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        c.name, c.legal, c.gstin, c.pan, c.billing, c.shipping, c.state, c.pin, c.phone, c.email, c.registered, isoNow());
      customerIds[c.name] = res.lastInsertRowid;
    }
    for (const p of products) {
      run(`INSERT INTO products(name,description,hsn,unit,rate,gst_rate,active) VALUES(?,?,?,?,?,?,?)`,
        p.name, p.desc, p.hsn, p.unit, p.rate, p.gst, 1);
    }

    for (const b of billDefs) {
      const c = b.customer;
      const computed = computeInvoice(b.items, {
        discount: b.discount || 0,
        supplierStateCode: company.stateCode,
        placeOfSupply: c.state
      });
      const sourceValue = b.source;
      const now = new Date(b.date + "T10:00:00+05:30").toISOString();
      run(`INSERT INTO bills(
          id, invoice_no, invoice_date, customer_id, customer_name, customer_gstin, customer_state, customer_address,
          customer_pan, customer_pin, customer_city, customer_phone, customer_email, place_of_supply,
          items, discount, subtotal, taxable, cgst, sgst, igst, cess, round_off, total,
          source_value, ai_revised, ai_reason, ai_reviewer, ai_analysis, status, approved,
          approval_note, reviewed_by, reviewed_at, irn, ack_no, ack_dt, irn_status,
          signed_invoice, signed_qr, irn_payload, irn_response, ewb_no, ewb_dt, ewb_valid_till,
          ewb_payload, ewb_response, ewb_status, transporter, dispatch_from, ship_to,
          payment_terms, notes, fy, created_by, created_at, updated_at, posted_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        b.id, b.invoiceNo, b.date, customerIds[c.name], c.name, c.gstin || null, c.state, c.billing,
        c.pan || null, c.pin, c.city || "", c.phone, c.email || null, c.state,
        JSON.stringify(computed.items), computed.discount, computed.subtotal, computed.taxable,
        computed.cgst, computed.sgst, computed.igst, computed.cess, computed.roundOff, computed.total,
        sourceValue, b.ai ? 1 : 0, b.ai?.reason || null, b.ai?.reviewer || null, null,
        b.status, b.approved, null, b.approved ? "main" : null, b.approved ? (b.reviewedAt || now) : null,
        b.irn || null, b.ackNo || null, b.ackDt || null, b.irnStatus || null,
        b.irn ? fakeJwt({ doc: b.invoiceNo, irn: b.irn, amt: b.source }) : null,
        b.irn ? fakeJwt({ Irn: b.irn, AckNo: b.ackNo, AckDt: b.ackDt, Gstin: company.gstin, DocNo: b.invoiceNo, TotInvVal: b.source, IrnSt: "ACT" }) : null,
        null, null,
        b.ewbNo || null, b.ewbDt || null, b.ewbValidTill || null, null, null, b.ewbStatus || null,
        b.transporter ? JSON.stringify(b.transporter) : null, company.address1, c.shipping,
        b.payment, null, fy, b.createdBy, now, now, b.postedAt || null);

      for (const h of b.hist) {
        const [datePart, timePart] = h[0].split(", ");
        const [day, monthName] = datePart.split(" ");
        const months = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
        const [hh, mm] = timePart.split(":").map(Number);
        const ts = new Date(Date.UTC(2026, months[monthName], Number(day), hh - 5, mm - 30, 0)).toISOString();
        run(`INSERT INTO audit(bill_id,actor,role,action,detail,created_at) VALUES(?,?,?,?,?,?)`,
          b.id, h[2] === "System" ? "system" : h[2] === "AI assist" ? "ai-assist" : h[2],
          h[2] === "System" ? "system" : h[2] === "AI assist" ? "ai" : (h[2] === "Login 1" ? "l1" : "l2"),
          h[1], null, ts);
      }
      for (const cn of b.creditNotes || []) {
        run(`INSERT INTO credit_notes(id,bill_id,cn_no,amount,reason,irn,irn_status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
          cn.id, b.id, "CN2627-0009", cn.amount, cn.reason, cn.irn, null, "main", "2026-12-18T04:10:00.000Z");
      }
    }

    run("INSERT INTO counters(name,value) VALUES(?,?)", "invoice:26-27", 13);
    run("INSERT INTO counters(name,value) VALUES(?,?)", "txn", 1046);
    run("INSERT INTO counters(name,value) VALUES(?,?)", "cnid", 9);
    run("INSERT INTO counters(name,value) VALUES(?,?)", "cn:26-27", 9);
  });
}

module.exports = { seedIfEmpty, seed };
