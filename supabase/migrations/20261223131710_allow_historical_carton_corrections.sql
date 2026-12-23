-- Bind automatic staff quotes to the current catalog and selected agent at the point of persistence.
-- Already issued unit rates and explicitly approved manual prices remain snapshots.
create or replace function private.verify_staff_order_rates()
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
        -- A historical repair may change only the carton rate and its line extension.
        -- Match every line by its original position so duplicating or replacing a line
        -- cannot reuse a historical price after a rate, pack or agent-tier change.
        if old.payment_status::text <> 'CANCELLED'
           and (to_jsonb(new) - array['items','total_amount','sub_total_amount','payment_status','paid_at']) =
               (to_jsonb(old) - array['items','total_amount','sub_total_amount','payment_status','paid_at'])
           and new.payment_status::text = (case when new.paid_amount >= new.total_amount and new.total_amount > 0 then 'PAID'
               when new.paid_amount > 0 then 'PARTIALLY_PAID' else 'PENDING' end)
           and new.paid_at is not distinct from (case when new.payment_status::text = 'PAID' then coalesce(old.paid_at,now()) else null end)
           and jsonb_array_length(new.items) = jsonb_array_length(old.items)
           and new.discount_type in ('FIXED','PERCENT') and new.discount_value >= 0
           and (new.discount_type = 'FIXED' or new.discount_value <= 100)
           and new.total_amount >= 0
           and new.sub_total_amount = (select sum(round((i->>'totalPrice')::numeric,2)) from jsonb_array_elements(new.items) i)
           and new.total_amount = round(new.sub_total_amount - case when new.discount_type = 'PERCENT'
               then new.sub_total_amount * new.discount_value / 100 else new.discount_value end,2)
           and not exists (
               select 1
               from jsonb_array_elements(new.items) with ordinality as lines(after_line,position)
               cross join lateral (select old.items -> (lines.position::integer-1) as before_line) original
               left join public.products p on p.id::text = before_line->>'productId'
               cross join lateral (select (before_line->>'unitPriceMeter')::numeric as saved_meter,
                   (before_line->>'productMetersPerCarton')::numeric as saved_pack,
                   (before_line->>'quantityCartons')::numeric as cartons,
                   coalesce((before_line->>'quantityMeters')::numeric,0) as extra_meters) amounts
               cross join lateral (select round(saved_meter * saved_pack,2) as corrected_carton) price
               where after_line <> before_line and (
                   p.is_active is not false and p.carton_pack_needs_review is false
                   and exists (select 1 from public.categories c where c.name = p.category and c.type = 'STYROFOAM')
                   and before_line->>'productSaleMode' = 'CARTON'
                   and not coalesce((before_line->>'isSpecialRequest')::boolean,false)
                   and coalesce(before_line->>'priceAdjustmentNote','') = ''
                   and coalesce(before_line->>'catalogPricingSource','catalog') = 'catalog'
                   and (after_line - array['unitPriceCarton','totalPrice']) = (before_line - array['unitPriceCarton','totalPrice'])
                   and saved_meter > 0 and saved_pack > 0 and cartons > 0 and extra_meters >= 0
                   and (before_line->>'unitPriceCarton')::numeric <> corrected_carton
                   and (after_line->>'unitPriceCarton')::numeric = corrected_carton
                   and (after_line->>'totalPrice')::numeric = round(cartons * corrected_carton + extra_meters * saved_meter,2)
               ) is not true
           ) then
            return new;
        end if;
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
