-- Cash projections use ordinary payment, deposit and withdrawal records. This
-- category is a signed-off account settlement with no cash event of its own.
ALTER TABLE public.factory_transactions ADD CONSTRAINT supplier_credit_valid CHECK (
  category <> 'SUPPLIER_CREDIT' OR (
    supplier_id IS NOT NULL AND is_locked IS TRUE AND amount IS NOT NULL
    AND amount > 0 AND amount::text NOT IN ('NaN','Infinity','-Infinity') AND amount = round(amount,2)
    AND supplier_allocated_amount IS NOT NULL AND supplier_allocated_amount >= 0
    AND supplier_allocated_amount = round(supplier_allocated_amount,2)
    AND supplier_retained_amount >= 0 AND supplier_retained_amount = round(supplier_retained_amount,2)
    AND supplier_allocated_amount + supplier_retained_amount <= amount
    AND coalesce(paid_amount,0)=0 AND coalesce(payment_history,'[]'::jsonb)='[]'::jsonb
  )
);

-- Credit records and their original invoice links may be established only by
-- accounting maintenance. Ordinary invoice edits and additional cash payments
-- remain possible without rewriting the noncash allocation.
CREATE FUNCTION private.guard_supplier_credit() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  before_links jsonb := '[]';
  after_links jsonb := '[]';
  covered numeric;
BEGIN
  IF current_user IN ('postgres','supabase_admin') THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF (TG_OP <> 'INSERT' AND OLD.category='SUPPLIER_CREDIT') OR (TG_OP <> 'DELETE' AND NEW.category='SUPPLIER_CREDIT') THEN
    RAISE EXCEPTION 'قيد تسوية المورد محفوظ' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF TG_OP='UPDATE' THEN
    SELECT coalesce(jsonb_agg(l ORDER BY l),'[]') INTO before_links FROM jsonb_array_elements(OLD.payment_history) l
      JOIN public.factory_transactions source ON source.id::text=l->>'supplierPaymentId' AND source.category='SUPPLIER_CREDIT';
  END IF;
  SELECT coalesce(jsonb_agg(l ORDER BY l),'[]'),coalesce(sum((l->>'amount')::numeric),0)
    INTO after_links,covered FROM jsonb_array_elements(NEW.payment_history) l
    JOIN public.factory_transactions source ON source.id::text=l->>'supplierPaymentId' AND source.category='SUPPLIER_CREDIT';
  IF before_links<>after_links OR (after_links<>'[]' AND
      (NEW.id IS DISTINCT FROM OLD.id OR NEW.category IS DISTINCT FROM OLD.category OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
       OR coalesce(NEW.paid_amount,0) < covered)) THEN
    RAISE EXCEPTION 'لا يمكن تغيير ربط تسوية المورد بالفاتورة' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.guard_supplier_credit() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_supplier_credit BEFORE INSERT OR UPDATE OR DELETE ON public.factory_transactions
  FOR EACH ROW EXECUTE FUNCTION private.guard_supplier_credit();

CREATE FUNCTION private.release_supplier_credit_on_cancel() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  cancelled_mode text;
  source record;
BEGIN
  FOR source IN
    SELECT credit.id,sum((l->>'amount')::numeric) AS released
    FROM jsonb_array_elements(OLD.payment_history) l JOIN public.factory_transactions credit
      ON credit.id::text=l->>'supplierPaymentId' AND credit.category='SUPPLIER_CREDIT' AND credit.supplier_id=OLD.supplier_id
    GROUP BY credit.id ORDER BY credit.id
  LOOP
    SELECT request->>'mode' INTO STRICT cancelled_mode FROM private.supplier_ledger_events
      WHERE event_key='remove:'||OLD.id AND actor=auth.uid() AND transaction_id=txid_current() AND supplier_id=OLD.supplier_id;
    IF cancelled_mode IS NULL OR cancelled_mode NOT IN ('RETURN_TO_SUPPLIER','KEEP_AMOUNT')
        OR source.released IS NULL OR source.released <= 0 THEN RAISE EXCEPTION 'تسوية الإلغاء غير صالحة'; END IF;
    UPDATE public.factory_transactions SET supplier_allocated_amount=supplier_allocated_amount-source.released,
      supplier_retained_amount=supplier_retained_amount+CASE WHEN cancelled_mode='KEEP_AMOUNT' THEN source.released ELSE 0 END,
      notes=split_part(coalesce(nullif(notes,''),'تسوية حساب مورد'),' | رصيد متاح: ',1) || ' | رصيد متاح: $'
        || (amount-supplier_allocated_amount-supplier_retained_amount+CASE WHEN cancelled_mode='RETURN_TO_SUPPLIER' THEN source.released ELSE 0 END)
      WHERE id=source.id AND supplier_allocated_amount>=source.released;
    IF NOT FOUND THEN RAISE EXCEPTION 'رصيد تسوية المورد لا يطابق تخصيص الفاتورة'; END IF;
  END LOOP;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION private.release_supplier_credit_on_cancel() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER release_supplier_credit_on_cancel AFTER DELETE ON public.factory_transactions
  FOR EACH ROW WHEN (OLD.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN') AND OLD.supplier_id IS NOT NULL)
  EXECUTE FUNCTION private.release_supplier_credit_on_cancel();

CREATE OR REPLACE FUNCTION public.remove_supplier_movement(p_supplier_id bigint,p_tx_id bigint,p_mode text,p_expected jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  actor public.profiles%ROWTYPE;
  tx public.factory_transactions%ROWTYPE;
  original jsonb;
  receipt public.factory_transactions%ROWTYPE;
  invoice public.factory_transactions%ROWTYPE;
  entry record;
  allocated numeric := 0;
  reversed numeric := 0;
  refundable numeric := 0;
  direct_credit numeric := 0;
  created_credits bigint[] := '{}';
  created_credit bigint;
  dated_direct numeric := 0;
  cash_log jsonb;
  request_data jsonb := jsonb_build_object('mode',p_mode,'expected',p_expected);
  previous private.supplier_ledger_events%ROWTYPE;
  is_invoice boolean;
  before_state jsonb;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id = auth.uid();
  IF NOT public.is_editor_v5() THEN RAISE EXCEPTION 'لا تملك صلاحية حذف الحركة' USING ERRCODE='42501'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('RETURN_TO_SUPPLIER','KEEP_AMOUNT') THEN RAISE EXCEPTION 'طريقة الحذف غير صحيحة'; END IF;
  PERFORM 1 FROM public.suppliers WHERE id = p_supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'المورد غير موجود'; END IF;
  SELECT * INTO previous FROM private.supplier_ledger_events WHERE event_key = 'remove:' || p_tx_id;
  IF FOUND THEN
    IF previous.supplier_id=p_supplier_id AND previous.actor=auth.uid() AND previous.request=request_data THEN RETURN; END IF;
    RAISE EXCEPTION 'سبق إلغاء هذه الحركة؛ حدّث الكشف';
  END IF;
  SELECT * INTO tx FROM public.factory_transactions WHERE id=p_tx_id AND supplier_id=p_supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الحركة غير موجودة؛ حدّث الكشف'; END IF;
  original := to_jsonb(tx);
  is_invoice := tx.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN');
  IF tx.category='SUPPLIER_CREDIT' THEN RAISE EXCEPTION 'قيد تسوية المورد محفوظ؛ يمكن إلغاء الفاتورة المرتبطة به'; END IF;
  IF NOT is_invoice AND tx.category NOT IN ('SUPPLIER_PAYMENT','SUPPLIER_DEPOSIT','SUPPLIER_WITHDRAWAL') THEN RAISE EXCEPTION 'هذه الحركة خارج حساب المورد'; END IF;
  IF NOT coalesce(to_jsonb(actor.permissions) ? (CASE WHEN is_invoice THEN 'DELETE_FACTORY_LOG' ELSE 'DELETE_FACTORY_SUP' END),false) THEN
    RAISE EXCEPTION 'لا تملك صلاحية حذف الحركة' USING ERRCODE='42501';
  END IF;
  IF is_invoice AND tx.is_locked AND actor.role::text NOT IN ('SUPER_ADMIN','ADMIN') THEN RAISE EXCEPTION 'الحركة مقفلة' USING ERRCODE='42501'; END IF;
  before_state := jsonb_build_object('category',tx.category,'amount',tx.amount,'paid',coalesce(tx.paid_amount,0),
    'history',coalesce(tx.payment_history,'[]'::jsonb),'notes',coalesce(tx.notes,''),'allocated',tx.supplier_allocated_amount,
    'retained',tx.supplier_retained_amount,'locked',coalesce(tx.is_locked,false));
  IF before_state IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'تغيّرت الحركة؛ حدّث الكشف قبل الحذف'; END IF;
  IF tx.amount IS NULL OR tx.amount < 0 THEN RAISE EXCEPTION 'قيمة الحركة غير صحيحة'; END IF;
  IF tx.category='SUPPLIER_WITHDRAWAL' THEN
    IF p_mode <> 'KEEP_AMOUNT' THEN RAISE EXCEPTION 'حركة السحب تقبل الإلغاء فقط'; END IF;
  ELSIF is_invoice THEN
    IF EXISTS (SELECT FROM jsonb_array_elements(tx.payment_history) l WHERE l->>'notes'='تسديد موحد' AND l->>'supplierPaymentId' IS NULL) THEN
      FOR receipt IN SELECT * FROM public.factory_transactions WHERE supplier_id=p_supplier_id AND category='SUPPLIER_PAYMENT'
        AND supplier_allocated_amount IS NULL AND notes LIKE 'تسديد مورد موحد $%'
        AND strpos(split_part(notes,' | ',1),'#' || lpad((p_tx_id % 10000)::text,4,'0') || ' ($') > 0 ORDER BY id FOR UPDATE LOOP
        PERFORM private.link_legacy_supplier_receipt(receipt.id);
      END LOOP;
      SELECT * INTO STRICT tx FROM public.factory_transactions WHERE id=p_tx_id;
    END IF;
    FOR entry IN SELECT l->>'supplierPaymentId' AS source, sum((l->>'amount')::numeric) AS paid
      FROM jsonb_array_elements(tx.payment_history) l WHERE l->>'notes'='تسديد موحد' OR l ? 'supplierPaymentId'
      GROUP BY l->>'supplierPaymentId' LOOP
      IF entry.source IS NULL OR entry.paid IS NULL OR entry.paid <= 0 THEN RAISE EXCEPTION 'تعذر التحقق من مصدر دفعة الفاتورة'; END IF;
      -- Noncash allocations are released by the after-delete trigger, only once the
      -- linked invoice has actually been removed. Deduct them from the cash part here.
      PERFORM 1 FROM public.factory_transactions WHERE id=entry.source::bigint AND category='SUPPLIER_CREDIT'
        AND supplier_id=p_supplier_id AND supplier_allocated_amount>=entry.paid FOR UPDATE;
      IF FOUND THEN
        allocated := allocated + entry.paid;
        CONTINUE;
      END IF;
      UPDATE public.factory_transactions SET supplier_allocated_amount = supplier_allocated_amount-entry.paid,
        supplier_retained_amount = supplier_retained_amount + CASE WHEN p_mode='KEEP_AMOUNT' THEN entry.paid ELSE 0 END
        WHERE id=entry.source::bigint AND supplier_id=p_supplier_id AND category='SUPPLIER_PAYMENT' AND supplier_allocated_amount >= entry.paid;
      IF NOT FOUND THEN RAISE EXCEPTION 'دفعة الفاتورة غير مرتبطة بتسديد مطابق'; END IF;
      PERFORM private.refresh_supplier_receipt_description(entry.source::bigint,p_tx_id);
      allocated := allocated + entry.paid;
    END LOOP;
    refundable := coalesce(tx.paid_amount,0);
    IF refundable > tx.amount OR refundable < allocated THEN RAISE EXCEPTION 'توزيع الدفعات يتجاوز قيمة الفاتورة أو الواصل'; END IF;
    direct_credit := refundable - allocated;
  ELSE
    IF tx.category='SUPPLIER_PAYMENT' THEN
      allocated := private.link_legacy_supplier_receipt(tx.id);
      FOR invoice IN SELECT * FROM public.factory_transactions WHERE supplier_id=p_supplier_id AND category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN')
        AND payment_history @> jsonb_build_array(jsonb_build_object('supplierPaymentId',p_tx_id::text)) ORDER BY id FOR UPDATE LOOP
        SELECT sum((l->>'amount')::numeric) INTO entry FROM jsonb_array_elements(invoice.payment_history) l WHERE l->>'supplierPaymentId'=p_tx_id::text;
        IF entry.sum IS NULL OR entry.sum <= 0 OR entry.sum > coalesce(invoice.paid_amount,0) THEN RAISE EXCEPTION 'سجل دفعات الفاتورة غير متطابق'; END IF;
        UPDATE public.factory_transactions SET paid_amount=paid_amount-entry.sum, payment_history=(
          SELECT coalesce(jsonb_agg(l ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(invoice.payment_history) WITH ORDINALITY logs(l,n)
          WHERE l->>'supplierPaymentId' IS DISTINCT FROM p_tx_id::text
        ) WHERE id=invoice.id;
        IF NOT FOUND THEN RAISE EXCEPTION 'تعذر إلغاء تسديد الفاتورة'; END IF;
        reversed := reversed+entry.sum;
      END LOOP;
      IF reversed <> allocated THEN RAISE EXCEPTION 'مجموع التوزيع لا يطابق الفواتير المرتبطة'; END IF;
    END IF;
    refundable := tx.amount - tx.supplier_retained_amount;
    IF refundable < allocated THEN RAISE EXCEPTION 'رصيد التسديد غير صحيح'; END IF;
    direct_credit := refundable;
  END IF;
  IF p_mode='RETURN_TO_SUPPLIER' AND direct_credit > 0 THEN
    IF is_invoice THEN
      FOR cash_log IN SELECT l FROM jsonb_array_elements(tx.payment_history) l
        WHERE NOT (l ? 'supplierPaymentId') AND l->>'notes' IS DISTINCT FROM 'تسديد موحد' LOOP
        IF coalesce((cash_log->>'amount')::numeric,0) <= 0 THEN RAISE EXCEPTION 'قيمة دفعة الفاتورة غير صحيحة'; END IF;
        dated_direct := dated_direct + (cash_log->>'amount')::numeric;
        IF dated_direct > direct_credit THEN RAISE EXCEPTION 'سجل دفعات الفاتورة يتجاوز الواصل'; END IF;
        INSERT INTO public.factory_transactions(category,amount,supplier_id,supplier_name,transaction_type,transaction_date,withdrawn_by,is_locked,supplier_allocated_amount,notes)
          VALUES ('SUPPLIER_PAYMENT',(cash_log->>'amount')::numeric,p_supplier_id,tx.supplier_name,'OUT',
            coalesce(nullif(cash_log->>'date','')::timestamptz,tx.transaction_date),coalesce(cash_log->>'addedBy',tx.withdrawn_by,actor.full_name),true,0,
            'إرجاع مبلغ للمورد بعد حذف الحركة #' || p_tx_id) RETURNING id INTO created_credit;
        created_credits := array_append(created_credits,created_credit);
      END LOOP;
    END IF;
    IF direct_credit > dated_direct THEN
      INSERT INTO public.factory_transactions(category,amount,supplier_id,supplier_name,transaction_type,transaction_date,withdrawn_by,is_locked,supplier_allocated_amount,notes)
        VALUES ('SUPPLIER_PAYMENT',direct_credit-dated_direct,p_supplier_id,tx.supplier_name,'OUT',tx.transaction_date,coalesce(tx.withdrawn_by,actor.full_name),true,0,
          'إرجاع مبلغ للمورد بعد حذف الحركة #' || p_tx_id) RETURNING id INTO created_credit;
      created_credits := array_append(created_credits,created_credit);
    END IF;
  END IF;
  INSERT INTO private.supplier_ledger_events(event_key,supplier_id,request,original_movement,result)
    VALUES ('remove:' || p_tx_id,p_supplier_id,request_data,original,jsonb_build_object('creditIds',created_credits,'directCredit',
       CASE WHEN p_mode='RETURN_TO_SUPPLIER' THEN direct_credit ELSE 0 END,'allocated',allocated));
  DELETE FROM public.factory_transactions WHERE id=p_tx_id AND supplier_id=p_supplier_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'تعذر حذف الحركة'; END IF;
  INSERT INTO public.audit_logs(user_id,user_name,action,context,details,previous_value,new_value)
    VALUES (auth.uid(),actor.full_name,'إلغاء حركة مورد','SUPPLIERS','حركة #' || p_tx_id || ' للمورد #' || p_supplier_id,original::text,p_mode);
END $$;
