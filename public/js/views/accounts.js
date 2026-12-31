import { get, post, put } from '../api.js';
import { accountsMarkup } from './accounts-markup.js';
import { accountsOverview, accountsUrl } from './accounts-overview.js';
import { option, select, slideWorkspaceTab } from '../operations-ui.js';
import { latestDocumentFirst } from '../operations-overview.js';
let active, activeExport;
export function accountsMarkupFor(role) {
 return role==='l2' ? accountsMarkup.replace(/<button\b[^>]*data-tab="(?:supplier|expenses)"[^>]*>[^<]*<\/button>/g,'') : accountsMarkup;
}
export function closeDialogs(){if(active){active.querySelector('dialog[open]')?.close();active=null}activeExport?.remove();activeExport=null}
export async function render(root,ctx){
 const requestedHash=location.hash, viewer=ctx.state.user;
 const customerOnly=viewer.role==='l2';
 const writable=['l1','l2','admin'].includes(viewer.role);
 const container=document.createElement('div');container.className='accounts-module'+(writable?'':' readonly');container.dataset.workspace='accounts';
 container.innerHTML=accountsMarkupFor(viewer.role);let db, workspace;
let TODAY=(()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`})();
const day=(offset)=>{const d=new Date(TODAY+'T12:00:00');d.setDate(d.getDate()+offset);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`};
const cents=value=>{if(!/^(?:\d+)(?:\.\d{1,2})?$/.test(String(value).trim()))throw Error('Enter a positive amount with up to two decimals.');const n=Math.round(Number(value)*100);if(!Number.isSafeInteger(n)||n>1e12)throw Error('Amount is too large.');return n};
const money=n=>'₹'+(n/100).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
const date=s=>s?new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric'}).format(new Date(s+'T12:00:00')):'—';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const daysLate=due=>due?Math.max(0,Math.round((Date.parse(TODAY+'T12:00:00Z')-Date.parse(due+'T12:00:00Z'))/86400000)):0;
const isoValid=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const EXPENSE_CATEGORIES=['Rent','Transport','Electricity','Staff','Repairs','Other'];
const METHODS=['Cash','UPI','Card','Bank transfer','Cheque','Split'];

function allocate(db,partyId,amount,billId){let left=amount;return db.bills.filter(b=>b.partyId===partyId&&(!billId||b.id===billId)).filter(b=>b.available>0).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')||a.date.localeCompare(b.date)).map(b=>{const n=Math.min(left,b.available);left-=n;return {billId:b.id,amount:n}}).filter(a=>a.amount>0)}

let busy=false, expenseRequestId='', loadRequest=0;
function editingAccount(){return modal.open||busy||container.querySelector('#list')?.contains(document.activeElement)||container.contains(document.activeElement)&&document.activeElement.matches('input,textarea,select')}
async function reloadData(background=false){
  const request=++loadRequest;
  const data=await get('/api/accounts/workspace');
  if(request!==loadRequest||location.hash!==requestedHash||ctx.state.user!==viewer||active===container&&!container.isConnected||background&&editingAccount())return false;
  if(background&&JSON.stringify(data)===JSON.stringify(workspace))return false;
  TODAY=data.today;
  workspace=data;
  db={parties:[],bills:[],events:[],expenses:[],audit:[]};
  for(const [type,group] of [['customer',data.customers],['supplier',data.suppliers]]){
    for(const p of group.parties)db.parties.push({id:type+':'+p.id,sourceId:p.id,type,name:p.name,phone:p.phone||'',city:p.address||''});
    for(const d of group.documents)db.bills.push({id:type+':'+d.id,sourceId:d.id,type,no:d.invoiceNo||d.id,partyId:type+':'+d.partyId,
      date:d.date,postedAt:d.postedAt,createdAt:d.createdAt,due:d.dueDate,total:Math.round(d.total*100),paid:Math.round(d.paid*100),adjusted:Math.round(d.creditTotal*100),
      balance:Math.round(d.outstanding*100),pending:Math.round(d.pending*100),available:Math.round(d.available*100),closed:d.closedDate,
      status:d.outstanding<=0?'Closed':d.daysOverdue>0?'Overdue':d.paid||d.creditTotal?'Part paid':'Open',items:d.items||[],source:'bill'});
  }
  db.events=data.payments.map(e=>({...e,partyId:e.partyType+':'+e.partyId,amount:Math.round(e.amount*100),
    createdAt:e.createdAt||e.date,parts:e.parts.map(p=>({...p,amount:Math.round(p.amount*100)})),allocations:e.allocations.map(a=>({billId:e.partyType+':'+a.billId,amount:Math.round(a.amount*100)}))}));
  db.expenses=data.expenses.map(e=>({...e,amount:Math.round(e.amount*100)}));
  return true;
}
async function mutate(action){
  if(!writable)throw Error('This workspace has read-only access.');
  if(busy)throw Error('Please wait for the current payment to finish saving.');
  busy=true;const buttons=[...container.querySelectorAll('#modal [form]')];buttons.forEach(b=>b.disabled=true);
  try{
    const result=await action();
    if(!await reloadData())throw Error('This account page is no longer open.');
    return result;
  }finally{busy=false;buttons.forEach(b=>b.disabled=false)}
}
async function addEvent(_db,input){
  const p=party(input.partyId);
  if(input.kind==='adjustment'){
    const b=info(input.allocations[0].billId);
    const r=await mutate(()=>post('/api/accounts/credits',{type:p.type,partyId:p.sourceId,billId:b.sourceId,amount:input.amount/100,date:input.date,reference:input.reference,reason:input.note}));
    return db.events.find(e=>e.id===r.credit.id);
  }
  const r=await mutate(()=>post('/api/accounts/payments',{requestId:payContext.requestId,type:p.type,partyId:p.sourceId,amount:input.amount/100,
    date:input.date,method:input.method,reference:input.reference,account:input.account,note:input.note,state:input.state,settledDate:input.settledDate,
    parts:input.parts.map(p=>({...p,amount:p.amount/100})),allocations:input.allocations.map(a=>({billId:info(a.billId).sourceId,amount:a.amount/100}))}));
  return db.events.find(e=>e.id===r.payment.id);
}
async function clearEvent(_db,id,date){await mutate(()=>post('/api/accounts/payments/'+encodeURIComponent(id)+'/clear',{date}))}
async function reverseEvent(_db,id,reason){await mutate(()=>post('/api/accounts/payments/'+encodeURIComponent(id)+'/reverse',{reason}))}
async function changeDueDate(id,dueDate,reason){const b=info(id);await mutate(()=>put('/api/accounts/bills/'+b.type+'/'+encodeURIComponent(b.sourceId)+'/due-date',{dueDate,reason}))}
async function addExpense(_db,input){await mutate(()=>post('/api/accounts/expenses',{...input,amount:input.amount/100,requestId:expenseRequestId}))}
async function cancelExpense(_db,id,reason){await mutate(()=>post('/api/accounts/expenses/'+encodeURIComponent(id)+'/cancel',{reason}))}
function showBill(id){const b=info(id),p=party(b.partyId);show(esc(b.no),esc(p.name),`<div class="ledger-summary"><div><span>Bill total</span><strong>${money(b.total)}</strong></div><div><span>Paid</span><strong>${money(b.paid)}</strong></div><div><span>Balance</span><strong>${money(b.balance)}</strong></div></div><div class="ledger-wrap"><table><thead><tr><th>Product</th><th class="end">Qty</th><th class="end">Rate</th><th class="end">GST</th><th class="end">Total</th></tr></thead><tbody>${b.items.map(i=>`<tr><td>${esc(i.description||i.name)}</td><td class="end">${esc(i.qty)}</td><td class="end">${money(Math.round(i.rate*100))}</td><td class="end">${esc(i.gstRate)}%</td><td class="end">${money(Math.round(i.amount*100))}</td></tr>`).join('')}</tbody></table></div><p class="note">Bill date ${date(b.date)} · Due ${date(b.due)}${b.closed?' · Closed '+date(b.closed):''}</p>`,`<button class="btn" data-act="ledger" data-id="${p.id}">Account</button>${b.available>0&&writable?`<button class="btn primary" data-act="payment" data-id="${b.id}">${p.type==='customer'?'Receive':'Pay'}</button>`:''}`,true)}

const ui={category:'',tab:'customer',view:'bills',search:'',status:'open',from:'',to:'',closedFrom:'',closedTo:'',method:''};
const $=s=>container.querySelector(s);const modal=$('#modal');let ledgerParty='',payContext=null;let toastTimer;
function save(){$('#storage-note').textContent='Saved to workspace'}
function toast(text){$('#toast').textContent=text;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').textContent='',4200)}
function party(id){return db.parties.find(p=>p.id===id)}
function info(id){return db.bills.find(b=>b.id===id)||{id,no:id.split(':').slice(1).join(':'),balance:0,closed:'',available:0}}
function bAll(type){return db.bills.filter(b=>!type||party(b.partyId).type===type)}
function total(rows,key='balance'){return rows.reduce((s,r)=>s+r[key],0)}
function badge(text){return `<span class="badge ${esc(text.toLowerCase().replaceAll(' ','-'))}">${esc(text)}</span>`}
function matchesText(...values){return !ui.search||values.join(' ').toLowerCase().includes(ui.search.toLowerCase())}
function dateMatch(d){return (!ui.from||d>=ui.from)&&(!ui.to||d<=ui.to)}
function visibleBills(){return bAll(ui.tab).filter(b=>{const p=party(b.partyId);return matchesText(p.name,p.phone,p.id,p.city,b.id,b.no,...db.events.filter(e=>e.allocations.some(a=>a.billId===b.id)).map(e=>e.reference))&&dateMatch(b.date)&&(!ui.closedFrom||b.closed&&b.closed>=ui.closedFrom)&&(!ui.closedTo||b.closed&&b.closed<=ui.closedTo)&&(!ui.method||db.events.some(e=>e.state!=='reversed'&&e.method===ui.method&&e.allocations.some(a=>a.billId===b.id)))&&(ui.status==='all'||ui.status==='open'&&b.balance>0||ui.status==='overdue'&&b.balance>0&&daysLate(b.due)>0||ui.status==='partial'&&b.balance>0&&(b.paid>0||b.adjusted>0)||ui.status==='closed'&&b.balance===0||ui.status==='soon'&&b.balance>0&&b.due>=TODAY&&b.due<=day(7)||ui.status==='undated'&&b.balance>0&&!b.due||ui.status==='pending'&&b.pending>0)}).sort((a,b)=>ui.tab==='customer'?latestDocumentFirst(a,b):(a.balance===0)-(b.balance===0)||a.due.localeCompare(b.due))}
const paymentNumber = event => event.billNumber || event.id;
const paymentNumberLabel = event => event.billNumber ? 'Bill number' : 'Record number';
const billNumberCaption = event => event.billNumber ? paymentNumberLabel(event) + ' ' + paymentNumber(event) : '';
const paymentStatementReference = event => [billNumberCaption(event), event.reference].filter(Boolean).join(' · ');
function visibleEvents(){return db.events.filter(e=>matchesText(party(e.partyId).name,party(e.partyId).phone,e.id,paymentNumber(e),e.reference,e.method,...e.allocations.map(a=>info(a.billId).no))&&dateMatch(e.date)&&(!ui.method||e.method===ui.method)&&(ui.status==='all'||e.state===ui.status)&&(!ui.closedFrom||e.settledDate&&e.settledDate>=ui.closedFrom)&&(!ui.closedTo||e.settledDate&&e.settledDate<=ui.closedTo)).sort((a,b)=>b.date.localeCompare(a.date)||b.createdAt.localeCompare(a.createdAt))}
function render(){
 const overview=ui.tab==='overview';
 const selectedTab=$('#tab-'+ui.tab);
 const previousTab=$('[data-tab][tabindex="0"]');
 const slideStart=previousTab!==selectedTab ? previousTab?.getBoundingClientRect() : null;
 if(slideStart) previousTab.classList.remove('ops-tab-slide');
 container.querySelectorAll('[data-tab]').forEach(el=>{const on=el===selectedTab;el.setAttribute('aria-selected',on);el.tabIndex=on?0:-1});$('#tab-content').setAttribute('aria-labelledby',selectedTab.id);
 for(const selector of ['#metrics','#attention','.toolbar','#account-list-view']) $(selector).hidden=overview;
 $('#filter-box').hidden=overview || $('#filter-toggle').getAttribute('aria-expanded')!=='true';
 const overviewToolbar=$('#account-overview-toolbar');
 $('#accounts-panel').classList.toggle('main-card', !overview);
 $('#account-overview').hidden=!overview;
 overviewToolbar.hidden=!overview||customerOnly;
 activeExport.hidden=overview;
 if(overview){
   overviewToolbar.innerHTML=customerOnly?'':select('Account type', 'overview-account-type',
     option('customer', 'Customers', accountType) + option('supplier', 'Suppliers', accountType));
   if(!customerOnly)$('[name="overview-account-type"]').onchange=event=>{location.hash=accountsUrl(event.target.value,'overview')};
   $('#account-overview').innerHTML=accountsOverview(workspace,accountType);
 }else{
   overviewToolbar.replaceChildren();
 }
 slideWorkspaceTab(selectedTab,slideStart);
 if(overview) return;
 const c=bAll('customer').filter(b=>b.balance>0),s=bAll('supplier').filter(b=>b.balance>0);
 const ex=db.expenses.filter(e=>e.state==='paid'&&e.date.slice(0,7)===TODAY.slice(0,7));
 $('#metrics').innerHTML=customerOnly?`<article class="metric"><div class="metric-label">To receive</div><div class="metric-value num">${money(total(c))}</div><div class="metric-sub">${c.length} customer bills</div></article><article class="metric"><div class="metric-label">Past due</div><div class="metric-value num">${money(total(c.filter(b=>daysLate(b.due)>0)))}</div><div class="metric-sub">${c.filter(b=>daysLate(b.due)>0).length} overdue bills</div></article><article class="metric"><div class="metric-label">Money received</div><div class="metric-value num">${money(total(bAll('customer'),'paid'))}</div><div class="metric-sub">All dates</div></article>`:`<article class="metric"><div class="metric-label">To receive</div><div class="metric-value num">${money(total(c))}</div><div class="metric-sub">${c.length} customer bills</div></article><article class="metric"><div class="metric-label">To pay</div><div class="metric-value num">${money(total(s))}</div><div class="metric-sub">${s.length} supplier bills</div></article><article class="metric"><div class="metric-label">Expenses this month</div><div class="metric-value num">${money(total(ex,'amount'))}</div><div class="metric-sub">${ex.length} paid expenses</div></article>`;
 const pend=db.events.filter(e=>e.state==='pending');$('#attention').innerHTML=pend.length?`<div class="attention"><span>${pend.length} cheque pending · <strong>${money(total(pend,'amount'))}</strong></span><button class="link" style="margin-left:auto" data-act="pending">View</button></div>`:'';
 const isExpense=ui.tab==='expenses',isHistory=ui.tab==='payments';
 $('#view-toggle').hidden=isExpense||isHistory;$('#expense-category-filter').hidden=!isExpense;
 $('#closed-from').closest('label').hidden=isExpense;$('#closed-to').closest('label').hidden=isExpense;
 $('#closed-from').closest('label').querySelector('span').textContent=isHistory?'Cleared from':'Closed from';$('#closed-to').closest('label').querySelector('span').textContent=isHistory?'Cleared to':'Closed to';
 container.querySelectorAll('[data-view]').forEach(el=>{el.classList.toggle('on',el.dataset.view===ui.view);el.setAttribute('aria-pressed',el.dataset.view===ui.view)});
 const options=isExpense?[['all','All expenses'],['paid','Paid'],['cancelled','Cancelled']]:isHistory?[['all','All payments'],['confirmed','Confirmed'],['pending','Pending'],['reversed','Reversed']]:[['open','Open bills'],['all','All bills'],['overdue','Overdue'],['soon','Due in 7 days'],['undated','No due date'],['partial','Part paid'],['closed','Closed'],['pending','Pending cheque']];
 $('#status').innerHTML=options.map(([v,l])=>`<option value="${v}" ${ui.status===v?'selected':''}>${l}</option>`).join('');
 $('#record-action').hidden=isHistory||!writable;$('#record-action').dataset.act=isExpense?'expense':ui.tab==='customer'?'receive':'pay';$('#record-action').textContent=isExpense?'+ Add expense':ui.tab==='customer'?'Receive money':'Pay supplier';
 $('#search').placeholder=isExpense?'Search expense or payee':isHistory?'Search name or reference':'Search name or bill number';renderList();
}

function renderList(){
 if(ui.tab==='expenses'){renderExpenses();return}
 if(ui.from&&ui.to&&ui.from>ui.to||ui.closedFrom&&ui.closedTo&&ui.closedFrom>ui.closedTo){$('#list').innerHTML='<div class="empty"><h3>Check the date range</h3><p>The from date must be on or before the to date.</p></div>';$('#list-head').textContent='Date range needs attention';$('#list-total').textContent='';return}
 if(ui.tab==='payments'){const rows=visibleEvents();$('#list-head').innerHTML=`<span>${rows.length} payment / adjustment records</span><span></span>`;$('#list-total').textContent='Confirmed payments: '+money(total(rows.filter(e=>e.state==='confirmed'&&e.kind==='payment'),'amount'));$('#list').innerHTML=rows.length?`<div class="table-wrap"><table class="main-table" data-layout="payments"><thead><tr><th>Payment &amp; account</th><th>Method / reference</th><th class="end">Amount</th><th>Status</th><th class="end">Action</th></tr></thead><tbody>${rows.map(e=>`<tr><td><button class="link" data-act="ledger" data-id="${e.partyId}">${esc(party(e.partyId).name)}</button><small>${date(e.date)}</small><small>${esc(e.billNumber ? billNumberCaption(e) : paymentNumber(e))}</small></td><td>${esc(e.method)}<small>${esc(e.reference||"—")}</small></td><td class="end num"><strong>${money(e.amount)}</strong><small>${e.kind==='adjustment'?'Credit note':party(e.partyId).type==='customer'?'Received':'Paid'}</small></td><td>${badge(e.state==='pending'?'Pending':e.state==='reversed'?'Reversed':'Confirmed')}<small>${e.settledDate?'Cleared '+date(e.settledDate):e.state==='reversed'?'Reason saved':'Not yet settled'}</small></td><td class="end">${e.state==='pending'?`<button class="btn small soft" data-act="clear" data-id="${e.id}">Mark cleared</button>`:`<button class="btn small" data-act="receipt" data-id="${e.id}">View</button>`}</td></tr>`).join('')}</tbody></table></div>`:empty('No matching payments','Try another name, reference or date range.');return}
 const bills=visibleBills();$('#list-total').textContent='Outstanding in this view: '+money(total(bills));
 if(ui.view==='accounts'){const ids=new Set(bills.map(b=>b.partyId));const list=db.parties.filter(p=>p.type===ui.tab&&(ids.has(p.id)||!db.bills.some(b=>b.partyId===p.id)&&ui.status==='all'&&matchesText(p.name,p.phone,p.id)));$('#list-head').innerHTML=`<span>${list.length} ${ui.tab==='customer'?'customer':'supplier'} accounts</span><span></span>`;$('#list').innerHTML=list.length?`<div class="table-wrap"><table class="main-table" data-layout="accounts"><thead><tr><th>Account</th><th>Bills</th><th class="end">Outstanding</th><th>Overdue</th><th class="end">Action</th></tr></thead><tbody>${list.map(p=>{const bs=bills.filter(b=>b.partyId===p.id);return `<tr><td><button class="link" data-act="ledger" data-id="${p.id}">${esc(p.name)}</button><small>${p.id} · ${esc(p.phone)}</small></td><td>${bs.filter(b=>b.balance>0).length} open<small>${bs.length} matching bills</small></td><td class="end num"><strong>${money(total(bs))}</strong></td><td>${money(total(bs.filter(b=>daysLate(b.due)>0&&b.balance>0)))}</td><td class="end"><button class="btn small" data-act="ledger" data-id="${p.id}">View account</button></td></tr>`}).join('')}</tbody></table></div>`:empty('No matching accounts','Try clearing the filters.');return}
 $('#list-head').innerHTML=`<span>${bills.length} ${ui.status==='all'?'':'matching '}bills</span><span></span>`;
 const accountLabel = ui.tab === 'customer' ? 'Customer' : 'Supplier';
 $('#list').innerHTML = bills.length
   ? `<div class="table-wrap"><table class="main-table" data-layout="bills" role="table" aria-label="${accountLabel} bills">
      <colgroup><col class="account-bill-number-col"><col class="account-bill-party-col"><col class="account-bill-due-col">
        <col class="account-bill-balance-col"><col class="account-bill-status-col"><col class="account-bill-action-col"></colgroup>
      <thead role="rowgroup"><tr role="row">
        <th scope="col">Bill number</th><th scope="col">${accountLabel}</th><th scope="col">Due date</th>
        <th scope="col" class="end">Balance</th><th scope="col">Status / closed date</th><th scope="col" class="end">Action</th>
      </tr></thead><tbody role="rowgroup">${bills.map(accountBillRow).join('')}</tbody></table></div>`
   : empty('No bills in this view','Try another status or clear the search.');
}
function accountBillRow(b) {
 const overdueDays = b.balance > 0 ? daysLate(b.due) : 0;
 const dateCaption = overdueDays ? overdueDays + ' days overdue' : 'Bill ' + date(b.date);
 return `<tr role="row">
   <td role="cell" class="account-bill-number">
     <span class="account-bill-mobile-label">Bill number</span>
     <button class="link bill-no" data-act="bill-details" data-id="${esc(b.id)}">${esc(b.no)}</button>
     <small>Bill total ${money(b.total)}</small>
   </td>
   <td role="cell" class="account-bill-party"><button class="link" data-act="ledger" data-id="${esc(b.partyId)}">${esc(party(b.partyId).name)}</button></td>
   <td role="cell" class="account-bill-due">
     <span class="account-bill-mobile-label">Due date</span>
     ${date(b.due)}<small>${dateCaption}</small>
   </td>
   <td role="cell" class="end num account-bill-balance">
     <span class="account-bill-mobile-label">Balance</span>
     <strong>${money(b.balance)}</strong>${b.pending ? `<small>${money(b.pending)} pending</small>` : b.paid ? `<small>${money(b.paid)} paid</small>` : ''}
   </td>
   <td role="cell" class="account-bill-status">${badge(b.status)}${b.closed ? `<small>${date(b.closed)}</small>` : b.adjusted ? `<small>${money(b.adjusted)} credit note</small>` : ''}</td>
   <td role="cell" class="end account-bill-action">${b.available > 0
     ? `<button class="btn small ${ui.tab === 'customer' ? 'soft' : ''}" data-act="payment" data-id="${esc(b.id)}">${ui.tab === 'customer' ? 'Receive' : 'Pay'}</button>`
     : `<button class="btn small" data-act="ledger" data-id="${esc(b.partyId)}">View</button>`}</td>
 </tr>`;
}
function empty(title,text){return `<div class="empty"><h3>${title}</h3><p>${text}</p><button class="btn" data-act="clearfilters">Clear filters</button></div>`}
function show(title,sub,body,foot='',wide=false){modal.classList.toggle('wide',wide);modal.innerHTML=`<header class="modal-head"><div><h2 id="modal-title">${title}</h2>${sub?`<p>${sub}</p>`:''}</div><button class="btn icon" data-act="close" aria-label="Close dialog">×</button></header><div class="modal-body">${body}</div>${foot?`<footer class="modal-foot">${foot}</footer>`:''}`;if(!modal.open)modal.showModal();const heading=modal.querySelector('#modal-title');heading.tabIndex=-1;heading.focus()}
function error(text){const el=$('#form-error');if(el){el.textContent=text;el.setAttribute('role','alert');el.tabIndex=-1;el.focus()}else toast(text)}
function inputField(label,id,value='',type='text',extra=''){return `<label class="field"><span>${label}</span><input id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`}
function openPayment(type,partyId='',billId=''){
 const ps=db.parties.filter(p=>p.type===type&&bAll(type).some(b=>b.partyId===p.id&&b.available>0));if(!ps.length){toast('No available balance to '+(type==='customer'?'receive.':'pay.'));return}
 partyId=ps.some(p=>p.id===partyId)?partyId:ps[0].id;payContext={type,partyId,billId,method:'Cash',requestId:crypto.randomUUID()};
 show(type==='customer'?'Receive money':'Pay supplier',billId?esc(party(partyId).name)+' · '+esc(info(billId).no):'',`<form id="payment-form"><label class="field" ${billId?'hidden':''}><span>${type==='customer'?'Customer':'Supplier'}</span><select id="pay-party">${ps.map(p=>`<option value="${p.id}" ${p.id===partyId?'selected':''}>${esc(p.name)}</option>`).join('')}</select></label><div class="money-banner"><span id="pay-balance-label">Balance</span><strong class="num" id="pay-balance"></strong></div><div class="form-grid">${inputField('Amount ₹','pay-amount','','text','inputmode="decimal" required autocomplete="off"')}${inputField('Date','pay-date',TODAY,'date',`max="${TODAY}" required`)}</div><div class="field" style="margin-top:15px"><span>Method</span><div class="choice-row" role="group" aria-label="Payment method">${METHODS.map(m=>`<button type="button" class="btn" data-method="${m}" aria-pressed="${m==='Cash'}">${m}</button>`).join('')}</div></div><div id="method-fields" style="margin-top:14px"></div><details class="form-options" ${billId?'hidden':''}><summary>Choose bills</summary><label class="check"><input type="checkbox" id="auto-apply" checked>Oldest due first</label><div class="alloc" id="allocation-list"></div></details><div class="quote" id="payment-quote"></div><details class="form-options"><summary>Note</summary><label class="field"><span class="sr">Note</span><input id="pay-note"></label></details><div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="close">Cancel</button><button class="btn" type="submit" form="payment-form" value="save">Save</button><button class="btn primary" type="submit" form="payment-form" value="print">Save &amp; print</button>`);
 $('#pay-party').onchange=()=>openPayment(type,$('#pay-party').value);$('#pay-amount').oninput=()=>updateAllocation();$('#pay-date').onchange=()=>updateQuote();$('#auto-apply').onchange=()=>updateAllocation();methodFields();
 const available=total(bAll(type).filter(b=>b.partyId===partyId&&(!billId||b.id===billId)),'available');$('#pay-amount').value=(available/100).toFixed(2);$('#pay-balance').textContent=money(available);$('#pay-balance-label').textContent=billId?'Bill balance':'Account balance';updateAllocation();
 $('#payment-form').onsubmit=async e=>{e.preventDefault();const shouldPrint=e.submitter?.value==='print';try{const amount=cents($('#pay-amount').value);const allocations=[...container.querySelectorAll('[data-allocation]')].map(el=>({billId:el.dataset.allocation,amount:el.value?cents(el.value):0})).filter(a=>a.amount>0);let parts=[];if(payContext.method==='Split')parts=[...container.querySelectorAll('[data-split]')].map(el=>({method:el.dataset.split,amount:el.value?cents(el.value):0,reference:container.querySelector(`[data-split-ref="${el.dataset.split}"]`)?.value||''})).filter(p=>p.amount>0);
 const event=await addEvent(db,{partyId:payContext.partyId,kind:'payment',amount,date:$('#pay-date').value,method:payContext.method,reference:$('#pay-reference')?.value||'',account:payContext.method==='Cash'?'Cash in hand':payContext.method==='Split'?'Cash / business bank':$('#pay-account')?.value||'Business bank',parts,allocations,state:payContext.method==='Cheque'&&!$('#cheque-cleared').checked?'pending':'confirmed',settledDate:payContext.method==='Cheque'&&$('#cheque-cleared').checked?$('#cheque-date').value:$('#pay-date').value,note:$('#pay-note').value});save();render();modal.close();if(shouldPrint)printHtml(receiptMarkup(event.id));else toast(event.state==='pending'?'Cheque saved · Awaiting clearance':'Payment saved')}catch(err){error(err.message)}};
}
function methodFields(){const m=payContext.method;container.querySelectorAll('[data-method]').forEach(el=>el.setAttribute('aria-pressed',el.dataset.method===m));let h='';if(m==='Split'){h=`<div class="split-grid">${['Cash','UPI','Card','Bank transfer'].map(m=>`<div>${inputField(m+' ₹','split-'+m.replaceAll(' ','-'),'0','text',`inputmode="decimal" data-split="${m}"`)}${m!=='Cash'?`<input style="margin-top:5px" aria-label="${m} reference (optional)" placeholder="Reference (optional)" data-split-ref="${m}">`:''}</div>`).join('')}</div><p class="note" style="margin-top:8px">Parts must equal the total.</p>`}else{h=`<div class="form-grid">${inputField(m==='Cash'?'Receipt reference (optional)':m==='Cheque'?'Cheque number (optional)':'Reference (optional)','pay-reference','','text')}<label class="field"><span>${payContext.type==='customer'?'Received into':'Paid from'}</span><select id="pay-account" ${m==='Cash'?'disabled':''}><option>${m==='Cash'?'Cash in hand':'Business bank'}</option>${m==='Cash'?'':'<option>Other bank account</option>'}</select></label></div>`;if(m==='Cheque')h+=`<label class="check"><input type="checkbox" id="cheque-cleared">Cheque has already cleared</label><div id="cheque-date-wrap" hidden>${inputField('Cleared date','cheque-date',TODAY,'date',`max="${TODAY}"`)}</div><p class="note">Bill stays open until clearance.</p>`}
 if(m==='Cash')h='<input type="hidden" id="pay-reference" value="">';$('#method-fields').innerHTML=h;if($('#cheque-cleared'))$('#cheque-cleared').onchange=()=>{$('#cheque-date-wrap').hidden=!$('#cheque-cleared').checked;updateQuote()};container.querySelectorAll('[data-split]').forEach(el=>el.oninput=updateQuote);updateQuote();}
function updateAllocation(){if(!payContext)return;let n=0;try{n=cents($('#pay-amount').value||'0')}catch{}const bs=bAll(payContext.type).filter(b=>b.partyId===payContext.partyId&&b.available>0&&(!payContext.billId||b.id===payContext.billId)).sort((a,b)=>a.due.localeCompare(b.due));const auto=$('#auto-apply').checked;const amounts=auto?allocate(db,payContext.partyId,n,payContext.billId):[...container.querySelectorAll('[data-allocation]')].map(el=>({billId:el.dataset.allocation,amount:Number(el.value||0)*100}));$('#allocation-list').innerHTML=`<table><thead><tr><th>Bill / due</th><th class="end">Available</th><th class="end">Apply ₹</th></tr></thead><tbody>${bs.map(b=>`<tr><td><strong>${esc(b.no)}</strong><small>${date(b.due)}${b.pending?' · cheque pending':''}</small></td><td class="end num">${money(b.available)}</td><td class="end"><input aria-label="Apply amount to ${esc(b.no)}" inputmode="decimal" data-allocation="${b.id}" value="${((amounts.find(a=>a.billId===b.id)?.amount||0)/100).toFixed(2)}" ${auto?'readonly':''}></td></tr>`).join('')}</tbody></table>`;container.querySelectorAll('[data-allocation]').forEach(el=>el.oninput=updateQuote);updateQuote();}
function updateQuote(){if(!$('#payment-quote'))return;let applied=0,amount=0;try{amount=cents($('#pay-amount').value||'0');applied=[...container.querySelectorAll('[data-allocation]')].reduce((s,el)=>s+cents(el.value||'0'),0)}catch{}const accountBal=total(bAll(payContext.type).filter(b=>b.partyId===payContext.partyId));const pending=payContext.method==='Cheque'&&!$('#cheque-cleared')?.checked;const sp=payContext.method==='Split'?[...container.querySelectorAll('[data-split]')].reduce((s,el)=>s+Math.round(Number(el.value||0)*100),0):amount;$('#payment-quote').innerHTML=`${applied!==amount?`<span style="color:var(--danger)">Apply ${money(amount-applied)} more to bills.</span>`:''}<span>Balance ${pending?'after clearance':'after payment'}: <strong>${money(accountBal-applied)}</strong></span>${sp!==amount?`<span style="color:var(--danger)">Split difference: ${money(amount-sp)}</span>`:''}`;}
function entriesFor(partyId){let entries=db.bills.filter(b=>b.partyId===partyId).map(b=>({date:b.date,order:0,description:b.source==='opening'?'Opening balance':'Credit bill',reference:b.no,charge:b.total,settlement:0,id:b.id}));for(const e of db.events.filter(e=>e.partyId===partyId&&e.state!=='reversed')){if(e.state==='pending')continue;entries.push({date:e.settledDate||e.date,order:1,description:e.kind==='adjustment'?'Credit note':party(partyId).type==='customer'?'Money received':'Money paid',reference:paymentStatementReference(e),charge:0,settlement:e.amount,method:e.method,id:e.id})}entries.sort((a,b)=>a.date.localeCompare(b.date)||a.order-b.order||a.id.localeCompare(b.id));let balance=0;return entries.map(e=>({...e,balance:balance+=e.charge-e.settlement}))}
function openLedger(id){ledgerParty=id;const p=party(id),bs=bAll(p.type).filter(b=>b.partyId===id);const entries=entriesFor(id);const events=db.events.filter(e=>e.partyId===id).sort((a,b)=>b.date.localeCompare(a.date));const body=`<div class="ledger-summary"><div><span>Total billed</span><strong class="num">${money(total(bs,'total'))}</strong></div><div><span>Payments settled</span><strong class="num">${money(total(bs,'paid'))}</strong></div><div><span>${p.type==='customer'?'To receive':'To pay'}</span><strong class="num">${money(total(bs))}</strong></div></div><p class="note">${esc(p.sourceId)} · ${esc(p.phone)} · ${esc(p.city)} · Credit notes ${money(total(bs,'adjusted'))}</p><div class="subhead"><h3>Bills &amp; closing dates</h3><button class="btn small" data-act="creditnote" data-id="${id}">Return / credit note</button></div><div class="ledger-wrap"><table><thead><tr><th>Bill number</th><th class="end">Total</th><th class="end">Outstanding</th><th>Due</th><th>Closed on</th><th class="end">Action</th></tr></thead><tbody>${bs.map(b=>`<tr><td><button class="link" data-act="bill-details" data-id="${b.id}">${esc(b.no)}</button><small>${badge(b.status)}</small></td><td class="end num">${money(b.total)}</td><td class="end num">${money(b.balance)}${b.pending?`<small>${money(b.pending)} pending</small>`:''}</td><td><button class="link" data-act="due" data-id="${b.id}">${date(b.due)}</button></td><td>${b.closed?date(b.closed):'—'}</td><td class="end">${b.available>0?`<button class="btn small soft" data-act="payment" data-id="${b.id}">${p.type==='customer'?'Receive':'Pay'}</button>`:'—'}</td></tr>`).join('')}</tbody></table></div><div class="subhead"><h3>Account statement</h3></div><div class="ledger-wrap" id="ledger-table">${statementTable(entries,p)}</div><div class="subhead"><h3>Payment history</h3></div><div class="ledger-wrap"><table><thead><tr><th>Date / reference</th><th>Method</th><th class="end">Amount</th><th>Status</th><th class="end">Action</th></tr></thead><tbody>${events.map(e=>`<tr><td>${date(e.date)}<small>${esc(paymentStatementReference(e)||"—")}</small></td><td>${esc(e.method)}</td><td class="end num">${money(e.amount)}</td><td>${badge(e.state==='pending'?'Pending':e.state==='reversed'?'Reversed':'Confirmed')}${e.state==='reversed'?`<small>${esc(e.reversalReason)}</small>`:''}</td><td class="end"><div class="actions" style="justify-content:end">${e.state==='pending'?`<button class="btn small" data-act="clear" data-id="${e.id}">Clear</button>`:''}<button class="btn small" data-act="receipt" data-id="${e.id}">View</button>${e.canReverse&&e.state!=='reversed'?`<button class="btn small danger" data-act="reverse" data-id="${e.id}">Reverse</button>`:''}</div></td></tr>`).join('')||'<tr><td colspan="5">No payments recorded yet.</td></tr>'}</tbody></table></div>`;show(esc(p.name),`${p.type==='customer'?'Customer':'Supplier'} account`,body,`<button class="btn" data-act="statement-export" data-id="${id}">Export statement</button><div class="actions"><button class="btn" data-act="statement-print" data-id="${id}">Print statement</button><button class="btn primary" data-act="party-payment" data-id="${id}" ${total(bs,'available')<=0?'disabled':''}>${p.type==='customer'?'Receive money':'Pay supplier'}</button></div>`,true);}
function statementTable(entries,p){return `<table><thead><tr><th>Date</th><th>Entry / reference</th><th class="end">Bill value</th><th class="end">Settled / credit</th><th class="end">Balance</th></tr></thead><tbody>${entries.map(e=>`<tr><td>${date(e.date)}</td><td>${e.description}<small>${esc(e.reference||"—")}${e.method?' · '+esc(e.method):''}</small></td><td class="end num">${e.charge?money(e.charge):'—'}</td><td class="end num">${e.settlement?money(e.settlement):'—'}</td><td class="end num">${money(e.balance)}</td></tr>`).join('')}</tbody></table>`}
function receiptMarkup(id){const e=db.events.find(e=>e.id===id),p=party(e.partyId);return `<div class="receipt-paper" id="receipt-paper"><small>SITHEE · ${e.kind==='adjustment'?'CREDIT NOTE':p.type==='customer'?'PAYMENT RECEIPT':'SUPPLIER PAYMENT'}</small><h3>${esc(p.name)}</h3><div class="receipt-amount num">${money(e.amount)}</div>${badge(e.state==='pending'?'Pending':e.state==='reversed'?'Reversed':'Confirmed')}<div class="receipt-lines"><div><small>Payment date</small><strong>${date(e.date)}</strong></div><div><small>Method</small><strong>${esc(e.method)}</strong></div><div><small>Reference</small><strong>${esc(e.reference||"—")}</strong></div><div><small>Cleared date</small><strong>${date(e.settledDate)}</strong></div><div><small>Account</small><strong>${esc(e.account||'Credit adjustment')}</strong></div><div><small>${paymentNumberLabel(e)}</small><strong>${esc(paymentNumber(e))}</strong></div></div>${e.parts?.length?`<p class="note">${e.parts.map(p=>esc(p.method)+' '+money(p.amount)+(p.reference?' · '+esc(p.reference):'')).join('<br>')}</p>`:''}<h3 style="font-size:15px">Applied to</h3><table><thead><tr><th>Bill</th><th class="end">Amount applied</th><th>Credit closed on</th></tr></thead><tbody>${e.allocations.map(a=>{const b=info(a.billId);return `<tr><td>${esc(b.no)}</td><td class="end num">${money(a.amount)}</td><td>${date(b.closed)}</td></tr>`}).join('')}</tbody></table>${e.note?`<p class="inline-note">${esc(e.note)}</p>`:''}${e.state==='pending'?'<p class="inline-note">Awaiting clearance. These bills remain outstanding.</p>':''}${e.state==='reversed'?`<p class="inline-note">Reversed: ${esc(e.reversalReason)}<br>${date(e.reversedAt.slice(0,10))} · Original record retained</p>`:''}</div>`;}
function receipt(id){const e=db.events.find(e=>e.id===id),p=party(e.partyId),body=receiptMarkup(id);show(e.kind==='adjustment'?'Credit note':'Payment record','',body,`<button class="btn" data-act="ledger" data-id="${p.id}">View account</button><div class="actions">${e.state==='pending'?`<button class="btn soft" data-act="clear" data-id="${id}">Mark cleared</button>`:''}${e.canReverse&&e.state!=='reversed'?`<button class="btn danger" data-act="reverse" data-id="${id}">Reverse</button>`:''}<button class="btn primary" data-act="receipt-print">Print receipt</button></div>`)}
function openClear(id){const e=db.events.find(e=>e.id===id);show('Mark cheque cleared',esc(party(e.partyId).name)+' · '+money(e.amount),`<form id="clear-form">${inputField('Actual cleared date','clear-date',TODAY,'date',`required min="${e.date}" max="${TODAY}"`)}<p class="inline-note">Once cleared, the applied amounts reduce the bill balances. A fully settled bill gets this closing date.</p><div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="receipt" data-id="${id}">Back</button><button class="btn primary" type="submit" form="clear-form">Save cleared date</button>`);$('#clear-form').onsubmit=async ev=>{ev.preventDefault();try{await clearEvent(db,id,$('#clear-date').value);save();render();receipt(id);toast('Cheque cleared. Bill balances updated.')}catch(err){error(err.message)}}}
function openReverse(id){const e=db.events.find(e=>e.id===id);show('Reverse this entry',esc(party(e.partyId).name)+' · '+money(e.amount),`<form id="reverse-form"><p class="inline-note">This restores the bill balance and reopens settled credit where needed. The original entry and your reason stay in the history.</p><label class="field" style="margin-top:14px"><span>Reason</span><textarea id="reverse-reason" required placeholder="e.g. Duplicate entry or cheque returned"></textarea></label><div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="receipt" data-id="${id}">Cancel</button><button class="btn danger" type="submit" form="reverse-form">Reverse entry</button>`);$('#reverse-form').onsubmit=async ev=>{ev.preventDefault();try{await reverseEvent(db,id,$('#reverse-reason').value);save();render();openLedger(e.partyId);toast('Entry reversed. Original record retained.')}catch(err){error(err.message)}}}
function openDue(id){const b=info(id);show('Change due date',esc(b.no)+' · '+esc(party(b.partyId).name),`<form id="due-form">${inputField('Due date','new-due',b.due,'date',`min="${b.date}" required`)}<label class="field" style="margin-top:14px"><span>Reason</span><input id="due-reason" required placeholder="e.g. Customer agreed to pay next week"></label><div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="ledger" data-id="${b.partyId}">Cancel</button><button class="btn primary" form="due-form">Save due date</button>`);$('#due-form').onsubmit=async ev=>{ev.preventDefault();try{const d=$('#new-due').value;if(!isoValid(d)||d<b.date||!$('#due-reason').value.trim())throw Error('Enter a valid due date and a reason.');await changeDueDate(id,d,$('#due-reason').value);save();render();openLedger(b.partyId);toast('Due date updated.')}catch(err){error(err.message)}}}
function openCreditNote(partyId){const p=party(partyId);const bs=bAll(p.type).filter(b=>b.partyId===partyId&&b.available>0);if(!bs.length){toast('No open balance available for a credit note.');return}show('Return / credit note',esc(p.name)+' · Reduce a balance with a documented adjustment.',`<form id="cn-form"><div class="form-grid"><label class="field span2"><span>Related bill</span><select id="cn-bill">${bs.map(b=>`<option value="${b.id}">${esc(b.no)} · ${money(b.available)} available</option>`).join('')}</select></label>${inputField('Credit note amount ₹','cn-amount','','text','inputmode="decimal" required')}${inputField('Credit note date','cn-date',TODAY,'date',`max="${TODAY}" required`)}${inputField('Credit note reference','cn-ref','','text','required')}<label class="field"><span>Reason</span><input id="cn-reason" required placeholder="e.g. Goods returned"></label></div><p class="inline-note">This is a credit adjustment, not a cash receipt. It stays separate from payments in the statement.</p><div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="ledger" data-id="${partyId}">Cancel</button><button class="btn primary" form="cn-form">Save credit note</button>`);$('#cn-form').onsubmit=async ev=>{ev.preventDefault();try{const n=cents($('#cn-amount').value);const e=await addEvent(db,{partyId,kind:'adjustment',amount:n,date:$('#cn-date').value,reference:$('#cn-ref').value,note:$('#cn-reason').value,allocations:[{billId:$('#cn-bill').value,amount:n}]});save();render();receipt(e.id);toast('Credit note saved against the bill.')}catch(err){error(err.message)}}}

function csvCell(v){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
function downloadCsv(name,rows){const blob=new Blob(['\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);toast('CSV exported.');}
function exportCurrent(){if(ui.tab==='expenses'){downloadCsv('Sithee-expenses.csv',[['Record','Date','Category','Amount INR','Method','Paid to','Reference','Note','Status'],...visibleExpenses().map(e=>[e.id,e.date,e.category,(e.amount/100).toFixed(2),e.method,e.payee,e.reference,e.note,e.state])]);return}if(ui.tab==='payments'){downloadCsv('Sithee-payment-history.csv',[['Record / bill number','Account','Direction','Payment date','Method','Amount INR','Reference','Status','Cleared date'],...visibleEvents().map(e=>[paymentNumber(e),party(e.partyId).name,e.kind==='adjustment'?'Credit note':party(e.partyId).type==='customer'?'Receive':'Pay',e.date,e.method,(e.amount/100).toFixed(2),e.reference,e.state,e.settledDate])]);return}downloadCsv('Sithee-'+ui.tab+'-bills.csv',[['Bill','Account ID','Account','Bill date','Due date','Bill total INR','Payments INR','Credits INR','Pending INR','Outstanding INR','Status','Credit closed date'],...visibleBills().map(b=>[b.no,b.partyId,party(b.partyId).name,b.date,b.due,...[b.total,b.paid,b.adjusted,b.pending,b.balance].map(n=>(n/100).toFixed(2)),b.status,b.closed])]);}
function exportStatement(id){downloadCsv('Sithee-'+party(id).name+'-statement.csv',[['Date','Description','Reference','Bill value INR','Settled INR','Balance INR'],...entriesFor(id).map(e=>[e.date,e.description,e.reference,(e.charge/100).toFixed(2),(e.settlement/100).toFixed(2),(e.balance/100).toFixed(2)])]);}
function printHtml(html){$('#print-area').innerHTML=html;window.print()}


function visibleExpenses(){return db.expenses.filter(e=>matchesText(e.id,e.category,e.payee,e.reference,e.note)&&dateMatch(e.date)&&(!ui.method||e.method===ui.method)&&(!ui.category||e.category===ui.category)&&(ui.status==='all'||e.state===ui.status)).sort((a,b)=>b.date.localeCompare(a.date));}
function renderExpenses(){
 if(ui.from&&ui.to&&ui.from>ui.to){$('#list-head').textContent='Check date range';$('#list').innerHTML=empty('Check the date range','From must be on or before To.');$('#list-total').textContent='';return}
 const rows=visibleExpenses();$('#list-head').innerHTML=`<span>${rows.length} expenses</span>`;$('#list-total').textContent='Total paid: '+money(total(rows.filter(e=>e.state==='paid'),'amount'));
 $('#list').innerHTML=rows.length?`<div class="table-wrap"><table class="main-table" data-layout="expenses"><thead><tr><th>Expense</th><th>Date</th><th class="end">Amount</th><th>Method</th><th class="end">Action</th></tr></thead><tbody>${rows.map(e=>`<tr><td class="expense-description"><strong>${esc(e.category)}</strong><small>${esc(e.payee||'Expense')}${e.state==='cancelled'?' · Cancelled':''}</small></td><td>${date(e.date)}</td><td class="end num"><strong>${money(e.amount)}</strong></td><td>${esc(e.method)}</td><td class="end"><button class="btn small" data-act="expense-view" data-id="${e.id}">View</button></td></tr>`).join('')}</tbody></table></div>`:empty('No expenses','');
}
function openExpense(){expenseRequestId=crypto.randomUUID();
 show('Add expense','',`<form id="expense-form"><div class="form-grid"><label class="field"><span>Category</span><select id="expense-category">${EXPENSE_CATEGORIES.map(c=>`<option>${c}</option>`).join('')}</select></label>${inputField('Amount ₹','expense-amount','','text','inputmode="decimal" required')}${inputField('Date','expense-date',TODAY,'date',`max="${TODAY}" required`)}<label class="field"><span>Paid by</span><select id="expense-method"><option>Cash</option><option>UPI</option><option>Card</option><option>Bank transfer</option></select></label><div class="span2" id="expense-ref-wrap" hidden>${inputField('Reference (optional)','expense-reference')}</div></div><details class="form-options"><summary>Payee &amp; note</summary><div class="form-grid">${inputField('Paid to (optional)','expense-payee')}${inputField('Note (optional)','expense-note')}</div></details><div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="close">Cancel</button><button class="btn primary" form="expense-form">Save expense</button>`);
 $('#expense-method').onchange=()=>{$('#expense-ref-wrap').hidden=$('#expense-method').value==='Cash';$('#expense-reference').required=false};
 $('#expense-form').onsubmit=async ev=>{ev.preventDefault();try{await addExpense(db,{category:$('#expense-category').value,amount:cents($('#expense-amount').value),date:$('#expense-date').value,method:$('#expense-method').value,reference:$('#expense-reference').value,payee:$('#expense-payee').value.trim(),note:$('#expense-note').value.trim()});save();ui.tab='expenses';ui.status='all';render();modal.close();toast('Expense saved')}catch(err){error(err.message)}};
}
function expenseMarkup(id){const e=db.expenses.find(e=>e.id===id);return `<div class="receipt-paper" id="expense-voucher"><small>SITHEE · EXPENSE</small><h3>${esc(e.category)}</h3><div class="receipt-amount num">${money(e.amount)}</div><div class="receipt-lines"><div><small>Date</small><strong>${date(e.date)}</strong></div><div><small>Paid by</small><strong>${esc(e.method)}</strong></div><div><small>Paid to</small><strong>${esc(e.payee||'—')}</strong></div><div><small>Reference</small><strong>${esc(e.reference||e.id)}</strong></div></div>${e.note?`<p>${esc(e.note)}</p>`:''}${e.state==='cancelled'?`<p class="inline-note">Cancelled: ${esc(e.reason)}</p>`:''}</div>`;}
function viewExpense(id){const e=db.expenses.find(e=>e.id===id);show('Expense','',expenseMarkup(id),`<button class="btn" data-act="close">Close</button>${e.state==='paid'?`<button class="btn danger" data-act="expense-cancel" data-id="${id}">Cancel entry</button>`:''}<button class="btn primary" data-act="expense-print" data-id="${id}">Print</button>`);}
function openCancelExpense(id){show('Cancel expense','',`<form id="cancel-expense-form">${inputField('Reason','expense-cancel-reason','','text','required')}<div class="error" id="form-error"></div></form>`,`<button class="btn" data-act="expense-view" data-id="${id}">Back</button><button class="btn danger" form="cancel-expense-form">Cancel entry</button>`);$('#cancel-expense-form').onsubmit=async ev=>{ev.preventDefault();try{await cancelExpense(db,id,$('#expense-cancel-reason').value);save();render();modal.close();toast('Expense cancelled')}catch(err){error(err.message)}};}

function resetFilters(){Object.assign(ui,{search:'',status:['payments','expenses'].includes(ui.tab)?'all':'open',from:'',to:'',closedFrom:'',closedTo:'',method:'',category:''});$('#search').value='';['date-from','date-to','closed-from','closed-to','filter-method','filter-category'].forEach(id=>$('#'+id).value='');render()}
container.addEventListener('click',ev=>{const tab=ev.target.closest('[data-tab]');if(tab){ui.tab=tab.dataset.tab;resetFilters();return}const view=ev.target.closest('[data-view]');if(view){ui.view=view.dataset.view;render();return}const method=ev.target.closest('[data-method]');if(method&&payContext){payContext.method=method.dataset.method;methodFields();return}const el=ev.target.closest('[data-act]');if(!el)return;if(!writable&&['receive','pay','payment','party-payment','clear','reverse','due','creditnote','expense','expense-cancel'].includes(el.dataset.act))return;const id=el.dataset.id;switch(el.dataset.act){case'expense':openExpense();break;case'expense-view':viewExpense(id);break;case'expense-cancel':openCancelExpense(id);break;case'expense-print':printHtml(expenseMarkup(id));break;case'bill-details':showBill(id);break;case'close':modal.close();break;case'receive':openPayment('customer');break;case'pay':openPayment('supplier');break;case'payment':{const b=info(id);openPayment(party(b.partyId).type,b.partyId,b.id);break}case'party-payment':openPayment(party(id).type,id);break;case'ledger':openLedger(id);break;case'receipt':receipt(id);break;case'clear':openClear(id);break;case'reverse':openReverse(id);break;case'due':openDue(id);break;case'creditnote':openCreditNote(id);break;case'export':exportCurrent();break;case'statement-export':exportStatement(id);break;case'statement-print':{const p=party(id);printHtml(`<h1>${esc(p.name)}</h1><p>Sithee · ${p.type==='customer'?'Customer':'Supplier'} statement · All dates</p><p>${esc(p.sourceId)} · ${esc(p.phone)} · Printed ${date(TODAY)}</p>${statementTable(entriesFor(id),p)}<p>Closing outstanding: ${money(total(bAll(p.type).filter(b=>b.partyId===id)))}</p>`);break}case'receipt-print':printHtml($('#receipt-paper').outerHTML);break;case'clearfilters':resetFilters();break;case'pending':ui.tab='payments';resetFilters();ui.status='pending';render();break;}});
$('#filter-toggle').onclick=event=>{
  const button=event.currentTarget;
  const expanded=button.getAttribute('aria-expanded')!=='true';
  button.setAttribute('aria-expanded',expanded);
  $('#filter-box').hidden=!expanded;
};
$('#search').oninput=()=>{ui.search=$('#search').value;renderList()};$('#status').onchange=()=>{ui.status=$('#status').value;renderList()};for(const [id,key] of [['date-from','from'],['date-to','to'],['closed-from','closedFrom'],['closed-to','closedTo'],['filter-method','method']])$('#'+id).onchange=()=>{ui[key]=$('#'+id).value;renderList()};
container.querySelector('[role=tablist]').addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const tabs=[...container.querySelectorAll('[data-tab]')];let i=tabs.indexOf(document.activeElement);i=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;tabs[i].click();tabs[i].focus()});
container.addEventListener('keydown',e=>{if(e.key==='/'&&!modal.open&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)&&!e.ctrlKey&&!e.metaKey&&!e.altKey){e.preventDefault();$('#search').focus()}});
$('#filter-category').innerHTML='<option value="">All categories</option>'+EXPENSE_CATEGORIES.map(c=>`<option>${c}</option>`).join('');$('#filter-category').onchange=()=>{ui.category=$('#filter-category').value;renderList()};

if(!await reloadData())return;
closeDialogs();root.replaceChildren(container);active=container;
const heading=document.getElementById('crumb');heading.setAttribute('role','heading');heading.setAttribute('aria-level','1');
activeExport=document.createElement('button');activeExport.id='accounts-export';activeExport.className='btn no-print';activeExport.textContent='Export';activeExport.onclick=exportCurrent;
document.querySelector('.topbar-actions').prepend(activeExport);
const initialParty=ctx.query.account||ctx.query.id;
const accountType=!customerOnly&&ctx.query.type==='supplier'?'supplier':'customer';
const { tab, due, bill }=ctx.query;
if(tab==='payments'){
 ui.tab='payments';ui.status='all';
}else if(tab==='bills'||tab==='directory'||due||bill||initialParty||(!tab&&ctx.query.type)){
 ui.tab=accountType;
 if(tab==='directory'){ui.view='accounts';ui.status='all'}
 if(due)ui.status=({late:'overdue',soon:'soon',undated:'undated',all:'all'})[due]||'open';
}else ui.tab='overview';
save();render();
if(ctx.query.bill&&db.bills.some(b=>b.id===ui.tab+':'+ctx.query.bill))showBill(ui.tab+':'+ctx.query.bill);
else if(initialParty&&db.parties.some(p=>p.id===ui.tab+':'+initialParty))openLedger(ui.tab+':'+initialParty);
const refreshController=new AbortController(), {signal}=refreshController;
let refreshing=false;
async function refreshAccounts(){
 if(!container.isConnected||active!==container||location.hash!==requestedHash||ctx.state.user!==viewer){refreshController.abort();return}
 if(document.hidden||refreshing||editingAccount())return;
 refreshing=true;
 try{if(await reloadData(true))render()}catch{/* Keep the current records during a connection interruption. */}
 finally{refreshing=false}
}
const refreshTimer=setInterval(refreshAccounts,15000);
signal.addEventListener('abort',()=>clearInterval(refreshTimer),{once:true});
window.addEventListener('hashchange',()=>refreshController.abort(),{signal});
window.addEventListener('auth:expired',()=>refreshController.abort(),{signal});
window.addEventListener('focus',refreshAccounts,{signal});
document.addEventListener('visibilitychange',refreshAccounts,{signal});
}
