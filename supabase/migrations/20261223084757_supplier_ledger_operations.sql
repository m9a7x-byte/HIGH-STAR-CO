-- Keep invoice allocations and source receipts in one transaction. Older clients
-- recorded only a truncated invoice reference in the human-readable receipt.
CREATE SCHEMA IF NOT EXISTS private;
ALTER TABLE public.factory_transactions
  ADD COLUMN supplier_allocated_amount numeric,
  ADD COLUMN supplier_retained_amount numeric NOT NULL DEFAULT 0;
CREATE TABLE private.supplier_ledger_events (
  event_key text PRIMARY KEY,
  supplier_id bigint NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  actor uuid NOT NULL DEFAULT auth.uid(),
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  request jsonb NOT NULL,
  original_movement jsonb,
  result jsonb NOT NULL
);
CREATE INDEX supplier_ledger_events_by_supplier ON private.supplier_ledger_events(supplier_id);
ALTER TABLE private.supplier_ledger_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY supplier_event_read ON private.supplier_ledger_events FOR SELECT TO authenticated USING (public.is_editor_v5());
CREATE POLICY supplier_event_append ON private.supplier_ledger_events FOR INSERT TO authenticated
  WITH CHECK (actor = auth.uid() AND public.is_editor_v5() AND transaction_id=txid_current() AND EXISTS (
    SELECT FROM public.profiles p WHERE p.id=auth.uid() AND to_jsonb(p.permissions) ? CASE
      WHEN event_key LIKE 'pay:%' THEN 'ADD_FACTORY_SUP'
      WHEN original_movement->>'category' IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN') THEN 'DELETE_FACTORY_LOG'
      ELSE 'DELETE_FACTORY_SUP' END
  ));
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT SELECT, INSERT ON private.supplier_ledger_events TO authenticated;

CREATE FUNCTION private.guard_supplier_history() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT FROM public.factory_transactions WHERE supplier_id = OLD.id)
    OR EXISTS (SELECT FROM public.supplier_transactions WHERE supplier_id = OLD.id)
    OR EXISTS (SELECT FROM private.supplier_ledger_events WHERE supplier_id = OLD.id) THEN
    RAISE EXCEPTION 'لا يمكن حذف مورد لديه سجل حركات مالية';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER guard_supplier_history BEFORE DELETE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION private.guard_supplier_history();

-- Keep the human-readable receipt usable by installations that still derive
-- available credit from the Arabic description. New clients use numeric fields.
CREATE FUNCTION private.refresh_supplier_receipt_description(receipt_id bigint, skip_invoice bigint DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  receipt public.factory_transactions%ROWTYPE;
  part_list text;
  invoice_count integer;
  note_pos integer;
  remaining numeric;
BEGIN
  SELECT * INTO STRICT receipt FROM public.factory_transactions WHERE id=receipt_id;
  SELECT string_agg('#' || lpad((f.id % 10000)::text,4,'0') || ' ($' || (l->>'amount') || ')','، ' ORDER BY f.transaction_date,f.id),
    count(*) INTO part_list,invoice_count
    FROM public.factory_transactions f CROSS JOIN LATERAL jsonb_array_elements(f.payment_history) l
    WHERE f.supplier_id=receipt.supplier_id AND f.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN')
      AND f.id IS DISTINCT FROM skip_invoice AND l->>'supplierPaymentId'=receipt_id::text;
  remaining := receipt.amount-receipt.supplier_allocated_amount-receipt.supplier_retained_amount;
  note_pos := strpos(receipt.notes,' | ملاحظة:');
  UPDATE public.factory_transactions SET notes = 'تسديد مورد موحد $' || receipt.amount || ' - ' ||
    CASE WHEN invoice_count=0 THEN 'لا توجد حركات دين مفتوحة' ELSE 'توزعت على ' || invoice_count || ' حركة: ' || part_list END ||
    CASE WHEN remaining>0 THEN ' | رصيد مقدم: $' || remaining ELSE '' END ||
    CASE WHEN receipt.supplier_retained_amount>0 THEN ' | محتفظ به من فواتير ملغاة: $' || receipt.supplier_retained_amount ELSE '' END ||
    ' | توزيع دين: $' || (receipt.supplier_allocated_amount+receipt.supplier_retained_amount) ||
    CASE WHEN note_pos>0 THEN substr(receipt.notes,note_pos) ELSE '' END WHERE id=receipt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'تعذر تحديث وصف التسديد'; END IF;
END $$;

CREATE FUNCTION public.settle_supplier_payment(p_supplier_id bigint, p_amount numeric, p_note text, p_request_id uuid, p_kind text DEFAULT 'PAYMENT')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  actor public.profiles%ROWTYPE;
  supplier_name_value text;
  request_data jsonb := jsonb_build_object('amount',p_amount,'note',coalesce(p_note,''),'kind',p_kind);
  previous private.supplier_ledger_events%ROWTYPE;
  invoice public.factory_transactions%ROWTYPE;
  receipt_category public.factory_transactions.category%TYPE := 'SUPPLIER_PAYMENT';
  receipt_id bigint;
  remaining numeric := p_amount;
  applied numeric;
  invoice_count integer := 0;
  result jsonb;
BEGIN
  SELECT * INTO actor FROM public.profiles WHERE id = auth.uid();
  IF NOT public.is_editor_v5() OR NOT coalesce(to_jsonb(actor.permissions) ? 'ADD_FACTORY_SUP',false) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تسجيل دفعة مورد' USING ERRCODE='42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('PAYMENT','WITHDRAWAL') OR p_amount IS NULL OR p_amount::text IN ('NaN','Infinity','-Infinity')
    OR p_amount <= 0 OR p_amount <> round(p_amount,2) OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'بيانات التسديد غير صحيحة';
  END IF;
  SELECT name INTO STRICT supplier_name_value FROM public.suppliers WHERE id = p_supplier_id FOR UPDATE;
  SELECT * INTO previous FROM private.supplier_ledger_events WHERE event_key = 'pay:' || p_request_id;
  IF FOUND THEN
    IF previous.actor <> auth.uid() OR previous.supplier_id <> p_supplier_id OR previous.request <> request_data THEN RAISE EXCEPTION 'طلب التسديد مستخدم مسبقاً'; END IF;
    RETURN previous.result;
  END IF;
  IF p_kind='WITHDRAWAL' THEN receipt_category := 'SUPPLIER_WITHDRAWAL'; END IF;
  INSERT INTO public.factory_transactions(category,amount,supplier_id,supplier_name,transaction_type,transaction_date,withdrawn_by,is_locked,supplier_allocated_amount,notes)
    VALUES (receipt_category,p_amount,p_supplier_id,supplier_name_value,'OUT',now(),actor.full_name,true,0,
      CASE WHEN p_kind='PAYMENT' THEN 'تسديد مورد موحد $' || p_amount ELSE 'سحب رصيد' END
      || CASE WHEN nullif(trim(p_note),'') IS NULL THEN '' ELSE ' | ملاحظة: ' || trim(p_note) END)
    RETURNING id INTO receipt_id;

  FOR invoice IN SELECT * FROM public.factory_transactions WHERE p_kind='PAYMENT' AND supplier_id = p_supplier_id
    AND category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN') AND amount > coalesce(paid_amount,0)
    ORDER BY transaction_date, id FOR UPDATE LOOP
    EXIT WHEN remaining = 0;
    IF coalesce(invoice.paid_amount,0) < 0 THEN RAISE EXCEPTION 'قيمة الواصل المسجلة غير صحيحة'; END IF;
    applied := least(remaining, invoice.amount - coalesce(invoice.paid_amount,0));
    UPDATE public.factory_transactions SET paid_amount = coalesce(paid_amount,0) + applied,
      payment_history = coalesce(payment_history,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'id',receipt_id,'amount',applied,'date',now(),'addedBy',actor.full_name,'notes','تسديد موحد','supplierPaymentId',receipt_id::text))
      WHERE id = invoice.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'تعذر تسديد الفاتورة'; END IF;
    remaining := remaining - applied;
    invoice_count := invoice_count + 1;
  END LOOP;
  UPDATE public.factory_transactions SET supplier_allocated_amount = p_amount - remaining WHERE id = receipt_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'تعذر تسجيل التوزيع'; END IF;
  IF p_kind='PAYMENT' THEN PERFORM private.refresh_supplier_receipt_description(receipt_id); END IF;
  result := jsonb_build_object('paid',p_amount-remaining,'remainder',remaining,'invoices',invoice_count,'id',receipt_id);
  INSERT INTO private.supplier_ledger_events(event_key,supplier_id,request,result)
    VALUES ('pay:' || p_request_id,p_supplier_id,request_data,result);
  INSERT INTO public.audit_logs(user_id,user_name,action,context,details,new_value)
    VALUES (auth.uid(),actor.full_name,'حركة حساب مورد','SUPPLIERS','حركة #' || receipt_id || ' للمورد #' || p_supplier_id,result::text);
  RETURN result;
END $$;

-- Adopt a legacy receipt only when its printed allocations resolve uniquely in
-- both directions. Never guess when invoice IDs wrap or identical logs repeat.
CREATE FUNCTION private.link_legacy_supplier_receipt(receipt_id bigint) RETURNS numeric
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  receipt public.factory_transactions%ROWTYPE;
  body text;
  declared numeric;
  part text[];
  applied numeric;
  matched_id bigint;
  matches integer;
  total numeric := 0;
BEGIN
  SELECT * INTO STRICT receipt FROM public.factory_transactions WHERE id=receipt_id AND category='SUPPLIER_PAYMENT' FOR UPDATE;
  body := split_part(coalesce(receipt.notes,''),' | ملاحظة:',1);
  IF receipt.supplier_allocated_amount IS NOT NULL THEN RETURN receipt.supplier_allocated_amount; END IF;
  IF body NOT LIKE 'تسديد مورد موحد $%' THEN RETURN 0; END IF;
  declared := replace(substring(body FROM ' \| توزيع دين: \$([0-9,]+(?:\.[0-9]+)?)$'),',','')::numeric;
  IF declared IS NULL OR declared < 0 OR declared > receipt.amount THEN RAISE EXCEPTION 'تعذر التحقق من توزيع التسديد القديم'; END IF;
  FOR part IN SELECT regexp_matches(split_part(body,' | ',1),'#([0-9]{4}) \(\$([0-9,]+(?:\.[0-9]+)?)\)','g') LOOP
    applied := replace(part[2],',','')::numeric;
    SELECT count(*), min(f.id) INTO matches,matched_id FROM public.factory_transactions f
      CROSS JOIN LATERAL jsonb_array_elements(f.payment_history) l
      WHERE f.supplier_id = receipt.supplier_id AND f.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN')
        AND f.id % 10000 = part[1]::bigint AND l->>'notes' = 'تسديد موحد'
        AND l->>'supplierPaymentId' IS NULL AND (l->>'amount')::numeric = applied;
    IF matches <> 1 OR applied <= 0 OR EXISTS (
      SELECT FROM public.factory_transactions f WHERE f.supplier_id=receipt.supplier_id AND f.category='SUPPLIER_PAYMENT'
        AND f.id <> receipt.id AND f.supplier_allocated_amount IS NULL AND f.notes LIKE 'تسديد مورد موحد $%'
        AND strpos(split_part(f.notes,' | ',1),'#' || part[1] || ' ($' || part[2] || ')') > 0
    ) THEN RAISE EXCEPTION 'تعذر ربط التسديد القديم بفاتورته بشكل مؤكد؛ راجع سجل التوزيع'; END IF;
    UPDATE public.factory_transactions f SET payment_history = (
      SELECT jsonb_agg(CASE WHEN l->>'notes' = 'تسديد موحد' AND l->>'supplierPaymentId' IS NULL AND (l->>'amount')::numeric = applied
        THEN l || jsonb_build_object('supplierPaymentId',receipt.id::text) ELSE l END ORDER BY n)
      FROM jsonb_array_elements(f.payment_history) WITH ORDINALITY AS logs(l,n)
    ) WHERE id=matched_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'تعذر ربط سجل الفاتورة'; END IF;
    total := total + applied;
  END LOOP;
  IF total <> declared THEN RAISE EXCEPTION 'توزيع التسديد القديم لا يطابق سجل الفواتير'; END IF;
  UPDATE public.factory_transactions SET supplier_allocated_amount = total WHERE id=receipt.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'تعذر تحديث سجل التسديد'; END IF;
  RETURN total;
END $$;

CREATE FUNCTION public.remove_supplier_movement(p_supplier_id bigint,p_tx_id bigint,p_mode text,p_expected jsonb)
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
REVOKE ALL ON FUNCTION public.settle_supplier_payment(bigint,numeric,text,uuid,text), public.remove_supplier_movement(bigint,bigint,text,jsonb),
  private.link_legacy_supplier_receipt(bigint), private.refresh_supplier_receipt_description(bigint,bigint), private.guard_supplier_history() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.settle_supplier_payment(bigint,numeric,text,uuid,text), public.remove_supplier_movement(bigint,bigint,text,jsonb),
  private.link_legacy_supplier_receipt(bigint), private.refresh_supplier_receipt_description(bigint,bigint) TO authenticated;

-- Direct API and older desktop clients must not unlink a settled factory item.
-- The durable cancellation event exists only inside the successful transaction;
-- its actor and PostgreSQL transaction ID cannot be reused by a later request.
CREATE FUNCTION private.guard_supplier_movement_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  actor public.profiles%ROWTYPE;
  commercial_change boolean;
  paid_changed boolean;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.supplier_id IS NOT NULL AND OLD.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN','SUPPLIER_PAYMENT','SUPPLIER_DEPOSIT','SUPPLIER_WITHDRAWAL')
      AND NOT EXISTS (SELECT FROM private.supplier_ledger_events e WHERE e.event_key='remove:' || OLD.id
        AND e.supplier_id=OLD.supplier_id AND e.actor=auth.uid() AND e.transaction_id=txid_current()) THEN
      RAISE EXCEPTION 'احذف الحركة من خيارات حساب المورد في الإصدار المحدّث';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.category='SUPPLIER_PAYMENT' AND NEW.supplier_allocated_amount IS NULL
      AND NEW.notes ~ '^إرجاع مبلغ للمورد بعد حذف الحركة #[0-9]+$' THEN
      RAISE EXCEPTION 'استخدم إلغاء الحركة من الإصدار المحدّث';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.supplier_id IS NOT NULL AND OLD.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN'))
    OR (NEW.supplier_id IS NOT NULL AND NEW.category IN ('SUPPLIER','CUSTOMS','TRANSPORT_IN')) THEN
    commercial_change := (to_jsonb(OLD)-ARRAY['paid_amount','payment_history','is_locked','updated_at'])
      IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['paid_amount','payment_history','is_locked','updated_at']);
    paid_changed := OLD.paid_amount IS DISTINCT FROM NEW.paid_amount;
    IF (commercial_change OR OLD.is_locked IS DISTINCT FROM NEW.is_locked) AND auth.uid() IS NOT NULL THEN
      SELECT * INTO STRICT actor FROM public.profiles WHERE id=auth.uid();
      IF NOT public.is_editor_v5() OR (coalesce(OLD.is_locked,false) AND actor.role::text NOT IN ('ADMIN','SUPER_ADMIN'))
        OR (commercial_change AND NOT coalesce(to_jsonb(actor.permissions) ? 'EDIT_FACTORY_LOG',false))
        OR (OLD.is_locked IS DISTINCT FROM NEW.is_locked AND NOT coalesce(to_jsonb(actor.permissions) ? 'LOCK_FACTORY_LOG',false)) THEN
        RAISE EXCEPTION 'لا تملك صلاحية تعديل الحركة أو قفلها' USING ERRCODE='42501';
      END IF;
      IF coalesce(OLD.paid_amount,0)>0 AND (OLD.supplier_id IS DISTINCT FROM NEW.supplier_id OR OLD.category IS DISTINCT FROM NEW.category) THEN
        RAISE EXCEPTION 'لا يمكن نقل حركة مسددة إلى مورد أو نوع آخر';
      END IF;
    END IF;
    IF (commercial_change OR paid_changed) AND coalesce(NEW.paid_amount,0) > NEW.amount THEN RAISE EXCEPTION 'قيمة الحركة أقل من الواصل'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_supplier_movement_write BEFORE INSERT OR UPDATE OR DELETE ON public.factory_transactions
  FOR EACH ROW EXECUTE FUNCTION private.guard_supplier_movement_write();

CREATE FUNCTION private.guard_supplier_profile_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  needed text := CASE TG_OP WHEN 'INSERT' THEN 'ADD_FACTORY_SUP' WHEN 'UPDATE' THEN 'EDIT_FACTORY_SUP' ELSE 'DELETE_FACTORY_SUP' END;
BEGIN
  IF auth.uid() IS NOT NULL AND (NOT public.is_editor_v5() OR NOT EXISTS (
    SELECT FROM public.profiles WHERE id=auth.uid() AND to_jsonb(permissions) ? needed
  )) THEN RAISE EXCEPTION 'لا تملك صلاحية تغيير سجل المورد' USING ERRCODE='42501'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_supplier_profile_write BEFORE INSERT OR UPDATE OR DELETE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION private.guard_supplier_profile_write();
REVOKE ALL ON FUNCTION private.guard_supplier_movement_write(),private.guard_supplier_profile_write() FROM PUBLIC,anon;
