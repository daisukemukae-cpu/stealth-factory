-- STEALTH FACTORY: 商品画像保存用Storage設定
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 8388608, array['image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update set public = true, file_size_limit = 8388608;

-- ログイン済みスタッフは商品画像をアップロード・更新できる
create policy "product_images_upload_authenticated"
on storage.objects for insert to authenticated
with check (bucket_id = 'product-images');

create policy "product_images_update_authenticated"
on storage.objects for update to authenticated
using (bucket_id = 'product-images') with check (bucket_id = 'product-images');

-- 公開バケットの画像はURLで表示できるためSELECTポリシー不要
