"""팀 혈관체크(/bloodcheck/, 2026-12-18 공개본)를 newhealth.kr/bloodcheck/ 에 복제한다. (12-09판은 build_bloodcheck.py)
- 이름·서명: 엔오건강연구소장 김윤(편지와 같음), 번호 010-9759-8289. 결과 밑 체험 상자 = 카드 결제 + 체험 안내, 편지 목록 = /letters/dd0/.
- 팀 서버(ENO2026·구글시트)로는 아무것도 보내지 않는다. 팀과 같은 함수(smart-endpoint·page_result·log_funnel_step…)를 이 사이트 Supabase에서 부른다.
- 주소 끝에 ?demo=1 → 서버 전송 없이 미리보기.
실행: python3 scripts/build_bloodcheck.py   →  site/bloodcheck/index.html
"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/2026-12-18/bloodcheck.html'
import importlib.util
_sp=importlib.util.spec_from_file_location('t1218', ROOT/'scripts/build_team_1218.py'); T=importlib.util.module_from_spec(_sp); _sp.loader.exec_module(T)
OUT = ROOT / 'site/bloodcheck/index.html'
NEW_HOST = 'https://azbhmzpdkvmzpbgelazb.supabase.co'
NEW_KEY = 'sb_publishable_KxAv708iY7DByNode7jxEA_PSWtuRkf'   # 공개용 키(브라우저에 들어가는 값)
OLD_HOST = 'https://oywtjmrsokrunbaozyav.supabase.co'
OLD_KEY = 'sb_publishable_jHYWQrEuT7Ib0JIoAcczYA_cwDY7DAJ'

s = SRC.read_text(encoding='utf-8')

def rep(old, new, count=1):
    global s
    n = s.count(old)
    if n != count:
        sys.exit(f'바꿀 곳 개수가 다름({n}≠{count}): {old[:60]}')
    s = s.replace(old, new)

def rep_re(pat, new):
    global s
    s2, n = re.subn(pat, new, s, flags=re.S)
    if n != 1:
        sys.exit(f'정규식 바꿀 곳 {n}개: {pat[:60]}')
    s = s2


# 1) 단독 페이지 껍데기
s = ('<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8">'
     '<meta name="viewport" content="width=device-width,initial-scale=1">'
     '<meta name="robots" content="noindex"><title>혈관체크</title>'
     '<style>body{margin:0;background:#fff}</style></head><body>\n' + s + '\n</body></html>\n')

# 3) 구글시트 끊기 (팀 send()는 SHEET_URL이 비면 저장을 건너뛰므로 그 조건만 뺌 — 저장은 smart-endpoint로)
rep_re(r"SHEET_URL: '[^']*'", "SHEET_URL: ''")
rep("  if(!CONFIG.SHEET_URL) return;\n", "")

# 6-2) 결과 밑 회춘 체험(팀과 같게 켬) — 주소는 이 사이트 /hoechun-trial/

# 6-3) 윤정 관련 정보 → 김윤 (2026-12-18, 편지와 같은 이름)
#   - 결과 화면 '한 번 눌러 신청(상담사 전화)'도 팀과 같게 켬(신청은 내 CRM으로)
rep_re(r"TRIAL_URL: '[^']*'", "TRIAL_URL: '/hoechun-trial/'")
rep("var HC_URL='https://enohealth.co.kr/hoechun-trial/'", "var HC_URL='/hoechun-trial/'")
rep("lt='https://enohealth.co.kr/dd0/'", "lt='/letters/dd0/'")
# 결과 밑 편지형 체험 상자: 무통장·enokorea·상담 예약 → 카드 결제 + 체험 안내 / 전화 상담
def js(x): return x.replace("'", "\\'")
rep_re(r"'<div class=\"lt-ap3\">.*?'<p class=\"lt-after\">",
       "'" + js(T.apply_box('lt-', '@@TR@@')).replace('@@TR@@', "'+tr+'") + "'+\n    '" + js(T.ask_box('lt-')) + "'+\n    '<p class=\"lt-after\">")
# 사실인 문장으로 (25,000명 상담은 윤정의 경험)
rep("'저는 <b>생활관리연구소장 윤정</b>입니다. <b>25,000명이 넘는 분들</b>을 상담해 왔습니다. '+", "'저는 <b>생활관리연구소장 윤정</b>입니다. '+")
rep("그동안 25,000명이 넘는 분들을 상담하며 알게 된 것이 있습니다.</p>'+", "</p>'+")
rep("'<p>25,000명을 상담하며<br>가장 많이 질문하신 일곱 가지를<br> 편지로 준비해 두었습니다.</p>'+", "'<p>많은 분들이 가장 많이 물으시는<br>일곱 가지를<br> 편지로 준비해 두었습니다.</p>'+")
s = s.replace('생활관리연구소장 윤정', T.ME).replace('생활관리연구소 윤정', '엔오건강연구소 김윤')
s = s.replace('생활관리연구소', '엔오건강연구소').replace('윤정', '김윤')
s = s.replace('010-5663-5989', T.TEL).replace('01056635989', T.TEL_D).replace('https://enokorea.kr/shop/p/1028', T.BUY)
s = re.sub(r"(?<=SHEET_URL: )'https://script\.google\.com/[^']*'", "''", s)

# 7) 팀 서버 요청 → 이 사이트 Supabase의 같은 함수(12-18 팀 구조 복제)
s = s.replace(OLD_HOST, NEW_HOST).replace(OLD_KEY, NEW_KEY)
for bad in ['윤정', '생활관리', '5663', OLD_HOST, 'script.google', 'enokorea', '25,000', 'enohealth.co.kr/dd', 'enohealth.co.kr/hoechun', 'enohealth.co.kr/cheon']:
    if bad in s: sys.exit('남아 있음: ' + bad + ' …' + s[max(0,s.find(bad)-80):s.find(bad)+40])
s = s.replace('<style>body{margin:0;background:#fff}</style></head>', '<style>body{margin:0;background:#fff}img{max-width:100%;height:auto}</style>\n' + (T.SHIM % dict(host=NEW_HOST, key=NEW_KEY, page='bloodcheck', tel=T.TEL, me=T.ME)) + '</head>', 1)

OUT.write_text(s, encoding='utf-8')
print('만듦:', OUT.relative_to(ROOT), len(s), '글자')
