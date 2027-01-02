-- Exact inverse only after original installation digest match, before removing actor_pair.
-- Execute under the same scoped metadata-owner lease as the trigger inverse.
revoke select(identity_id,actor_user_id,disabled,revoked_at) on public.crm_autonomous_workloads from bd_sales_pair_owner restrict;
drop policy bd395_pair_limit on public.crm_autonomous_workloads restrict;
drop policy bd395_pair_read on public.crm_autonomous_workloads restrict;
revoke select(actor_user_id,disabled,revoked_at) on public.crm_autonomous_access_grants from bd_sales_pair_owner restrict;
drop policy bd395_pair_limit on public.crm_autonomous_access_grants restrict;
drop policy bd395_pair_read on public.crm_autonomous_access_grants restrict;
