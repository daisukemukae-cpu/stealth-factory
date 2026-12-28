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
  IF p_header IS NULL OR jsonb_typeof(p_header) <> 'object' THEN
    RAISE EXCEPTION '仕入れヘッダーが不正です';
  END IF;
  IF COALESCE(NULLIF(p_header->>'currency',''),'NTD') NOT IN ('NTD','JPY','USD')
     OR COALESCE((p_header->>'exchange_rate')::numeric,0) <= 0 THEN
    RAISE EXCEPTION '通貨または為替レートが不正です';
  END IF;
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION '仕入れ商品を1件以上指定してください';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(DISTINCT value->>'product_id') FROM jsonb_array_elements(p_items)) THEN
    RAISE EXCEPTION '同じ商品を複数行に分けず、数量をまとめてください';
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_qty := (v_item->>'quantity')::integer;
    v_amount := (v_item->>'unit_purchase_amount')::numeric;
    IF v_qty IS NULL OR v_qty < 1 OR v_amount IS NULL OR v_amount < 0 THEN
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


-- FIFO cost layers and per-sale cost allocations.
CREATE TABLE IF NOT EXISTS public.inventory_cost_layers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
 purchase_item_id uuid UNIQUE REFERENCES public.purchase_items(id) ON DELETE RESTRICT,
 source_type text NOT NULL CHECK(source_type IN ('purchase','opening_balance','stock_restoration')),
 source_ref uuid NOT NULL,
 original_quantity integer NOT NULL CHECK(original_quantity>0),
 remaining_quantity integer NOT NULL CHECK(remaining_quantity>=0 AND remaining_quantity<=original_quantity),
 unit_cost_jpy numeric(14,2) NOT NULL CHECK(unit_cost_jpy>=0),
 received_at timestamptz NOT NULL DEFAULT now(),
 cost_basis text NOT NULL DEFAULT 'lot_allocated',
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(source_type,source_ref)
);
CREATE INDEX IF NOT EXISTS inventory_cost_layers_fifo_idx
 ON public.inventory_cost_layers(product_id,received_at,created_at,id) WHERE remaining_quantity>0;

CREATE TABLE IF NOT EXISTS public.sale_item_cost_allocations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 sale_item_id uuid NOT NULL REFERENCES public.sale_items(id) ON DELETE RESTRICT,
 cost_layer_id uuid NOT NULL REFERENCES public.inventory_cost_layers(id) ON DELETE RESTRICT,
 quantity integer NOT NULL CHECK(quantity>0),
 unit_cost_jpy numeric(14,2) NOT NULL CHECK(unit_cost_jpy>=0),
 line_cost_jpy numeric(14,2) NOT NULL CHECK(line_cost_jpy>=0),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_item_cost_allocations_item_idx ON public.sale_item_cost_allocations(sale_item_id);

ALTER TABLE public.inventory_cost_layers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_item_cost_allocations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_cost_layers_admin ON public.inventory_cost_layers;
CREATE POLICY inventory_cost_layers_read ON public.inventory_cost_layers FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS sale_item_cost_allocations_admin ON public.sale_item_cost_allocations;
CREATE POLICY sale_item_cost_allocations_read ON public.sale_item_cost_allocations FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.inventory_cost_layers TO authenticated;
GRANT SELECT ON public.sale_item_cost_allocations TO authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.inventory_cost_layers FROM authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.sale_item_cost_allocations FROM authenticated;

-- Convert each purchase item into a cost layer automatically in the same transaction.
CREATE OR REPLACE FUNCTION public.sf_add_purchase_cost_layer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_cost numeric(14,2); v_date timestamptz;
BEGIN
 SELECT unit_landed_cost_jpy INTO v_cost FROM public.v_purchase_item_landed_cost WHERE purchase_item_id=NEW.id;
 SELECT COALESCE(purchase_date::timestamptz,now()) INTO v_date FROM public.purchases WHERE id=NEW.purchase_id;
 INSERT INTO public.inventory_cost_layers
  (product_id,purchase_item_id,source_type,source_ref,original_quantity,remaining_quantity,unit_cost_jpy,received_at,cost_basis)
 VALUES(NEW.product_id,NEW.id,'purchase',NEW.id,NEW.quantity,NEW.quantity,COALESCE(v_cost,0),COALESCE(v_date,now()),'lot_allocated');
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS purchase_item_cost_layer_after_insert ON public.purchase_items;
CREATE TRIGGER purchase_item_cost_layer_after_insert AFTER INSERT ON public.purchase_items
 FOR EACH ROW EXECUTE FUNCTION public.sf_add_purchase_cost_layer();

-- Seed current unsold stock as opening layers once. Unknown legacy cost remains explicitly flagged.
INSERT INTO public.inventory_cost_layers
 (product_id,source_type,source_ref,original_quantity,remaining_quantity,unit_cost_jpy,received_at,cost_basis)
SELECT p.id,'opening_balance',p.id,p.stock_quantity,p.stock_quantity,
 round(COALESCE(p.purchase_amount,0) *
   CASE WHEN upper(COALESCE(p.purchase_currency,'JPY'))='JPY' THEN 1 ELSE COALESCE(p.exchange_rate,1) END *
   (1+CASE WHEN COALESCE(p.paypal_fee_rate,0)>1 THEN p.paypal_fee_rate/100 ELSE COALESCE(p.paypal_fee_rate,0) END)
   +COALESCE(p.shipping_cost_jpy,0)+COALESCE(p.quarantine_cost_jpy,0)+COALESCE(p.other_cost_jpy,0),2),
 COALESCE(p.purchase_date::timestamptz,p.created_at,now()),
 CASE WHEN p.purchase_amount IS NULL THEN 'legacy_cost_unknown' ELSE 'legacy_product_master_estimate' END
FROM public.products p WHERE p.stock_quantity>0 AND p.status<>'sold'
ON CONFLICT(source_type,source_ref) DO NOTHING;

-- Replace sales RPC with an atomic FIFO-consuming implementation.
CREATE OR REPLACE FUNCTION public.sf_register_sale(
 p_product_id uuid,p_quantity integer,p_unit_price numeric,p_channel text,
 p_customer_id uuid DEFAULT NULL,p_notes text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_stock integer; v_status text; v_sale uuid; v_sale_item uuid; v_left integer;
 v_take integer; v_layer record; v_cost numeric(14,2):=0;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ログインが必要です'; END IF;
 IF p_product_id IS NULL OR p_quantity IS NULL OR p_quantity<1 OR p_unit_price IS NULL OR p_unit_price<0
   OR p_channel IS NULL OR p_channel NOT IN('store','event','dm') THEN RAISE EXCEPTION '販売内容が不正です'; END IF;
 SELECT stock_quantity,status INTO v_stock,v_status FROM public.products WHERE id=p_product_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '商品が見つかりません'; END IF;
 IF v_status='sold' OR COALESCE(v_stock,0)<p_quantity THEN RAISE EXCEPTION '在庫数が不足しています'; END IF;
 INSERT INTO public.sales(customer_id,sales_channel,total_amount,sold_at,created_by,notes)
 VALUES(p_customer_id,p_channel,p_quantity*p_unit_price,now(),auth.uid(),p_notes) RETURNING id INTO v_sale;
 INSERT INTO public.sale_items(sale_id,product_id,quantity,unit_price)
 VALUES(v_sale,p_product_id,p_quantity,p_unit_price) RETURNING id INTO v_sale_item;
 v_left:=p_quantity;
 FOR v_layer IN SELECT id,remaining_quantity,unit_cost_jpy FROM public.inventory_cost_layers
  WHERE product_id=p_product_id AND remaining_quantity>0 ORDER BY received_at,created_at,id FOR UPDATE
 LOOP
  EXIT WHEN v_left=0;
  v_take:=LEAST(v_left,v_layer.remaining_quantity);
  UPDATE public.inventory_cost_layers SET remaining_quantity=remaining_quantity-v_take WHERE id=v_layer.id;
  INSERT INTO public.sale_item_cost_allocations(sale_item_id,cost_layer_id,quantity,unit_cost_jpy,line_cost_jpy)
  VALUES(v_sale_item,v_layer.id,v_take,v_layer.unit_cost_jpy,round(v_take*v_layer.unit_cost_jpy,2));
  v_cost:=v_cost+round(v_take*v_layer.unit_cost_jpy,2); v_left:=v_left-v_take;
 END LOOP;
 IF v_left>0 THEN RAISE EXCEPTION '原価ロットが不足しています。在庫と原価ロットの数量を確認してください'; END IF;
 UPDATE public.products SET stock_quantity=v_stock-p_quantity,
  status=CASE WHEN v_stock-p_quantity=0 THEN 'sold' ELSE 'available' END WHERE id=p_product_id;
 INSERT INTO public.inventory_movements(product_id,movement_type,quantity_delta,unit_cost_jpy,reference_note,sale_id)
 VALUES(p_product_id,'sale',-p_quantity,round(v_cost/p_quantity,2),'FIFO売上原価を確定',v_sale);
 RETURN v_sale;
END $$;
REVOKE EXECUTE ON FUNCTION public.sf_register_sale(uuid,integer,numeric,text,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sf_register_sale(uuid,integer,numeric,text,uuid,text) TO authenticated;

-- Only a SOLD item with zero stock can be restored, once. The restoration creates a new
-- layer so subsequent sales still have a cost basis and repeated requests cannot duplicate stock.
CREATE OR REPLACE FUNCTION public.sf_restore_product_stock(p_product_id uuid,p_quantity integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_status text; v_stock integer; v_new integer; v_cost numeric(14,2); v_fee numeric; v_move uuid;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ログインが必要です'; END IF;
 IF p_quantity IS NULL OR p_quantity<1 THEN RAISE EXCEPTION '在庫に戻す数量は1以上で指定してください'; END IF;
 SELECT status,stock_quantity INTO v_status,v_stock FROM public.products WHERE id=p_product_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '商品が見つかりません'; END IF;
 IF v_status<>'sold' OR COALESCE(v_stock,0)<>0 THEN RAISE EXCEPTION '在庫復帰できるのは在庫0の売却済み商品だけです'; END IF;
 SELECT CASE WHEN COALESCE(paypal_fee_rate,0)>1 THEN paypal_fee_rate/100 ELSE COALESCE(paypal_fee_rate,0) END
 INTO v_fee FROM public.products WHERE id=p_product_id;
 SELECT round(COALESCE(purchase_amount,0)*
   CASE WHEN upper(COALESCE(purchase_currency,'JPY'))='JPY' THEN 1 ELSE COALESCE(exchange_rate,1) END*
   (1+COALESCE(v_fee,0))+COALESCE(shipping_cost_jpy,0)+COALESCE(quarantine_cost_jpy,0)+COALESCE(other_cost_jpy,0),2)
 INTO v_cost FROM public.products WHERE id=p_product_id;
 INSERT INTO public.inventory_movements(product_id,movement_type,quantity_delta,unit_cost_jpy,reference_note)
 VALUES(p_product_id,'adjustment',p_quantity,COALESCE(v_cost,0),'売却済み商品を在庫へ復帰') RETURNING id INTO v_move;
 INSERT INTO public.inventory_cost_layers(product_id,source_type,source_ref,original_quantity,remaining_quantity,unit_cost_jpy,cost_basis)
 VALUES(p_product_id,'stock_restoration',v_move,p_quantity,p_quantity,COALESCE(v_cost,0),
  CASE WHEN COALESCE(v_cost,0)=0 THEN 'legacy_cost_unknown' ELSE 'product_master_estimate' END);
 UPDATE public.products SET stock_quantity=p_quantity,status='available' WHERE id=p_product_id RETURNING stock_quantity INTO v_new;
 RETURN v_new;
END $$;
REVOKE EXECUTE ON FUNCTION public.sf_restore_product_stock(uuid,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sf_restore_product_stock(uuid,integer) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.sf_create_purchase(jsonb,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sf_create_purchase(jsonb,jsonb) TO authenticated;


-- Close unintended public execution paths discovered in the live security audit.
-- is_admin remains callable by authenticated users for existing RLS policies.
REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
-- This function is invoked by the auth trigger, not directly through the Data API.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC,anon,authenticated;
REVOKE EXECUTE ON FUNCTION public.sf_add_purchase_cost_layer() FROM PUBLIC,anon,authenticated;


-- Cash ledger: payment/refund records are append-only and linked to a sale.
CREATE TABLE IF NOT EXISTS public.sale_cash_transactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
 transaction_type text NOT NULL CHECK(transaction_type IN ('payment','refund')),
 amount_jpy numeric(14,2) NOT NULL CHECK(amount_jpy>0),
 fee_jpy numeric(14,2) NOT NULL DEFAULT 0 CHECK(fee_jpy>=0),
 payment_method text NOT NULL CHECK(payment_method IN ('cash','bank_transfer','credit_card','paypal','qr','other')),
 transaction_date date NOT NULL DEFAULT CURRENT_DATE,
 reference text,
 notes text,
 created_by uuid REFERENCES auth.users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_cash_transactions_sale_idx
 ON public.sale_cash_transactions(sale_id,transaction_date,created_at);
ALTER TABLE public.sale_cash_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sale_cash_transactions_admin ON public.sale_cash_transactions;
CREATE POLICY sale_cash_transactions_read ON public.sale_cash_transactions
 FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.sale_cash_transactions TO authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.sale_cash_transactions FROM authenticated;

CREATE OR REPLACE FUNCTION public.sf_record_sale_cash_transaction(
 p_sale_id uuid,p_type text,p_amount_jpy numeric,p_method text,
 p_date date DEFAULT CURRENT_DATE,p_reference text DEFAULT NULL,p_notes text DEFAULT NULL,p_fee_jpy numeric DEFAULT 0
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_total numeric(14,2); v_paid numeric(14,2); v_refunded numeric(14,2); v_id uuid;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'ログインが必要です'; END IF;
 IF p_sale_id IS NULL OR p_type NOT IN ('payment','refund') OR p_amount_jpy IS NULL OR p_amount_jpy<=0
   OR p_fee_jpy IS NULL OR p_fee_jpy<0 OR (p_type='refund' AND p_fee_jpy<>0)
   OR p_method NOT IN ('cash','bank_transfer','credit_card','paypal','qr','other') OR p_date IS NULL THEN
  RAISE EXCEPTION '入金・返金内容が不正です';
 END IF;
 SELECT total_amount INTO v_total FROM public.sales WHERE id=p_sale_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '売上が見つかりません'; END IF;
 SELECT COALESCE(sum(amount_jpy) FILTER(WHERE transaction_type='payment'),0),
        COALESCE(sum(amount_jpy) FILTER(WHERE transaction_type='refund'),0)
 INTO v_paid,v_refunded FROM public.sale_cash_transactions WHERE sale_id=p_sale_id;
 IF p_type='payment' AND v_paid-v_refunded+p_amount_jpy>v_total THEN
  RAISE EXCEPTION '入金額が売上残額を超えています';
 END IF;
 IF p_type='refund' AND p_amount_jpy>v_paid-v_refunded THEN
  RAISE EXCEPTION '返金額が実入金残額を超えています';
 END IF;
 INSERT INTO public.sale_cash_transactions(sale_id,transaction_type,amount_jpy,fee_jpy,payment_method,transaction_date,reference,notes,created_by)
 VALUES(p_sale_id,p_type,p_amount_jpy,p_fee_jpy,p_method,p_date,p_reference,p_notes,auth.uid())
 RETURNING id INTO v_id;
 RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.sf_record_sale_cash_transaction(uuid,text,numeric,text,date,text,text,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sf_record_sale_cash_transaction(uuid,text,numeric,text,date,text,text,numeric) TO authenticated;

CREATE OR REPLACE VIEW public.v_sale_cash_balance WITH (security_invoker=true) AS
SELECT s.id AS sale_id,s.total_amount,
 COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='payment'),0) AS paid_amount,
 COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='refund'),0) AS refunded_amount,
 COALESCE(sum(t.fee_jpy) FILTER(WHERE t.transaction_type='payment'),0) AS fees_paid,
 COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='payment'),0)
 - COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='refund'),0) AS net_received,
 COALESCE(sum(t.amount_jpy-t.fee_jpy) FILTER(WHERE t.transaction_type='payment'),0)
 - COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='refund'),0) AS net_cash_received,
 s.total_amount - (COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='payment'),0)
 - COALESCE(sum(t.amount_jpy) FILTER(WHERE t.transaction_type='refund'),0)) AS outstanding_amount
FROM public.sales s LEFT JOIN public.sale_cash_transactions t ON t.sale_id=s.id
GROUP BY s.id,s.total_amount;
GRANT SELECT ON public.v_sale_cash_balance TO authenticated;
