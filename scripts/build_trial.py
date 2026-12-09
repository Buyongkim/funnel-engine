"""eno-crm 혈관 회춘 체험 페이지(WPCode 1056 v7, 2026-12-09 공개본)를 newhealth.kr/trial/ 로 바꾼다.
- 본문(회춘 글·구성표·더 보기)은 팀과 같다(2026-12-09 로터스 "체험 상자는 팀과 같이").
- 신청: 윤정 전화·무통장·상담 예약·enokorea.kr 쇼핑몰을 모두 빼고, enohealth.co.kr 결제(토스, 상품 1046 '엔오플렉스·천혈단 5일 체험' 23,000원·무료배송) 한 버튼.
- 편지에서 ?t=토큰 으로 오면 이름을 부르고, 열람·버튼을 fe_track 으로 남긴다. ?demo=1 → 홍길동, 서버 전송 0.
실행: python3 scripts/build_trial.py  →  site/trial/index.html
"""
import pathlib, re, sys
ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = ROOT / 'trial_src/trial_eno-1056_v7_2026-12-09.html'
OUT = ROOT / 'site/trial/index.html'
NEW_HOST = 'https://azbhmzpdkvmzpbgelazb.supabase.co'
NEW_KEY = 'sb_publishable_KxAv708iY7DByNode7jxEA_PSWtuRkf'
BUY = 'https://enohealth.co.kr/checkout/?add-to-cart=1046'
s = SRC.read_text(encoding='utf-8')

def drop_script(marker):
    global s
    pat = r'<script>(?:(?!</script>).)*?' + re.escape(marker) + r'.*?</script>'
    s2, n = re.subn(pat, '', s, count=1, flags=re.S)
    if n != 1: sys.exit('스크립트 못 찾음: ' + marker)
    s = s2
def rep(old, new):
    global s
    if s.count(old) != 1: sys.exit(f'바꿀 곳 {s.count(old)}개: {old[:60]}')
    s = s.replace(old, new)

s = re.sub(r'<!--.*?-->', '', s, flags=re.S)
drop_script('clarity("set","trial_ver"')       # 팀 Clarity 표시
drop_script("q.get('hce')")                     # 팀 랜딩 안에 끼워 보기
drop_script("from')==='maekap'")                # 맥압 손님 첫 문장
drop_script('SHEET_URL')                        # 팀 신청·계좌·상담 예약 본체
rep('<div id="hc-consult"></div>', '')

JS = r"""<script>
/* ===== funnel-engine 체험 신청 (2026-12-09) ===== */
(function(){
  var URL='%s/rest/v1/rpc/', KEY='%s', BUY='%s';
  var q=new URLSearchParams(location.search), DEMO=q.get('demo')==='1', t=q.get('t');
  if(!t||!/^[0-9a-f]{10}$/.test(t)) t=null;
  function rpc(fn,b){ if(DEMO){ (window.__feSent=window.__feSent||[]).push({fn:fn,body:b}); return Promise.resolve(null); }
    return fetch(URL+fn,{method:'POST',keepalive:true,headers:{'apikey':KEY,'Authorization':'Bearer '+KEY,'Content-Type':'application/json'},body:JSON.stringify(b)}).then(function(r){ return r.status===204?null:r.json(); }); }
  function hi(n){ var e=document.getElementById('ct-hi'); if(e&&n) e.textContent=n+' 님,'; }
  var from=(q.get('from')||'').slice(0,20);
  if(DEMO) hi('홍길동');
  else if(t){ rpc('fe_letter',{p_t:t,p_key:'trial'}).then(function(j){ if(j&&j.ok) hi(j.name); }).catch(function(){});
    rpc('fe_track',{p_t:t,p_page:'trial',p_type:'view',p_data:{from:from}}).catch(function(){}); }
  var f=document.getElementById('ct-form');
  if(f) f.innerHTML='<div class="ct-ap3"><p class="ct-ap3-t">체험 신청하는 법</p>'+
    '<a class="ct-hbtn" data-a="buy" href="'+BUY+'"><span class="no">1</span>카드·간편결제로 바로 신청하기 →<span class="tap">누르시면 결제 화면으로 넘어갑니다</span></a>'+
    '<a class="ct-hbtn b2" data-a="tel" href="tel:01097598289"><span class="no">2</span>전화로 신청하기 📞<span class="tap">010-9759-8289</span></a>'+
    '<p class="ct-small" style="margin:0">23,000원 · 무료배송. 분자한의학연구소 소장 장태순 박사 온라인 특강 초대 안내는 발송 후 따로 드립니다.</p></div>';
  document.addEventListener('click',function(e){ var a=e.target.closest&&e.target.closest('a[data-a="buy"],a[data-a="tel"]'); if(!a) return;
    if(t) rpc('fe_track',{p_t:t,p_page:'trial',p_type:'click',p_data:{a:a.getAttribute('data-a'),from:from}}).catch(function(){});
    if(DEMO&&a.getAttribute('data-a')==='buy'){ e.preventDefault(); alert('미리보기라 결제 화면으로 넘어가지 않습니다.'); } },true);
})();
</script>
""" % (NEW_HOST, NEW_KEY, BUY)

for bad in ['윤정', '생활관리', '5663', 'oywtjmrsokrunbaozyav', 'script.google', 'enokorea', 'page_bank', 'page_tm']:
    if bad in s: sys.exit('남아 있음: ' + bad)

html = ('<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<meta name="robots" content="noindex"><title>혈맥 세트 5일 체험</title>'
        '<style>body{margin:0}</style></head><body>\n' + s.strip() + '\n' + JS + '</body></html>\n')
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(html, encoding='utf-8')
print(OUT.relative_to(ROOT), len(html), '바이트, "엔오건강"', html.count('엔오건강'))
