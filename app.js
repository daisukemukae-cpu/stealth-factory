let db=null,tab="dashboard";const $=x=>document.getElementById(x);const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));function show(x){["connect","auth","main"].forEach(k=>$(k).hidden=k!==x)}function note(t){$("msg").textContent=t||""}function connect(){let u=$("url").value.trim(),k=$("key").value.trim();if(!u||!k)return note("URLとpublishable keyを入力してください");localStorage.sfurl=u;localStorage.sfkey=k;db=supabase.createClient(u,k);show("auth");note("接続情報を保存しました")}if(localStorage.sfurl&&localStorage.sfkey){$("url").value=localStorage.sfurl;$("key").value=localStorage.sfkey;db=supabase.createClient(localStorage.sfurl,localStorage.sfkey);show("auth")}else show("connect");$("save").onclick=connect;$("signin").onclick=async()=>{let {data,error}=await db.auth.signInWithPassword({email:$("email").value,password:$("password").value});if(error){$("authmsg").textContent=error.message;return}show("main");$("who").textContent=data.user.email;render()};$("logout").onclick=async()=>{await db.auth.signOut();show("auth")};document.querySelectorAll("nav button").forEach(b=>b.onclick=()=>{tab=b.dataset.tab;render()});async function render(){let v=$("view");v.innerHTML="<p>LOADING...</p>";if(tab==="dashboard"){let [p,s]=await Promise.all([db.from("products").select("id,status,stock_quantity"),db.from("sales").select("total_amount")]);if(p.error||s.error){v.textContent=(p.error||s.error).message;return}let qty=p.data.reduce((n,x)=>n+(+x.stock_quantity||0),0),rev=s.data.reduce((n,x)=>n+(+x.total_amount||0),0);v.innerHTML=`<h2>OVERVIEW</h2><div class="stats"><div class="stat">REGISTERED ITEMS<strong>${p.data.length}</strong></div><div class="stat">STOCK<strong>${qty}</strong></div><div class="stat">SOLD<strong>${p.data.filter(x=>x.status==="sold").length}</strong></div><div class="stat">SALES<strong>¥${rev.toLocaleString("ja-JP")}</strong></div></div>`}else if(tab==="products")await products(v);else if(tab==="customers")await customers(v);else await sales(v)}
async function products(v){
let [{data:productData,error}, {data:customerData,error:customerError}]=await Promise.all([
 db.from("products").select("id,product_code,name,variety,lineage,status,stock_quantity,selling_price,image_url,image_urls,parent_image_url,parent_type,customer_id").order("created_at",{ascending:false}),
 db.from("customers").select("id,name").order("name")
]);
if(error)return v.textContent=error.message;
if(customerError)return v.textContent=customerError.message;
let data=productData||[], customerList=customerData||[];
const upload=async(file)=>{if(!file)return null;if(file.size>8*1024*1024)throw Error("画像は8MB以下にしてください");let ext=(file.name.split('.').pop()||'jpg').toLowerCase().replace(/[^a-z0-9]/g,'')||'jpg';let path=`${crypto.randomUUID()}.${ext}`;let up=await db.storage.from('product-images').upload(path,file,{upsert:false,contentType:file.type});if(up.error)throw up.error;return db.storage.from('product-images').getPublicUrl(path).data.publicUrl};
v.innerHTML=`<h2>INVENTORY <button id="add">＋ ADD PRODUCT</button></h2><div id="editor"></div><div id="list"></div>`;
const editor=$('editor'),list=$('list');
function drawList(){list.innerHTML=data.map(x=>{let imgs=Array.isArray(x.image_urls)?x.image_urls:(x.image_url?[x.image_url]:[]);return `<article class="item inventory"><div class="product-photo">${imgs[0]?`<img src="${esc(imgs[0])}" alt="${esc(x.name)}">`:'<span>NO IMAGE</span>'}</div><div class="product-info"><b>${esc(x.product_code)} ${esc(x.name)}</b><small>${esc(x.variety)} / ${esc(x.lineage)}</small><small>在庫 ${+x.stock_quantity||0} · ${esc(x.status)}</small><strong>¥${(+x.selling_price||0).toLocaleString("ja-JP")}</strong><small>${esc(x.parent_type||'親株情報なし')} ${x.customer_id?'・顧客紐付け済':''}</small><button class="edit" data-id="${esc(x.id)}">EDIT / 修正</button></div></article>`}).join("")||"在庫なし"}
function openForm(x=null){
let imgs=x?(Array.isArray(x.image_urls)?x.image_urls:(x.image_url?[x.image_url]:[])):[];
editor.innerHTML=`<section id="form"><h3>${x?'EDIT PRODUCT':'ADD PRODUCT'}</h3>
<label>商品写真（最大3枚・複数選択可）</label><input id="photos" type="file" accept="image/*" multiple><label>カメラ撮影（複数枚は撮影ごとに選択）</label><input id="camera" type="file" accept="image/*" capture="environment">
<div id="currentPhotos">${imgs.map((u,i)=>`<div><img src="${esc(u)}" style="width:76px;height:76px;object-fit:cover"><label><input type="checkbox" class="removePhoto" value="${i}">削除</label></div>`).join('')}</div>
<label>親株写真（参考親株・直親株）</label><select id="parentType"><option value="">選択してください</option><option value="reference" ${x?.parent_type==='reference'?'selected':''}>参考親株</option><option value="direct" ${x?.parent_type==='direct'?'selected':''}>直親株</option></select><input id="parentPhoto" type="file" accept="image/*"><div>${x?.parent_image_url?`<img src="${esc(x.parent_image_url)}" style="width:100px;height:100px;object-fit:cover">`:''}</div>
<input id="code" placeholder="個体番号" value="${esc(x?.product_code||'')}"><input id="name" placeholder="名称" value="${esc(x?.name||'')}"><input id="variety" placeholder="品種" value="${esc(x?.variety||'')}"><input id="lineage" placeholder="血統" value="${esc(x?.lineage||'')}">
<label>在庫数</label><input id="qty" type="number" min="0" value="${x?.stock_quantity??1}"><label>販売価格（円）</label><input id="price" type="number" min="0" value="${x?.selling_price??0}">
<label>購入者・関連顧客</label><select id="customer"><option value="">顧客を紐付けない</option>${customerList.map(c=>`<option value="${c.id}" ${x?.customer_id===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
<label>ステータス</label><select id="status"><option value="available" ${x?.status==='available'?'selected':''}>販売可能</option><option value="reserved" ${x?.status==='reserved'?'selected':''}>取り置き</option><option value="sold" ${x?.status==='sold'?'selected':''}>売却済み</option></select>
<div id="soldFields" ${x?.status==='sold'?'':'hidden'}><label>売却価格（円）</label><input id="soldPrice" type="number" min="0" value="${x?.selling_price||0}"><label>販売先</label><select id="soldChannel"><option value="store">店舗</option><option value="event">イベント</option><option value="dm">DM</option></select></div>
<button id="submit">${x?'UPDATE PRODUCT':'SAVE PRODUCT'}</button><button id="cancel" type="button">CANCEL</button></section>`;
$('status').onchange=()=>{$('soldFields').hidden=$('status').value!=='sold'};
$('cancel').onclick=()=>editor.innerHTML='';
$('submit').onclick=async()=>{
 try{
 let name=$('name').value.trim(),qty=Number($('qty').value),price=Number($('price').value);
 if(!name)return note('商品名を入力してください');
 if(!Number.isInteger(qty)||qty<0||!Number.isFinite(price)||price<0)return note('在庫数・販売価格を確認してください');
 let removed=[...document.querySelectorAll('.removePhoto:checked')].map(a=>+a.value);
 let kept=imgs.filter((_,i)=>!removed.includes(i));
 let selected=[...$('photos').files];if($('camera').files[0])selected.push($('camera').files[0]);
 if(kept.length+selected.length>3)return note('商品写真は最大3枚です');
 for(let f of selected){let u=await upload(f);if(u)kept.push(u)}
 let parentImage=x?.parent_image_url||null;if($('parentPhoto').files[0])parentImage=await upload($('parentPhoto').files[0]);
 let status=$('status').value, customerId=$('customer').value||null;
 let record={product_code:$('code').value.trim()||null,name,variety:$('variety').value.trim(),lineage:$('lineage').value.trim(),stock_quantity:qty,selling_price:price,status,image_url:kept[0]||null,image_urls:kept,parent_type:$('parentType').value||null,parent_image_url:parentImage,customer_id:customerId};
 let result=x?.id?await db.from('products').update(record).eq('id',x.id):await db.from('products').insert(record).select('id').single();
 if(result.error)return note(result.error.message);
 // Changing a product to sold from inventory also creates a sales record, so dashboard and SALES stay in sync.
 if(status==='sold' && x?.status!=='sold'){
  let {data:user}=await db.auth.getUser(),soldPrice=Number($('soldPrice').value||price);
  let sale=await db.from('sales').insert({customer_id:customerId,sales_channel:$('soldChannel').value,total_amount:soldPrice,sold_at:new Date().toISOString(),created_by:user.user.id,notes:'Inventory status changed to sold'}).select('id').single();
  if(sale.error)return note('商品は更新されましたが売上登録に失敗: '+sale.error.message);
  let productId=x?.id||result.data?.id;
  let si=await db.from('sale_items').insert({sale_id:sale.data.id,product_id:productId,quantity:1,unit_price:soldPrice});
  if(si.error)return note('商品と売上は登録されましたが売上明細に失敗: '+si.error.message);
 }
 note('商品情報を保存しました');editor.innerHTML='';
 let r=await db.from('products').select('id,product_code,name,variety,lineage,status,stock_quantity,selling_price,image_url,image_urls,parent_image_url,parent_type,customer_id').order('created_at',{ascending:false});
 if(r.error)return note(r.error.message);data=r.data||[];drawList();
 }catch(e){note('保存エラー: '+e.message)}
};
}
$('add').onclick=()=>openForm();list.addEventListener('click',e=>{let b=e.target.closest('.edit');if(!b)return;let x=data.find(p=>String(p.id)===b.dataset.id);if(x)openForm(x)});drawList();
}
async function customers(v){
let {data,error}=await db.from('customers').select('id,name,instagram_id,phone,email,notes').order('created_at',{ascending:false});
if(error)return v.textContent=error.message;data=data||[];
v.innerHTML=`<h2>CUSTOMERS <button id="add">＋ ADD</button></h2><div id="customerEditor"></div><div id="customerList"></div>`;
const ed=$('customerEditor'),list=$('customerList');
function draw(){list.innerHTML=data.map(x=>`<article class="item"><div><b>${esc(x.name)}</b><small>${esc(x.instagram_id)} ${esc(x.phone)}</small></div><button class="customerEdit" data-id="${x.id}">EDIT / 修正</button></article>`).join('')||'顧客データなし'}
function form(x=null){ed.innerHTML=`<section id="form"><h3>${x?'EDIT CUSTOMER':'ADD CUSTOMER'}</h3><input id="cname" placeholder="顧客名" value="${esc(x?.name||'')}"><input id="ig" placeholder="Instagram ID" value="${esc(x?.instagram_id||'')}"><input id="phone" placeholder="電話番号" value="${esc(x?.phone||'')}"><input id="email" placeholder="メール" value="${esc(x?.email||'')}"><textarea id="notes" placeholder="メモ">${esc(x?.notes||'')}</textarea><button id="saveCustomer">SAVE</button><button id="cancelCustomer">CANCEL</button></section>`;
 $('cancelCustomer').onclick=()=>ed.innerHTML='';
 $('saveCustomer').onclick=async()=>{let name=$('cname').value.trim();if(!name)return note('顧客名を入力してください');let row={name,instagram_id:$('ig').value.trim(),phone:$('phone').value.trim(),email:$('email').value.trim(),notes:$('notes').value};let r=x?await db.from('customers').update(row).eq('id',x.id):await db.from('customers').insert(row);if(r.error)return note(r.error.message);note('顧客情報を保存しました');let fresh=await db.from('customers').select('id,name,instagram_id,phone,email,notes').order('created_at',{ascending:false});if(fresh.error)return note(fresh.error.message);data=fresh.data||[];ed.innerHTML='';draw()}
}
$('add').onclick=()=>form();list.addEventListener('click',e=>{let b=e.target.closest('.customerEdit');if(!b)return;let x=data.find(c=>String(c.id)===b.dataset.id);if(x)form(x)});draw();
}
async function sales(v){let [sr,pr]=await Promise.all([db.from("sales").select("id,total_amount,sales_channel,sold_at").order("sold_at",{ascending:false}),db.from("products").select("id,product_code,name,stock_quantity,selling_price").gt("stock_quantity",0).order("name")]);if(sr.error||pr.error)return v.textContent=(sr.error||pr.error).message;let products=pr.data;v.innerHTML=`<h2>SALES <button id="newSale">＋ ADD SALE</button></h2><section id="saleForm" hidden><label>商品</label><select id="saleProduct"><option value="">商品を選択</option>${products.map(p=>`<option value="${p.id}">${esc(p.product_code)} ${esc(p.name)}（在庫${p.stock_quantity}）</option>`).join('')}</select><label>数量</label><input id="saleQty" type="number" min="1" value="1"><label>販売単価（円）</label><input id="salePrice" type="number" min="0" placeholder="販売単価"><label>販売先</label><select id="channel"><option value="store">店舗</option><option value="event">イベント</option><option value="dm">DM</option></select><label>メモ</label><input id="saleNote" placeholder="任意"><button id="saveSale">REGISTER SALE</button></section><div id="salesList">${sr.data.map(x=>`<div class="item"><div><b>${esc(x.sales_channel||"SALE")}</b><small>${x.sold_at?new Date(x.sold_at).toLocaleDateString('ja-JP'):''}</small></div><b>¥${(+x.total_amount||0).toLocaleString("ja-JP")}</b></div>`).join("")||"売上データなし"}</div>`;$('newSale').onclick=()=>{$('saleForm').hidden=false};$('saleProduct').onchange=()=>{let p=products.find(p=>p.id===$('saleProduct').value);if(p)$('salePrice').value=p.selling_price||0};$('saveSale').onclick=async()=>{let p=products.find(p=>p.id===$('saleProduct').value),qty=+$('saleQty').value,price=+$('salePrice').value;if(!p)return note('商品を選択してください');if(!Number.isInteger(qty)||qty<1||qty>p.stock_quantity)return note('数量が在庫数を超えています');if(price<0)return note('販売単価を確認してください');let {data:userData}=await db.auth.getUser();let total=qty*price;let sale=await db.from('sales').insert({sales_channel:$('channel').value,total_amount:total,notes:$('saleNote').value,created_by:userData.user.id}).select('id').single();if(sale.error)return note(sale.error.message);let item=await db.from('sale_items').insert({sale_id:sale.data.id,product_id:p.id,quantity:qty,unit_price:price});if(item.error){await db.from('sales').delete().eq('id',sale.data.id);return note(item.error.message)}let upd=await db.from('products').update({stock_quantity:p.stock_quantity-qty,status:p.stock_quantity-qty===0?'sold':'available'}).eq('id',p.id);if(upd.error)return note('売上は登録されましたが在庫更新に失敗: '+upd.error.message);note('売上を登録し、在庫を更新しました');sales(v)}}
