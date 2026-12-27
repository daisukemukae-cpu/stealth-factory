-- STEALTH FACTORY v4.4 migration
-- Additive, re-runnable migration. Existing sales and customer/product records are retained.

-- 1) Customer Instagram URL. Existing instagram_id values remain unchanged.
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS instagram_url text;

-- 2) Repair the invariant: a product marked sold must not show remaining stock.
-- This does not create or delete sales. The current diagnostic showed sold products
-- with stock_quantity=1, which is inconsistent with the existing status constraint's meaning.
UPDATE public.products
SET stock_quantity = 0
WHERE status = 'sold'
  AND COALESCE(stock_quantity, 0) > 0;

-- 3) Atomic sale registration: sales header, line item, and inventory decrement
-- commit together or roll back together. Keep SECURITY INVOKER so existing RLS applies.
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
SET search_path = public, pg_temp
AS $$
DECLARE
  v_stock integer;
  v_status text;
  v_sale_id uuid;
  v_user_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'ログインが必要です';
  END IF;

  IF p_product_id IS NULL THEN
    RAISE EXCEPTION '商品を選択してください';
  END IF;
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION '数量は1以上にしてください';
  END IF;
  IF p_unit_price IS NULL OR p_unit_price < 0 THEN
    RAISE EXCEPTION '販売単価が不正です';
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('store', 'event', 'dm') THEN
    RAISE EXCEPTION '販売先が不正です';
  END IF;

  SELECT stock_quantity, status
    INTO v_stock, v_status
  FROM public.products
  WHERE id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '商品が見つかりません';
  END IF;
  IF v_status = 'sold' THEN
    RAISE EXCEPTION 'この商品はすでに売却済みです';
  END IF;
  IF COALESCE(v_stock, 0) < p_quantity THEN
    RAISE EXCEPTION '在庫数が不足しています（現在: %）', COALESCE(v_stock, 0);
  END IF;

  INSERT INTO public.sales
    (customer_id, sales_channel, total_amount, sold_at, created_by, notes)
  VALUES
    (p_customer_id, p_channel, p_quantity * p_unit_price, now(), v_user_id, p_notes)
  RETURNING id INTO v_sale_id;

  INSERT INTO public.sale_items
    (sale_id, product_id, quantity, unit_price)
  VALUES
    (v_sale_id, p_product_id, p_quantity, p_unit_price);

  UPDATE public.products
  SET stock_quantity = v_stock - p_quantity,
      status = CASE
        WHEN v_stock - p_quantity = 0 THEN 'sold'
        ELSE 'available'
      END
  WHERE id = p_product_id;

  RETURN v_sale_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sf_register_sale(uuid, integer, numeric, text, uuid, text)
  TO authenticated;

-- No RLS policies are dropped or weakened by this migration.
