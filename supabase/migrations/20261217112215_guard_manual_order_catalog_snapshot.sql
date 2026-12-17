alter table public.orders add column manual_catalog_snapshot jsonb
    constraint orders_manual_catalog_snapshot_is_transient check (manual_catalog_snapshot is null);

create function private.check_manual_order_catalog_snapshot()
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
        ) into current_product
        from public.products p where p.id = product_id for share;

        if not found or current_product is distinct from new.manual_catalog_snapshot->product_id::text then
            raise exception using errcode = 'P4091', message = 'تغيّر الكتالوج أثناء الحفظ. أعد المحاولة لمراجعة الأسعار.';
        end if;
    end loop;

    new.manual_catalog_snapshot := null;
    return new;
end $$;

revoke all on function private.check_manual_order_catalog_snapshot() from public, anon, authenticated;

create trigger assert_manual_order_catalog_snapshot
before insert on public.orders for each row
execute function private.check_manual_order_catalog_snapshot();
