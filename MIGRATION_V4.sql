-- STEALTH FACTORY v4.2 migration
-- Safe to re-run. Does not delete existing product/customer/sales records.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS image_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS parent_type text,
  ADD COLUMN IF NOT EXISTS parent_image_url text,
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL;

UPDATE public.products
SET image_urls = jsonb_build_array(image_url)
WHERE image_url IS NOT NULL
  AND (image_urls IS NULL OR image_urls = '[]'::jsonb);

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.products TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sales, public.sale_items TO authenticated;

-- Product image bucket. Public read is required for getPublicUrl() image display.
INSERT INTO storage.buckets (id, name, public)
VALUES ('product-images', 'product-images', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='sf_product_images_public_read') THEN
    CREATE POLICY sf_product_images_public_read ON storage.objects
      FOR SELECT TO public USING (bucket_id = 'product-images');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='sf_product_images_auth_insert') THEN
    CREATE POLICY sf_product_images_auth_insert ON storage.objects
      FOR INSERT TO authenticated WITH CHECK (bucket_id = 'product-images');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='sf_product_images_auth_update') THEN
    CREATE POLICY sf_product_images_auth_update ON storage.objects
      FOR UPDATE TO authenticated USING (bucket_id = 'product-images') WITH CHECK (bucket_id = 'product-images');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='sf_product_images_auth_delete') THEN
    CREATE POLICY sf_product_images_auth_delete ON storage.objects
      FOR DELETE TO authenticated USING (bucket_id = 'product-images');
  END IF;
END $$;

-- Atomic sale transaction: sale header + line + inventory decrement/status change.
CREATE OR REPLACE FUNCTION public.sf_register_sale(
  p_product_id uuid,
  p_quantity integer,
  p_unit_price numeric,
  p_channel text,
  p_customer_id uuid DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_stock integer;
  v_status text;
  v_sale_id uuid;
  v_user_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'ログインが必要です';
  END IF;
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION '数量は1以上にしてください';
  END IF;
  IF p_unit_price IS NULL OR p_unit_price < 0 THEN
    RAISE EXCEPTION '販売単価が不正です';
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('store','event','dm') THEN
    RAISE EXCEPTION '販売先が不正です';
  END IF;

  SELECT stock_quantity, status INTO v_stock, v_status
  FROM public.products WHERE id = p_product_id FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION '商品が見つかりません'; END IF;
  IF v_status = 'sold' THEN RAISE EXCEPTION 'この商品はすでに売却済みです'; END IF;
  IF COALESCE(v_stock,0) < p_quantity THEN
    RAISE EXCEPTION '在庫数が不足しています（現在: %）', COALESCE(v_stock,0);
  END IF;

  v_user_id := auth.uid();
  INSERT INTO public.sales(customer_id, sales_channel, total_amount, sold_at, created_by, notes)
  VALUES (p_customer_id, p_channel, p_quantity * p_unit_price, now(), v_user_id, p_notes)
  RETURNING id INTO v_sale_id;

  INSERT INTO public.sale_items(sale_id, product_id, quantity, unit_price)
  VALUES (v_sale_id, p_product_id, p_quantity, p_unit_price);

  UPDATE public.products
  SET stock_quantity = v_stock - p_quantity,
      status = CASE WHEN v_stock - p_quantity = 0 THEN 'sold' ELSE 'available' END
  WHERE id = p_product_id;

  RETURN v_sale_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sf_register_sale(uuid, integer, numeric, text, uuid, text) TO authenticated;
