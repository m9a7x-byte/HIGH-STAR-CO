-- An administrator may explicitly release a noncash settlement for the
-- accountant. The existing trigger still blocks ordinary direct writes.
ALTER TABLE public.factory_transactions DROP CONSTRAINT supplier_credit_valid,
  ADD CONSTRAINT supplier_credit_valid CHECK (
    category <> 'SUPPLIER_CREDIT' OR (
      supplier_id IS NOT NULL AND is_locked IS NOT NULL AND amount IS NOT NULL
      AND amount > 0 AND amount::text NOT IN ('NaN','Infinity','-Infinity') AND amount = round(amount,2)
      AND supplier_allocated_amount IS NOT NULL AND supplier_allocated_amount >= 0
      AND supplier_allocated_amount = round(supplier_allocated_amount,2)
      AND supplier_retained_amount >= 0 AND supplier_retained_amount = round(supplier_retained_amount,2)
      AND supplier_allocated_amount + supplier_retained_amount <= amount
      AND coalesce(paid_amount,0)=0 AND coalesce(payment_history,'[]'::jsonb)='[]'::jsonb
    )
  );

CREATE POLICY protect_credit_cancellation_events ON private.supplier_ledger_events
  AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (event_key NOT LIKE 'credit-remove:%');

CREATE FUNCTION private.manage_supplier_credit(
  p_supplier_id bigint, p_tx_id bigint, p_action text, p_expected jsonb, p_amount numeric, p_notes text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor public.profiles%ROWTYPE;
  credit public.factory_transactions%ROWTYPE;
  invoice public.factory_transactions%ROWTYPE;
  previous private.supplier_ledger_events%ROWTYPE;
  snapshot jsonb;
  request_data jsonb := jsonb_build_object('mode',p_action,'expected',p_expected);
  result jsonb;
  released numeric := 0;
  linked numeric;
  valid_links boolean;
  kept_history jsonb;
  reversed_logs jsonb;
  reversals jsonb := '[]';
  replacement_id bigint;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('EDIT','RETURN_TO_SUPPLIER','KEEP_AMOUNT') THEN
    RAISE EXCEPTION 'طريقة معالجة التسوية غير صحيحة';
  END IF;
  SELECT * INTO actor FROM public.profiles WHERE id=auth.uid();
  IF NOT FOUND OR public.is_editor_v5() IS NOT TRUE OR NOT coalesce(to_jsonb(actor.permissions) ?
    (CASE p_action WHEN 'EDIT' THEN 'EDIT_FACTORY_LOG' ELSE 'DELETE_FACTORY_SUP' END), false) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تغيير هذه التسوية' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.suppliers WHERE id=p_supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'المورد غير موجود'; END IF;
  IF p_action <> 'EDIT' THEN
    SELECT * INTO previous FROM private.supplier_ledger_events WHERE event_key='credit-remove:' || p_tx_id;
    IF FOUND THEN
      IF previous.supplier_id=p_supplier_id AND previous.actor=actor.id AND previous.request=request_data THEN
        RETURN previous.result;
      END IF;
      RAISE EXCEPTION 'سبق إلغاء هذه التسوية؛ حدّث الكشف';
    END IF;
  END IF;
  SELECT * INTO credit FROM public.factory_transactions
    WHERE id=p_tx_id AND supplier_id=p_supplier_id AND category='SUPPLIER_CREDIT' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'التسوية غير موجودة؛ حدّث الكشف'; END IF;
  IF credit.is_locked IS NOT FALSE THEN RAISE EXCEPTION 'التسوية مقفلة' USING ERRCODE='42501'; END IF;
  snapshot := jsonb_build_object('category',credit.category,'amount',credit.amount,'paid',coalesce(credit.paid_amount,0),
    'history',coalesce(credit.payment_history,'[]'::jsonb),'notes',coalesce(credit.notes,''),
    'allocated',credit.supplier_allocated_amount,'retained',credit.supplier_retained_amount,'locked',credit.is_locked);
  IF p_action='EDIT' THEN
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount::text IN ('NaN','Infinity','-Infinity') OR p_amount<>round(p_amount,2)
       OR p_amount < credit.supplier_allocated_amount+credit.supplier_retained_amount THEN
      RAISE EXCEPTION 'أدخل مبلغاً موجباً يغطي المبلغ الموزع والمحتفظ به';
    END IF;
    result := jsonb_build_object('amount',p_amount,'notes',coalesce(p_notes,''));
    -- Repeating an already successful save has no accounting or audit effect.
    IF snapshot = p_expected || result AND snapshot @> result AND jsonb_typeof(p_expected)='object'
       AND p_expected ?& ARRAY['category','amount','paid','history','notes','allocated','retained','locked'] THEN
      RETURN result;
    END IF;
  END IF;
  IF snapshot IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'تغيّرت التسوية؛ حدّث الكشف'; END IF;
  IF p_action='EDIT' THEN
    UPDATE public.factory_transactions SET amount=p_amount,notes=coalesce(p_notes,'') WHERE id=credit.id;
  ELSE
    FOR invoice IN SELECT * FROM public.factory_transactions f WHERE EXISTS (
      SELECT FROM jsonb_array_elements(f.payment_history) l WHERE l->>'supplierPaymentId'=credit.id::text
    ) ORDER BY f.id FOR UPDATE LOOP
      IF invoice.supplier_id IS DISTINCT FROM credit.supplier_id OR invoice.category NOT IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN')
         OR invoice.category IS NULL THEN RAISE EXCEPTION 'ارتباط التسوية بالفواتير غير متطابق'; END IF;
      SELECT sum((l->>'amount')::numeric) FILTER (WHERE matches),
        bool_and(coalesce((l->>'amount')::numeric>0 AND (l->>'amount')::numeric=round((l->>'amount')::numeric,2)
          AND (l->>'amount')::numeric::text NOT IN ('NaN','Infinity','-Infinity'),false)) FILTER (WHERE matches),
        jsonb_agg(l ORDER BY n) FILTER (WHERE matches), coalesce(jsonb_agg(l ORDER BY n) FILTER (WHERE NOT matches),'[]')
        INTO linked,valid_links,reversed_logs,kept_history FROM (
          SELECT l,n,(l->>'supplierPaymentId' IS NOT DISTINCT FROM credit.id::text) AS matches
          FROM jsonb_array_elements(invoice.payment_history) WITH ORDINALITY AS logs(l,n)
        ) parts;
      IF valid_links IS NOT TRUE OR linked IS NULL OR linked > coalesce(invoice.paid_amount,0) THEN
        RAISE EXCEPTION 'سجل دفعات الفاتورة غير متطابق';
      END IF;
      UPDATE public.factory_transactions SET paid_amount=paid_amount-linked,payment_history=kept_history WHERE id=invoice.id;
      released := released + linked;
      reversals := reversals || jsonb_build_array(jsonb_build_object('invoiceId',invoice.id,'logs',reversed_logs));
    END LOOP;
    IF released <> credit.supplier_allocated_amount THEN RAISE EXCEPTION 'مجموع التوزيع لا يطابق الفواتير المرتبطة'; END IF;
    IF p_action='RETURN_TO_SUPPLIER' AND credit.amount > credit.supplier_retained_amount THEN
      INSERT INTO public.factory_transactions(category,amount,supplier_id,supplier_name,transaction_type,transaction_date,
        withdrawn_by,is_locked,supplier_allocated_amount,notes)
        VALUES ('SUPPLIER_CREDIT',credit.amount-credit.supplier_retained_amount,credit.supplier_id,credit.supplier_name,
          credit.transaction_type,credit.transaction_date,actor.full_name,true,0,'رصيد غير نقدي من إلغاء تسوية المورد #' || credit.id)
        RETURNING id INTO replacement_id;
    END IF;
    result := jsonb_build_object('action',p_action,'reversedInvoices',reversals,'replacementId',replacement_id,
      'returnedAmount',CASE WHEN replacement_id IS NULL THEN 0 ELSE credit.amount-credit.supplier_retained_amount END);
    INSERT INTO private.supplier_ledger_events(event_key,supplier_id,actor,request,original_movement,result)
      VALUES ('credit-remove:' || credit.id,credit.supplier_id,actor.id,request_data,to_jsonb(credit),result);
    DELETE FROM public.factory_transactions WHERE id=credit.id;
  END IF;
  INSERT INTO public.audit_logs(user_id,user_name,action,context,details,previous_value,new_value)
    VALUES (actor.id,actor.full_name,CASE WHEN p_action='EDIT' THEN 'تعديل تسوية مورد' ELSE 'إلغاء تسوية مورد' END,
      'SUPPLIERS','تسوية #' || credit.id || ' للمورد #' || credit.supplier_id,to_jsonb(credit)::text,result::text);
  RETURN result;
END $$;

CREATE FUNCTION public.manage_supplier_credit(
  p_supplier_id bigint, p_tx_id bigint, p_action text, p_expected jsonb, p_amount numeric, p_notes text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT private.manage_supplier_credit(p_supplier_id,p_tx_id,p_action,p_expected,p_amount,p_notes)
$$;
REVOKE ALL ON FUNCTION private.manage_supplier_credit(bigint,bigint,text,jsonb,numeric,text),
  public.manage_supplier_credit(bigint,bigint,text,jsonb,numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.manage_supplier_credit(bigint,bigint,text,jsonb,numeric,text),
  public.manage_supplier_credit(bigint,bigint,text,jsonb,numeric,text) TO authenticated;
