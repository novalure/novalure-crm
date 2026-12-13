-- Provision before counter_scope, counter_rights, then counter_write.
-- Collision is an error. Never adopt an existing role during first install.
create role crm_secretariat_hold_writer nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
