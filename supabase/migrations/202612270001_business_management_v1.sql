-- STEALTH FACTORY business management v1
-- Additive schema only. Verified against the live public schema on 2026-12-27.
-- Existing products, purchases, sales and inventory movement rows are retained.
-- Apply to a staging database and validate RLS before production deployment.

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS purchase_code text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'received',
  ADD COLUMN IF NOT EXISTS other_cost numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'purchases_status_check'
      AND conrelid = 'public.purchases'::regclass
  ) THEN
    ALTER TABLE public.purchases
      ADD CONSTRAINT purchases_status_check
      CHECK (status IN ('draft','ordered','received','cancelled'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS purchases_purchase_code_uidx
  ON public.purchases (purchase_code)
  WHERE purchase_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.purchase_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES public.purchases(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_purchase_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (unit_purchase_amount >= 0),
  allocated_shipping_jpy numeric(14,2) NOT NULL DEFAULT 0 CHECK (allocated_shipping_jpy >= 0),
  allocated_quarantine_jpy numeric(14,2) NOT NULL DEFAULT 0 CHECK (allocated_quarantine_jpy >= 0),
  allocated_paypal_fee_jpy numeric(14,2) NOT NULL DEFAULT 0 CHECK (allocated_paypal_fee_jpy >= 0),
  allocated_other_cost_jpy numeric(14,2) NOT NULL DEFAULT 0 CHECK (allocated_other_cost_jpy >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (purchase_id, product_id)
);

CREATE INDEX IF NOT EXISTS purchase_items_purchase_idx ON public.purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS purchase_items_product_idx ON public.purchase_items (product_id);

ALTER TABLE public.inventory_movements
  ADD COLUMN IF NOT EXISTS purchase_id uuid REFERENCES public.purchases(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_item_id uuid REFERENCES public.purchase_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sale_id uuid REFERENCES public.sales(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.operating_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_month date NOT NULL,
  category text NOT NULL CHECK (category IN ('rent','payroll','utilities','marketing','supplies','travel','tax','other')),
  description text NOT NULL,
  amount_jpy numeric(14,2) NOT NULL CHECK (amount_jpy >= 0),
  vendor text,
  paid_at date,
  is_recurring boolean NOT NULL DEFAULT false,
  notes text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (date_trunc('month', expense_month)::date = expense_month)
);

CREATE INDEX IF NOT EXISTS operating_expenses_month_idx ON public.operating_expenses (expense_month, category);

ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operating_expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS purchase_items_admin ON public.purchase_items;
CREATE POLICY purchase_items_admin ON public.purchase_items
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

DROP POLICY IF EXISTS operating_expenses_admin ON public.operating_expenses;
CREATE POLICY operating_expenses_admin ON public.operating_expenses
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.purchase_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.operating_expenses TO authenticated;

CREATE OR REPLACE VIEW public.v_purchase_item_landed_cost
WITH (security_invoker = true) AS
SELECT
  pi.id AS purchase_item_id,
  pi.purchase_id,
  pi.product_id,
  pi.quantity,
  p.currency,
  p.exchange_rate,
  pi.unit_purchase_amount,
  (pi.unit_purchase_amount * COALESCE(p.exchange_rate, 1))
    + (pi.allocated_shipping_jpy + pi.allocated_quarantine_jpy
       + pi.allocated_paypal_fee_jpy + pi.allocated_other_cost_jpy) / pi.quantity
      AS unit_landed_cost_jpy,
  (pi.unit_purchase_amount * COALESCE(p.exchange_rate, 1) * pi.quantity)
    + pi.allocated_shipping_jpy + pi.allocated_quarantine_jpy
    + pi.allocated_paypal_fee_jpy + pi.allocated_other_cost_jpy AS line_landed_cost_jpy
FROM public.purchase_items pi
JOIN public.purchases p ON p.id = pi.purchase_id;

GRANT SELECT ON public.v_purchase_item_landed_cost TO authenticated;


-- Atomic lot receipt: creates purchase, cost allocations, stock movements and stock increments
-- in one transaction. Caller must be an authenticated admin.
CREATE OR REPLACE FUNCTION public.sf_create_purchase(
  p_header jsonb,
  p_items jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_purchase_id uuid;
  v_item jsonb;
  v_product_id uuid;
  v_qty integer;
  v_amount numeric(14,2);
  v_total_base numeric(14,2) := 0;
  v_shipping numeric(14,2);
  v_quarantine numeric(14,2);
  v_paypal numeric(14,2);
  v_other numeric(14,2);
  v_weight numeric(14,8);
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION '管理者権限が必要です';
  END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION '仕入れ商品を1件以上指定してください';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'quantity')::integer;
    v_amount := (v_item->>'unit_purchase_amount')::numeric;
    IF v_qty < 1 OR v_amount < 0 THEN
      RAISE EXCEPTION '数量または仕入れ金額が不正です';
    END IF;
    v_total_base := v_total_base + v_qty * v_amount;
  END LOOP;
  IF v_total_base <= 0 THEN RAISE EXCEPTION '仕入れ合計が0です'; END IF;

  v_shipping := COALESCE((p_header->>'shipping_cost')::numeric,0);
  v_quarantine := COALESCE((p_header->>'quarantine_cost')::numeric,0);
  v_paypal := COALESCE((p_header->>'paypal_fee')::numeric,0);
  v_other := COALESCE((p_header->>'other_cost')::numeric,0);
  IF LEAST(v_shipping,v_quarantine,v_paypal,v_other) < 0 THEN
    RAISE EXCEPTION '諸経費は0以上で入力してください';
  END IF;

  INSERT INTO public.purchases
    (supplier,currency,exchange_rate,total_amount,shipping_cost,quarantine_cost,paypal_fee,purchase_date,notes,purchase_code,status,other_cost,created_by)
  VALUES
    (NULLIF(p_header->>'supplier',''),COALESCE(NULLIF(p_header->>'currency',''),'NTD'),
     COALESCE((p_header->>'exchange_rate')::numeric,1),v_total_base,
     v_shipping,v_quarantine,v_paypal,NULLIF(p_header->>'purchase_date','')::date,
     NULLIF(p_header->>'notes',''),NULLIF(p_header->>'purchase_code',''),'received',v_other,auth.uid())
  RETURNING id INTO v_purchase_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::integer;
    v_amount := (v_item->>'unit_purchase_amount')::numeric;
    v_weight := (v_qty * v_amount) / v_total_base;

    PERFORM 1 FROM public.products WHERE id=v_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '商品が見つかりません: %',v_product_id; END IF;

    INSERT INTO public.purchase_items
      (purchase_id,product_id,quantity,unit_purchase_amount,
       allocated_shipping_jpy,allocated_quarantine_jpy,allocated_paypal_fee_jpy,allocated_other_cost_jpy)
    VALUES
      (v_purchase_id,v_product_id,v_qty,v_amount,
       round(v_shipping*v_weight,2),round(v_quarantine*v_weight,2),
       round(v_paypal*v_weight,2),round(v_other*v_weight,2));

    UPDATE public.products
      SET stock_quantity = stock_quantity + v_qty,
          status = CASE WHEN status='sold' THEN 'available' ELSE status END
      WHERE id=v_product_id;

    INSERT INTO public.inventory_movements
      (product_id,movement_type,quantity_delta,unit_cost_jpy,reference_note,purchase_id)
    VALUES
      (v_product_id,'purchase',v_qty,
       round((v_amount*COALESCE((p_header->>'exchange_rate')::numeric,1))
        + ((v_shipping+v_quarantine+v_paypal+v_other)*v_weight/v_qty),2),
       '仕入ロット '||COALESCE(NULLIF(p_header->>'purchase_code',''),v_purchase_id::text),
       v_purchase_id);
  END LOOP;
  RETURN v_purchase_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.sf_create_purchase(jsonb,jsonb) TO authenticated;


-- Restore a previously sold product as stock with an auditable movement.
-- The caller must not directly set sold -> available without this RPC.
CREATE OR REPLACE FUNCTION public.sf_restore_product_stock(
  p_product_id uuid,
  p_quantity integer
) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_new_qty integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION '管理者権限が必要です';
  END IF;
  IF p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION '在庫に戻す数量は1以上で指定してください';
  END IF;
  SELECT status INTO v_status
    FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '商品が見つかりません'; END IF;
  UPDATE public.products
    SET stock_quantity = stock_quantity + p_quantity,
        status = 'available'
    WHERE id = p_product_id
    RETURNING stock_quantity INTO v_new_qty;
  INSERT INTO public.inventory_movements
    (product_id,movement_type,quantity_delta,unit_cost_jpy,reference_note)
  VALUES
    (p_product_id,'adjustment',p_quantity,0,
     '売却済み商品を在庫へ復帰（数量 '||p_quantity::text||'）');
  RETURN v_new_qty;
END;
$$;
GRANT EXECUTE ON FUNCTION public.sf_restore_product_stock(uuid,integer) TO authenticated;
