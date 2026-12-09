-- 0002: 로그인 안 한 방문자(anon)는 직원 확인 함수를 못 부르게 (보안 점검 경고 0028)
-- 되돌리기: grant execute on function public.is_staff(), public.is_admin() to anon;
revoke execute on function public.is_staff() from anon, public;
revoke execute on function public.is_admin() from anon, public;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
