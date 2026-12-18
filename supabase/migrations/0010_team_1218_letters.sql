-- 0010 (2026-12-18) 팀 '혈관체크 손님' 줄기(12-18 공개본) 복제에 맞춘 문자 순서표 — 모두 꺼 둔 채로
-- 옛 순서표(D0~D7·3고, sequence '혈관체크 손님 D0~D7')는 그대로 둔다(단계 모두 꺼져 있음).
-- 새 순서표 둘(한 순서표에 하루 한 통이라 둘로 나눔):
--   ① 혈관체크 손님 DD0~DD7 : dd0(0일) dd1(1) … dd7(7)  — 팀과 같은 날짜·9시
--   ② 혈맥 편지 3통         : hm-tvlast(2일) hm-ltr2(3) hm-ltr3(4) — 팀은 반반 시험(A) 중, 9시
-- 문구는 팀 문자를 김부용 이름으로 고친 초안. 로터스 문구 승인 전에는 켜지 않는다(sequence·step 모두 active=false).
-- 되돌리기:
--   delete from sequences where product_id='eno-hyeolmaek' and name in ('혈관체크 손님 DD0~DD7 (2026-12-18)','혈맥 편지 3통 (2026-12-18)');
--   delete from pages where product_id='eno-hyeolmaek' and slug in ('cheon-trial','hoechun-trial','dd0','care-d0','dd1','dd2','dd3','dd4','dd5','dd6','dd7','hm-tvlast','hm-ltr2','hm-ltr3');

insert into pages (product_id, slug, kind, title) values
  ('eno-hyeolmaek','cheon-trial','trial','체험 이어보기 (팀 12-18 복제)'),
  ('eno-hyeolmaek','hoechun-trial','trial','혈관 회춘 체험 (팀 12-18 복제)'),
  ('eno-hyeolmaek','dd0','letter','DD0 편지 일곱 통을 드리는 까닭'), ('eno-hyeolmaek','care-d0','letter','혈관체크 결과 편지'),
  ('eno-hyeolmaek','dd1','letter','DD1 혈압약, 언제까지'), ('eno-hyeolmaek','dd2','letter','DD2 혈압, 왜 날마다 다를까'),
  ('eno-hyeolmaek','dd3','letter','DD3 인삼은 알아도 단삼은'), ('eno-hyeolmaek','dd4','letter','DD4 혈압 수치가 좋으면 혈관도'),
  ('eno-hyeolmaek','dd5','letter','DD5 맥압'), ('eno-hyeolmaek','dd6','letter','DD6 콜레스테롤·혈당'),
  ('eno-hyeolmaek','dd7','letter','DD7 마지막 편지'), ('eno-hyeolmaek','hm-tvlast','letter','혈맥 편지 1'),
  ('eno-hyeolmaek','hm-ltr2','letter','혈맥 편지 2'), ('eno-hyeolmaek','hm-ltr3','letter','혈맥 편지 3')
on conflict (product_id, slug, variant) do nothing;

insert into sequences (product_id, name, active) values
  ('eno-hyeolmaek','혈관체크 손님 DD0~DD7 (2026-12-18)', false),
  ('eno-hyeolmaek','혈맥 편지 3통 (2026-12-18)', false);
-- 적용 뒤 같은 날: CRM [자동 문자]에서 단계별로 켜고 끌 수 있게 순서표는 켬(단계는 모두 꺼짐, sms_live=false)
update sequences set active=true where name in ('혈관체크 손님 DD0~DD7 (2026-12-18)','혈맥 편지 3통 (2026-12-18)');

-- 머리 '(광고)엔오건강연구소'와 끝 '무료수신거부 080…'은 발송 엔진이 붙인다.
insert into sequence_steps (sequence_id, key, day_offset, send_hour, is_ad, active, title, letter_path, letter_page_id, template)
select s.id, v.key, v.day, 9, true, false, v.title, '/letters/'||v.key||'/',
       (select id from pages p where p.product_id='eno-hyeolmaek' and p.slug=v.key and p.variant='A'), v.body
from sequences s, (values
 ('dd0',0,'{이름}님의 체크 결과와 일곱 가지 질문', E'엔오건강연구소장 김윤 드림\n{이름}님의 1분 혈관건강 체크 결과를 보내 드립니다.\n\n점수를 보고 나면 궁금한 것이 생깁니다.\n혈압약은 언제까지 먹어야 하는지,\n혈압은 왜 날마다 다르게 나오는지,\n수치가 좋으면 혈관도 괜찮은 건지.\n\n많은 분들이 가장 많이 물으시는\n일곱 가지를 편지로 준비해 두었습니다.\n\n▼ 일곱 가지 질문, 답 알아보기\n아래 영어글씨를 눌러 확인해보세요\n안심링크▶{편지주소}'),
 ('dd1',1,'{이름}님 혈압약, 언제까지 드셔야 할까요', E'엔오건강연구소장 김윤 드림\n{이름}님, 혈압약을 드시는 분들이\n가장 많이 물으시는 것이 있습니다.\n\n"이 약, 언제까지 먹어야 하나."\n\n병원에서는 보통 "계속 드세요" 한마디입니다.\n약을 드시는 동안 무엇을 더 하셔야 하는지,\n오늘 편지에 돌려 말하지 않고 적었습니다.\n\n▼ 약을 드시는 동안 더 하실 일, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}'),
 ('dd2',2,'{이름}님 혈압, 왜 날마다 다르게 나올까요', E'엔오건강연구소장 김윤 드림\n어제 아침 140, 오늘 아침 158.\n같은 시간, 같은 혈압계인데 말입니다.\n\n"혈압은 원래 왔다 갔다 합니다."\n맞는 말입니다. 그런데 같은 추위에도\n어떤 분은 조금 오르고, 어떤 분은 크게 오릅니다.\n\n그 차이를 만드는 두 가지를 편지에 적었습니다.\n\n▼ 혈압이 크게 오르내리는 까닭, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}'),
 ('dd3',3,'{이름}님 인삼은 알아도 단삼은 처음이시지요', E'엔오건강연구소장 김윤 드림\n"인삼은 알아도 단삼은 처음 들어 봐요."\n많은 분들이 하시는 말씀입니다.\n\n『동의보감』에 "묵은 피는 없애고, 새 피는 채운다"고 적힌 약재.\n그런데 옛 의원들도 왜 그런지는 설명하지 못했습니다.\n\n2,000년 만에 밝혀진 그 까닭을 편지에 적었습니다.\n\n▼ 단삼이 피와 혈관을 돌보는 까닭, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}'),
 ('dd4',4,'{이름}님 혈압 수치가 좋으면 혈관도 괜찮을까요', E'엔오건강연구소장 김윤 드림\n혈압계에 135/90. "이만하면 됐다" 싶은데\n아침마다 뒷목이 뻣뻣하고,\n다리에 쥐가 나는 날이 있습니다.\n\n혈압계는 혈관 속 압력만 잽니다.\n혈압계 숫자에 나오지 않는 두 가지를 편지에 적었습니다.\n\n▼ 혈압계에 나오지 않는 두 가지, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}'),
 ('dd5',5,'{이름}님 혈압은 재는데 맥압도 보시나요', E'엔오건강연구소장 김윤 드림\n혈압계에 150/80이 나오면\n"위 혈압만 살짝 높네" 하고 넘기기 쉽습니다.\n\n그런데 두 숫자 사이의 간격, 보신 적 있으신가요?\n150에서 80을 빼면 70. 이것을 맥압이라고 합니다.\n\n이 간격이 내 혈관에 대해 무엇을 알려 주는지 편지에 적었습니다.\n\n▼ 맥압이 알려 주는 내 혈관, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}'),
 ('dd6',6,'{이름}님 콜레스테롤·혈당은 왜 따라올까요', E'엔오건강연구소장 김윤 드림\n혈압만 걱정했는데, 검진 날\n"콜레스테롤도 보셔야겠어요."\n다음 해에는 "혈당도 좀 높으시네요."\n\n약이 하나씩 늘면 ''내가 뭘 잘못했나'' 싶으시지요.\n이 셋이 왜 함께 따라오는지 편지에 적었습니다.\n\n▼ 셋이 함께 따라오는 까닭, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}'),
 ('dd7',7,'{이름}님께 드리는 마지막 편지', E'엔오건강연구소장 김윤 드림\n{이름}님, 오늘이 마지막 편지입니다.\n오늘이 지나면 더 이상 체험 안내는 없습니다.\n\n먹는 것은 무엇이 들었는지, 누가 만들었는지\n알고 드셔야 마음이 놓입니다.\n지난 편지들에서 말씀드린 단삼엔오,\n어떤 성분이고 누가 어떻게 만들었는지 하나씩 보여 드립니다.\n\n▼ 단삼엔오를 누가 어떻게 만들었는지, 답 알아보기\n아래 주소를 눌러 시작해보세요\n안심링크▶{편지주소}')
) as v(key,day,title,body)
where s.product_id='eno-hyeolmaek' and s.name='혈관체크 손님 DD0~DD7 (2026-12-18)';

insert into sequence_steps (sequence_id, key, day_offset, send_hour, is_ad, active, title, letter_path, letter_page_id, template)
select s.id, v.key, v.day, 9, true, false, v.title, '/letters/'||v.key||'/',
       (select id from pages p where p.product_id='eno-hyeolmaek' and p.slug=v.key and p.variant='A'), v.body
from sequences s, (values
 ('hm-tvlast',2,'{이름}님, 혈압약이 있어도 마음이 놓이지 않을 때', E'엔오건강연구소장 김윤 드림\n{이름}님, 체험 안내를 보시고 망설이셨지요.\n\n먹으나 안 먹으나 혈압이 160이던\n80대 어르신이 계십니다.\n그분이 지금은 한겨울 외출에도\n"가방에 혈맥 세트만 있으면 마음이 놓인다"고 하십니다.\n\n무엇이 그분 마음을 바꿨을까요?\n\n▼ 마음이 바뀐 이유, 답 알아보기\n아래 영어글씨를 눌러 확인해보세요\n안심링크▶{편지주소}'),
 ('hm-ltr2',3,'{이름}님, 약을 먹어도 혈압이 들쭉날쭉한 이유', E'엔오건강연구소장 김윤 드림\n{이름}님, 18년째 혈압약을 드신\n75세 어르신 이야기입니다.\n\n약을 빠짐없이 드셔도\n어떤 날은 150이 넘고, 어떤 날은 130대.\n왜 그럴까요?\n\n그 이유와, 그분이 30분 만에 혈압이 내려가는 것을\n처음 눈으로 보신 날을 편지에 담았습니다.\n\n▼ 들쭉날쭉한 이유, 답 알아보기\n아래 영어글씨를 눌러 확인해보세요\n안심링크▶{편지주소}'),
 ('hm-ltr3',4,'{이름}님, 이미 드시는 건강식품이 있다면', E'엔오건강연구소장 김윤 드림\n{이름}님, 부산 해운대에 사시는\n68세 여사님도 처음엔\n"먹는 게 이미 있어서요" 하며 망설이셨습니다.\n\n그런데 5일이 끝나기도 전에\n먼저 전화를 주셨습니다.\n\n다른 건강식품과 무엇이 달랐을까요?\n\n▼ 다른 건강식품과 다른 점, 답 알아보기\n아래 영어글씨를 눌러 확인해보세요\n안심링크▶{편지주소}')
) as v(key,day,title,body)
where s.product_id='eno-hyeolmaek' and s.name='혈맥 편지 3통 (2026-12-18)';
-- 2026-12-18 로터스 "김윤으로 수정": 문자 초안 서명 김부용 → 김윤 (보관 표 bak_sequence_steps_20261218_kimyun)
--   update sequence_steps set template=replace(template,'김부용','김윤'), title=replace(title,'김부용','김윤');
--   CRM 관리자 표시 이름도: update staff set name='김윤' where id='ddbd3baf-11dd-4359-ab53-3eb1f7f0b796';  (되돌리기: name='김부용')
