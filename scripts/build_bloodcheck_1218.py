"""팀 혈관체크(/bloodcheck/, 2026-12-18 공개본)를 newhealth.kr/bloodcheck/ 에 복제한다. (12-09판은 build_bloodcheck.py)
- 이름·서명: 엔오건강연구소장 김부용(편지와 같음), 번호 010-9759-8289. 결과 밑 체험 상자 = 카드 결제 + 체험 안내, 편지 목록 = /letters/dd0/.
- 팀 서버(ENO2026·구글시트·카카오)로는 아무것도 보내지 않는다. 새 프로젝트 RPC 두 개만 쓴다.
- 주소 끝에 ?fe_test=1 을 붙이면 서버 전송을 막고 콘솔·window.__feSent 에만 남긴다(시험용).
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

FE = r"""
/* ===== funnel-engine 연결 (2026-12-09) ===== */
var FE={URL:'%s/rest/v1/rpc/',KEY:'%s',PRODUCT:'eno-hyeolmaek',PAGE:'bloodcheck',TEST:/[?&]fe_test=1/.test(location.search)};
function feRpc(fn,body){
  if(FE.TEST){ try{ console.log('[시험: 서버 전송 막음]',fn,body); }catch(e){} window.__feSent=(window.__feSent||[]).concat([{fn:fn,body:body}]); return Promise.resolve({ok:true,test:true}); }
  return fetch(FE.URL+fn,{method:'POST',keepalive:true,headers:{'apikey':FE.KEY,'Authorization':'Bearer '+FE.KEY,'Content-Type':'application/json'},body:JSON.stringify(body)})
    .then(function(r){ return r.status===204?null:r.json(); });
}
function feUtm(){   /* 광고 경로: 처음 들어온 주소의 utm 을 이 창 동안 기억 */
  var q=new URLSearchParams(location.search), o={};
  ['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].forEach(function(k){
    var v=q.get(k); try{ if(v) sessionStorage.setItem('fe_'+k,v); else v=sessionStorage.getItem('fe_'+k); }catch(e){}
    if(v) o[k]=String(v).slice(0,100); });
  try{ var r=sessionStorage.getItem('fe_ref'); if(r==null){ r=document.referrer||''; sessionStorage.setItem('fe_ref',r); } if(r) o.referrer=r.slice(0,300); }catch(e){}
  return o;
}
function feAnon(){   /* 이름 모르는 방문 번호(기기마다 하나) */
  var mk=function(){ var c='abcdefghijklmnopqrstuvwxyz0123456789',x=''; for(var j=0;j<20;j++) x+=c.charAt(Math.floor(Math.random()*36)); return x; };
  try{ var a=localStorage.getItem('fe_anon'); if(!a){ a=mk(); localStorage.setItem('fe_anon',a); } return a; }catch(e){ return window.__feAnon||(window.__feAnon=mk()); }
}
feUtm();
/* ========================================== */
""" % (NEW_HOST, NEW_KEY)

# 1) 단독 페이지 껍데기
s = ('<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8">'
     '<meta name="viewport" content="width=device-width,initial-scale=1">'
     '<meta name="robots" content="noindex"><title>혈관체크</title>'
     '<style>body{margin:0;background:#fff}</style></head><body>\n' + s + '\n</body></html>\n')

# 2) 연결 코드 넣기
rep('<script>\n(function(){\n', '<script>\n(function(){\n' + FE)

# 3) 구글시트 끊기
rep_re(r"SHEET_URL: '[^']*'", "SHEET_URL: ''")

# 4) 결과 저장 → fe_submit_check
rep_re(r"function send\(name,phone,method\)\{.*?\n\}\nfunction done\(",
"""function send(name,phone,method){
  var r=score();
  try{ if(window.gtag) gtag('event','generate_lead',{method:method}); if(window.fbq) fbq('track','Lead'); }catch(e){}
  var p=feUtm();
  p.product=FE.PRODUCT; p.page=FE.PAGE; p.name=name; p.phone=phone; p.method=method;
  p.consent=!!S.consent.h; p.marketing=true;   /* 결과를 받으면 상담·혜택 안내 동의(화면 문구 그대로) */
  p.score_a=r.a; p.score_b=r.b; p.type=r.type; p.bp_med=r.bpMed; p.anon_id=feAnon();
  p.answers={A:r.aa,B:r.bb,age_band:(S.ans[9]!==undefined?AGE_TXT[S.ans[9]]:'')};
  feRpc('fe_submit_check',{p:p}).then(function(j){ if(j&&j.lead) S.feLead=j.lead; }).catch(function(){});
}
function done(""")

# 5) 이탈 기록 → fe_log_event
rep_re(r"  fetch\('https://oywtjmrsokrunbaozyav\.supabase\.co/rest/v1/rpc/log_funnel_step'.*?\.catch\(function\(\)\{\}\);\n",
"""  feRpc('fe_log_event',{p_anon_id:feAnon(),p_page:FE.PAGE,p_type:'step',p_data:{k:k,src:window.__vcSrc,dev:/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)?'m':'d'}}).catch(function(){});
""")

# 6) 팀 손님번호·결과코드·명단코드·중간저장 끄기 (아직 이 사이트에 없는 기능)
rep('function bcPartialSave(){ try{', 'function bcPartialSave(){ return; try{')
rep("var lid=qs.get('lid'), lead=null;", "var lid=null, lead=null;")
rep("var tk=qs.get('t');", "var tk=null;")
rep("var cc=qs.get('c');", "var cc=null;")

# 6-2) 결과 밑 팀 회춘 체험 페이지(enohealth.co.kr) 끼워 넣기 끄기 — 체험·주문은 4단계에서 이 사이트 것으로
rep("S.hcOn=HCON;", "S.hcOn=false;")

# 6-3) 윤정 관련 정보 → 김부용 (2026-12-18, 편지와 같은 이름)
#   - 결과 화면 '한 번 눌러 신청(상담사 전화)'은 그대로 끔
rep("if(v==='n'&&!(S.lead&&S.lead.lid)) v='g';", "v='g';   /* funnel-engine: 한 번 눌러 신청(상담사 전화)은 끔 */")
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
s = s.replace('생활관리연구소장 윤정', T.ME).replace('생활관리연구소 윤정', '엔오건강연구소 김부용')
s = s.replace('생활관리연구소', '엔오건강연구소').replace('윤정', '김부용')
s = s.replace('010-5663-5989', T.TEL).replace('01056635989', T.TEL_D).replace('https://enokorea.kr/shop/p/1028', T.BUY)
s = re.sub(r"(?<=SHEET_URL: )'https://script\.google\.com/[^']*'", "''", s)

# 7) 남은 팀 서버 요청은 연결 코드(SHIM)로 받아 막거나 돌린다
s = s.replace(OLD_HOST + '/rest/v1/rpc/', 'fe:rpc/').replace(OLD_HOST + '/functions/v1/', 'fe:fn/').replace(OLD_KEY, '')
for bad in ['윤정', '생활관리', '5663', OLD_HOST, 'script.google', 'enokorea', '25,000', 'enohealth.co.kr/dd', 'enohealth.co.kr/hoechun', 'enohealth.co.kr/cheon']:
    if bad in s: sys.exit('남아 있음: ' + bad + ' …' + s[max(0,s.find(bad)-80):s.find(bad)+40])
s = s.replace('<style>body{margin:0;background:#fff}</style></head>', '<style>body{margin:0;background:#fff}img{max-width:100%;height:auto}</style>\n' + (T.SHIM % dict(host=NEW_HOST, key=NEW_KEY, page='bloodcheck', tel=T.TEL, me=T.ME)) + '</head>', 1)

OUT.write_text(s, encoding='utf-8')
print('만듦:', OUT.relative_to(ROOT), len(s), '글자')
