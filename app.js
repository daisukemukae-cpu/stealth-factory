'use strict';

let db = null;
let tab = 'dashboard';
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const yen = (value) => `¥${Math.round(Number(value) || 0).toLocaleString('ja-JP')}`;
const channels = { store: '店舗', event: 'イベント', dm: 'DM' };

function note(message) { $('msg').textContent = message || ''; }
function show(section) {
  ['connect', 'auth', 'main'].forEach((key) => { $(key).hidden = key !== section; });
}
function connect() {
  const url = $('url').value.trim();
  const key = $('key').value.trim();
  if (!url || !key) return note('URLとpublishable keyを入力してください');
  localStorage.sfurl = url;
  localStorage.sfkey = key;
  db = supabase.createClient(url, key);
  show('auth');
  note('接続情報を保存しました');
}

if (localStorage.sfurl && localStorage.sfkey) {
  $('url').value = localStorage.sfurl;
  $('key').value = localStorage.sfkey;
  db = supabase.createClient(localStorage.sfurl, localStorage.sfkey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  show('auth');
} else show('connect');

$('save').onclick = connect;
$('signin').onclick = async () => {
  const button = $('signin');
  button.disabled = true;
  $('authmsg').textContent = '認証中...';
  try {
    if (!db) throw new Error('先にSupabase接続情報を保存してください');
    const { data, error } = await db.auth.signInWithPassword({
      email: $('email').value.trim(),
      password: $('password').value
    });
    if (error) throw error;
    if (!data.user) throw new Error('ログインユーザーを確認できませんでした');
    show('main');
    $('who').textContent = data.user.email || '';
    $('authmsg').textContent = '';
    await render();
  } catch (error) {
    $('authmsg').textContent = 'ログインエラー: ' + (error.message || error);
  } finally {
    button.disabled = false;
  }
};
$('logout').onclick = async () => {
  if (db) await db.auth.signOut();
  show('auth');
};
if (db) {
  db.auth.getSession().then(async ({data, error}) => {
    if (error) { $('authmsg').textContent = 'セッション確認エラー: ' + error.message; return; }
    const session = data?.session;
    if (session?.user) {
      show('main');
      $('who').textContent = session.user.email || '';
      await render();
    } else show('auth');
  }).catch(error => { $('authmsg').textContent = '認証状態を確認できません: ' + (error.message || error); });
  db.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !session) show('auth');
  });
}
document.querySelectorAll('nav button').forEach((button) => {
  button.onclick = () => { tab = button.dataset.tab; render(); };
});

function landedCost(product) {
  const amount = Number(product.purchase_amount) || 0;
  const currency = String(product.purchase_currency || 'JPY').toUpperCase();
  const rate = currency === 'JPY' ? 1 : (Number(product.exchange_rate) || 1);
  const purchaseJPY = amount * rate;
  let feeRate = Number(product.paypal_fee_rate) || 0;
  if (feeRate > 1) feeRate /= 100;
  const paypalFee = purchaseJPY * feeRate;
  return purchaseJPY + paypalFee
    + (Number(product.shipping_cost_jpy) || 0)
    + (Number(product.quarantine_cost_jpy) || 0)
    + (Number(product.other_cost_jpy) || 0);
}
function profitFor(product, price = product.selling_price) {
  return (Number(price) || 0) - landedCost(product);
}

async function render() {
  const view = $('view');
  view.innerHTML = '<p>LOADING...</p>';
  if (tab === 'dashboard') {
    if (window.renderManagementDashboard) {
      await window.renderManagementDashboard(view, db);
      return;
    }
    const [productsResult, salesResult] = await Promise.all([
      db.from('products').select('id,status,stock_quantity'),
      db.from('sales').select('total_amount,sales_channel')
    ]);
    if (productsResult.error || salesResult.error) {
      view.textContent = (productsResult.error || salesResult.error).message;
      return;
    }
    const products = productsResult.data || [];
    const salesRows = salesResult.data || [];
    const stock = products.reduce((sum, p) => sum + (p.status === 'sold' ? 0 : Math.max(0, Number(p.stock_quantity) || 0)), 0);
    const revenue = salesRows.reduce((sum, s) => sum + (Number(s.total_amount) || 0), 0);
    view.innerHTML = `<h2>OVERVIEW</h2><div class="stats">
      <div class="stat">REGISTERED ITEMS<strong>${products.length}</strong></div>
      <div class="stat">STOCK<strong>${stock}</strong></div>
      <div class="stat">SOLD<strong>${products.filter(p => p.status === 'sold').length}</strong></div>
      <div class="stat">SALES<strong>${yen(revenue)}</strong></div>
    </div>`;
  } else if (tab === 'products') await productsView(view);
  else if (tab === 'customers') await customersView(view);
  else if (tab === 'purchases') { if (window.renderPurchases) await window.renderPurchases(view, db); else view.textContent='仕入れ画面を読み込めません'; }
  else await salesView(view);
}

async function uploadImage(file) {
  if (!file) return null;
  if (!file.type.startsWith('image/')) throw new Error('画像ファイルを選択してください');
  if (file.size > 8 * 1024 * 1024) throw new Error('画像は8MB以下にしてください');
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `${crypto.randomUUID()}.${ext}`;
  const result = await db.storage.from('product-images').upload(path, file, { upsert: false, contentType: file.type });
  if (result.error) throw result.error;
  return db.storage.from('product-images').getPublicUrl(path).data.publicUrl;
}

async function productsView(view) {
  const [productResult, customerResult] = await Promise.all([
    db.from('products').select('id,product_code,name,variety,lineage,status,stock_quantity,selling_price,event_price,dm_price,purchase_amount,purchase_currency,exchange_rate,shipping_cost_jpy,quarantine_cost_jpy,other_cost_jpy,paypal_fee_rate,target_profit_margin,image_url,image_urls,parent_image_url,parent_type,customer_id').order('created_at', { ascending: false }),
    db.from('customers').select('id,name').order('name')
  ]);
  if (productResult.error || customerResult.error) {
    view.textContent = (productResult.error || customerResult.error).message;
    return;
  }
  let data = productResult.data || [];
  const customerList = customerResult.data || [];
  view.innerHTML = '<h2>INVENTORY <button id="add">＋ ADD PRODUCT</button></h2><div id="editor"></div><div id="list"></div>';
  const editor = $('editor');
  const list = $('list');

  function drawList() {
    list.innerHTML = data.map((p) => {
      const images = Array.isArray(p.image_urls) ? p.image_urls : (p.image_url ? [p.image_url] : []);
      const cost = landedCost(p);
      const profit = profitFor(p);
      const stock = p.status === 'sold' ? 0 : Math.max(0, Number(p.stock_quantity) || 0);
      return `<article class="item inventory" data-product-id="${esc(p.id)}" role="button" tabindex="0" aria-label="${esc(p.name)}を編集">
        <div class="product-photos">${images.slice(0, 3).map(url => `<img src="${esc(url)}" alt="${esc(p.name)}">`).join('') || '<span>NO IMAGE</span>'}</div>
        <div class="product-info">
          <b>${esc(p.product_code)} ${esc(p.name)}</b>
          <small>${esc(p.variety)} / ${esc(p.lineage)}</small>
          <small>在庫 ${stock} · ${esc(p.status)}</small>
          <strong>販売 ${yen(p.selling_price)}</strong>
          <small>仕入原価 ${yen(cost)}</small>
          <small>見込利益 ${yen(profit)}</small>
          <small>${esc(p.parent_type || '親株情報なし')} ${p.customer_id ? '・顧客紐付け済' : ''}</small>
          <button class="edit" type="button">EDIT / 修正</button>
        </div>
      </article>`;
    }).join('') || '在庫なし';
  }

  function openForm(product = null) {
    const images = product ? (Array.isArray(product.image_urls) ? product.image_urls : (product.image_url ? [product.image_url] : [])) : [];
    const sold = product?.status === 'sold';
    const currentQty = sold ? 0 : (product?.stock_quantity ?? 1);
    editor.innerHTML = `<section id="form">
      <h3>${product ? 'EDIT PRODUCT' : 'ADD PRODUCT'}</h3>
      <label>商品写真（最大3枚・複数選択可）</label><input id="photos" type="file" accept="image/*" multiple>
      <label>カメラ撮影</label><input id="camera" type="file" accept="image/*" capture="environment">
      <div id="currentPhotos">${images.map((url, i) => `<div><img src="${esc(url)}" style="width:76px;height:76px;object-fit:cover"><label><input type="checkbox" class="removePhoto" value="${i}">削除</label></div>`).join('')}</div>
      <label>親株区分</label><select id="parentType"><option value="">選択してください</option><option value="reference" ${product?.parent_type === 'reference' ? 'selected' : ''}>参考親株</option><option value="direct" ${product?.parent_type === 'direct' ? 'selected' : ''}>直親株</option></select>
      <label>親株写真</label><input id="parentPhoto" type="file" accept="image/*">${product?.parent_image_url ? `<img src="${esc(product.parent_image_url)}" style="width:100px;height:100px;object-fit:cover">` : ''}
      <label>個体番号</label><input id="code" value="${esc(product?.product_code || '')}">
      <label>名称</label><input id="name" value="${esc(product?.name || '')}" required>
      <label>品種</label><input id="variety" value="${esc(product?.variety || '')}">
      <label>血統</label><input id="lineage" value="${esc(product?.lineage || '')}">
      <label>${sold ? "在庫復帰数量" : "在庫数"}</label><input id="qty" type="number" min="0" step="1" value="${currentQty}"><small class="muted">${sold ? "売却済み商品を在庫へ戻す数量を入力してください。" : "現在の在庫数を入力してください。"}</small>
      <h3>仕入れ・原価情報</h3>
      <label>仕入れ金額</label><input id="purchaseAmount" type="number" min="0" step="0.01" value="${product?.purchase_amount ?? ''}">
      <label>仕入れ通貨</label><select id="purchaseCurrency">${[
        ['JPY', 'JPY（日本円）'],
        ['TWD', 'TWD（台湾ドル）'],
        ['NTD', 'NTD（台湾ドル・旧表記／既存データ用）'],
        ['USD', 'USD（米ドル）'],
        ['CNY', 'CNY（中国人民元）'],
        ['KRW', 'KRW（韓国ウォン）'],
        ['EUR', 'EUR（ユーロ）']
      ].map(([code, label]) => `<option value="${code}" ${(product?.purchase_currency || 'JPY') === code ? 'selected' : ''}>${label}</option>`).join('')}</select>
      <label>為替レート（1通貨あたりの日本円）</label><input id="exchangeRate" type="number" min="0" step="0.0001" value="${product?.exchange_rate ?? 1}"><small class="muted">例：TWDなら「1台湾ドル＝何円か」を入力。JPYは自動的に1として計算します。</small>
      <label>送料（円）</label><input id="shippingCost" type="number" min="0" step="1" value="${product?.shipping_cost_jpy ?? 0}">
      <label>検疫費（円）</label><input id="quarantineCost" type="number" min="0" step="1" value="${product?.quarantine_cost_jpy ?? 0}">
      <label>その他費用（円）</label><input id="otherCost" type="number" min="0" step="1" value="${product?.other_cost_jpy ?? 0}">
      <label>PayPal手数料率（%）</label><input id="paypalFee" type="number" min="0" max="100" step="0.1" value="${product?.paypal_fee_rate == null ? 0 : (Number(product.paypal_fee_rate) > 1 ? product.paypal_fee_rate : Number(product.paypal_fee_rate) * 100)}">
      <label>販売価格（円）</label><input id="price" type="number" min="0" step="1" value="${product?.selling_price ?? 0}">
      <p id="profitPreview" class="muted"></p>
      <label>イベント価格（円）</label><input id="eventPrice" type="number" min="0" step="1" value="${product?.event_price ?? ''}">
      <label>DM価格（円）</label><input id="dmPrice" type="number" min="0" step="1" value="${product?.dm_price ?? ''}">
      <label>目標利益率（%）</label><input id="targetMargin" type="number" min="0" max="100" step="0.1" value="${product?.target_profit_margin ?? ''}">
      <label>購入者・関連顧客</label><select id="customer"><option value="">顧客を紐付けない</option>${customerList.map(c => `<option value="${c.id}" ${product?.customer_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <label>ステータス</label><select id="status"><option value="available" ${product?.status === 'available' ? 'selected' : ''}>販売可能</option><option value="reserved" ${product?.status === 'reserved' ? 'selected' : ''}>取り置き</option><option value="sold" ${sold ? 'selected' : ''}>売却済み</option></select>
      <div id="soldFields" ${product?.status === 'sold' || !product ? 'hidden' : 'hidden'}>
        <label>売却単価（円）</label><input id="soldPrice" type="number" min="0" step="1" value="${product?.selling_price ?? 0}">
        <label>販売先</label><select id="soldChannel"><option value="store">店舗</option><option value="event">イベント</option><option value="dm">DM</option></select>
      </div>
      <button id="submit">${product ? 'UPDATE PRODUCT' : 'SAVE PRODUCT'}</button><button id="cancel" type="button">CANCEL</button>
    </section>`;

    const costInputs = ['purchaseAmount', 'purchaseCurrency', 'exchangeRate', 'shippingCost', 'quarantineCost', 'otherCost', 'paypalFee'];
    const calculatePreview = () => {
      const temp = {
        purchase_amount: Number($('purchaseAmount').value) || 0,
        purchase_currency: $('purchaseCurrency').value,
        exchange_rate: Number($('exchangeRate').value) || 1,
        shipping_cost_jpy: Number($('shippingCost').value) || 0,
        quarantine_cost_jpy: Number($('quarantineCost').value) || 0,
        other_cost_jpy: Number($('otherCost').value) || 0,
        paypal_fee_rate: (Number($('paypalFee').value) || 0) / 100
      };
      const profit = Number($('price').value || 0) - landedCost(temp);
      $('profitPreview').textContent = `仕入原価 ${yen(landedCost(temp))} ／ 見込利益 ${yen(profit)}`;
    };
    [...costInputs, 'price'].forEach(id => $(id).addEventListener('input', calculatePreview));
    calculatePreview();
    $('status').onchange = () => { $('soldFields').hidden = $('status').value !== 'sold' || !product || product.status === 'sold'; $('qty').disabled = $('status').value === 'sold'; };
    $('cancel').onclick = () => { editor.innerHTML = ''; };

    $('submit').onclick = async () => {
      const submit = $('submit');
      submit.disabled = true;
      try {
        const name = $('name').value.trim();
        const qty = Number($('qty').value);
        const price = Number($('price').value);
        const requestedStatus = $('status').value;
        const isNewSale = Boolean(product && requestedStatus === 'sold' && product.status !== 'sold');
        const isRestore = Boolean(product && product.status === 'sold' && requestedStatus === 'available');
        if (product && product.status === 'sold' && requestedStatus === 'reserved') throw new Error('売却済み商品は、いったん販売可能として在庫に戻してから取り置きにしてください');
        if (!name) throw new Error('商品名を入力してください');
        if (!product && requestedStatus === 'sold') throw new Error('新規商品は先に販売可能として登録し、SALESから販売登録してください');
        if (!Number.isInteger(qty) || qty < 0 || !Number.isFinite(price) || price < 0) throw new Error('在庫数・販売価格を確認してください');
        if (isRestore && qty < 1) throw new Error('売却済み商品を在庫に戻す場合は、戻す数量を1以上入力してください');
        if (isNewSale && (!Number.isInteger(Number(product.stock_quantity)) || Number(product.stock_quantity) < 1)) throw new Error('売却できる在庫がありません');

        const removed = [...document.querySelectorAll('.removePhoto:checked')].map(el => Number(el.value));
        const kept = images.filter((_, i) => !removed.includes(i));
        const selected = [...$('photos').files];
        if ($('camera').files[0]) selected.push($('camera').files[0]);
        if (kept.length + selected.length > 3) throw new Error('商品写真は最大3枚です');
        for (const file of selected) { const url = await uploadImage(file); if (url) kept.push(url); }
        let parentImage = product?.parent_image_url || null;
        if ($('parentPhoto').files[0]) parentImage = await uploadImage($('parentPhoto').files[0]);

        const customerId = $('customer').value || null;
        const currency = $('purchaseCurrency').value;
        const feePercent = Number($('paypalFee').value) || 0;
        const soldPrice = isNewSale ? Number($('soldPrice').value || price) : price;
        if (isNewSale && (!Number.isFinite(soldPrice) || soldPrice < 0)) throw new Error('売却単価を確認してください');
        if (feePercent < 0 || feePercent > 100) throw new Error('PayPal手数料率は0〜100%で入力してください');
        const numericInputs = ['exchangeRate', 'shippingCost', 'quarantineCost', 'otherCost'];
        if (numericInputs.some(id => !Number.isFinite(Number($(id).value)) || Number($(id).value) < 0)) throw new Error('為替レート・諸費用を確認してください');
        const record = {
          product_code: $('code').value.trim() || null,
          name,
          variety: $('variety').value.trim() || null,
          lineage: $('lineage').value.trim() || null,
          stock_quantity: (isNewSale || isRestore) ? Number(product.stock_quantity) : (requestedStatus === 'sold' ? 0 : qty),
          selling_price: soldPrice,
          event_price: $('eventPrice').value === '' ? null : Number($('eventPrice').value),
          dm_price: $('dmPrice').value === '' ? null : Number($('dmPrice').value),
          purchase_amount: $('purchaseAmount').value === '' ? null : Number($('purchaseAmount').value),
          purchase_currency: currency,
          exchange_rate: currency === 'JPY' ? 1 : Number($('exchangeRate').value || 1),
          shipping_cost_jpy: Number($('shippingCost').value) || 0,
          quarantine_cost_jpy: Number($('quarantineCost').value) || 0,
          other_cost_jpy: Number($('otherCost').value) || 0,
          paypal_fee_rate: feePercent / 100,
          target_profit_margin: $('targetMargin').value === '' ? null : Number($('targetMargin').value),
          status: (isNewSale || isRestore) ? product.status : requestedStatus,
          image_url: kept[0] || null,
          image_urls: kept,
          parent_type: $('parentType').value || null,
          parent_image_url: parentImage,
          customer_id: customerId
        };
        if (isNewSale || isRestore) record.stock_quantity = Number(product.stock_quantity);
        const saved = product
          ? await db.from('products').update(record).eq('id', product.id).select('id').maybeSingle()
          : await db.from('products').insert(record).select('id').single();
        if (saved.error) throw saved.error;
        if (!saved.data?.id) {
          throw new Error('商品を更新できませんでした。対象商品が存在しないか、更新権限がありません。データは再読み込みして確認してください。');
        }

        if (isRestore) {
          const restored = await db.rpc('sf_restore_product_stock', { p_product_id: product.id, p_quantity: qty });
          if (restored.error) throw new Error(`商品情報は保存されましたが、在庫復帰に失敗しました。数量・状態は変更されていません: ${restored.error.message}`);
        }

        if (isNewSale) {
          const sale = await db.rpc('sf_register_sale', {
            p_product_id: product.id,
            p_quantity: Number(product.stock_quantity),
            p_unit_price: soldPrice,
            p_channel: $('soldChannel').value,
            p_customer_id: customerId,
            p_notes: 'Inventory status changed to sold'
          });
          if (sale.error) throw new Error(`商品情報は保存されましたが、売上登録は失敗しました。在庫・売却状態は販売関数で変更されていません: ${sale.error.message}`);
        }

        note(isNewSale ? '売上を登録し、在庫を0に更新しました' : (isRestore ? '在庫を復帰し、在庫履歴にも記録しました' : '商品情報を保存しました'));
        editor.innerHTML = '';
        await productsView(view);
      } catch (error) {
        note(`保存エラー: ${error.message || error}`);
        submit.disabled = false;
      }
    };
  }

  $('add').onclick = () => openForm();
  list.addEventListener('click', (event) => {
    const target = event.target.closest('[data-product-id]');
    if (!target) return;
    const product = data.find(p => String(p.id) === target.dataset.productId);
    if (product) openForm(product);
  });
  drawList();
}

function instagramUrl(customer) {
  const handle = String(customer.instagram_id || '').trim().replace(/^@/, '');
  const savedUrl = String(customer.instagram_url || '').trim();
  return savedUrl || (handle ? `https://www.instagram.com/${encodeURIComponent(handle)}/` : '');
}

async function customersView(view) {
  const result = await db.from('customers').select('id,name,instagram_id,instagram_url,phone,email,notes').order('created_at', { ascending: false });
  if (result.error) { view.textContent = result.error.message; return; }
  let data = result.data || [];
  view.innerHTML = '<h2>CUSTOMERS <button id="add">＋ ADD</button></h2><div id="customerEditor"></div><div id="customerList"></div>';
  const editor = $('customerEditor');
  const list = $('customerList');
  function draw() {
    list.innerHTML = data.map(c => {
      const handle = String(c.instagram_id || '').trim().replace(/^@/, '');
      const url = instagramUrl(c);
      return `<article class="item"><div><b>${esc(c.name)}</b>
        <small>${handle && url ? `<a class="instagram-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">@${esc(handle)}</a>` : 'Instagram未登録'} ${esc(c.phone || '')}</small>
        ${url ? `<small><a class="instagram-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></small>` : ''}
      </div><button class="customerEdit" data-id="${esc(c.id)}">EDIT / 修正</button></article>`;
    }).join('') || '顧客データなし';
  }
  function form(customer = null) {
    editor.innerHTML = `<section id="form"><h3>${customer ? 'EDIT CUSTOMER' : 'ADD CUSTOMER'}</h3>
      <label>顧客名</label><input id="cname" value="${esc(customer?.name || '')}">
      <label>Instagram ID（@なし可）</label><input id="ig" value="${esc(customer?.instagram_id || '')}" placeholder="username">
      <label>Instagram URL（任意）</label><input id="igurl" type="url" value="${esc(customer?.instagram_url || '')}" placeholder="https://www.instagram.com/username/">
      <label>電話番号</label><input id="phone" value="${esc(customer?.phone || '')}">
      <label>メール</label><input id="email" type="email" value="${esc(customer?.email || '')}">
      <label>メモ</label><textarea id="notes">${esc(customer?.notes || '')}</textarea>
      <button id="saveCustomer">SAVE</button><button id="cancelCustomer" type="button">CANCEL</button></section>`;
    $('cancelCustomer').onclick = () => { editor.innerHTML = ''; };
    $('saveCustomer').onclick = async () => {
      const name = $('cname').value.trim();
      if (!name) return note('顧客名を入力してください');
      const handle = $('ig').value.trim().replace(/^@/, '');
      const url = $('igurl').value.trim() || (handle ? `https://www.instagram.com/${encodeURIComponent(handle)}/` : '');
      if (url && !/^https:\/\/(www\.)?instagram\.com\//i.test(url)) return note('Instagram URLを確認してください');
      const row = { name, instagram_id: handle || null, instagram_url: url || null, phone: $('phone').value.trim() || null, email: $('email').value.trim() || null, notes: $('notes').value || null };
      const saved = customer ? await db.from('customers').update(row).eq('id', customer.id) : await db.from('customers').insert(row);
      if (saved.error) return note(saved.error.message);
      note('顧客情報を保存しました');
      await customersView(view);
    };
  }
  $('add').onclick = () => form();
  list.addEventListener('click', (event) => {
    const button = event.target.closest('.customerEdit');
    if (!button) return;
    const customer = data.find(c => String(c.id) === button.dataset.id);
    if (customer) form(customer);
  });
  draw();
}

async function salesView(view) {
  const [salesResult, productsResult] = await Promise.all([
    db.from('sales').select('id,total_amount,sales_channel,sold_at,notes').order('sold_at', { ascending: false }),
    db.from('products').select('id,product_code,name,stock_quantity,selling_price').gt('stock_quantity', 0).neq('status', 'sold').order('name')
  ]);
  if (salesResult.error || productsResult.error) { view.textContent = (salesResult.error || productsResult.error).message; return; }
  const rows = salesResult.data || [];
  const products = productsResult.data || [];
  const totals = { store: 0, event: 0, dm: 0 };
  rows.forEach(s => { if (Object.hasOwn(totals, s.sales_channel)) totals[s.sales_channel] += Number(s.total_amount) || 0; });
  const total = rows.reduce((sum, s) => sum + (Number(s.total_amount) || 0), 0);
  view.innerHTML = `<h2>SALES <button id="newSale">＋ ADD SALE</button></h2>
    <div class="stats"><div class="stat">TOTAL SALES<strong>${yen(total)}</strong></div>
      <div class="stat">店舗<strong>${yen(totals.store)}</strong></div>
      <div class="stat">イベント<strong>${yen(totals.event)}</strong></div>
      <div class="stat">DM<strong>${yen(totals.dm)}</strong></div></div>
    <section id="saleForm" hidden><label>商品</label><select id="saleProduct"><option value="">商品を選択</option>${products.map(p => `<option value="${esc(p.id)}">${esc(p.product_code)} ${esc(p.name)}（在庫${Number(p.stock_quantity) || 0}）</option>`).join('')}</select>
      <label>数量</label><input id="saleQty" type="number" min="1" step="1" value="1">
      <label>販売単価（円）</label><input id="salePrice" type="number" min="0" step="1" placeholder="販売単価">
      <label>販売先</label><select id="channel"><option value="store">店舗</option><option value="event">イベント</option><option value="dm">DM</option></select>
      <label>メモ</label><input id="saleNote" placeholder="任意"><button id="saveSale">REGISTER SALE</button></section>
    <div id="salesList">${rows.map(s => `<div class="item"><div><b>${esc(channels[s.sales_channel] || s.sales_channel || 'SALE')}</b><small>${s.sold_at ? new Date(s.sold_at).toLocaleDateString('ja-JP') : ''}</small><small>${esc(s.notes || '')}</small></div><b>${yen(s.total_amount)}</b></div>`).join('') || '売上データなし'}</div>`;
  $('newSale').onclick = () => { $('saleForm').hidden = false; };
  $('saleProduct').onchange = () => {
    const product = products.find(p => p.id === $('saleProduct').value);
    if (product) $('salePrice').value = product.selling_price || 0;
  };
  $('saveSale').onclick = async () => {
    const button = $('saveSale');
    button.disabled = true;
    const product = products.find(p => p.id === $('saleProduct').value);
    const quantity = Number($('saleQty').value);
    const price = Number($('salePrice').value);
    const channel = $('channel').value;
    if (!product) { note('商品を選択してください'); button.disabled = false; return; }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > Number(product.stock_quantity)) { note('数量が在庫数を超えています'); button.disabled = false; return; }
    if (!Number.isFinite(price) || price < 0) { note('販売単価を確認してください'); button.disabled = false; return; }
    if (!Object.hasOwn(channels, channel)) { note('販売先を選択してください'); button.disabled = false; return; }
    const result = await db.rpc('sf_register_sale', {
      p_product_id: product.id,
      p_quantity: quantity,
      p_unit_price: price,
      p_channel: channel,
      p_customer_id: null,
      p_notes: $('saleNote').value.trim() || null
    });
    if (result.error) { note(`売上登録に失敗しました。在庫は変更していません: ${result.error.message}`); button.disabled = false; return; }
    note('売上を登録し、在庫を更新しました');
    await salesView(view);
  };
}
