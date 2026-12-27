'use strict';

window.renderManagementDashboard = async function(view, db) {
  view.innerHTML = '<p class="muted">集計中...</p>';
  const [salesR, itemsR, allocationsR, expensesR, purchasesR] = await Promise.all([
    db.from('sales').select('id,total_amount,sales_channel,sold_at'),
    db.from('sale_items').select('id,sale_id,product_id,quantity,unit_price'),
    db.from('sale_item_cost_allocations').select('sale_item_id,line_cost_jpy'),
    db.from('operating_expenses').select('expense_month,category,amount_jpy,is_recurring'),
    db.from('purchases').select('total_amount,currency,exchange_rate,shipping_cost,quarantine_cost,paypal_fee,other_cost,purchase_date')
  ]);
  const err = [salesR,itemsR,allocationsR,expensesR,purchasesR].find(x=>x.error);
  if (err) { view.innerHTML = '<p>集計エラー: '+esc(err.error.message)+'</p><p class="muted">必要なDB更新がまだ適用されていない可能性があります。</p>'; return; }
  const sales=salesR.data||[], items=itemsR.data||[], allocations=allocationsR.data||[], expenses=expensesR.data||[], purchases=purchasesR.data||[];
  const yen=n=>'¥'+Math.round(Number(n)||0).toLocaleString('ja-JP');
  const now=new Date(), monthStart=new Date(now.getFullYear(),now.getMonth(),1), nextMonth=new Date(now.getFullYear(),now.getMonth()+1,1);
  const currentSales=sales.filter(s=>s.sold_at && new Date(s.sold_at)>=monthStart && new Date(s.sold_at)<nextMonth);
  const currentRevenue=currentSales.reduce((a,s)=>a+(Number(s.total_amount)||0),0);
  const saleById=new Map(sales.map(s=>[s.id,s]));
  const itemById=new Map(items.map(i=>[i.id,i]));
  let cogs=0, costedSaleItemIds=new Set();
  allocations.forEach(a=>{const item=itemById.get(a.sale_item_id);const sale=item&&saleById.get(item.sale_id);if(sale&&sale.sold_at&&new Date(sale.sold_at)>=monthStart&&new Date(sale.sold_at)<nextMonth){cogs+=Number(a.line_cost_jpy)||0;costedSaleItemIds.add(item.id);}});
  const currentItems=items.filter(i=>{const sale=saleById.get(i.sale_id);return sale&&sale.sold_at&&new Date(sale.sold_at)>=monthStart&&new Date(sale.sold_at)<nextMonth;});
  const uncostedItems=currentItems.filter(i=>!costedSaleItemIds.has(i.id));
  const monthKey=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
  const currentOneOffs=expenses.filter(e=>e.expense_month && e.expense_month.slice(0,7)===monthKey && !e.is_recurring);
  const recurringLatest=new Map();
  expenses.filter(e=>e.is_recurring && e.expense_month && e.expense_month.slice(0,7)<=monthKey)
    .sort((a,b)=>String(a.expense_month).localeCompare(String(b.expense_month)))
    .forEach(e=>recurringLatest.set((e.category||'')+'|'+(e.description||''),e));
  const monthExpenses=[...recurringLatest.values(),...currentOneOffs];
  const fixed=monthExpenses.reduce((a,e)=>a+(Number(e.amount_jpy)||0),0);
  const gross=currentRevenue-cogs, operating=gross-fixed, margin=currentRevenue>0?gross/currentRevenue:0;
  const breakeven=margin>0?fixed/margin:0;
  const invested=purchases.reduce((a,p)=>a+(Number(p.total_amount)||0)*(p.currency==='JPY'?1:(Number(p.exchange_rate)||1))+(Number(p.shipping_cost)||0)+(Number(p.quarantine_cost)||0)+(Number(p.paypal_fee)||0)+(Number(p.other_cost)||0),0);
  const salesByMonth=Array.from({length:6},(_,i)=>{const d=new Date(now.getFullYear(),now.getMonth()-5+i,1);const key=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');return {key,label:(d.getMonth()+1)+'月',value:sales.filter(s=>s.sold_at&&new Date(s.sold_at).getFullYear()===d.getFullYear()&&new Date(s.sold_at).getMonth()===d.getMonth()).reduce((a,s)=>a+(Number(s.total_amount)||0),0)};});
  const max=Math.max(1,...salesByMonth.map(x=>x.value));
  const weekdays=['日','月','火','水','木','金','土'].map((d,i)=>({label:d,value:currentSales.filter(s=>s.sold_at&&new Date(s.sold_at).getDay()===i).reduce((a,s)=>a+(Number(s.total_amount)||0),0)}));
  const wmax=Math.max(1,...weekdays.map(x=>x.value));
  view.innerHTML=`<h2>経営ダッシュボード</h2>
    <p class="muted">${now.getFullYear()}年${now.getMonth()+1}月の速報値。売上・原価・経費の登録状況により変動します。</p>
    <div class="stats">
      <div class="stat">今月売上<strong>${yen(currentRevenue)}</strong></div>
      <div class="stat">粗利益（原価確定分）<strong>${yen(gross)}</strong></div>
      <div class="stat">営業利益（概算）<strong>${yen(operating)}</strong></div>
      <div class="stat">月間経費<strong>${yen(fixed)}</strong></div>
      <div class="stat">損益分岐売上<strong>${yen(breakeven)}</strong></div>
      <div class="stat">仕入累計（概算）<strong>${yen(invested)}</strong></div>
    </div>
    ${uncostedItems.length?`<p class="muted">注意：今月の販売明細 ${uncostedItems.length}件はロット原価が未確定です。粗利益・損益分岐は原価確定分のみを使った暫定値です。過去販売分の原価は移行時に推定補完せず、未確定として扱います。</p>`:''}
    <section><h3>月別売上（直近6か月）</h3><div class="mini-bars">${salesByMonth.map(x=>`<div class="mini-bar"><b>${x.label}</b><div class="bar-track"><i style="height:${Math.max(3,x.value/max*100)}%"></i></div><small>${yen(x.value)}</small></div>`).join('')}</div></section>
    <section><h3>曜日別売上（今月）</h3><div class="weekday-bars">${weekdays.map(x=>`<div><span>${x.label}</span><div class="weekday-track"><i style="width:${x.value/wmax*100}%"></i></div><b>${yen(x.value)}</b></div>`).join('')}</div></section>
    <section><h3>資金回収の見える化</h3><p>仕入れ累計（概算） <b>${yen(invested)}</b></p><p>累計売上 <b>${yen(sales.reduce((a,s)=>a+(Number(s.total_amount)||0),0))}</b></p><p class="muted">売上累計は入金・返金・未収金を区別していない速報値です。正確な回収額には入金管理の追加が必要です。</p></section>
    <section><h3>経費を登録</h3>
      <label>対象月</label><input id="expenseMonth" type="month" value="${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}">
      <label>費目</label><select id="expenseCategory"><option value="rent">家賃</option><option value="payroll">人件費</option><option value="utilities">水道光熱費</option><option value="marketing">広告・販促</option><option value="supplies">備品・資材</option><option value="travel">交通・出張</option><option value="tax">税金</option><option value="other">その他</option></select>
      <label>内容</label><input id="expenseDescription" placeholder="例：店舗家賃">
      <label>金額（円）</label><input id="expenseAmount" type="number" min="0" step="1" placeholder="例：80000">
      <label><input id="expenseRecurring" type="checkbox" style="width:auto">毎月発生する固定費</label>
      <button id="saveExpense">経費を登録</button><p id="expenseMsg" class="muted"></p>
    </section>
    <section><h3>今月の経費一覧</h3>${monthExpenses.length?monthExpenses.map(e=>`<div class="item"><div><b>${esc(e.description||e.category)}</b><small>${esc(e.category)} ${e.is_recurring?'・毎月':''}</small></div><b>${yen(e.amount_jpy)}</b></div>`).join(''):'まだ経費が登録されていません'}</section>`;
  $('saveExpense').onclick=async()=>{
    const month=$('expenseMonth').value,description=$('expenseDescription').value.trim(),amount=Number($('expenseAmount').value);
    if(!month||!description||!Number.isFinite(amount)||amount<=0){$('expenseMsg').textContent='対象月・内容・金額を正しく入力してください';return;}
    const result=await db.from('operating_expenses').insert({expense_month:month+'-01',category:$('expenseCategory').value,description,amount_jpy:amount,is_recurring:$('expenseRecurring').checked});
    if(result.error){$('expenseMsg').textContent='登録エラー: '+result.error.message;return;}
    await window.renderManagementDashboard(view,db);
  };
};
