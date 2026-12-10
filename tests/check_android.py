"""안드로이드 앱(android/) 점검 도구 (R6 뒤 Lead 지시). unittest가 모으지 않는 이름이다.

실제 기기가 없으므로 빌드 산출물(APK의 병합된 매니페스트)과 소스를 읽어 점검 목록(docs/review.md 11절)의
기계로 볼 수 있는 부분을 뽑는다. 판정은 사람이 한다: "확인 필요"는 결함이 아니라 눈으로 볼 곳이다.
표준 라이브러리와 Android SDK의 aapt2·apksigner만 쓴다(내려받지 않는다).

    .\\.venv\\Scripts\\python.exe tests\\check_android.py [--apk 경로] [--src android]
"""

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SDK = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
           or Path(os.environ.get("LOCALAPPDATA", "")) / "Android" / "Sdk")
JDK = Path(os.environ.get("JAVA_HOME") or Path.home() / ".jdks" / "jbr-21.0.11")

# 계약 "기기 연결 › 앱"의 권한. 라이브러리(WorkManager)가 병합해 넣는 것은 따로 표시한다.
EXPECTED = {
    "android.permission.INTERNET",
    "android.permission.VIBRATE",                         # Android 0.21.0: 웹의 짧은 햅틱 진동
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_EXTERNAL_STORAGE",          # API 32 이하만(maxSdkVersion 확인)
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",  # 14 이상의 "선택한 사진만"(있어도 됨)
}
LIBRARY_OK = {  # WorkManager 등이 병합하는 권한(이유가 있으면 됨)
    "android.permission.ACCESS_NETWORK_STATE", "android.permission.WAKE_LOCK",
    "android.permission.RECEIVE_BOOT_COMPLETED", "android.permission.FOREGROUND_SERVICE",
}
FORBIDDEN = {
    "android.permission.MANAGE_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE",
    "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_AUDIO",
    "android.permission.ACCESS_MEDIA_LOCATION", "android.permission.CAMERA",
    "android.permission.ACCESS_FINE_LOCATION", "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.READ_CONTACTS", "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.REQUEST_INSTALL_PACKAGES", "android.permission.QUERY_ALL_PACKAGES",
    "android.permission.READ_PHONE_STATE", "com.google.android.gms.permission.AD_ID",
}
SOURCE_CHECKS = [
    # (묶음, 정규식, 설명, 있어야 하는지: True=있어야 함, False=없어야 함, None=눈으로 볼 곳)
    ("토큰 저장", r"EncryptedSharedPreferences|MasterKey|KeyStore", "암호화 저장소를 쓰는가", True),
    ("토큰 저장", r"putString\(\s*\"[^\"]*(token|password|pass)", "토큰·비밀번호를 저장하는 곳", None),
    ("토큰 저장", r"(workDataOf|Data\.Builder|putString)\([^)]*(token|password)", "WorkManager 입력(평문 DB)에 토큰", False),
    ("로그", r"\b(Log\.[vdiwe]|println|printStackTrace|Timber\.)", "로그 호출(민감 정보 섞임 확인)", None),
    ("로그", r"Log\.[vdiwe]\([^)]*(token|password|Authorization|body|amount|pnl|price)", "로그에 민감 정보", False),
    ("WebView", r"javaScriptEnabled\s*=\s*true|setJavaScriptEnabled\(true\)", "자바스크립트 켬(계약상 켬)", True),
    ("WebView", r"allowFileAccess\s*=\s*true|setAllowFileAccess\(true\)", "file:// 접근 켬", False),
    ("WebView", r"allowContentAccess\s*=\s*true|setAllowContentAccess\(true\)", "content:// 접근 켬", False),
    ("WebView", r"allow(Universal|File)AccessFromFileURLs\s*=\s*true|setAllow(Universal|File)AccessFromFileURLs\(true\)",
     "file URL에서 다른 출처 접근", False),
    ("WebView", r"setWebContentsDebuggingEnabled\(\s*true", "원격 디버깅 켬", False),
    ("WebView", r"setWebContentsDebuggingEnabled", "원격 디버깅 설정 위치", None),
    ("WebView", r"addJavascriptInterface", "JS 다리(있으면 출처 제한 확인)", None),
    ("WebView", r"onReceivedSslError[\s\S]{0,200}proceed\(", "인증서 오류를 무시하고 진행", False),
    ("WebView", r"MIXED_CONTENT_ALWAYS_ALLOW", "섞인 콘텐츠 허용", False),
    ("WebView", r"shouldOverrideUrlLoading", "출처 밖 이동 처리", True),
    ("WebView", r"startsWith\(|contains\(", "출처 비교가 문자열 앞부분·포함이면 우회 가능(https://nas.example.com.evil)", None),
    ("TLS", r"X509TrustManager|HostnameVerifier|ALLOW_ALL|setHostnameVerifier|TrustAll", "인증서 검사 바꿈", False),
    ("네트워크", r"[?&]token=", "주소에 토큰", False),
    ("네트워크", r"Authorization", "토큰은 Authorization 머리글로", True),
    ("네트워크", r"usesCleartextTraffic|cleartextTrafficPermitted", "평문 HTTP 허용 범위", None),
    ("판정", r"Screenshots", "스크린샷 경로 판정(부분 문자열이면 'MyScreenshots'도 통과)", None),
    ("알림", r"setContentText|setContentTitle|setTicker", "알림 글자(금액·종목 없음 확인)", None),
    ("알림", r"VISIBILITY_(PRIVATE|SECRET|PUBLIC)", "잠금 화면 공개 범위", None),
    ("의존성", r"firebase|com\.google\.android\.gms|crashlytics|analytics|admob|compose", "금지된 SDK·Compose", False),
    # F20 캡처 분류하기(계약 F20 '원칙'·'폰 안 maemaemoa 폴더'·'구현 확정', main 975d47d)
    ("F20", r"maemaemoa://classify|\"maemaemoa\"", "앱 전용 주소 maemaemoa://classify(0.20.1부터 가로채 열지 않고 막기만 함, 제보 19)", None),
    ("F20", r"android:scheme=\"maemaemoa\"", "매니페스트가 앱 전용 주소를 받음(받지 않아야 함)", False),
    ("F20", r"createTrashRequest", "삭제는 휴지통 요청(Android 11 이상에서만)", True),
    ("F20", r"createWriteRequest", "이동 전 쓰기 허가 요청", True),
    ("F20", r"\.nomedia", "Documents/maemaemoa/.nomedia", True),
    ("F20", r"Documents/maemaemoa|DIRECTORY_DOCUMENTS", "폴더 위치(Documents/maemaemoa/<폴더>)", True),
    ("F20", r"Pictures/maemaemoa|DIRECTORY_PICTURES", "보관함 '갤러리에 사본 저장' 위치(Pictures/maemaemoa)", True),
    ("F20", r"SHA-256", "이동: 사본 SHA-256이 같을 때만 원본 지움", True),
    ("F20", r"VERSION_CODES\.(P|Q|R)\b|SDK_INT\s*(<|<=|>=|>)\s*(28|29|30)", "Android 판 분기(9 이하 폴더 숨김·10 사본만·11 이상 휴지통·이동)", None),
    ("F20", r"ACTION_SEND_MULTIPLE", "공유 받기(여러 장)", True),
    ("F20", r"\b50\b", "50장 묶음·공유 50장 제한", None),
    ("F20", r"\"(trade|holdings|profit|other)\"", "올리기 유형 kind(trade·holdings·profit·other)", True),
    ("F20", r"(addFormDataPart|FormBody|multipart|metadata)[^\n]*(folder|폴더|maemaemoa)", "폴더 정보를 서버로 보냄(보내지 않아야 함)", False),
    ("F20", r"\"/api/[A-Za-z0-9/_{}-]+", "서버 경로(새 경로가 없어야 함: 기존 경로만인지 눈으로)", None),
    ("F20", r"MANAGE_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|ACCESS_MEDIA_LOCATION", "새 저장소 권한(더하지 않아야 함)", False),
    ("F20", r"Robolectric|@RunWith", "안드로이드 단위 시험(Robolectric)", True),
]


PRIVATE_ADDRESS = re.compile(r"\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?::\d+)?")


def run(cmd):
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
                             env={**os.environ, "JAVA_HOME": str(JDK)})
        return out.returncode, out.stdout + out.stderr
    except (OSError, subprocess.SubprocessError) as error:
        return -1, str(error)


def tool(name):
    tools = sorted((SDK / "build-tools").glob(f"*/{name}"), reverse=True)
    return tools[0] if tools else None


def check_apk(apk):
    print(f"\n## APK: {apk} ({apk.stat().st_size / 2**20:.1f} MiB)")
    aapt2 = tool("aapt2.exe") or tool("aapt2")
    if not aapt2:
        print("확인 못 함: aapt2가 없다")
        return
    _, badging = run([str(aapt2), "dump", "badging", str(apk)])
    for key in ("package:", "sdkVersion:", "targetSdkVersion:", "application-debuggable", "uses-permission:"):
        for line in badging.splitlines():
            if line.startswith(key):
                print("  ", line.strip())
    _, tree = run([str(aapt2), "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk)])
    permissions = set(re.findall(r'android:name\(0x01010003\)="(android\.permission\.[A-Z_]+|com\.google[^"]+)"', tree))
    print("권한:", ", ".join(sorted(permissions)))
    for name in sorted(permissions & FORBIDDEN):
        print("  결함 후보: 금지 권한", name)
    for name in sorted(permissions - EXPECTED - LIBRARY_OK - FORBIDDEN):
        print("  확인 필요: 계약 밖 권한", name)
    for name in sorted(permissions & LIBRARY_OK):
        print("  라이브러리가 병합한 권한(이유 확인):", name)
    if "READ_EXTERNAL_STORAGE" in tree:
        block = tree[tree.find("READ_EXTERNAL_STORAGE"): tree.find("READ_EXTERNAL_STORAGE") + 400]
        found = re.findall(r"maxSdkVersion\(0x[0-9a-f]+\)=(?:\(type 0x10\))?(0x[0-9a-f]+|\d+)", block)
        print("  READ_EXTERNAL_STORAGE maxSdkVersion:", found[0] if found else "없음(확인 필요)")
    for attr in ("usesCleartextTraffic", "allowBackup", "debuggable", "networkSecurityConfig", "dataExtractionRules",
                 "fullBackupContent"):
        values = re.findall(rf"android:{attr}\([^)]*\)=([^\n]+)", tree)
        print(f"  application {attr}:", values[0].strip() if values else "(없음)")
    # 구성 요소마다(E: 줄부터 다음 E: activity|service|receiver|provider 앞까지) 이름과 exported를 본다
    blocks = re.split(r"\n\s*(?=E: (?:activity|service|receiver|provider|activity-alias) )", tree)
    exported, names = [], []
    for block in blocks:
        head = re.match(r"\s*E: (activity|service|receiver|provider|activity-alias) ", block)
        if not head:
            continue
        name = re.search(r'android:name\(0x01010003\)="([^"]+)"', block)
        short = f"{head.group(1)}:{name.group(1).rsplit('.', 1)[-1] if name else '?'}"
        names.append(short)
        if re.search(r"android:exported\([^)]*\)=(?:\(type 0x12\))?(?:true|0xffffffff)", block.split("\n    E: ")[0]):
            exported.append(short + (" (intent-filter 있음)" if "E: intent-filter" in block else ""))
    print("  exported=true 구성 요소:", exported or "없음")
    print("  구성 요소:", ", ".join(names))
    apksigner = tool("apksigner.bat") or tool("apksigner")
    if apksigner:
        _, certs = run([str(apksigner), "verify", "--print-certs", str(apk)])
        print("  서명:", " | ".join(line.strip() for line in certs.splitlines() if "DN:" in line or "Verified" in line)[:300])
    # F20: 매니페스트는 maemaemoa 주소를 받지 않고(구현 확정), 사진 공유 대상(한 장·여러 장)으로 등록한다('폰 안 maemaemoa 폴더').
    schemes = sorted(set(re.findall(r'android:scheme\([^)]*\)="([^"]+)"', tree)))
    print("  intent-filter scheme:", schemes or "없음")
    if "maemaemoa" in schemes:
        print("  결함 후보: 매니페스트가 maemaemoa 주소를 받음(계약 F20 구현 확정: 받지 않는다)")
    actions = set(re.findall(r'android:name\(0x01010003\)="(android\.intent\.action\.SEND(?:_MULTIPLE)?)"', tree))
    mimes = set(re.findall(r'android:mimeType\([^)]*\)="([^"]+)"', tree))
    print("  공유 받기 action:", sorted(actions) or "없음", "/ mimeType:", sorted(mimes) or "없음")
    # 0.20.1(앱 제보 19): 캡처 분류하기의 입구를 모두 뺐다. 공유 대상으로 등록하지 않아야 한다.
    for found in sorted(actions):
        print(f"  결함 후보: 공유 대상 {found.rsplit('.', 1)[-1]}이 남음(0.20.1 제보 19: 캡처 분류하기 입구 없음)")
    with open(apk, "rb") as handle:
        blob = handle.read()
    for label, pattern in (("사설 주소 하드코딩", rb"192\.168\.\d+\.\d+"), ("토큰 같은 긴 문자열", rb"Bearer [A-Za-z0-9_-]{30,}")):
        if re.search(pattern, blob):
            # 값은 출력하지 않는다. 사설 주소는 Git 밖 설정으로 주입한 기본 서버 주소(DEFAULT_SERVER_URL)일 수 있다.
            note = "(기본 서버 주소를 주입한 빌드면 예상된 것, 승인 설정과의 일치는 따로 본다)" if "사설" in label else ""
            print(f"  확인 필요: APK 안에 {label}{note}")


def apk_facts(apk):
    """판·권한·서명 인증서 SHA-256·크기·SHA-256(비교용). 값은 출력하지 않고 돌려준다(인증서 해시는 공개 정보라 출력해도 된다)."""
    import hashlib
    aapt2 = tool("aapt2.exe") or tool("aapt2")
    _, badging = run([str(aapt2), "dump", "badging", str(apk)]) if aapt2 else (0, "")
    package = re.search(r"versionCode='(\d+)' versionName='([^']+)'", badging)
    _, tree = run([str(aapt2), "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk)]) if aapt2 else (0, "")
    permissions = set(re.findall(r'android:name\(0x01010003\)="(android\.permission\.[A-Z_]+|com\.google[^"]+)"', tree))
    apksigner = tool("apksigner.bat") or tool("apksigner")
    cert = ""
    if apksigner:
        _, certs = run([str(apksigner), "verify", "--print-certs", str(apk)])
        found = re.search(r"certificate SHA-256 digest: ([0-9a-f]{64})", certs)
        cert = found.group(1) if found else ""
    data = apk.read_bytes()
    return {"code": package.group(1) if package else None, "name": package.group(2) if package else None,
            "permissions": permissions, "cert": cert, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def check_release(apk, expect_name, expect_code, baseline, latest):
    """릴리스 독립 점검(F20·F18, Android 0.21.0의 VIBRATE 추가 허용)."""
    import json
    print("\n## 릴리스 대조")
    facts = apk_facts(apk)
    if expect_name or expect_code:
        ok = (not expect_name or facts["name"] == expect_name) and (not expect_code or facts["code"] == str(expect_code))
        print(f"  판: {facts['name']} / versionCode {facts['code']} → {'맞음' if ok else '결함 후보: 기대 ' + str(expect_name) + '/' + str(expect_code)}")
    if baseline:
        base = apk_facts(baseline)
        added, removed = sorted(facts["permissions"] - base["permissions"]), sorted(base["permissions"] - facts["permissions"])
        print(f"  기준 APK {base['name']}/{base['code']} 대비 권한 더함: {added or '없음'} / 뺌: {removed or '없음'}")
        # Android 0.21.0부터 햅틱용 일반 권한 VIBRATE만 추가할 수 있다.
        allowed_added = {"android.permission.VIBRATE"} if int(facts["code"] or 0) >= 10 else set()
        if set(added) - allowed_added:
            print("  결함 후보: 허용되지 않은 새 권한(계약 Android 0.21.0: VIBRATE만 추가)")
        same = facts["cert"] and facts["cert"] == base["cert"]
        print(f"  서명 인증서 SHA-256: {facts['cert'] or '읽지 못함'} / 기준과 {'같음' if same else '다름 또는 확인 못 함(덮어 설치 불가 위험)'}")
        if base["code"] and facts["code"] and int(facts["code"]) <= int(base["code"]):
            print("  결함 후보: versionCode가 기준보다 크지 않음(덮어 설치 불가)")
    if latest:
        meta = json.loads(latest.read_text(encoding="utf-8-sig"))
        rows = [("version_name", facts["name"]), ("version_code", int(facts["code"]) if facts["code"] else None),
                ("size", facts["size"]), ("sha256", facts["sha256"]), ("file", apk.name)]
        for key, actual in rows:
            print(f"  latest.json {key}: {'같음' if meta.get(key) == actual else '다름(결함 후보)'}")


def check_sources(src):
    print(f"\n## 소스: {src}")
    # local.properties는 Git 밖 빌드 설정(SDK 경로·기본 서버 주소)이다. 소스가 아니고, 맞는 줄을 그대로 출력하면 주소가 새므로 읽지 않는다.
    files = [p for p in src.rglob("*") if p.suffix in (".kt", ".java", ".xml", ".kts", ".gradle", ".properties", ".pro")
             and "build" not in p.relative_to(src).parts and p.name != "local.properties"]
    print("파일", len(files))
    for group, pattern, label, should in SOURCE_CHECKS:
        hits = []
        for path in files:
            for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), start=1):
                stripped = line.strip()
                if stripped.startswith(("//", "*", "/*", "<!--")) and should is not True:
                    continue   # 주석은 코드가 아니다(설명에 금지 낱말이 나와도 결함이 아니다)
                if re.search(pattern, line, re.IGNORECASE if group == "의존성" else 0):
                    # 출력에는 사설 주소를 가린다(시험 파일에 실제 기본 서버 주소가 있을 수 있다, 0.14.0 점검에서 확인).
                    shown = PRIVATE_ADDRESS.sub("<사설 주소>", line.strip())[:120]
                    hits.append(f"{path.relative_to(src).as_posix()}:{number}: {shown}")
        if should is True and not hits:
            verdict = "결함 후보(있어야 하는데 없음)"
        elif should is False and hits:
            verdict = "결함 후보"
        elif should is None and hits:
            verdict = "확인 필요"
        else:
            verdict = "문제 없음" if should is not None else "해당 없음"
        print(f"[{group}] {label}: {verdict} ({len(hits)})")
        for hit in hits[:8]:
            print("    ", hit)
    tests = [p for p in src.rglob("src/test/**/*.kt")]
    print("JVM 단위 테스트 파일:", len(tests))


def check_git(src):
    print("\n## Git")
    # src가 이 저장소 밖(예: 다른 worktree의 android/)이어도 그 저장소에서 src 아래 추적 파일을 본다.
    code, listed = run(["git", "-C", str(src), "ls-files"])
    bad = [line for line in listed.splitlines()
           if re.search(r"(^|/)build/|\.apk$|\.aab$|local\.properties$|\.jks$|\.keystore$|google-services\.json$", line)]
    print("커밋된 파일", len(listed.splitlines()), "/ 커밋되면 안 되는 것:", bad or "없음")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", type=Path, default=REPO / "android")
    parser.add_argument("--apk", type=Path)
    # 릴리스 대조(선택): 기대 판·versionCode, 덮어 설치할 기준 APK(권한·서명 비교), F18 latest.json(크기·SHA-256·판·파일 이름 비교)
    parser.add_argument("--expect-version")
    parser.add_argument("--expect-code", type=int)
    parser.add_argument("--baseline-apk", type=Path)
    parser.add_argument("--latest", type=Path)
    args = parser.parse_args()
    if not args.src.exists():
        sys.exit(f"{args.src}가 없다(android/가 아직 병합되지 않음).")
    apk = args.apk or next(iter(sorted(args.src.glob("app/build/outputs/apk/debug/*.apk"))), None)
    if apk:
        check_apk(apk)
        if args.expect_version or args.expect_code or args.baseline_apk or args.latest:
            check_release(apk, args.expect_version, args.expect_code, args.baseline_apk, args.latest)
    else:
        print("APK가 없다: gradlew :app:assembleDebug 뒤에 다시 돌리거나 --apk로 준다(빌드는 메모리를 보고 Lead와 맞춘다).")
    check_sources(args.src)
    check_git(args.src)


if __name__ == "__main__":
    main()
