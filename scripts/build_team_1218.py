"""팀(생활관리연구소) 혈관체크 손님 줄기 전체를 2026-12-18 공개본 그대로 newhealth.kr 에 복제한다.
팀 원본(워드프레스)은 건드리지 않는다. 원본 사본: src/2026-12-18/<페이지>.html (공개 페이지의 본문 칸).

복제본에서만 바꾸는 것
- 이름·서명·번호: 생활관리연구소장 윤정 → 엔오건강연구소장 김부용, 010-5663-5989 → 010-9759-8289
- 윤정의 상담 경험 문장(25,000명 상담…)은 사실이 아니므로 고쳐 쓴다(아래 COPY).
- 팀 서버(ENO2026 Supabase·구글시트) 요청: 주소를 'fe:rpc/' 로 바꾸고, 맨 앞 연결 코드(SHIM)가 받아서
  이 사이트 Supabase(funnel-engine)로 돌리거나(page_result·page_name → fe_letter, 열람 → fe_track) 그냥 막는다.
- 체험 신청: 무통장(윤정 계좌)·상담 예약·enokorea 쇼핑몰 → ① 카드·간편결제(enohealth.co.kr 상품 1046) ② 전화 010-9759-8289
- 링크: 팀 편지·체험 주소 → 이 사이트 주소(/letters/<키>/, /cheon-trial/, /hoechun-trial/)
- 미리보기: 주소 끝 ?demo=1 → 예시 손님(홍길동), 서버 전송 0.

실행: python3 scripts/build_team_1218.py
"""
import pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/2026-12-18'
NEW_HOST = 'https://azbhmzpdkvmzpbgelazb.supabase.co'
NEW_KEY = 'sb_publishable_KxAv708iY7DByNode7jxEA_PSWtuRkf'   # 공개용 키(브라우저에 들어가는 값)
OLD_HOST = 'https://oywtjmrsokrunbaozyav.supabase.co'
OLD_KEY = 'sb_publishable_jHYWQrEuT7Ib0JIoAcczYA_cwDY7DAJ'
ME = '엔오건강연구소장 김부용'
TEL, TEL_D = '010-9759-8289', '01097598289'
BUY = 'https://enohealth.co.kr/checkout/?add-to-cart=1046'

# 키, 원본, 나갈 곳, 제목, 종류(letter = 편지지 편지 / hm = 체험 상자 붙은 혈맥 편지 / trial = 체험 페이지)
PAGES = [
    ('dd0', 'dd0', 'letters/dd0', '편지 일곱 통을 드리는 까닭', 'letter'),
    ('care-d0', 'care-d0', 'letters/care-d0', '혈관체크 결과 편지', 'letter'),
    ('dd1', 'dd1', 'letters/dd1', '혈압약, 언제까지', 'letter'),
    ('dd2', 'dd2', 'letters/dd2', '혈압, 왜 날마다 다를까', 'letter'),
    ('dd3', 'dd3', 'letters/dd3', '인삼은 알아도 단삼은', 'letter'),
    ('dd4', 'dd4', 'letters/dd4', '혈압 수치가 좋으면 혈관도', 'letter'),
    ('dd5', 'dd5', 'letters/dd5', '맥압도 보시나요', 'letter'),
    ('dd6', 'dd6', 'letters/dd6', '콜레스테롤·혈당은 왜', 'letter'),
    ('dd7', 'dd7', 'letters/dd7', '마지막 편지', 'letter'),
    ('hm-tvlast', 'hm-tvlast', 'letters/hm-tvlast', '혈압약이 있어도 마음이 놓이지 않을 때', 'hm'),
    ('hm-ltr2', 'hm-ltr2', 'letters/hm-ltr2', '약을 먹어도 혈압이 들쭉날쭉한 이유', 'hm'),
    ('hm-ltr3', 'hm-ltr3', 'letters/hm-ltr3', '이미 드시는 건강식품이 있다면', 'hm'),
    ('cheon-trial', 'cheon-trial', 'cheon-trial', '혈맥 세트 5일 체험', 'trial'),
    ('hoechun-trial', 'hoechun-trial', 'hoechun-trial', '혈관 회춘 5일 체험', 'trial'),
]

# 윤정의 상담 경험을 전제로 한 문장 → 사실인 문장 (페이지마다 정확히 한 번씩)
# 혈맥 편지 2·3(hm-ltr2·3)의 어르신·여사님 이야기는 윤정이 상담한 실제 손님이라 김부용 이름으로는 쓸 수 없다
# → 이야기 틀은 남기고 '상담' 대목만 사실로 고침. 문자 단계는 로터스 문구 승인 전까지 켜지 않는다.
COPY = {
  'dd0': [('그래서 25,000명을 상담하며 가장 많이 질문하신 것 일곱 가지를 편지로 썼습니다.',
           '그래서 많은 분들이 가장 많이 물으시는 것 일곱 가지를 편지로 썼습니다.')],
  'dd1': [('<p>저는 <b>25,000명이 넘는 분들</b>을 상담하며 이 질문을 가장 많이 들었습니다.<br>오늘은 돌려 말하지 않겠습니다.</p>',
           '<p>혈압약을 드시는 분들이 가장 많이 물으시는 질문입니다.<br>오늘은 돌려 말하지 않겠습니다.</p>')],
  'care-d0': 'CARE_D0',   # 아래 care_d0() 에서
  'hm-ltr2': [('<p>상담을 하던 중, 어르신이 지나가듯 하신 말씀입니다.<br>그래서 경동맥 이야기를 해 드렸습니다.</p>',
               '<p>어르신이 지나가듯 하신 말씀입니다.<br>그 까닭은 경동맥에 있습니다.</p>')],
  'hm-ltr3': [('<br>상담을 하다 보면 이 걱정을 정말 많이 듣습니다.', '<br>이 걱정을 하지 않는 분은 드뭅니다.'),
              ('그런데도 혈압이 생각만큼 잡히지 않아, 저에게 상담을 청하셨습니다.', '그런데도 혈압이 생각만큼 잡히지 않았습니다.'),
              ('<h2>여사님께 드린 설명</h2>', '<h2>먹은 것이 몸에 닿기까지</h2>'),
              ('<p>저는 여사님께 이렇게 말씀드렸습니다.<br>건강식품은', '<p>건강식품은')],
}

# ---------- 맨 앞 연결 코드: 팀 서버 요청(fe:rpc/…)을 받아 이 사이트로 돌리거나 막는다 ----------
SHIM = r"""<script>
/* ===== funnel-engine 연결 (2026-12-18) — 팀 서버로는 아무것도 보내지 않는다 ===== */
(function(){
  var H='%(host)s/rest/v1/rpc/', K='%(key)s', PG='%(page)s', TEL='%(tel)s', ME='%(me)s';
  var q=new URLSearchParams(location.search), DEMO=q.get('demo')==='1';
  if(DEMO&&!q.get('t')){ q.set('t','demo000000'); try{ history.replaceState(null,'',location.pathname+'?'+q.toString()+location.hash); }catch(e){} }
  var T=q.get('t'); if(!T||!/^[0-9a-f]{10}$/.test(T)) T=(DEMO?'demo000000':null);
  window.FE={page:PG,t:T,demo:DEMO,sent:[]};
  var of=window.fetch?window.fetch.bind(window):null;
  function J(v){ return Promise.resolve(new Response(JSON.stringify(v),{status:200,headers:{'Content-Type':'application/json'}})); }
  function call(fn,b){
    if(DEMO||!of){ window.FE.sent.push({fn:fn,body:b}); return Promise.resolve(null); }
    return of(H+fn,{method:'POST',keepalive:true,headers:{'apikey':K,'Authorization':'Bearer '+K,'Content-Type':'application/json'},body:JSON.stringify(b)})
      .then(function(r){ return r.status===204?null:r.json(); });
  }
  var A=['손발 차가움','손발 저림','다리 쥐','다리 부종','목·어깨 뻣뻣','오후 멍함','숨참·피로','단어 막힘'];
  var B=['50세 이상','혈압 높다는 말 들음','콜레스테롤 높다는 말 들음','혈당 높다는 말 들음','흡연','운동 부족','짜고 기름진 식사','수면 부족·스트레스','가족력(혈압·심장·뇌혈관)'];
  var DEMO_X={ok:true,name:'홍길동',score_flow:45,score_vessel:70,bp_med:true,
    answers:{A:['가끔','없음','자주','없음','자주','없음','',''],B:['예','예','예','아니오','아니오','예','','','아니오']}};
  var memo=null;
  function letter(){ if(DEMO) return Promise.resolve(DEMO_X); if(!T) return Promise.resolve({ok:false});
    return memo||(memo=call('fe_letter',{p_t:T,p_key:PG}).catch(function(){ return {ok:false}; })); }
  function shape(x){   /* fe_letter 답 → 팀 page_result 모양 */
    if(!x||!x.ok) return {ok:false};
    var an=x.answers||{}, sym=[], cond=[];
    (an.A||[]).forEach(function(v,i){ if((v==='자주'||v==='가끔')&&A[i]) sym.push({n:A[i],v:v}); });
    (an.B||[]).forEach(function(v,i){ if(v==='예'&&B[i]) cond.push(B[i]); });
    return {ok:true,name:x.name||'',lid:'',check:'완료',a:x.score_flow,b:x.score_vessel,type:x.type||'',
      bpMed:x.bp_med===true?'예':x.bp_med===false?'아니오':'',bpMon:'',trial:'',sym:sym,cond:cond,page:'bloodcheck',tm:ME,tel:TEL};
  }
  function track(type,data){ if(T&&!DEMO) call('fe_track',{p_t:T,p_page:PG,p_type:type,p_data:data||{}}).catch(function(){}); }
  window.FE.track=track;
  if(of) window.fetch=function(u,o){
    var s=(typeof u==='string')?u:(u&&u.url)||'';
    if(s.indexOf('fe:')!==0) return of.apply(window,arguments);
    if(s.indexOf('fe:rpc/')!==0) return J(null);   /* fe:fn/… = 팀 상담·전화 요청 창구 → 막음 */
    var fn=s.slice(7), b={}; try{ b=JSON.parse((o&&o.body)||'{}'); }catch(e){}
    if(fn==='page_result') return letter().then(function(x){ return J(shape(x)); });
    if(fn==='page_name') return letter().then(function(x){ return J(x&&x.ok?x.name:null); });
    if(fn==='ab_assign') return J('a');
    if(fn==='log_page_event'){ var ev=String(b.p_event||'');
      if(ev==='open') track('view',{}); else if(/^cta/.test(ev)) track('click',{ev:ev.slice(0,30)}); return J(null); }
    return J(null);   /* page_tm·page_bank·momse_lookup·contact_to_customer·log_funnel_step 등: 이 사이트에 없음 → 빈 답 */
  };
  if(navigator.sendBeacon){ var sb=navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon=function(u){ if(String(u||'').indexOf('fe:')===0) return true; return sb.apply(navigator,arguments); }; }
  track('view',{});
  /* 체험 페이지로 가는 링크에 손님 코드·편지 이름을 붙인다(열람·신청 기록용) */
  function link(){ Array.prototype.forEach.call(document.querySelectorAll('a[href^="/cheon-trial/"],a[href^="/hoechun-trial/"],a[href^="/letters/"]'),function(a){
      if(a.getAttribute('data-fe')) return; a.setAttribute('data-fe','1');
      var h=a.getAttribute('href'), i=h.indexOf('#'), hash=i>=0?h.slice(i):'', p=i>=0?h.slice(0,i):h;
      var add=(/trial/.test(p)?'from='+encodeURIComponent(PG):'')+(T&&!DEMO?(/trial/.test(p)?'&':'')+'t='+T:'')+(DEMO?(/trial/.test(p)||T?'&':'')+'demo=1':'');
      if(add) a.setAttribute('href',p+(p.indexOf('?')>=0?'&':'?')+add.replace(/^&/,'')+hash); }); }
  document.addEventListener('DOMContentLoaded',link); window.addEventListener('load',link);
  document.addEventListener('click',function(e){ var a=e.target.closest&&e.target.closest('a'); if(!a) return; var h=a.getAttribute('href')||'';
    if(/add-to-cart/.test(h)){ track('click',{a:'buy'}); if(DEMO){ e.preventDefault(); alert('미리보기라 결제 화면으로 넘어가지 않습니다.'); } }
    else if(/^tel:/.test(h)) track('click',{a:'tel'}); else if(/trial/.test(h)) track('click',{a:'trial'}); link(); },true);
})();
</script>
"""

# ---------- 신청 상자 (편지·혈관체크 결과 공통) ----------
def apply_box(cls, trial_href):
    """cls: '' (편지) 또는 'lt-' (혈관체크 결과). 무통장·enokorea → 카드 결제 + 체험 안내."""
    return (f'<div class="{cls}ap3"><p class="{cls}ap3-t">체험 신청하는 법</p>'
            f'<a class="{"lt-hbtn" if cls else "hbtn cta"}" href="{BUY}"><span class="no">1</span><span class="tx">카드·간편결제로<br>바로 신청하기 <span class="{"mp-fg" if cls else "fg"}" aria-hidden="true">👆</span><span class="tap">누르시면 결제 화면으로 넘어갑니다</span></span></a>'
            f'<a class="{"lt-hbtn" if cls else "hbtn"} b2" href="{trial_href}"><span class="no">2</span><span class="tx">체험 안내 자세히 보기 <span class="{"mp-fg" if cls else "fg"}" aria-hidden="true">👆</span><span class="tap">눌러 주세요</span></span></a></div>')

def ask_box(cls):
    sub = 'sub' if cls else ''
    sp = (lambda t: f'<span class="sub">{t}</span>') if cls else (lambda t: f'<span>{t}</span>')
    return (f'<div class="{"lt-ask" if cls else "askbox"}"><p class="t">5일 동안 무엇을 받고, 어떻게 재 보는지 김부용에게 먼저 물어보시고 신청하셔도 됩니다</p>'
            '<p class="q2">“5일 체험은 무엇이 오고, 혈압은 언제 재 보면 돼요?” 이렇게 물어보시면 됩니다.</p>'
            f'<a class="gbtn" href="tel:{TEL_D}">📞 상담 먼저 해보기 <span class="{"mp-fg" if cls else "fg"}" aria-hidden="true">👆</span>{sp(ME)}{sp(TEL)}</a></div>')

# 체험 페이지·혈맥 편지의 신청 칸(#ct-form): 팀 신청 본체 스크립트 대신
TRIAL_JS = r"""<script>
/* ===== funnel-engine 체험 신청 칸 (2026-12-18) ===== */
(function(){
  function go(){
    var f=document.getElementById('ct-form'); if(!f||f.getAttribute('data-fe')) return; f.setAttribute('data-fe','1');
    f.innerHTML='<div class="ct-ap3"><p class="ct-ap3-t">체험 신청하는 법</p>'+
      '<a class="ct-hbtn" data-a="buy" href="%(buy)s"><span class="no">1</span>카드·간편결제로 바로 신청하기 →<span class="tap">누르시면 결제 화면으로 넘어갑니다</span></a>'+
      '<a class="ct-hbtn b2" data-a="tel" href="tel:%(tel_d)s"><span class="no">2</span>전화로 신청하기 📞<span class="tap">%(me)s %(tel)s</span></a>'+
      '<p class="ct-small" style="margin:0">23,000원 · 무료배송. 장태순 박사 온라인 특강 초대 안내는 발송 후 따로 드립니다.</p></div>';
    var c=document.getElementById('hc-consult'); if(c) c.innerHTML='';
    var hi=document.getElementById('ct-hi'), FE=window.FE||{};
    if(FE.demo){ if(hi) hi.textContent='홍길동 님,'; }
    else if(FE.t) fetch('fe:rpc/page_name',{method:'POST',body:JSON.stringify({p_t:FE.t})}).then(function(r){return r.json();}).then(function(n){ if(n&&hi) hi.textContent=n+' 님,'; }).catch(function(){});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',go); else go();
})();
</script>
"""

def build(key, srcname, outdir, title, kind):
    s = (SRC / f'{srcname}.html').read_text(encoding='utf-8')

    def rep(old, new, count=1):
        nonlocal s
        n = s.count(old)
        if n != count: sys.exit(f'[{key}] 바꿀 곳 개수({n}≠{count}): {old[:70]}')
        s = s.replace(old, new)
    def rep_re(pat, new, count=1):
        nonlocal s
        s2, n = re.subn(pat, new, s, flags=re.S)
        if n != count: sys.exit(f'[{key}] 정규식 {n}곳(≠{count}): {pat[:70]}')
        s = s2
    def drop_script(marker):
        nonlocal s
        pat = r'<script[^>]*>(?:(?!</script>).)*?' + re.escape(marker) + r'.*?</script>'
        s2, n = re.subn(pat, '', s, count=1, flags=re.S)
        if n != 1: sys.exit(f'[{key}] 스크립트 못 찾음: {marker}')
        s = s2

    # 1) 주석 빼기(팀 메모·옛 파일 이름·윤정 언급) — HTML 주석, 스크립트 안 /* */ 주석
    s = re.sub(r'<!--.*?-->', '', s, flags=re.S)
    s = re.sub(r'(?<![:\'"])/\*.*?\*/', '', s, flags=re.S)

    # 2) 신청 상자
    if kind == 'letter':
        rep_re(r'<div class="ap3">.*?</div>\s*<div class="askbox">.*?</div>',
               apply_box('', '/cheon-trial/') + '\n  ' + ask_box(''))
    else:   # hm·trial: 팀 신청 본체(무통장·상담 예약·전화 받기) 스크립트 → TRIAL_JS
        drop_script('SHEET_URL')
        s = s + '\n' + (TRIAL_JS % dict(buy=BUY, tel=TEL, tel_d=TEL_D, me=ME))
        if "q.get('hce')" in s:
            drop_script("q.get('hce')")   # 팀 혈관체크 안에 끼워 보기(창 높이 알림) — 이 사이트엔 없음

    # 3) 사실인 문장으로
    if key == 'care-d0':
        rep('  <p class="ck">그동안 <b>25,000명이 넘는 분들</b>을 상담해 왔습니다.</p>\n', '')
        rep('<p class="ck">상담을 하다 보니, 혈압약을 드시면서도 마음 한편에 <b>불안과 궁금증</b>을 안고 계신 분들이 참 많았습니다.',
            '<p class="ck">혈관체크에 답해 주신 것을 한 줄 한 줄 읽다 보면, 혈압약을 드시면서도 마음 한편에 <b>불안과 궁금증</b>을 안고 계신 분들이 참 많습니다.')
        rep('<p class="ck">상담을 하면서 가장 많이 듣는 말씀이 있습니다.</p>', '<p class="ck">혈압약을 드시는 분들이 흔히 이렇게 생각하십니다.</p>')
        rep_re(r"'<p>그동안 <b>25,000명이 넘는 분들</b>을 상담해 왔습니다\. 이런 불편을 자식에게도, 친구에게도 시원하게 말하지 못하고 혼자 견디시는 분이 참 많았습니다\. '\+n2\+'도 그러셨을지 모르겠습니다\. 이제는 저에게 편히 말씀하셔도 됩니다\.</p>'\+", '')
        s = s.replace('결과 상담을 맡은', '결과를 보내 드린')
    else:
        for old, new in COPY.get(key, []):
            rep(old, new)

    # 4) 이름·번호·쇼핑몰
    s = s.replace('생활관리연구소장 윤정', ME).replace('생활관리연구소 윤정', '엔오건강연구소 김부용')
    s = s.replace('생활관리연구소', '엔오건강연구소').replace('윤정', '김부용')
    s = s.replace('010-5663-5989', TEL).replace('01056635989', TEL_D)
    s = s.replace('https://enokorea.kr/shop/p/1028', BUY)

    # 5) 링크: 팀 편지·체험 → 이 사이트
    s = re.sub(r'https://enohealth\.co\.kr/(dd[0-7]|care-d0|hm-tvlast|hm-ltr2|hm-ltr3)/', r'/letters/\1/', s)
    s = s.replace('https://enohealth.co.kr/care-d3/', '/letters/d3/')
    s = s.replace('https://enohealth.co.kr/cheon-trial/', '/cheon-trial/').replace('https://enohealth.co.kr/hoechun-trial/', '/hoechun-trial/')

    # 6) 팀 서버: 구글시트 끊기, Supabase 요청은 연결 코드로
    s = re.sub(r"SHEET_URL(\s*[:=]\s*)'https://script\.google\.com/[^']*'", r"SHEET_URL\1''", s)
    s = s.replace(OLD_HOST + '/rest/v1/rpc/', 'fe:rpc/').replace(OLD_HOST + '/functions/v1/', 'fe:fn/').replace(OLD_KEY, '')

    # 남으면 안 되는 것
    for bad in ['윤정', '생활관리', '5663', 'oywtjmrsokrunbaozyav', 'script.google', 'enokorea', '25,000',
                '상담을 하', '상담하며', '상담하면서', '상담을 청', 'enohealth.co.kr/dd', 'enohealth.co.kr/cheon', 'enohealth.co.kr/hoechun']:
        if bad in s: sys.exit(f'[{key}] 남아 있음: {bad}  …{s[max(0,s.find(bad)-80):s.find(bad)+40]!r}')

    shim = SHIM % dict(host=NEW_HOST, key=NEW_KEY, page=key, tel=TEL, me=ME)
    bg = '#f4ede2' if kind == 'letter' else '#fff'
    html = ('<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<meta name="robots" content="noindex"><title>{title}</title>'
            f'<style>body{{margin:0;background:{bg}}}img{{max-width:100%;height:auto}}</style>\n' + shim + '</head><body>\n' + s.strip() + '\n</body></html>\n')
    out = ROOT / 'site' / outdir / 'index.html'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')
    return out, len(html)

if __name__ == '__main__':
    only = sys.argv[1:]
    for k, src, od, t, kind in PAGES:
        if only and k not in only: continue
        out, n = build(k, src, od, t, kind)
        print(f'{k:14s} → {out.relative_to(ROOT)}  {n:,} 글자')
