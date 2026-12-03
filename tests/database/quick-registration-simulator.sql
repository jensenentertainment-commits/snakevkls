set client_encoding = 'UTF8';
select private.guard_product_registration_v1();
create sequence private.quick_registration_simulator_seq;
create table private.quick_registration_simulator (
  registration_id uuid primary key,
  observation jsonb not null
);
revoke all on private.quick_registration_simulator from public, anon, authenticated, service_role;
revoke all on sequence private.quick_registration_simulator_seq from public, anon, authenticated, service_role;
