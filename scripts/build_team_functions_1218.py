"""팀 ENO2026 Edge Function을 funnel-engine(newhealth.kr)용으로 복제 (2026-12-18).
원본: eno-crm 저장소 live/sms-engine v103(서버 판과 일치) + supabase/functions/* (12-16 백업).
바꾸는 것: 링크 주소 → newhealth.kr, 문자 중계(wp-json/eno/v1/sms)는 enohealth.co.kr 그대로(로터스 사이트),
이름·번호 → 엔오건강연구소장 김윤 / 010-9759-8289, CRM 주소 → newhealth.kr/crm, 팀 시트(Apps Script) 연결 끊음.
"""
import pathlib, re, sys
ENO = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/home/user/eno-crm")
OUT = pathlib.Path(__file__).resolve().parent.parent / "supabase" / "functions"
SRC = {
    "sms-engine": ENO / "live/sms-engine_2026-12-17_v103_direct-tview-cheon.ts",
    "ad-sender": ENO / "supabase/functions/ad-sender/index.ts",
    "daily-report": ENO / "supabase/functions/daily-report/index.ts",
    "telegram-notify": ENO / "supabase/functions/telegram-notify/index.ts",
    "consult-brief": ENO / "supabase/functions/consult-brief/index.ts",
}
REPL = [
    ('const SITE = "https://enohealth.co.kr";',
     'const SITE = "https://newhealth.kr";   // funnel-engine 복제본: 손님 링크는 newhealth.kr\n'
     'const RELAY_SITE = "https://enohealth.co.kr";   // 문자 중계(알리고)는 로터스 사이트 그대로'),
    ("${SITE}/wp-json/eno/v1/sms", "${RELAY_SITE}/wp-json/eno/v1/sms"),
    ("if (c.result_code) await fetch(`${SITE}/wp-json/eno/v1/warm?t=${c.result_code}`).catch(() => {});",
     "/* 복제본: 팀 워드프레스 캐시 데우기 없음 */"),
    ("https://enods.netlify.app/report.html", "https://newhealth.kr/crm/report.html"),
    ("CRM: https://enods.netlify.app", "CRM: https://newhealth.kr/crm/"),
    ("https://enods.netlify.app", "https://newhealth.kr"),
    ("enohealth\\.co\\.kr", "newhealth\\.kr"),   # 문구 점검 정규식(개인 링크·짧은 주소)도 newhealth.kr로
    ("생활관리연구소장 윤정", "엔오건강연구소장 김윤"),
    ("생활관리연구소", "엔오건강연구소"),
    ("010-5663-5989", "010-9759-8289"),
    ("01056635989", "01097598289"),
    ("박은규", "김부용"),
    ("302-1840-5159-21", "302-0619-8594-41"),
    ("윤정", "김윤"),
]
for name, src in SRC.items():
    t = src.read_text(encoding="utf-8")
    for a, b in REPL:
        t = t.replace(a, b)
    t = re.sub(r'const GAS_URL =\s*"[^"]*";', 'const GAS_URL = "";   // 복제본: 팀 구글시트로 보내지 않음', t)
    for bad in ["oywtjmrsokrunbaozyav", "script.google.com", "enods.netlify", "5663", "윤정", "생활관리"]:
        assert bad not in t, (name, bad)
    (OUT / name).mkdir(parents=True, exist_ok=True)
    (OUT / name / "index.ts").write_text(t, encoding="utf-8")
    print(name, len(t.encode()))
