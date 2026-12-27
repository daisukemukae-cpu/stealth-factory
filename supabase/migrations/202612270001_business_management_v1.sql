-- STEALTH FACTORY business management v1
-- Additive only: preserves all existing products, sales, customers and cost records.
-- Apply to a staging database first; do not backfill historic lots without source documents.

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

CREATE INDEX IF NOT EXISTS purchase_items_purchase_idx
  ON public.purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS purchase_items_product_idx
  ON public.purchase_items (product_id);

ALTER TABLE public.inventory_movements
  ADD COLUMN IF NOT EXISTS purchase_id uuid REFERENCES public.purchases(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_item_id uuid REFERENCES public.purchase_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sale_id uuid REFERENCES public.sales(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.operating_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_month date NOT NULL,
  category text NOT NULL CHECK (category IN ('rent','payroll','utilities','shipping','marketing','supplies','travel','tax','other')),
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

CREATE INDEX IF NOT EXISTS operating_expenses_month_idx
  ON public.operating_expenses (expense_month, category);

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

-- A view for management reporting. It does not mutate inventory or historic sales.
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
    + CASE WHEN pi.quantity > 0 THEN
        (pi.allocated_shipping_jpy + pi.allocated_quarantine_jpy
         + pi.allocated_paypal_fee_jpy + pi.allocated_other_cost_jpy) / pi.quantity
      ELSE 0 END AS unit_landed_cost_jpy,
  (pi.unit_purchase_amount * COALESCE(p.exchange_rate, 1) * pi.quantity)
    + pi.allocated_shipping_jpy + pi.allocated_quarantine_jpy
    + pi.allocated_paypal_fee_jpy + pi.allocated_other_cost_jpy AS line_landed_cost_jpy
FROM public.purchase_items pi
JOIN public.purchases p ON p.id = pi.purchase_id;

GRANT SELECT ON public.v_purchase_item_landed_cost TO authenticated;
