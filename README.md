# 매매모아 (Claude 팀 재구현)

국내 주식 거래 캡처를 올리면 거래 내용과 매매차익 실현 현황을 날짜별·종목별로 보여 주는 개인용 모바일 웹서비스. 자료 공간은 하나이고, 같은 권한의 관리자 계정이 함께 관리한다. 추가 관리자는 0.9.0(F13)부터 PC의 로컬 도구로만 만들고, 공개 가입은 없다.

`D:\project\maemae-moa`(Codex 총괄 + Copilot 3인)의 설계에서 출발해 Claude Code 에이전트 팀으로 다시 구현한 저장소다. 원래 저장소와 그 worktree는 변경하지 않는다.

> **처음 쓰시나요?** 설치부터 연결·기록·보기까지 [사용 설명서](docs/guide.md)를 따라 하세요. 서버 주소와 계정은 운영자에게 받습니다.

## 갤럭시 앱 받기

- **최신 APK: [maemae-moa-0.16.0-debug.apk 내려받기](https://github.com/hg1315/maemaeMoa/releases/download/v0.16.0/maemae-moa-0.16.0-debug.apk)** (앱 0.16.0, versionCode 7 — 연결 화면에 처음 쓰는 사람용 3단계 안내, 서버 0.16.0과 판 맞춤)
- 배포 페이지: [v0.16.0 Release](https://github.com/hg1315/maemaeMoa/releases/tag/v0.16.0) · 항상 최신: [Releases/latest](https://github.com/hg1315/maemaeMoa/releases/latest) · [지난 판 모두](https://github.com/hg1315/maemaeMoa/releases)
- SHA-256 `f042bc5b9114041e7872ec054e99538b8e310400157054a8f5636460059bfb5b` (Release의 `SHA256.txt`와 같다)
- 기존 앱(0.9.0·0.11.0 등) 위에 지우지 않고 덮어 설치한다(같은 서명). 0.11.0 앱은 서버 0.12.0부터 새 판을 앱 안에서 알린다. 처음 설치할 때는 폰에서 "출처를 알 수 없는 앱 설치 허용"이 필요할 수 있다.
- 앱 화면은 연결한 서버에서 받아 오므로, 서버만 바뀐 기능은 APK를 새로 받지 않아도 보인다. 0.11.0 앱부터는 서버가 새 APK를 앱 안에서 알린다(F18, 서버 0.12.0부터).

## 기능

- **캡처 자동 인식**: 사진을 올리면 이 PC 안의 Tesseract가 날짜·종목·유형을 채우고, 체결 내역 화면에서는 거래(수량·단가·금액·실현손익)를 만든다. 캡처를 외부로 보내지 않는다. 숫자가 서로 맞지 않는 행은 만들지 않고 "읽지 못한 행"으로 알린다.
- **대시보드**: 실현손익·매수·매도 요약, 월별 추이, 종목별·날짜별 집계, 최근 거래.
- **통계**: 승률, 손익비, 평균 이익·손실, 실현 수익률, 누적 실현손익 곡선과 최대 낙폭, 요일별, 종목별 승률.
- **보유 추정**: 기록된 거래로 계산한 종목별 수량·평균 단가(이동평균법). 시세와 평가손익은 없다.
- **월 달력**: 날마다 실현손익과 거래 수, 그날의 거래와 사진.
- **거래 직접 입력·수정·삭제**, 거래 내역 필터, 태그·메모.
- **배당금 기록**: 받은 날·종목·수량·금액을 기록하고 목록·홈·종목 상세에서 실현손익과 따로 모아 본다.
- **CSV 내보내기·가져오기**, 전체 백업 zip, 비밀번호 변경.
- **홈 화면 설치(PWA)**와 밝게·어둡게 테마.

검증 결과와 아직 확인하지 못한 것은 [docs/verification.md](docs/verification.md). 현재 버전과 실제 반영 상태는 [docs/handover.md](docs/handover.md) 1절에 있다. 2026-12-06부터 실제 서버는 NAS(`https://maemae-nas.tail264e9f.ts.net`, 별도 계정 moa, Docker, 0.28.4: 해 고르기 등 앱 전체의 고른 칩을 공통 토큰으로 노란 바탕·검정 글씨로(앱 제보 87, 목록/월별 토글은 그대로), 서비스 워커 v83. Docker, 0.28.3: 홈 날짜별 줄에서 매수·매도를 한 줄씩 나누고 매도 없는 날 「–」를 없애며 실현 손익 옆에 공통 계산 수익률을 붙임, 대시보드 by_date·by_month에 buy_count·sell_count·return_rate 추가(앱 제보 83·84), 서비스 워커 v82. Docker, 0.28.2: 홈 칸·카드, 월별 투자수익 줄, 시장 일지 카드, 종목 목록의 장식 화살표 ›를 앱 공통 규칙으로 지우고 칸·줄·카드 전체 누름으로(앱 제보 81·82·85·86), 서비스 워커 v81. Docker, 0.28.1: 홈 보유·정리 카드 전체를 눌러 종목 열기, 내부 단추는 그대로(앱 제보 80, sw v80). Docker, 0.28.0: 홈 요약·통계·보유를 좌우로 밀어 넘기기(공통 밀기 helper, 무진동, 앱 제보 79, sw v79). Docker, 0.27.2: 종목 첫 글자 동그라미 배경을 노란색 공통 토큰으로(앱 제보 78, sw v78). Docker, 0.27.1: 아래 탭 달력과 종목 사이에 노트 탭 추가(앱 제보 77, sw v77). Docker, 0.27.0: 색상·고정·검색이 있는 매매 노트(앱 제보 76) / Docker, 0.26.0: 매도 실현손익 옆 수익률(%) 표시·수익률로 손익 채우기(앱 제보 75) / Docker, 0.25.0: 햅틱 진동·설정 켜기/끄기, 앱 윗줄 일시키기 버튼과 제보 확인 요청(Android 0.21.0, 사용자 요청) / Docker, 0.24.9: 하단 메뉴 생성 버튼 오른쪽 끝, 사진 보기 처음 화면 맞춤(사용자 요청) / Docker, 0.24.8: 이자 목록의 중복 이자 배지 삭제(제보 71) / Docker, 0.24.7: 보유 카드 수량·평균 단가·원가 한 줄 정렬, 종목 없는 거래 날짜 안내와 바로 가기(제보 69·70) / Docker, 0.24.6: 홈 보유 매수금액 카드의 보유 추정 글씨 삭제, 카드 전체 눌러 이동(제보 68) / Docker, 0.24.5: 증권사 기준 맞추기에서 원가(매입금액) 직접 입력, 카드 이동 글씨 회색 통일(제보 66·67) / Docker, 0.24.4: 홈 ETF·개별주 보유 매수금액 합계, 같은 날 확인 안내를 거래 내역으로(제보 65) / Docker, 0.24.3: 보유 카드 기록 줄 나누기, 상태 표시(자동 인식·증권사 맞춤) 회색 통일(제보 63·64) / Docker, 0.24.2: 달력 일요일·공휴일 빨강, 토요일 파랑, 공휴일 이름 표시(제보 62) / Docker, 0.24.1: 달력 옆으로 밀어 넘기기 / Docker, 0.24.0: 증권사 기준으로 평균 단가 맞추기(DB v8) / Docker, 0.23.9: 시장 일지·월별 투자수익 날짜를 눌러 고치기, 일지 카드 안내 글 빼기 / Docker, 0.23.8: 시장 일지 연도별 보기·개수 표시 정리 / Docker, 0.23.7: 월별 투자수익 해 카드에서 그해 합계 빼기 / Docker, 0.23.6: 아래 메뉴에서 캡처 칸 제거 / Docker, 0.23.5: 월별 투자수익 연도별 보기·최신순/오래된순 / Docker, 0.23.4: 배당금·이자 빨간색 / Docker, 0.23.3: 노트 앱 스크린샷(코스피·코스닥 좌우 배치) 시장 일지 캡처 읽기 / Docker, 0.23.2: 월별 카드 정리·홈 월별 투자수익 칸·오른 날 빨간 글씨 읽기 / Docker, 0.23.1: 캡처 읽기 빨간 동그라미 지우기·지수 범위·금액 잡티 / 0.23.0: 시장 일지 캡처 올리기·월별 보기, 월별 투자수익 기록(DB v7) / 0.22.5: 시장 일지 목록 최신순·오래된순 / 0.22.4: 시장 일지 누적 수익은 금액만 쓰고 +/- 표시 / 0.22.3: 시장 일지 입력을 지수·등락률·손익으로 간단히 / 0.22.2: 시장 일지 상승·하락 색과 수익/손실 고르기·홈 시장 일지 칸 / 0.22.1: 총수익 칸 배당금·이자 한 줄씩 / 0.22.0 F39: 시장 일지(지수 캡처·오늘·누적 수익) / 0.21.4: 홈 총수익 칸(누적·연도별)·달력 연도는 첫 거래 해부터 / 0.21.3: 종목 이름 밑줄 없음·이자 초록색 / 0.21.2: 답을 기다리는 제보 홈 알림·제보 버튼 숫자 / 0.21.1: 금액 없는 거래 바로 보기 / 0.21.0 F38: 제보 되묻기(확인 필요)와 답 보내기 / 0.20.4: 배당 동그라미 하늘색 / 0.20.3: 이자는 받은 달만 골라 입력 / 0.20.2: 이자 목록 월별 묶음·이자 지도 연도 파랑 / 0.20.1: 배당금 지도 빨강·제목 옆 앱 버전·캡처 분류하기 제거·이자 지도 계좌×연도 / 0.20.0 F37: NAS로 옮기기와 원클릭 `변경 적용하기` / F34: CMA 이자 기록 / F35: 종목별 수익에 배당금 / F36: 제보 답변 보기 쉽게 / F32: 홈 기간 전체·이번 달·월별·연도별 / F33: 배당금 지도와 연도별·월별)이고, 데모 8780은 2026-12-06 23:51에 마지막 백업(`.demo\backup-final-8780-20261206`) 뒤 종료했다. 그 전 8780은 2026-12-05 서버 0.18.1(F31: 입력 위치 변경 안내 한 번 / F30: 입력 입구를 기록하기(+) 하나로 / F28: 자동 인식 여러 번 읽기·합치기 / F29: 캡처 정보 수정 버튼과 시트 / F27: 달력 누적 보기 / F24: 배당금 기록 / F25: 종목 목록 최근 거래순·처음 거래순 / F26: 사용 안내·첫 화면 시작 안내 / F22: 거래 내역 최신순/오래된순 전환 / F23: 종목 탭·지도 개별주/ETF 나누기 / F20: 캡처 분류하기 / F19: 달력 하나로·캡처 올린 순·지도 설정 기억 / F17: GitHub App 봇으로 로그인 없이 제보 등록, 모든 거래 줄 맨 앞 매수/매도 / F18: 새 APK를 앱 안에서 알리고 같은 서버에서 받기)으로 반영됐고(별도 실행 폴더), 사용자 서버 8765는 0.9.0 그대로다. 갤럭시 앱 0.20.1(versionCode 9, 제목 옆 앱 버전·캡처 분류하기 제거)은 2026-12-06 [GitHub v0.20.1 Release](https://github.com/hg1315/maemaeMoa/releases/tag/v0.20.1)와 서버 안 업데이트 알림(F18)으로 배포했다.

## 팀

Herdr `매매모아 Claude` 탭에서 네 Claude Code 세션이 역할을 나눈다. 진행 상황은 `tools/team_graph.ps1`(Team Graph 패널)로 본다.

| 역할 | Herdr 이름 | worktree / 브랜치 | 정의 |
|---|---|---|---|
| Lead | (총괄 세션) | `maemae-moa-claude` / `main` | `CLAUDE.md` |
| Frontend | `claude-frontend` | `maemae-moa-claude-worktrees\mobile` / `work/mobile` | `.claude/agents/moa-frontend.md` |
| Backend | `claude-backend` | `maemae-moa-claude-worktrees\server` / `work/server` | `.claude/agents/moa-backend.md` |
| Reviewer | `claude-reviewer` | `maemae-moa-claude-worktrees\review` / `work/review` | `.claude/agents/moa-reviewer.md` |
| Ledger | `claude-ledger` | `maemae-moa-claude-worktrees\ledger` / `work/ledger` | `.claude/agents/moa-ledger.md` |
| NAS | `claude-nas` (설계 완료 후 종료) | `maemae-moa-claude-worktrees\nas` / `work/nas` | `.claude/agents/moa-nas.md` |

세 담당은 사용자 요청에 따라 `--dangerously-skip-permissions`로 실행한다. Herdr 0.9.5의 `config.toml`에는 에이전트 실행 인자를 정하는 항목이 없어서 시작할 때 옵션으로 넘긴다. 각 worktree의 빈 셸 패널에서:

```powershell
herdr agent start claude-backend --kind claude --pane <pane-id> -- --agent moa-backend --dangerously-skip-permissions -n claude-backend
```

이전 대화를 이어가려면 `--resume <session-id>`를 함께 넘긴다. Frontend·Reviewer는 이름만 바꾼다.

## 문서

- [공통 계약](docs/api-contract.md) — 1차 구현의 리뷰 결과를 반영해 다시 썼다.
- [제품과 모바일 화면](docs/product.md), [데이터와 서버 구조](docs/architecture.md), [개발 순서](docs/roadmap.md) — 원래 설계 그대로.
- [작업 지시](docs/tasks/)

## 실행

```powershell
.\setup.ps1
.\start.ps1     # http://localhost:8765
```

자동 인식에는 Tesseract 5와 한국어 인식 데이터가 필요하다(`C:\Program Files\Tesseract-OCR`, 저장소의 `.tools\tessdata`). 없으면 앱은 그대로 돌고 인식만 건너뛴다. 끄려면 `$env:MOA_OCR='off'`.

NAS 배포 방안과 백업 복원 절차는 [docs/nas-deploy.md](docs/nas-deploy.md). `deploy/`는 실제 NAS에서 실행해 보지 않은 초안이다.
