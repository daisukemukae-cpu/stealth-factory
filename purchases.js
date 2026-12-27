'use strict';
window.renderPurchases = async function(view, db) {
  const [purchases, products] = await Promise.all([
    db.from('purchases').select('id,supplier,currency,exchange_rate,total_amount,shipping_cost,quarantine_cost,paypal_fee,purchase_date,notes,purchase_code,status,other_cost').order('purchase_date',{ascending:false}),
    db.from('products').select('id,product_code,name,status,stock_quantity').order('name')
  ]);
  if(purchases.error||products.error){view.innerHTML='<p>仕入れ情報を取得できません: '+String((purchases.error||products.error).message)+'</p>';return;}
  const yen=n=>'¥'+Math.round(Number(n)||0).toLocaleString('ja-JP');
  const fmt=n=>Number(n||0).toLocaleString('ja-JP');
  const rows=purchases.data||[], stock=products.data||[];
  view.innerHTML=`<h2>仕入れ管理</h2>
    <section><h3>新しい仕入れロットを登録</h3>
      <label>仕入れ日</label><input id="purchaseDate" type="date" value="${new Date().toISOString().slice(0,10)}">
      <label>仕入れ先・ナーセリー</label><input id="purchaseSupplier" placeholder="例：9Specialty">
      <label>ロット番号（任意）</label><input id="purchaseCode" placeholder="例：2026-12-9S-01">
      <label>通貨</label><select id="purchaseCurrency"><option value="NTD">NTD 台湾ドル</option><option value="JPY">JPY 日本円</option><option value="USD">USD 米ドル</option></select>
      <label>為替レート（1通貨あたりJPY）</label><input id="purchaseRate" type="number" min="0.0001" step="0.0001" value="4.8">
      <label>商品</label><select id="purchaseProduct"><option value="">商品を選択</option>${stock.map(p=>`<option value="${p.id}">${esc(p.product_code||'')} ${esc(p.name)}（現在庫 ${Number(p.stock_quantity)||0}）</option>`).join('')}</select>
      <label>入荷数量</label><input id="purchaseQty" type="number" min="1" step="1" value="1">
      <label>1株あたり仕入れ額（選択通貨）</label><input id="purchaseUnit" type="number" min="0" step="0.01">
      <label>国際送料（JPY）</label><input id="purchaseShipping" type="number" min="0" step="1" value="0">
      <label>検疫費（JPY）</label><input id="purchaseQuarantine" type="number" min="0" step="1" value="0">
      <label>PayPal・送金手数料（JPY）</label><input id="purchasePaypal" type="number" min="0" step="1" value="0">
      <label>その他費用（JPY）</label><input id="purchaseOther" type="number" min="0" step="1" value="0">
      <label>メモ</label><textarea id="purchaseNotes" placeholder="ロットの内容など"></textarea>
      <div class="stat">商品代金（外貨）<strong id="purchaseSubtotal">—</strong><small id="purchaseLanded">諸経費込み概算：—</small></div>
      <button id="savePurchase" style="width:100%">仕入れを登録して在庫に反映</button><p id="purchaseMsg" class="muted"></p>
    </section>
    <h3>仕入れ履歴</h3>
    ${rows.map(p=>`<article class="item"><div><b>${esc(p.purchase_code||'仕入れロット')}</b><small>${esc(p.purchase_date||'日付未登録')} ・ ${esc(p.supplier||'仕入れ先未登録')}</small><small>${esc(p.currency||'NTD')} ${fmt(p.total_amount)} / 為替 ${fmt(p.exchange_rate)}</small></div><b>${yen((Number(p.total_amount)||0)*(Number(p.exchange_rate)||1)+(Number(p.shipping_cost)||0)+(Number(p.quarantine_cost)||0)+(Number(p.paypal_fee)||0)+(Number(p.other_cost)||0))}</b></article>`).join('')||'<p class="muted">仕入れ履歴はまだありません。</p>'}`;
  const recalc=()=>{
    const qty=Math.max(0,Number($('purchaseQty').value)||0), unit=Math.max(0,Number($('purchaseUnit').value)||0), rate=Math.max(0,Number($('purchaseRate').value)||0);
    const base=qty*unit, extra=['purchaseShipping','purchaseQuarantine','purchasePaypal','purchaseOther'].reduce((s,id)=>s+(Number($(id).value)||0),0);
    $('purchaseSubtotal').textContent=fmt(base)+' '+$('purchaseCurrency').value;
    $('purchaseLanded').textContent='諸経費込み概算：'+yen(base*rate+extra)+'（1株あたり '+yen(qty?(base*rate+extra)/qty:0)+'）';
  };
  ['purchaseQty','purchaseUnit','purchaseRate','purchaseShipping','purchaseQuarantine','purchasePaypal','purchaseOther','purchaseCurrency'].forEach(id=>$(id).addEventListener('input',recalc));
  $('purchaseCurrency').onchange=()=>{if($('purchaseCurrency').value==='JPY')$('purchaseRate').value='1';else if($('purchaseCurrency').value==='NTD'&&Number($('purchaseRate').value)===1)$('purchaseRate').value='4.8';recalc();};
  recalc();
  $('savePurchase').onclick=async()=>{
    const btn=$('savePurchase');btn.disabled=true;$('purchaseMsg').textContent='登録しています…';
    const productId=$('purchaseProduct').value,qty=Number($('purchaseQty').value),unit=Number($('purchaseUnit').value),rate=Number($('purchaseRate').value);
    if(!productId||!Number.isInteger(qty)||qty<1||!Number.isFinite(unit)||unit<0||!Number.isFinite(rate)||rate<=0){$('purchaseMsg').textContent='商品・数量・仕入れ額・為替レートを確認してください';btn.disabled=false;return;}
    const header={purchase_date:$('purchaseDate').value,supplier:$('purchaseSupplier').value.trim(),purchase_code:$('purchaseCode').value.trim(),currency:$('purchaseCurrency').value,exchange_rate:rate,shipping_cost:Number($('purchaseShipping').value)||0,quarantine_cost:Number($('purchaseQuarantine').value)||0,paypal_fee:Number($('purchasePaypal').value)||0,other_cost:Number($('purchaseOther').value)||0,notes:$('purchaseNotes').value.trim()};
    if(Object.values(header).some(v=>typeof v==='number'&&(!Number.isFinite(v)||v<0))){$('purchaseMsg').textContent='費用を0以上で入力してください';btn.disabled=false;return;}
    const result=await db.rpc('sf_create_purchase',{p_header:header,p_items:[{product_id:productId,quantity:qty,unit_purchase_amount:unit}]});
    if(result.error){$('purchaseMsg').textContent='登録できませんでした。在庫は変更されていません：'+result.error.message;btn.disabled=false;return;}
    await window.renderPurchases(view,db);
    const msg=document.createElement('p');msg.className='muted';msg.textContent='仕入れロットを登録し、在庫に反映しました。';view.prepend(msg);
  };
};
