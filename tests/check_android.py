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
]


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
    with open(apk, "rb") as handle:
        blob = handle.read()
    for label, pattern in (("사설 주소 하드코딩", rb"192\.168\.\d+\.\d+"), ("토큰 같은 긴 문자열", rb"Bearer [A-Za-z0-9_-]{30,}")):
        if re.search(pattern, blob):
            # 값은 출력하지 않는다. 사설 주소는 Git 밖 설정으로 주입한 기본 서버 주소(DEFAULT_SERVER_URL)일 수 있다.
            note = "(기본 서버 주소를 주입한 빌드면 예상된 것, 승인 설정과의 일치는 따로 본다)" if "사설" in label else ""
            print(f"  확인 필요: APK 안에 {label}{note}")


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
                    hits.append(f"{path.relative_to(src).as_posix()}:{number}: {line.strip()[:120]}")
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
    args = parser.parse_args()
    if not args.src.exists():
        sys.exit(f"{args.src}가 없다(android/가 아직 병합되지 않음).")
    apk = args.apk or next(iter(sorted(args.src.glob("app/build/outputs/apk/debug/*.apk"))), None)
    if apk:
        check_apk(apk)
    else:
        print("APK가 없다: gradlew :app:assembleDebug 뒤에 다시 돌리거나 --apk로 준다(빌드는 메모리를 보고 Lead와 맞춘다).")
    check_sources(args.src)
    check_git(args.src)


if __name__ == "__main__":
    main()
