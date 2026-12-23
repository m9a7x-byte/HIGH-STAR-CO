-- The public meter rate is the billing unit for metered foam. A carton is its
-- current pack size times that rate. Previously imported tiers rounded both independently.
alter table public.products add column carton_pack_needs_review boolean not null default false;

-- The VIP tier predates the independent normal-tier increase. A contradictory
-- VIP base carton (or a missing pack) cannot safely be repaired by rounding.
update public.products p set carton_pack_needs_review = true
where p.sale_mode = 'CARTON' and exists (
    select 1 from public.categories c where c.name = p.category and c.type = 'STYROFOAM'
) and (
    coalesce(p.meters_per_carton, 0) <= 0
    or (p.prices->'VIP'->>'pricePerCarton')::numeric is distinct from
        round((p.prices->'VIP'->>'pricePerMeter')::numeric * p.meters_per_carton, 2)
);

create function private.sync_foam_carton_prices()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
    tier text;
    meter numeric;
begin
    if new.sale_mode <> 'CARTON' or not exists (
        select 1 from public.categories c where c.name = new.category and c.type = 'STYROFOAM'
    ) then
        new.carton_pack_needs_review := false;
        return new;
    end if;
    if coalesce(new.meters_per_carton, 0) <= 0 or new.meters_per_carton::text in ('NaN', 'Infinity', '-Infinity') then
        new.carton_pack_needs_review := true;
    elsif tg_op = 'UPDATE' and new.meters_per_carton is distinct from old.meters_per_carton then
        new.carton_pack_needs_review := false;
    end if;
    foreach tier in array array['عادي','VIP'] loop
        if jsonb_typeof(new.prices->tier->'pricePerMeter') is distinct from 'number' then
            raise exception 'سعر المتر مفقود أو غير صالح (%)', tier using errcode = '22023';
        end if;
        meter := (new.prices->tier->>'pricePerMeter')::numeric;
        if meter < 0 then raise exception 'سعر المتر سالب (%)', tier using errcode = '22023'; end if;
        if not new.carton_pack_needs_review then
            new.prices := jsonb_set(new.prices, array[tier, 'pricePerCarton'], to_jsonb(round(meter * new.meters_per_carton, 2)));
        end if;
    end loop;
    return new;
end $$;
revoke all on function private.sync_foam_carton_prices() from public, anon, authenticated;
create trigger sync_foam_carton_prices before insert or update of prices, meters_per_carton, category, sale_mode, carton_pack_needs_review
on public.products for each row execute function private.sync_foam_carton_prices();

-- Recalculate only discrepant, verifiable catalog prices; issued order snapshots stay intact.
update public.products p set prices = p.prices
where not p.carton_pack_needs_review and p.sale_mode = 'CARTON'
and exists (select 1 from public.categories c where c.name = p.category and c.type = 'STYROFOAM')
and exists (
    select 1 from unnest(array['عادي','VIP']) tier
    where (p.prices->tier->>'pricePerCarton')::numeric is distinct from
        round((p.prices->tier->>'pricePerMeter')::numeric * p.meters_per_carton, 2)
);

-- A category newly registered as foam must establish the same invariant.
create function private.sync_category_foam_cartons()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
    if tg_op = 'UPDATE' and new.type = old.type and new.name = old.name then return new; end if;
    if new.type = 'STYROFOAM' then
        update public.products p set prices = p.prices where p.category = new.name and p.sale_mode = 'CARTON';
    elsif tg_op = 'UPDATE' and old.type = 'STYROFOAM' then
        update public.products p set carton_pack_needs_review = false where p.category = new.name and p.carton_pack_needs_review;
    end if;
    return new;
end $$;
revoke all on function private.sync_category_foam_cartons() from public, anon, authenticated;
create trigger sync_category_foam_cartons after insert or update of type, name on public.categories
for each row execute function private.sync_category_foam_cartons();

-- Run before capture_order_product_units (which fills legacy omissions). A current
-- quote with obsolete units must never be silently converted into another unit.
create function private.check_new_order_product_units()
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
          ) and (
            (i ? 'productSaleMode' and i->>'productSaleMode' is distinct from p.sale_mode)
            or (i ? 'productMetersPerCarton' and (i->>'productMetersPerCarton')::numeric is distinct from coalesce(p.meters_per_carton,0))
          )
    ) then raise exception using errcode='P4091', message='تغيّرت وحدة البيع أو أمتار الكارتون. حدّث الكتالوج وراجع الطلب.'; end if;
    return new;
end $$;
revoke all on function private.check_new_order_product_units() from public, anon, authenticated;
create trigger assert_new_order_product_units before insert or update of items on public.orders
for each row execute function private.check_new_order_product_units();

-- Hold only new/increased quantities. Existing invoices, reductions, and meter sales remain available.
create function private.check_order_carton_prices()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
    old_items jsonb := '[]';
    bad_product text;
begin
    if tg_op = 'UPDATE' then
        if new.items is not distinct from old.items then return new; end if;
        old_items := old.items;
    end if;

    select p.code into bad_product
    from jsonb_array_elements(new.items) as i
    join public.products p on p.id::text = i->>'productId'
    where p.carton_pack_needs_review and not coalesce((i->>'isSpecialRequest')::boolean, false)
      and coalesce(i->>'productSaleMode','CARTON') = 'CARTON'
    group by p.id, p.code
    having sum(coalesce((i->>'quantityCartons')::numeric,0)) > coalesce((
        select sum((j->>'quantityCartons')::numeric) from jsonb_array_elements(old_items) as j
        where j->>'productId' = p.id::text and not coalesce((j->>'isSpecialRequest')::boolean, false)
          and coalesce(j->>'productSaleMode','CARTON') = 'CARTON'
    ),0)
    limit 1;
    if found then
        raise exception 'تعذر طلب كارتون من %. يرجى تأكيد عدد الأمتار في الكارتون. يمكن طلب المادة بالمتر.', bad_product using errcode='22023';
    end if;

    -- Older manual-order clients can send a previously calculated rate as if it were current.
    -- Keep a staff member's explicitly recorded manual price, but reject inconsistent automatic rates.
    if new.is_manual or tg_op = 'UPDATE' then
        select p.code into bad_product from jsonb_array_elements(new.items) as i
        join public.products p on p.id::text = i->>'productId'
        join public.categories c on c.name = p.category and c.type = 'STYROFOAM'
        where coalesce(i->>'productSaleMode',p.sale_mode) = 'CARTON' and not p.carton_pack_needs_review
          and not coalesce((i->>'isSpecialRequest')::boolean, false)
          and (coalesce(i->>'priceAdjustmentNote','') = '' or i->>'priceAdjustmentNote' like 'زيادة %')
          and not exists (
              select 1 from jsonb_array_elements(old_items) j
              where j->>'productId'=i->>'productId' and coalesce(j->>'productSaleMode','CARTON')=coalesce(i->>'productSaleMode','CARTON')
                and (j->>'unitPriceMeter')::numeric=(i->>'unitPriceMeter')::numeric
                and (j->>'unitPriceCarton')::numeric=(i->>'unitPriceCarton')::numeric
          )
          and (i->>'unitPriceCarton')::numeric is distinct from round((i->>'unitPriceMeter')::numeric *
                coalesce((i->>'productMetersPerCarton')::numeric, p.meters_per_carton), 2)
        limit 1;
        if found then
            raise exception using errcode='P4091', message='سعر الكارتون لا يطابق سعر المتر في ' || bad_product || '. حدّث الكتالوج وراجع السعر.';
        end if;
    end if;
    return new;
end $$;
revoke all on function private.check_order_carton_prices() from public, anon, authenticated;
create trigger check_order_carton_prices before insert or update of items on public.orders
for each row execute function private.check_order_carton_prices();

-- The optional hold snapshot keeps clients from before this migration compatible.
create or replace function private.check_manual_order_catalog_snapshot()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
    product_id bigint;
    current_product jsonb;
begin
    if new.manual_catalog_snapshot is null then
        return new;
    end if;
    if new.is_manual is not true or pg_catalog.jsonb_typeof(new.manual_catalog_snapshot) <> 'object' then
        raise exception using errcode = '22023', message = 'بيانات أسعار الطلب اليدوي غير صحيحة';
    end if;

    -- Lock in product ID order, so a catalog update and a guarded insert cannot pass each other.
    for product_id in
        select distinct (line->>'productId')::bigint
        from pg_catalog.jsonb_array_elements(new.items) as line
        where not coalesce((line->>'isSpecialRequest')::boolean, false)
        order by 1
    loop
        select pg_catalog.jsonb_build_object(
            'id', p.id, 'prices', p.prices, 'sale_mode', p.sale_mode,
            'meters_per_carton', p.meters_per_carton, 'category', p.category
        ) || case when (new.manual_catalog_snapshot->product_id::text) ? 'carton_pack_needs_review'
            then pg_catalog.jsonb_build_object('carton_pack_needs_review', p.carton_pack_needs_review)
            else '{}'::jsonb end into current_product
        from public.products p where p.id = product_id for share;

        if not found or current_product is distinct from new.manual_catalog_snapshot->product_id::text then
            raise exception using errcode = 'P4091', message = 'تغيّر الكتالوج أثناء الحفظ. أعد المحاولة لمراجعة الأسعار.';
        end if;
    end loop;

    new.manual_catalog_snapshot := null;
    return new;
end $$;

revoke all on function private.check_manual_order_catalog_snapshot() from public, anon, authenticated;

-- Preserve prior accepted unit rates on edits. New agent lines use the effective meter rate first.
CREATE OR REPLACE FUNCTION private.validate_agent_order_finance()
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
            WHERE value->>'productId'=v_item->>'productId'
                AND coalesce(value->>'productSaleMode','CARTON')=coalesce(v_item->>'productSaleMode','CARTON')
                AND coalesce(value->>'productCode','')=coalesce(v_item->>'productCode','')
                AND (value->>'unitPriceCarton')::numeric=(v_item->>'unitPriceCarton')::numeric
                AND (value->>'unitPriceMeter')::numeric=(v_item->>'unitPriceMeter')::numeric LIMIT 1;
            IF v_original IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(OLD.items) x
                WHERE x->>'productId'=v_item->>'productId' AND coalesce(x->>'productCode','')=coalesce(v_item->>'productCode','')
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
