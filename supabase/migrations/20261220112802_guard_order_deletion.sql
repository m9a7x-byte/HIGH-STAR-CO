CREATE POLICY order_delete_permissions_and_record_integrity
ON public.orders AS RESTRICTIVE FOR DELETE TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.profiles AS profile
        WHERE profile.id = (SELECT auth.uid())
          AND profile.deleted_at IS NULL
          AND coalesce(profile.status, 'active') = 'active'
          AND to_jsonb(profile.permissions) ? 'DELETE_ORDERS'
    )
    AND production_status IN ('PENDING_TRANSFER', 'PENDING_PAYMENT')
    AND coalesce(paid_amount, 0) = 0
    AND coalesce(payment_history, '[]'::jsonb) IN ('[]'::jsonb, 'null'::jsonb)
    AND NOT EXISTS (
        SELECT 1 FROM public.wallet_transactions AS movement
        WHERE movement.agent_id = orders.agent_id
          AND (
              movement.linked_order_id = orders.id
              OR movement.description = 'شراء طلبية #' || orders.id
              OR movement.description = 'تسديد واصل لطلبية #' || orders.id
              OR movement.description LIKE 'دفعة إضافية للطلب #' || orders.id || ' |%'
              OR movement.description LIKE 'تعديل قيمة الطلب #' || orders.id || ' (%'
              OR movement.description LIKE 'تعديل دفعات الطلب #' || orders.id || ' |%'
              OR movement.description = 'دفعة للطلب #' || orders.id
              OR movement.description LIKE 'دفعة للطلب #' || orders.id || ' |%'
              OR movement.description LIKE 'تسديد موحد%#' || orders.id || ' ($%'
              OR movement.payment_details->'allocations' @> jsonb_build_array(jsonb_build_object('orderId', orders.id))
              OR movement.payment_details->'allocations' @> jsonb_build_array(jsonb_build_object('orderId', orders.id::text))
          )
    )
);
