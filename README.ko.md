# paseo-utils

[English](README.md)

터미널 열기, 파일 위치 열기, 경로 복사, 빠른 스크롤 같은 작은 단축키를 모은 [Paseo](https://paseo.sh) 플러그인.

## 설치

```bash
paseo plugin add git:nasus1263/paseo-utils
```

데몬에서 플러그인이 켜져 있어야 한다(**Settings → Plugins → Enable plugins**). Paseo `>=0.20.0`.

## 단축키

| 키 | 동작 |
|---|---|
| Ctrl+Shift+C | 파일 폴더(또는 워크스페이스 폴더)에서 Windows Terminal 열기 |
| Shift+Alt+R | 파일 관리자에서 파일 위치 열기(Explorer / Finder / `xdg-open`) |
| Alt+L | 상대 경로 복사, 선택 시 줄 번호 포함(`docs/plan.md:12-18`) |
| Ctrl+Alt+L | Alt+L과 같되 절대 경로 |
| Alt+휠 | 5배 빠른 스크롤 (Shift 추가 시 가로) |
| Alt+PgUp / Alt+PgDn | 에이전트 대화에서 이전 / 다음 사용자 요청으로 이동 |

## CLAUDE.md 보기

Command Center(Ctrl+K) → **CLAUDE.md 보기 (전역 / 프로젝트)**. 창 위에 다이얼로그가 떠서, 분리된 두 카드에 왼쪽은 전역 `~/.claude/CLAUDE.md`, 오른쪽은 프로젝트의 `CLAUDE.md` / `.claude/CLAUDE.md` / `CLAUDE.local.md`(탭으로 전환)를 렌더링해 보여 준다. 없는 파일의 탭은 비활성화된다. 안의 링크나 파일명(`coding.md` 등)을 누르면 그 파일을 찾아(적힌 그대로, 그 md 파일의 폴더, 워크스페이스, 파일 이름 검색 순) 탭으로 열고 다이얼로그를 닫는다. 바깥 클릭, ✕, Esc로 닫는다. 사이드바가 꺼져 있으면 대신 워크스페이스 탭으로 연다. 읽기 전용이고 `@` import 줄은 그대로 표시한다. 새로고침 아이콘으로 다시 읽는다.

## 주의

- Ctrl+Shift+C는 Windows 데몬 + Windows Terminal(`wt.exe`) 필요.
- 터미널·파일 관리자는 **데몬 PC**에서 열린다.
- 데스크톱과 웹 전용.
- 탭 바를 읽어 활성 탭을 찾으므로 Paseo 업데이트 시 깨질 수 있다. 분할 화면에서는 마지막으로 클릭한 창 기준.
