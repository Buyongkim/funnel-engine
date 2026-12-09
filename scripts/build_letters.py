"""eno-crm 상담사 편지 9통(WPCode, 2026-12-08 공개본)을 newhealth.kr 개인 편지로 바꾼다.
- 서명: 엔오건강연구소장 김부용 (2026-12-09 로터스 결정). 윤정·생활관리연구소·윤정 번호는 모두 뺀다.
- 윤정의 상담 경험을 전제로 한 문장(25,000명 상담·상담하면서 알게 된…)은 사실이 아니므로 고쳐 쓴다.
- 데이터: 팀 page_result 대신 funnel-engine fe_letter(토큰, 편지 키). 읽기 기록 스크립트(팀 log_page_event)는 뺀다.
- 체험 버튼: /trial/ (4단계에서 만든다).
- 미리보기: 주소 끝 ?demo=1 → 예시 손님(홍길동)으로 보여 주고 서버에는 아무것도 보내지 않는다.
실행: python3 scripts/build_letters.py  →  site/letters/<키>/index.html
"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = ROOT / 'letters_src'
NEW_HOST = 'https://azbhmzpdkvmzpbgelazb.supabase.co'
NEW_KEY = 'sb_publishable_KxAv708iY7DByNode7jxEA_PSWtuRkf'
ME = '엔오건강연구소장 김부용'
TEL, TEL_D = '010-9759-8289', '01097598289'
LETTERS = [  # 키, 원본(WPCode), 제목
    ('d0', 504, '혈관체크 결과와 첫 편지'), ('d1', 507, '몸이 보내는 신호'), ('d2', 512, '혈관, 아프지 않아도'),
    ('3go', 790, '3고 한 번에'), ('d3', 515, '혈관과 단삼의 비밀'), ('d4', 544, '가는 혈관 이야기'),
    ('d5', 550, '영양제가 그때뿐인 이유'), ('d6', 554, '가글과 산화질소'), ('d7', 557, '마지막 편지'),
]

FE = r"""<script>
/* ===== funnel-engine 편지 연결 (2026-12-09) ===== */
var FE={URL:'%s/rest/v1/rpc/fe_letter',KEY:'%s',LETTER:'%s',DEMO:/[?&]demo=1/.test(location.search)};
var FE_A=['손발 차가움','손발 저림','다리 쥐','다리 부종','목·어깨 뻣뻣','오후 멍함','숨참·피로','단어 막힘'];
var FE_B=['50세 이상','혈압 높다는 말 들음','콜레스테롤 높다는 말 들음','혈당 높다는 말 들음','흡연','운동 부족','짜고 기름진 식사','수면 부족·스트레스','가족력(혈압·심장·뇌혈관)'];
function feT(){ if(FE.DEMO) return 'demo000000'; return new URLSearchParams(location.search).get('t'); }
function feShape(x){   /* fe_letter 답 → 팀 편지가 읽던 모양(page_result) */
  if(!x||!x.ok) return {ok:false};
  var an=x.answers||{}, A=an.A||[], B=an.B||[], sym=[], cond=[];
  A.forEach(function(v,i){ if((v==='자주'||v==='가끔')&&FE_A[i]) sym.push({n:FE_A[i],v:v}); });
  B.forEach(function(v,i){ if(v==='예'&&FE_B[i]) cond.push(FE_B[i]); });
  return {ok:true,name:x.name||'',lid:'',page:'bloodcheck',a:x.score_flow,b:x.score_vessel,
    bpMed:x.bp_med===true?'예':x.bp_med===false?'아니오':'',sym:sym,cond:cond};
}
function feLetter(t){
  if(FE.DEMO) return Promise.resolve(feShape({ok:true,name:'홍길동',score_flow:45,score_vessel:70,bp_med:true,
    answers:{A:['가끔','없음','자주','없음','자주','없음','',''],B:['예','예','예','아니오','아니오','예','','','아니오']}}));
  return fetch(FE.URL,{method:'POST',headers:{'apikey':FE.KEY,'Authorization':'Bearer '+FE.KEY,'Content-Type':'application/json'},
    body:JSON.stringify({p_t:t,p_key:FE.LETTER})}).then(function(r){return r.json();}).then(feShape);
}
/* 체험 버튼에 손님 토큰·편지 키를 붙여 /trial/ 로 (열람·신청 기록용) */
document.addEventListener('DOMContentLoaded',function(){ var t=feT(); if(FE.DEMO) t=null;
  var qs='?from='+encodeURIComponent(FE.LETTER)+(t&&/^[0-9a-f]{10}$/.test(t)?'&t='+t:'')+(FE.DEMO?'&demo=1':'');
  Array.prototype.forEach.call(document.querySelectorAll('a[href^="/trial/"]'),function(a){ a.setAttribute('href','/trial/'+qs); }); });
/* ============================================= */
</script>
"""

# 상담 경험 문장 → 사실인 문장 (편지마다 정확히 한 번씩 있어야 함)
COPY = {
  'd0': [
    ('  <p class="ck">그동안 <b>25,000명이 넘는 분들</b>을 상담해 왔습니다.</p>\n', ''),
    ('<p class="ck">상담을 하다 보니, 혈압약을 드시면서도 마음 한편에 <b>불안과 궁금증</b>을 안고 계신 분들이 참 많았습니다.<br>진료 시간은 짧고, 이미 처방을 받은 자리에서 더 여쭤보는 게 왠지 실례 같아서, 병원이나 약국에 속 시원히 묻지 못하셨다고들 하셨습니다.<br>그런데 저와 이야기를 나누시면서, 그동안 마음에 담아 두셨던 이야기를 조금씩 꺼내 주셨습니다.</p>',
     '<p class="ck">혈관체크에 답해 주신 것을 한 줄 한 줄 읽다 보면, 혈압약을 드시면서도 마음 한편에 <b>불안과 궁금증</b>을 안고 계신 분들이 참 많습니다.<br>진료 시간은 짧고, 이미 처방을 받은 자리에서 더 여쭤보는 게 왠지 실례 같아서, 병원이나 약국에 속 시원히 묻지 못하시지요.</p>'),
    ('그 대화 속에서 제가 듣고 알게 된 것을', '그래서 제가 알게 된 것을'),
    ('<p class="ck">상담을 하면서 가장 많이 듣는 말씀이 있습니다.</p>', '<p class="ck">혈압약을 드시는 분들이 흔히 이렇게 생각하십니다.</p>'),
    ('그런데 정작 이야기를 나눠 보면, 여전히', '그런데 정작 혈관체크 답을 보면, 여전히'),
    # 2026-12-09 로터스 "D0 문장 바꿔 줘": 작업지침 — '꼭 필요한 약입니다. 다만'은 쓰지 않는다
    ('<p>혈압약은 꼭 필요한 약입니다.<br>다만 약이 맡은 일은 <b>수치를 조절하는 것</b>이고, 이 두 원인은 따로 살펴야 합니다.',
     '<p>혈압약이 맡은 일은 <b>수치를 조절하는 것</b>입니다.<br>이 두 원인은 따로 살펴야 합니다.'),
  ],
  'd1': [('<p>상담을 하다 보면, 이런 불편을 말씀하시면서 꼭 덧붙이시는 말이 있습니다.</p>', '<p>이런 불편이 있는 분들이 흔히 덧붙이시는 말이 있습니다.</p>')],
  '3go': [('<p>상담하면서 찾아본 자료들이', '<p>그동안 찾아본 자료들이')],
  'd4': [('<br>그런데 상담을 하면서, 그보다 먼저 조용히 찾아오는 일들이 있다는 것을 알게 되었습니다.', '<br>그런데 그보다 먼저 조용히 찾아오는 일들이 있습니다.')],
  'd5': [('<h2>상담하며 알게 된 두 가지 오해</h2>', '<h2>많은 분들이 하시는 두 가지 오해</h2>'),
         ('<p>상담을 하면서, 많은 분들이 여기서 두 가지를 오해하고 계시다는 것을 알게 되었습니다.</p>', '<p>많은 분들이 여기서 두 가지를 오해하고 계십니다.</p>')],
  'd6': [('<br>그런데 상담을 하다 보면, 산화질소를 두고 이런 말씀을 자주 듣습니다.', '<br>그런데 산화질소를 두고 흔히 이렇게들 생각하십니다.'),
         ('<h2>상담하며 자주 듣는 세 가지 오해</h2>', '<h2>산화질소를 두고 흔히 하는 세 가지 오해</h2>')],
}

def build(key, num, title):
    s = (SRC / f'{key}_eno-{num}_2026-12-08.html').read_text(encoding='utf-8')
    def rep(old, new, count=None):
        nonlocal s
        n = s.count(old)
        if (count is not None and n != count) or n == 0:
            sys.exit(f'[{key}] 바꿀 곳 개수({n}): {old[:70]}')
        s = s.replace(old, new)
    def rep_re(pat, new, count=1):
        nonlocal s
        s2, n = re.subn(pat, new, s, flags=re.S)
        if n != count: sys.exit(f'[{key}] 정규식 {n}곳: {pat[:70]}')
        s = s2

    # 1) 주석 빼기 (팀 메모·옛 파일 이름) — HTML 주석, 스크립트 안 /* */ 주석
    s = re.sub(r'<!--.*?-->', '', s, flags=re.S)
    s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
    # 2) 팀 읽기 기록 스크립트 통째로 빼기 (fe_letter가 열람을 남김)
    rep_re(r'<script>(?:(?!</script>).)*?log_page_event.*?</script>', '')
    # 3) 상담사(page_tm) 대신 바로 내 이름
    rep_re(r'fetch\(SB,\{.*?\.catch\(tmEnd\);', 'TM=1; tmShow(); tmEnd();')
    rep_re(r"var SB='https://oywtjmrsokrunbaozyav\.supabase\.co/rest/v1/rpc/page_tm', SB_KEY='[^']*';", '')
    rep_re(r"var SHEET_URL='[^']*';", '')
    # 4) 손님 정보: page_result → fe_letter
    rep_re(r"fetch\('https://oywtjmrsokrunbaozyav\.supabase\.co/rest/v1/rpc/page_result',\{.*?JSON\.stringify\(\{p_t:t\}\)\}\)\.then\(function\(r\)\{return r\.json\(\);\}\)", 'feLetter(t)')
    rep("var t=new URLSearchParams(location.search).get('t');", 'var t=feT();', 1)
    # 5) 이름·서명·번호
    if key == 'd0':
        rep("'<p>그동안 <b>25,000명이 넘는 분들</b>을 상담해 왔습니다. 이런 불편을 자식에게도, 친구에게도 시원하게 말하지 못하고 혼자 견디시는 분이 참 많았습니다. '+n2+'도 그러셨을지 모르겠습니다. 이제는 저에게 편히 말씀하셔도 됩니다.</p>'+", '', 1)
        rep("<br>엔오건강 '+ME+'입니다.", "<br>'+ME+'입니다.", 1)
    rep('엔오건강 <b>생활관리연구소장 윤정</b>', f'<b>{ME}</b>')
    rep('엔오건강 생활관리연구소장 윤정', ME)
    rep('생활관리연구소장 윤정', ME)
    s = s.replace('결과 상담을 맡은', '결과를 보내 드린')
    s = s.replace('010-5663-5989', TEL).replace('01056635989', TEL_D)
    for old, new in COPY.get(key, []):
        rep(old, new, 1)
    # 6) 체험 뒤 상담 전화 줄: 상담사가 없으니 뺀다
    s, n = re.subn(r'\s*<li>체험 뒤에는 결과를 함께 보는 전화를.*?</li>', '', s, flags=re.S)
    if n != 1: sys.exit(f'[{key}] 체험 뒤 전화 줄 {n}곳')
    # 7) 체험 버튼
    s = s.replace('https://enohealth.co.kr/cheon-trial/', '/trial/')

    # 남으면 안 되는 것
    for bad in ['윤정', '생활관리', '5663', 'oywtjmrsokrunbaozyav', 'script.google', 'cheon-trial', '25,000', '상담을 하', '상담하며', '상담하면서', 'page_tm', 'page_result']:
        if bad in s: sys.exit(f'[{key}] 남아 있음: {bad}')

    html = ('<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<meta name="robots" content="noindex"><title>{title}</title>'
            '<style>body{margin:0;background:#f4ede2}</style></head><body>\n'
            + (FE % (NEW_HOST, NEW_KEY, key)) + s.strip() + '\n</body></html>\n')
    out = ROOT / 'site/letters' / key / 'index.html'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')
    return out, html.count('상담'), html.count('엔오건강')

for k, n, t in LETTERS:
    out, c1, c2 = build(k, n, t)
    print(f'{k}: {out.relative_to(ROOT)}  (남은 "상담" {c1} · "엔오건강" {c2})')
