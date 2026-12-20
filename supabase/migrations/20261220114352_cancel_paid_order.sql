SET lock_timeout = '5s';
SET statement_timeout = '30s';

CREATE TABLE private.paid_order_cancellations (
    order_id integer PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
    mode text NOT NULL CHECK (mode IN ('credit', 'cash')),
    paid_amount numeric NOT NULL CHECK (paid_amount > 0),
    receipt_ids integer[] NOT NULL,
    refund_id integer UNIQUE REFERENCES public.wallet_transactions(id) ON DELETE RESTRICT,
    cancelled_by uuid NOT NULL,
    cancelled_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((mode = 'cash') = (refund_id IS NOT NULL))
);
REVOKE ALL ON private.paid_order_cancellations FROM PUBLIC, anon, authenticated;
CREATE INDEX paid_order_cancellations_receipts_idx ON private.paid_order_cancellations USING gin (receipt_ids);

CREATE FUNCTION private.order_receipt_share(p_order_id integer, p_receipt public.wallet_transactions)
RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
    SELECT CASE
        WHEN p_receipt.type::text <> 'DEPOSIT' OR coalesce(p_receipt.amount, 0) <= 0 THEN 0
        WHEN jsonb_typeof(p_receipt.payment_details->'allocations') = 'array' THEN (
            SELECT CASE WHEN sum(amount) <= p_receipt.amount AND bool_and(coalesce(amount > 0, false))
                THEN coalesce(sum(amount) FILTER (WHERE order_id = p_order_id::text), 0) ELSE 0 END
            FROM (
                SELECT entry->>'orderId' AS order_id, (entry->>'amount')::numeric AS amount
                FROM jsonb_array_elements(p_receipt.payment_details->'allocations') AS entry
            ) shares
        )
        WHEN p_receipt.description LIKE 'تسديد موحد %' THEN (
            SELECT CASE WHEN sum(amount) <= p_receipt.amount AND bool_and(amount > 0)
                THEN coalesce(sum(amount) FILTER (WHERE order_id = p_order_id::text), 0) ELSE 0 END
            FROM (
                SELECT share[1] AS order_id, replace(share[2], ',', '')::numeric AS amount
                FROM regexp_matches(split_part(p_receipt.description, ' | ', 1), '#([0-9]+) \(\$([0-9.,]+)\)', 'g') AS share
            ) shares
        )
        WHEN p_receipt.linked_order_id = p_order_id
          OR p_receipt.description ~ ('^(دفعة( إضافية)? للطلب|تسديد واصل لطلبية|تسديد دفعة للطلب|تسديد إضافي للطلب) #'
              || p_order_id::text || '([[:space:]|]|$)') THEN p_receipt.amount
        ELSE 0
    END
$$;
REVOKE ALL ON FUNCTION private.order_receipt_share(integer, public.wallet_transactions) FROM PUBLIC, anon, authenticated;

-- Matches the cash sources used in SafeTab. Wallet refunds are counted once as cash out.
CREATE FUNCTION private.paid_order_cash_on_hand() RETURNS numeric
LANGUAGE sql STABLE SET search_path = ''
AS $$
    SELECT coalesce((
        SELECT sum(w.amount) FROM public.wallet_transactions w
        WHERE w.payment_details->'reversal' IS NULL
          AND coalesce(w.description, '') !~ '^(شراء طلبية|تعديل قيمة الطلب).*#'
          AND ((w.type::text = 'DEPOSIT' AND w.amount > 0)
            OR (w.amount < 0 AND w.description LIKE '%ترجيع كاش فعلي للوكيل%'))
    ), 0) + coalesce((
        SELECT sum(CASE
            WHEN f.category::text IN ('SAFE_DEPOSIT', 'SUPPLIER_WITHDRAWAL') THEN coalesce(f.amount, 0)
            WHEN f.category::text IN ('SAFE_WITHDRAWAL', 'SUPPLIER_PAYMENT', 'SUPPLIER_DEPOSIT',
                'SALARY', 'RENT', 'FOOD', 'DAILY_EXPENSE', 'ELECTRICITY')
                OR (f.category::text = 'TRANSPORT_IN' AND f.paid_amount > 0) THEN -coalesce(f.amount, 0)
            WHEN f.category::text <> 'INVENTORY' THEN -coalesce((
                SELECT sum((pay->>'amount')::numeric)
                FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(f.payment_history) = 'array' THEN f.payment_history ELSE '[]'::jsonb END
                ) AS pay
                WHERE f.supplier_id IS NULL OR pay->>'notes' IS DISTINCT FROM 'تسديد موحد'
            ), 0)
            ELSE 0 END)
        FROM public.factory_transactions f
    ), 0)
$$;
REVOKE ALL ON FUNCTION private.paid_order_cash_on_hand() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.cancel_paid_order(
    p_order_id integer, p_mode text, p_expected_paid numeric, p_expected_balance numeric
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_profile public.profiles%ROWTYPE;
    v_order public.orders%ROWTYPE;
    v_agent_id uuid;
    v_balance numeric;
    v_paid numeric;
    v_receipts integer[];
    v_cash_received numeric;
    v_receipts_valid boolean;
    v_refund_id integer;
BEGIN
    SELECT * INTO v_profile FROM public.profiles
    WHERE id = auth.uid() AND deleted_at IS NULL AND coalesce(status, 'active') = 'active';
    IF NOT FOUND OR v_profile.role::text NOT IN ('SUPER_ADMIN', 'ADMIN', 'SUPERVISOR')
      OR NOT (coalesce(to_jsonb(v_profile.permissions), '[]'::jsonb) ? 'DELETE_ORDERS') THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'لا تملك صلاحية إلغاء الطلب';
    END IF;
    IF p_mode IS NULL OR p_mode NOT IN ('credit', 'cash') THEN
        RAISE EXCEPTION 'اختر طريقة تسوية صحيحة';
    END IF;
    IF p_mode = 'cash' THEN
        IF NOT (coalesce(to_jsonb(v_profile.permissions), '[]'::jsonb) ? 'ADD_SAFE_TX') THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'لا تملك صلاحية تسجيل صرف نقدي من القاصة';
        END IF;
    END IF;
    SELECT agent_id INTO v_agent_id FROM public.orders WHERE id = p_order_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'الطلب غير موجود'; END IF;
    SELECT current_balance INTO v_balance FROM public.agent_details WHERE id = v_agent_id FOR UPDATE;
    IF NOT FOUND OR v_balance IS NULL OR v_balance::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'بيانات رصيد الوكيل غير متوفرة';
    END IF;
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND OR v_order.agent_id IS DISTINCT FROM v_agent_id THEN
        RAISE EXCEPTION 'تغيّر الطلب. حدّث الصفحة ثم حاول مجدداً.';
    END IF;
    IF v_order.payment_status::text = 'CANCELLED' THEN RAISE EXCEPTION 'هذا الطلب ملغى مسبقاً'; END IF;
    IF coalesce(v_order.production_status::text, '') NOT IN ('PENDING_TRANSFER', 'PENDING_PAYMENT') THEN
        RAISE EXCEPTION 'أعد الطلب من الإنتاج قبل إلغائه';
    END IF;
    v_paid := v_order.paid_amount;
    IF v_paid IS NULL OR v_paid <= 0 OR v_paid <> round(v_paid, 2)
      OR v_paid::text IN ('NaN', 'Infinity', '-Infinity') OR v_paid IS DISTINCT FROM p_expected_paid THEN
        RAISE EXCEPTION 'تغيّر الواصل. حدّث الصفحة وراجع الدفعات قبل الإلغاء.';
    END IF;
    IF p_mode = 'cash' AND round(v_balance, 2) IS DISTINCT FROM p_expected_balance THEN
        RAISE EXCEPTION 'تغيّر رصيد الوكيل. حدّث الصفحة وراجع الرصيد قبل تأكيد الصرف.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.wallet_transactions w WHERE w.agent_id = v_agent_id
        AND (w.description = 'شراء طلبية #' || p_order_id::text
          OR w.description ~ ('^تعديل قيمة الطلب #' || p_order_id::text || '([[:space:](]|$)'))) THEN
        RAISE EXCEPTION 'الطلب مرتبط باحتساب سابق. راجع كشف الحساب قبل الإلغاء.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.wallet_transactions w WHERE w.agent_id = v_agent_id
        AND w.linked_order_id = p_order_id AND w.amount < 0
        AND w.description LIKE '%ترجيع كاش فعلي للوكيل%') THEN
        RAISE EXCEPTION 'يوجد ترجيع نقدي سابق مرتبط بالطلب. راجع كشف الحساب قبل الإلغاء.';
    END IF;

    SELECT array_agg(receipt.id), sum(receipt.share), bool_and(receipt.share <= receipt.amount)
    INTO v_receipts, v_cash_received, v_receipts_valid
    FROM (
        SELECT w.id, w.amount, private.order_receipt_share(p_order_id, w) AS share
        FROM public.wallet_transactions w WHERE w.agent_id = v_agent_id
          AND private.order_receipt_share(p_order_id, w) > 0
        ORDER BY w.id FOR UPDATE
    ) AS receipt;
    IF v_receipts_valid IS DISTINCT FROM true OR v_cash_received IS DISTINCT FROM v_paid THEN
        RAISE EXCEPTION 'الواصل لا يطابق حركات التحصيل. راجع كشف حساب الوكيل قبل الإلغاء.';
    END IF;

    IF p_mode = 'cash' THEN
        -- Keep the till sources stable between checking availability and recording cash out.
        LOCK TABLE public.factory_transactions, public.wallet_transactions IN SHARE ROW EXCLUSIVE MODE;
        IF private.paid_order_cash_on_hand() < v_paid THEN
            RAISE EXCEPTION 'رصيد القاصة لا يكفي لصرف المبلغ';
        END IF;
        INSERT INTO public.wallet_transactions (agent_id, amount, type, description, locked, linked_order_id, payment_details)
        VALUES (v_agent_id, -v_paid, 'ADJUSTMENT', 'ترجيع كاش فعلي للوكيل عن إلغاء الطلب #' || p_order_id::text
            || ' | بواسطة: ' || v_profile.full_name, true, p_order_id,
            jsonb_build_object('mode', 'withdraw', 'note', 'ترجيع كاش فعلي للوكيل', 'allocations', '[]'::jsonb))
        RETURNING id INTO v_refund_id;
        UPDATE public.agent_details SET current_balance = current_balance - v_paid WHERE id = v_agent_id;
    END IF;
    UPDATE public.wallet_transactions SET locked = true WHERE id = ANY(v_receipts) AND NOT coalesce(locked, false);
    INSERT INTO private.paid_order_cancellations (order_id, mode, paid_amount, receipt_ids, refund_id, cancelled_by)
    VALUES (p_order_id, p_mode, v_paid, v_receipts, v_refund_id, v_profile.id);
    UPDATE public.orders SET payment_status = 'CANCELLED', agent_edit_unlocked = false, seen_by_admin = true WHERE id = p_order_id;
    INSERT INTO public.audit_logs (user_id, user_name, action, context, details, previous_value, new_value)
    VALUES (v_profile.id, v_profile.full_name, 'إلغاء طلب مسدد', 'ORDERS', 'إلغاء الطلب #' || p_order_id::text,
        jsonb_build_object('paymentStatus', v_order.payment_status, 'agentBalance', v_balance)::text,
        jsonb_build_object('paymentStatus', 'CANCELLED', 'mode', p_mode, 'paidAmount', v_paid,
            'refundTransactionId', v_refund_id, 'agentBalance', CASE WHEN p_mode = 'cash' THEN v_balance - v_paid ELSE v_balance END)::text);
END
$$;
REVOKE ALL ON FUNCTION private.cancel_paid_order(integer, text, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.cancel_paid_order(integer, text, numeric, numeric) TO authenticated;

CREATE FUNCTION public.cancel_paid_order(
    p_order_id integer, p_mode text, p_expected_paid numeric, p_expected_balance numeric
) RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$ SELECT private.cancel_paid_order(p_order_id, p_mode, p_expected_paid, p_expected_balance) $$;
REVOKE ALL ON FUNCTION public.cancel_paid_order(integer, text, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_paid_order(integer, text, numeric, numeric) TO authenticated;

CREATE FUNCTION private.protect_paid_order_cancellation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM private.paid_order_cancellations WHERE order_id = OLD.id) THEN
        IF NEW.payment_status::text IS DISTINCT FROM 'CANCELLED'
          OR (to_jsonb(NEW) - ARRAY['payment_status', 'seen_by_admin', 'agent_edit_unlocked'])
            IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['payment_status', 'seen_by_admin', 'agent_edit_unlocked'])
          OR coalesce(NEW.agent_edit_unlocked, false) THEN
            RAISE EXCEPTION 'الطلب ملغى وسجله المالي محفوظ';
        END IF;
    ELSIF NEW.payment_status::text = 'CANCELLED'
      AND OLD.payment_status::text IS DISTINCT FROM 'CANCELLED' AND coalesce(OLD.paid_amount, 0) > 0 THEN
        RAISE EXCEPTION 'استخدم إجراء إلغاء الطلب لتسوية الواصل';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.protect_paid_order_cancellation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER protect_paid_order_cancellation BEFORE UPDATE ON public.orders
FOR EACH ROW EXECUTE FUNCTION private.protect_paid_order_cancellation();

CREATE FUNCTION private.protect_paid_order_receipts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM private.paid_order_cancellations
      WHERE refund_id = OLD.id OR receipt_ids @> ARRAY[OLD.id]) THEN
        RAISE EXCEPTION 'الحركة جزء من تسوية طلب ملغى وسجلها محفوظ';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.protect_paid_order_receipts() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER protect_paid_order_receipts BEFORE UPDATE OR DELETE ON public.wallet_transactions
FOR EACH ROW EXECUTE FUNCTION private.protect_paid_order_receipts();
