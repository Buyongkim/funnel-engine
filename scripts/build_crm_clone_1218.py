"""팀 CRM(enods.netlify.app = eno-crm/crm) 화면을 newhealth.kr/crm 으로 복제 (2026-12-18 로터스 "완전 복제").
옛 newhealth.kr CRM은 site/crm-v1 로 남김.
바꾸는 것: Supabase 주소·공개 키 → funnel-engine, 팀 구글시트 전송 → 보내지 않음(같은 사이트 빈 주소),
랜딩 주소 enohealth.co.kr → newhealth.kr, 상담사 윤정 → 김윤(번호 010-9759-8289), 생활관리연구소 → 엔오건강연구소,
'윤정 주문' 탭 → 내 판매(김부용) 주문.
"""
import pathlib, re, shutil, sys
ENO = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/home/user/eno-crm") / "crm"
OUT = pathlib.Path(__file__).resolve().parent.parent / "site" / "crm"
GAS = "https://script.google.com/macros/s/AKfycbyEVw97E3yThDDRzTKCsXYRCD7Hth5i7ECzukzdrwMVNL9WKY3WI-xujrqXkAkrlrK8Ew/exec"
REPL = [
    ("https://oywtjmrsokrunbaozyav.supabase.co", "https://azbhmzpdkvmzpbgelazb.supabase.co"),
    ("sb_publishable_jHYWQrEuT7Ib0JIoAcczYA_cwDY7DAJ", "sb_publishable_KxAv708iY7DByNode7jxEA_PSWtuRkf"),
    (GAS, "/crm/no-sheet"),
    ("https://enohealth.co.kr/", "https://newhealth.kr/"),
    ('const site = "https://enohealth.co.kr";', 'const site = "https://newhealth.kr";'),
    ("replace(/^enohealth\\.co\\.kr/", "replace(/^newhealth\\.kr/"),
    ("https:\\/\\/enohealth\\.co\\.kr\\/", "https:\\/\\/newhealth\\.kr\\/"),
    ("const TEAM_SELLER = \"윤정\";", "const TEAM_SELLER = \"김부용\";   // funnel-engine 복제본: 내 판매 주문"),
    ("views.push([\"team\",\"윤정 주문\"])", "views.push([\"team\",\"내 주문\"])"),
    (">윤정 주문</h3>", ">내 주문</h3>"),
    ("생활관리연구소장 윤정", "엔오건강연구소장 김윤"),
    ("생활관리연구소", "엔오건강연구소"),
    ("010-5663-5989", "010-9759-8289"),
    ("01056635989", "01097598289"),
    ("혈관체크 CRM", "퍼널 CRM"),   # 2026-12-18 로터스 "퍼널 CRM으로"
]
def fix(t: str) -> str:
    for a, b in REPL:
        t = t.replace(a, b)
    t = re.sub(r"(?<![박염])윤정", "김윤", t)   # 팀 동료 이름(박윤정·염윤정)은 주석·권한 코드라 그대로
    return t
if OUT.exists():
    shutil.rmtree(OUT)
shutil.copytree(ENO, OUT)
for p in OUT.rglob("*.html"):
    t = fix(p.read_text(encoding="utf-8"))
    for bad in ["oywtjmrsokrunbaozyav", "jHYWQrEuT7", "script.google.com", "5663", "enohealth.co.kr/"]:
        assert bad not in t, (p, bad)
    p.write_text(t, encoding="utf-8")
    print(p.relative_to(OUT), len(t.encode()))

# 2026-12-18 로터스 "F자 파비콘, 구분이 쉽게": 진한 파랑 바탕 흰 F
FAV = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1d4ed8"/><path d="M20 12h28v10H31v8h14v10H31v14H20z" fill="#fff"/></svg>'''
(OUT / "favicon.svg").write_text(FAV, encoding="utf-8")
for p in OUT.glob("*.html"):
    t = p.read_text(encoding="utf-8")
    if 'rel="icon"' not in t:
        t = t.replace("<title>", '<link rel="icon" type="image/svg+xml" href="/crm/favicon.svg"><link rel="apple-touch-icon" href="/crm/favicon-180.png"><title>', 1)
        p.write_text(t, encoding="utf-8")
(OUT / "favicon-180.png").write_bytes((pathlib.Path(__file__).resolve().parent / "assets" / "crm-favicon-180.png").read_bytes())
