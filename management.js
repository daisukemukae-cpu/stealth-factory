'use strict';

window.renderManagementDashboard = async function(view, db) {
  view.innerHTML = '<p class="muted">集計中...</p>';
  const [salesR, itemsR, allocationsR, cashR, expensesR, purchasesR, balancesR] = await Promise.all([
    db.from('sales').select('id,total_amount,sales_channel,sold_at'),
    db.from('sale_items').select('id,sale_id,product_id,quantity,unit_price'),
    db.from('sale_item_cost_allocations').select('sale_item_id,quantity,line_cost_jpy'),
    db.from('sale_cash_transactions').select('sale_id,transaction_type,amount_jpy,fee_jpy,transaction_date,payment_method'),
    db.from('operating_expenses').select('expense_month,category,description,amount_jpy,is_recurring'),
    db.from('purchases').select('total_amount,currency,exchange_rate,shipping_cost,quarantine_cost,paypal_fee,other_cost,purchase_date'),
    db.from('v_sale_cash_balance').select('sale_id,total_amount,paid_amount,refunded_amount,net_received,outstanding_amount')
  ]);
  const coreErr = [salesR,itemsR,allocationsR,cashR,balancesR].find(x=>x.error);
  if (coreErr) { view.innerHTML = '<p>集計エラー: '+esc(coreErr.error.message)+'</p><p class="muted">必要なDB更新または閲覧権限を確認してください。</p>'; return; }
  const optionalWarnings=[expensesR.error?'経費データは管理者権限が必要です。':'',purchasesR.error?'仕入れ累計は管理者権限が必要です。':''].filter(Boolean);
  const sales=salesR.data||[], items=itemsR.data||[], allocations=allocationsR.data||[], cash=cashR.data||[], expenses=expensesR.data||[], purchases=purchasesR.data||[], balances=balancesR.data||[];
  const yen=n=>'¥'+Math.round(Number(n)||0).toLocaleString('ja-JP');
  const now=new Date(), monthStart=new Date(now.getFullYear(),now.getMonth(),1), nextMonth=new Date(now.getFullYear(),now.getMonth()+1,1);
  const currentSales=sales.filter(s=>s.sold_at && new Date(s.sold_at)>=monthStart && new Date(s.sold_at)<nextMonth);
  const currentRevenue=currentSales.reduce((a,s)=>a+(Number(s.total_amount)||0),0);
  const saleById=new Map(sales.map(s=>[s.id,s]));
  const itemById=new Map(items.map(i=>[i.id,i]));
  const allocQtyByItem=new Map(),allocCostByItem=new Map();
  allocations.forEach(a=>{allocQtyByItem.set(a.sale_item_id,(allocQtyByItem.get(a.sale_item_id)||0)+(Number(a.quantity)||0));allocCostByItem.set(a.sale_item_id,(allocCostByItem.get(a.sale_item_id)||0)+(Number(a.line_cost_jpy)||0));});
  const currentItems=items.filter(i=>{const sale=saleById.get(i.sale_id);return sale&&sale.sold_at&&new Date(sale.sold_at)>=monthStart&&new Date(sale.sold_at)<nextMonth;});
  const costedSaleItemIds=new Set(currentItems.filter(i=>(allocQtyByItem.get(i.id)||0)>=(Number(i.quantity)||0)).map(i=>i.id));
  const cogs=currentItems.filter(i=>costedSaleItemIds.has(i.id)).reduce((sum,i)=>sum+(allocCostByItem.get(i.id)||0),0);
  const uncostedItems=currentItems.filter(i=>!costedSaleItemIds.has(i.id));
  const monthKey=now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0');
  const currentOneOffs=expenses.filter(e=>e.expense_month && e.expense_month.slice(0,7)===monthKey && !e.is_recurring);
  const recurringLatest=new Map();
  expenses.filter(e=>e.is_recurring && e.expense_month && e.expense_month.slice(0,7)<=monthKey)
    .sort((a,b)=>String(a.expense_month).localeCompare(String(b.expense_month)))
    .forEach(e=>recurringLatest.set((e.category||'')+'|'+(e.description||''),e));
  const monthExpenses=[...recurringLatest.values(),...currentOneOffs];
  const fixed=monthExpenses.reduce((a,e)=>a+(Number(e.amount_jpy)||0),0);
  const costedRevenue=currentItems.filter(i=>costedSaleItemIds.has(i.id)).reduce((sum,i)=>sum+(Number(i.quantity)||0)*(Number(i.unit_price)||0),0);
  const gross=costedRevenue-cogs, operating=gross-fixed, margin=costedRevenue>0?gross/costedRevenue:0;
  const breakeven=margin>0?fixed/margin:0;
  const invested=purchases.reduce((a,p)=>a+(Number(p.total_amount)||0)*(p.currency==='JPY'?1:(Number(p.exchange_rate)||1))+(Number(p.shipping_cost)||0)+(Number(p.quarantine_cost)||0)+(Number(p.paypal_fee)||0)+(Number(p.other_cost)||0),0);
  const outstanding=balances.reduce((a,b)=>a+(Number(b.outstanding_amount)||0),0);
  const netCollected=cash.filter(t=>t.transaction_date&&t.transaction_date.slice(0,7)===monthKey).reduce((a,t)=>a+(t.transaction_type==='refund'?-1:1)*(Number(t.amount_jpy)||0)-(t.transaction_type==='payment'?(Number(t.fee_jpy)||0):0),0);
  const balanceBySale=new Map(balances.map(b=>[b.sale_id,b]));
  const salesByMonth=Array.from({length:6},(_,i)=>{const d=new Date(now.getFullYear(),now.getMonth()-5+i,1);const key=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');return {key,label:(d.getMonth()+1)+'月',value:sales.filter(s=>s.sold_at&&new Date(s.sold_at).getFullYear()===d.getFullYear()&&new Date(s.sold_at).getMonth()===d.getMonth()).reduce((a,s)=>a+(Number(s.total_amount)||0),0)};});
  const max=Math.max(1,...salesByMonth.map(x=>x.value));
  const weekdays=['日','月','火','水','木','金','土'].map((d,i)=>({label:d,value:currentSales.filter(s=>s.sold_at&&new Date(s.sold_at).getDay()===i).reduce((a,s)=>a+(Number(s.total_amount)||0),0)}));
  const wmax=Math.max(1,...weekdays.map(x=>x.value));
  view.innerHTML=`<h2>経営ダッシュボード</h2>
    <p class="muted">${now.getFullYear()}年${now.getMonth()+1}月の速報値。売上・原価・経費の登録状況により変動します。</p>
    ${optionalWarnings.length?`<p class="muted">権限による表示制限：${optionalWarnings.map(esc).join(' / ')}</p>`:''}
    <div class="stats">
      <div class="stat">今月売上<strong>${yen(currentRevenue)}</strong></div>
      <div class="stat">粗利益（原価確定分）<strong>${yen(gross)}</strong><small>対象売上 ${yen(costedRevenue)}</small></div>
      <div class="stat">営業利益（概算）<strong>${yen(operating)}</strong></div>
      <div class="stat">月間経費<strong>${yen(fixed)}</strong></div>
      <div class="stat">損益分岐売上<strong>${yen(breakeven)}</strong></div>
      <div class="stat">仕入累計（概算）<strong>${yen(invested)}</strong></div>
      <div class="stat">今月の実入金（返金控除）<strong>${yen(netCollected)}</strong></div>
      <div class="stat">売掛・未回収残高<strong>${yen(outstanding)}</strong></div>
    </div>
    ${uncostedItems.length?`<p class="muted">注意：今月の販売明細 ${uncostedItems.length}件はロット原価が未確定です。粗利益・損益分岐は原価確定分のみを使った暫定値です。過去販売分の原価は移行時に推定補完せず、未確定として扱います。</p>`:''}
    <section><h3>月別売上（直近6か月）</h3><div class="mini-bars">${salesByMonth.map(x=>`<div class="mini-bar"><b>${x.label}</b><div class="bar-track"><i style="height:${Math.max(3,x.value/max*100)}%"></i></div><small>${yen(x.value)}</small></div>`).join('')}</div></section>
    <section><h3>曜日別売上（今月）</h3><div class="weekday-bars">${weekdays.map(x=>`<div><span>${x.label}</span><div class="weekday-track"><i style="width:${x.value/wmax*100}%"></i></div><b>${yen(x.value)}</b></div>`).join('')}</div></section>
    <section><h3>資金回収の見える化</h3><p>仕入れ累計（概算） <b>${yen(invested)}</b></p><p>売上累計 <b>${yen(sales.reduce((a,s)=>a+(Number(s.total_amount)||0),0))}</b></p><p>未回収残高 <b>${yen(outstanding)}</b></p><p>今月の実入金（返金控除） <b>${yen(netCollected)}</b></p><p class="muted">実入金は入金・返金台帳の記録分です。仕入累計は仕入登録データの概算で、仕入支払日ベースの現金収支とは異なります。</p></section>
    <section><h3>入金・返金を登録</h3>
      <label>対象売上</label><select id="cashSale"><option value="">売上を選択</option>${sales.slice().sort((a,b)=>String(b.sold_at).localeCompare(String(a.sold_at))).map(x=>{const b=balanceBySale.get(x.id);return `<option value="${esc(x.id)}">${new Date(x.sold_at).toLocaleDateString('ja-JP')} / ${esc(x.sales_channel)} / ${yen(x.total_amount)}（未回収 ${yen(b?.outstanding_amount??x.total_amount)}）</option>`}).join('')}</select>
      <label>処理</label><select id="cashType"><option value="payment">入金</option><option value="refund">返金</option></select>
      <label>金額（円）</label><input id="cashAmount" type="number" min="1" step="1" placeholder="入金・返金額">
      <label>決済手数料（円）</label><input id="cashFee" type="number" min="0" step="1" value="0">
      <label>決済方法</label><select id="cashMethod"><option value="cash">現金</option><option value="bank_transfer">銀行振込</option><option value="credit_card">クレジットカード</option><option value="paypal">PayPal</option><option value="qr">QR決済</option><option value="other">その他</option></select>
      <label>日付</label><input id="cashDate" type="date" value="${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}">
      <label>メモ</label><input id="cashNotes" placeholder="振込名義・返金理由など">
      <button id="saveCash">入金・返金を記録</button><p id="cashMsg" class="muted"></p>
    </section>
    <section><h3>売上別の回収状況</h3>${sales.slice().sort((a,b)=>String(b.sold_at).localeCompare(String(a.sold_at))).map(x=>{const b=balanceBySale.get(x.id);return `<div class="item"><div><b>${esc(x.sales_channel||'売上')} ・ ${x.sold_at?new Date(x.sold_at).toLocaleDateString('ja-JP'):''}</b><small>売上 ${yen(x.total_amount)} / 入金 ${yen(b?.net_received||0)} / 決済手数料 ${yen(b?.fees_paid||0)} / 未回収 ${yen(b?.outstanding_amount??x.total_amount)}</small></div><b>${yen(b?.outstanding_amount??x.total_amount)}</b></div>`}).join('')||'<p class="muted">売上がありません。</p>'}</section>
    <section><h3>経費を登録</h3>${expensesR.error?'<p class="muted">経費の閲覧・登録には管理者権限が必要です。</p>':''}
      <label>対象月</label><input id="expenseMonth" type="month" value="${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}">
      <label>費目</label><select id="expenseCategory"><option value="rent">家賃</option><option value="payroll">人件費</option><option value="utilities">水道光熱費</option><option value="marketing">広告・販促</option><option value="supplies">備品・資材</option><option value="travel">交通・出張</option><option value="tax">税金</option><option value="other">その他</option></select>
      <label>内容</label><input id="expenseDescription" placeholder="例：店舗家賃">
      <label>金額（円）</label><input id="expenseAmount" type="number" min="0" step="1" placeholder="例：80000">
      <label><input id="expenseRecurring" type="checkbox" style="width:auto">毎月発生する固定費</label>
      <button id="saveExpense">経費を登録</button><p id="expenseMsg" class="muted"></p>
    </section>
    <section><h3>今月の経費一覧</h3>${monthExpenses.length?monthExpenses.map(e=>`<div class="item"><div><b>${esc(e.description||e.category)}</b><small>${esc(e.category)} ${e.is_recurring?'・毎月':''}</small></div><b>${yen(e.amount_jpy)}</b></div>`).join(''):'まだ経費が登録されていません'}</section>`;
  $('saveCash').onclick=async()=>{
    const saleId=$('cashSale').value,type=$('cashType').value,amount=Number($('cashAmount').value),method=$('cashMethod').value,date=$('cashDate').value;
    if(!saleId||!Number.isFinite(amount)||amount<=0||!date){$('cashMsg').textContent='売上・金額・日付を確認してください';return;}
    const result=await db.rpc('sf_record_sale_cash_transaction',{p_sale_id:saleId,p_type:type,p_amount_jpy:amount,p_method:method,p_date:date,p_notes:$('cashNotes').value.trim()||null,p_fee_jpy:Number($('cashFee').value)||0});
    if(result.error){$('cashMsg').textContent='登録エラー: '+result.error.message;return;}
    await window.renderManagementDashboard(view,db);
  };
  $('saveExpense').onclick=async()=>{
    const month=$('expenseMonth').value,description=$('expenseDescription').value.trim(),amount=Number($('expenseAmount').value);
    if(!month||!description||!Number.isFinite(amount)||amount<=0){$('expenseMsg').textContent='対象月・内容・金額を正しく入力してください';return;}
    const result=await db.from('operating_expenses').insert({expense_month:month+'-01',category:$('expenseCategory').value,description,amount_jpy:amount,is_recurring:$('expenseRecurring').checked});
    if(result.error){$('expenseMsg').textContent='登録エラー: '+result.error.message;return;}
    await window.renderManagementDashboard(view,db);
  };
};
