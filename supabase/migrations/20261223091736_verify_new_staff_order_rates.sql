-- Bind automatic staff quotes to the current catalog and selected agent at the point of persistence.
-- Already issued unit rates and explicitly approved manual prices remain snapshots.
create function private.verify_staff_order_rates()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
    prior_items jsonb := '[]';
    item jsonb;
    previous_item jsonb;
    product public.products%rowtype;
    tier text;
    markup numeric;
    meter numeric;
    carton numeric;
    pack numeric;
    legacy_percent numeric;
    legacy_meter numeric;
    legacy_carton numeric;
begin
    if auth.uid() is not null and not (select public.is_editor_v5()) then return new; end if;
    if tg_op = 'UPDATE' then
        if new.items is not distinct from old.items then return new; end if;
        prior_items := old.items;
    elsif new.is_manual is not true then
        return new;
    end if;
    for item in
        select i from jsonb_array_elements(new.items) i
        where not coalesce((i->>'isSpecialRequest')::boolean,false)
          and (coalesce(i->>'priceAdjustmentNote','') = '' or i->>'priceAdjustmentNote' like 'زيادة %')
        order by (i->>'productId')::bigint
    loop
        select j into previous_item from jsonb_array_elements(prior_items) j
        where j->>'productId' = item->>'productId'
          and coalesce(j->>'productSaleMode','CARTON') = coalesce(item->>'productSaleMode','CARTON')
          and (j->>'id' is null or j->>'id' = item->>'id')
        order by (j->>'id'=item->>'id') desc nulls last limit 1;
        if found and (item->>'unitPriceMeter')::numeric = (previous_item->>'unitPriceMeter')::numeric
                 and (item->>'unitPriceCarton')::numeric = (previous_item->>'unitPriceCarton')::numeric then
            continue;
        end if;

        select * into product from public.products where id = (item->>'productId')::bigint for share;
        if not found or product.is_active is false then
            raise exception using errcode='P4091', message='المادة لم تعد متاحة. راجع الكتالوج.';
        end if;
        if tier is null then
            select case when a.agent_type::text='NORMAL' then 'عادي' else a.agent_type::text end,
                greatest(coalesce(a.price_increase_percent,0),0)
            into tier, markup from public.agent_details a where a.id = new.agent_id for share;
            if tier is null then
                raise exception using errcode='P4091', message='تعذر التحقق من فئة سعر الوكيل. حدّث البيانات.';
            end if;
        end if;
        meter := (product.prices->tier->>'pricePerMeter')::numeric;
        carton := (product.prices->tier->>'pricePerCarton')::numeric;
        if markup > 0 then
            meter := round(meter * (1 + markup / 100),2);
            carton := round(carton * (1 + markup / 100),2);
        end if;

        pack := null;
        if coalesce(item->>'productSaleMode',product.sale_mode) = 'CARTON' and exists (
            select 1 from public.categories c where c.name = product.category and c.type = 'STYROFOAM'
        ) then
            if product.carton_pack_needs_review then
                -- Prior clients include the unused catalog carton field on a meter-only request.
                if not (coalesce((item->>'quantityCartons')::numeric,0)=0 and (item->>'unitPriceCarton')::numeric=carton) then carton:=0; end if;
            else
                pack := case when previous_item is null then product.meters_per_carton
                       else (previous_item->>'productMetersPerCarton')::numeric end;
                carton := round(meter * pack,2);
            end if;
        end if;
        if meter is null or carton is null or (item->>'unitPriceMeter')::numeric is distinct from meter
            or (item->>'unitPriceCarton')::numeric is distinct from carton then
            -- Legacy Windows used the same note for account markup and a cashier's
            -- bulk increase. Only an increase directly verifiable against a saved
            -- line with the same identity can be recognized as a deliberate edit.
            if carton is not null and previous_item->>'id' = item->>'id' and item->>'catalogPricingSource' is distinct from 'catalog'
               and item->>'priceAdjustmentNote' is distinct from previous_item->>'priceAdjustmentNote' then
                legacy_percent := substring(item->>'priceAdjustmentNote' from '^زيادة ([0-9]+(?:[.][0-9]+)?)%$')::numeric;
                if legacy_percent > 0 then
                    legacy_meter := round((previous_item->>'unitPriceMeter')::numeric * (1+legacy_percent/100),2);
                    legacy_carton := case when pack > 0 then round(legacy_meter * pack,2)
                        else round((previous_item->>'unitPriceCarton')::numeric * (1+legacy_percent/100),2) end;
                    if (item->>'unitPriceMeter')::numeric=legacy_meter and (item->>'unitPriceCarton')::numeric=legacy_carton
                        and not product.carton_pack_needs_review then continue; end if;
                end if;
            end if;
            raise exception using errcode='P4091', message='تغيّر سعر ' || product.code || ' أو فئة الوكيل. حدّث البرنامج وراجع الكتالوج، أو اعتمد السعر اليدوي صراحة.';
        end if;
    end loop;
    return new;
end $$;
revoke all on function private.verify_staff_order_rates() from public,anon,authenticated;
create trigger verify_staff_order_rates before insert or update of items on public.orders
for each row execute function private.verify_staff_order_rates();

-- A replacement with a new line ID buys current units even when its product is the same.
create or replace function private.check_new_order_product_units()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
    prior_items jsonb := '[]';
begin
    if tg_op = 'UPDATE' then
        if new.items is not distinct from old.items then return new; end if;
        prior_items := old.items;
    end if;
    if exists (
        select 1 from jsonb_array_elements(new.items) i
        join public.products p on p.id::text = i->>'productId'
        where not coalesce((i->>'isSpecialRequest')::boolean,false)
          and not exists (
            select 1 from jsonb_array_elements(prior_items) j where j->>'productId'=i->>'productId'
              and coalesce(j->>'productSaleMode','CARTON')=coalesce(i->>'productSaleMode','CARTON')
              and (j->>'id' is null or j->>'id'=i->>'id')
          ) and (
            (i ? 'productSaleMode' and i->>'productSaleMode' is distinct from p.sale_mode)
            or (i ? 'productMetersPerCarton' and (i->>'productMetersPerCarton')::numeric is distinct from coalesce(p.meters_per_carton,0))
          )
    ) then raise exception using errcode='P4091', message='تغيّرت وحدة البيع أو أمتار الكارتون. حدّث الكتالوج وراجع الطلب.'; end if;
    return new;
end $$;
revoke all on function private.check_new_order_product_units() from public, anon, authenticated;

create or replace function private.capture_order_product_units()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare line jsonb; previous_line jsonb; product_row public.products%rowtype;
  captured jsonb := '[]'::jsonb; mode text; pack_meters numeric; units numeric; meters numeric;
begin
  if pg_catalog.jsonb_typeof(new.items) <> 'array' then raise exception 'Order items must be an array'; end if;
  for line in select value from pg_catalog.jsonb_array_elements(new.items) loop
    if coalesce((line->>'isSpecialRequest')::boolean,false) or coalesce(line->>'productId','') !~ '^[0-9]+$' then
      captured := captured || pg_catalog.jsonb_build_array(line); continue;
    end if;
    select * into product_row from public.products where id=(line->>'productId')::bigint;
    if not found then
      captured := captured || pg_catalog.jsonb_build_array(line); continue;
    end if;
    previous_line := null;
    if tg_op = 'UPDATE' then
      select value into previous_line from pg_catalog.jsonb_array_elements(old.items)
      where value->>'productId' = line->>'productId'
        and (value->>'id' is null or value->>'id'=line->>'id')
        and (not (line ? 'productSaleMode') or coalesce(value->>'productSaleMode','CARTON') = line->>'productSaleMode')
      order by (value->>'id' = line->>'id') desc nulls last limit 1;
    end if;
    mode := case when previous_line is not null then coalesce(previous_line->>'productSaleMode','CARTON') else product_row.sale_mode end;
    pack_meters := case when mode='PIECE' then 0 when previous_line is not null then (previous_line->>'productMetersPerCarton')::numeric
                   else coalesce(product_row.meters_per_carton,0) end;
    units := coalesce((line->>'quantityCartons')::numeric,0);
    meters := coalesce((line->>'quantityMeters')::numeric,0);
    if mode='PIECE' and (units < 0 or units <> pg_catalog.trunc(units) or meters <> 0
      or coalesce((line->>'unitPriceMeter')::numeric,0) <> 0) then
      raise exception 'Piece products require a whole piece count and cannot contain meter quantities or meter prices';
    end if;
    line := (line - 'productMetersPerCarton') || pg_catalog.jsonb_build_object('productSaleMode',mode);
    if pack_meters is not null then line := line || pg_catalog.jsonb_build_object('productMetersPerCarton',pack_meters); end if;
    captured := captured || pg_catalog.jsonb_build_array(line);
  end loop;
  new.items := captured;
  return new;
end $$;
revoke all on function private.capture_order_product_units() from public, anon, authenticated;

create or replace function private.validate_agent_order_finance()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $$
DECLARE
    v_agent public.agent_details%ROWTYPE;
    v_product public.products%ROWTYPE;
    v_item jsonb;
    v_original jsonb;
    v_total numeric:=0;
    v_cartons numeric;
    v_meters numeric;
    v_carton_price numeric;
    v_meter_price numeric;
    v_line numeric;
    v_increase numeric;
    v_type text;
BEGIN
    IF auth.uid() IS NULL OR (SELECT public.is_editor_v5()) THEN RETURN NEW; END IF;
    IF (SELECT private.current_profile_role()) <> 'AGENT' OR NEW.agent_id<>auth.uid() THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='لا تملك صلاحية إنشاء أو تعديل هذا الطلب';
    END IF;
    SELECT * INTO v_agent FROM public.agent_details WHERE id=auth.uid();
    IF NOT FOUND OR coalesce(v_agent.is_frozen,false) THEN RAISE EXCEPTION 'حساب الوكيل غير متاح لإرسال الطلبات'; END IF;
    IF TG_OP='INSERT' THEN
        IF NEW.production_status::text NOT IN ('PENDING_TRANSFER','PENDING_PAYMENT') OR coalesce(NEW.paid_amount,0)<>0
            OR coalesce(NEW.payment_history,'[]'::jsonb)<>'[]'::jsonb OR NEW.payment_status::text<>'PENDING'
            OR coalesce(NEW.discount_value,0)<>0 OR NEW.paid_at IS NOT NULL THEN
            RAISE EXCEPTION 'إنشاء الطلب لا يسجل دفعة أو خصماً أو تجهيزاً. الحساب من اختصاص الإدارة';
        END IF;
        NEW.created_at:=now();
    ELSE
        IF OLD.agent_id IS DISTINCT FROM NEW.agent_id OR OLD.paid_amount IS DISTINCT FROM NEW.paid_amount
            OR OLD.payment_history IS DISTINCT FROM NEW.payment_history OR OLD.payment_status IS DISTINCT FROM NEW.payment_status
            OR OLD.production_status IS DISTINCT FROM NEW.production_status OR OLD.discount_value IS DISTINCT FROM NEW.discount_value
            OR OLD.discount_type IS DISTINCT FROM NEW.discount_type OR OLD.paid_at IS DISTINCT FROM NEW.paid_at
            OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
            RAISE EXCEPTION 'الوكيل لا يمكنه تغيير الدفعات أو الخصم أو حالة الطلب';
        END IF;
    END IF;
    IF jsonb_typeof(NEW.items) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.items)=0 THEN RAISE EXCEPTION 'الطلب يجب أن يحتوي مادة واحدة على الأقل'; END IF;
    v_type:=CASE WHEN v_agent.agent_type::text='NORMAL' THEN 'عادي' ELSE v_agent.agent_type::text END;
    v_increase:=greatest(coalesce(v_agent.price_increase_percent,0),0);
    FOR v_item IN SELECT value FROM jsonb_array_elements(NEW.items) LOOP
        v_cartons:=coalesce((v_item->>'quantityCartons')::numeric,0);
        v_meters:=coalesce((v_item->>'quantityMeters')::numeric,0);
        IF v_cartons<0 OR v_meters<0 OR v_cartons+v_meters<=0 OR v_cartons::text IN ('NaN','Infinity','-Infinity') OR v_meters::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'كمية مادة الطلب غير صحيحة'; END IF;
        v_original:=NULL;
        IF TG_OP='UPDATE' THEN
            SELECT value INTO v_original FROM jsonb_array_elements(OLD.items)
            WHERE value->>'productId'=v_item->>'productId' AND (value->>'id' IS NULL OR value->>'id'=v_item->>'id')
                AND coalesce(value->>'productSaleMode','CARTON')=coalesce(v_item->>'productSaleMode','CARTON')
                AND coalesce(value->>'productCode','')=coalesce(v_item->>'productCode','')
                AND (value->>'unitPriceCarton')::numeric=(v_item->>'unitPriceCarton')::numeric
                AND (value->>'unitPriceMeter')::numeric=(v_item->>'unitPriceMeter')::numeric LIMIT 1;
            IF v_original IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(OLD.items) x
                WHERE x->>'productId'=v_item->>'productId' AND (x->>'id' IS NULL OR x->>'id'=v_item->>'id') AND coalesce(x->>'productCode','')=coalesce(v_item->>'productCode','')
                    AND coalesce(x->>'productSaleMode','CARTON')=coalesce(v_item->>'productSaleMode','CARTON')) THEN
                RAISE EXCEPTION 'لا يمكن للوكيل تغيير السعر المعتمد لمادة موجودة في الطلب';
            END IF;
        END IF;
        IF v_original IS NOT NULL THEN
            v_carton_price:=(v_original->>'unitPriceCarton')::numeric;
            v_meter_price:=(v_original->>'unitPriceMeter')::numeric;
        ELSIF coalesce((v_item->>'isSpecialRequest')::boolean,false) THEN
            v_carton_price:=0; v_meter_price:=0;
        ELSE
            SELECT * INTO v_product FROM public.products WHERE id=(v_item->>'productId')::bigint;
            IF NOT FOUND OR v_product.is_active IS FALSE THEN RAISE EXCEPTION 'مادة الطلب غير متاحة'; END IF;
            v_carton_price:=greatest(coalesce((v_product.prices->v_type->>'pricePerCarton')::numeric,0),0);
            v_meter_price:=greatest(coalesce((v_product.prices->v_type->>'pricePerMeter')::numeric,0),0);
            IF v_increase>0 THEN
                v_carton_price:=round(v_carton_price*(1+v_increase/100),2);
                v_meter_price:=round(v_meter_price*(1+v_increase/100),2);
            END IF;
            IF v_product.sale_mode='CARTON' AND EXISTS (
                SELECT 1 FROM public.categories c WHERE c.name=v_product.category AND c.type='STYROFOAM'
            ) THEN
                -- Before the review flag existed, an unused carton price was sent
                -- even on a meter-only line. Accept the old catalog quote or zero.
                v_carton_price:=CASE WHEN v_product.carton_pack_needs_review THEN
                    CASE WHEN v_cartons=0 AND (v_item->>'unitPriceCarton')::numeric=v_carton_price THEN v_carton_price ELSE 0 END
                    ELSE round(v_meter_price*v_product.meters_per_carton,2) END;
            END IF;
        END IF;
        IF (v_item->>'unitPriceCarton')::numeric IS DISTINCT FROM v_carton_price OR (v_item->>'unitPriceMeter')::numeric IS DISTINCT FROM v_meter_price THEN
            RAISE EXCEPTION 'أسعار المادة تغيّرت أو غير معتمدة. حدّث الكتالوج ثم حاول مجدداً';
        END IF;
        v_line:=round(v_cartons*v_carton_price+v_meters*v_meter_price,2);
        IF (v_item->>'totalPrice')::numeric IS DISTINCT FROM v_line THEN RAISE EXCEPTION 'مجموع مادة الطلب غير متطابق'; END IF;
        v_total:=v_total+v_line;
    END LOOP;
    IF NEW.sub_total_amount IS DISTINCT FROM v_total OR NEW.total_amount IS DISTINCT FROM round(v_total-
        CASE WHEN NEW.discount_type='PERCENT' THEN v_total*coalesce(NEW.discount_value,0)/100 ELSE coalesce(NEW.discount_value,0) END,2) THEN
        RAISE EXCEPTION 'مجموع الطلب والخصم غير متطابق';
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.validate_agent_order_finance() FROM PUBLIC,anon,authenticated;

