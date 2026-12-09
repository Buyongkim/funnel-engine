-- 0001_init 되돌리기 (표와 데이터가 모두 지워짐: 실행 전 로터스 확인)
drop table if exists shipments, orders, consult_notes, sms_outbox, sequence_steps, sequences,
  check_results, lead_events, leads, pages, products, staff cascade;
drop function if exists is_admin(), is_staff();
