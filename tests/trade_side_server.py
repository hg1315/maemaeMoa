"""UI 점검(check_trade_side.mjs)용 시험 서버. 단위 시험이 아니다(이름이 test_로 시작하지 않아 discover가 줍지 않는다).

자동 인식 거래(source: auto)는 인식기로만 생긴다(계약 "자동 인식으로 거래 만들기"). MOA_OCR=off인 UI 서버에서는 만들 수 없어,
create_app의 시험 경계 `ocr`(Tesseract 대신 쓰는 인식기)에 가짜 인식기를 넣는다. 가짜 인식기는 세로로 긴 합성 그림에만
MOA_UI_OCR_TEXT를 돌려주고, 가로로 긴 그림에는 빈 글자를 돌려준다(직접 입력 거래의 근거 캡처에서 자동 거래가 생기지 않게).
인식 전에 앱이 그림을 줄이거나 색을 바꿔도 가로·세로 방향은 그대로라 방향으로 가른다.
실제 캡처·Tesseract·외부 요청은 쓰지 않는다. 환경 변수: MOA_TEST_ROOT(후보 트리), MOA_DATA_DIR, MOA_UI_PORT(8771~8779),
MOA_UI_OCR_TEXT.
"""

import os
import sys
from pathlib import Path

sys.dont_write_bytecode = True        # 후보 트리에 __pycache__를 남기지 않는다

root = Path(os.environ["MOA_TEST_ROOT"]).resolve()
port = int(os.environ["MOA_UI_PORT"])
if not 8771 <= port <= 8779:
    sys.exit("시험 포트는 8771~8779만 씁니다(8765·8780 금지).")
os.environ["MOA_OCR"] = "off"
for name in [n for n in os.environ if n.startswith("MOA_GITHUB")]:
    os.environ.pop(name)
sys.path.insert(0, str(root))

from PIL import Image  # noqa: E402

from app.main import create_app  # noqa: E402

TEXT = os.environ.get("MOA_UI_OCR_TEXT", "")


def fake_ocr(path):
    with Image.open(path) as image:
        return TEXT if image.height > image.width else ""


app = create_app(data_dir=os.environ["MOA_DATA_DIR"], ocr=fake_ocr, sync_analysis=True)

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning", access_log=False)
