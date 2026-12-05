# Microsoft Store 등록 정보

Partner Center 제출 화면의 각 칸에 넣을 값을 모은 문서다. 제출 순서는 [RELEASING.md](RELEASING.md#5-microsoft-store-제출) 를 따른다. 릴리스 CI 는 **새 기능** 칸만 바꾼다 (`build/store-release-notes.json`). 나머지 칸은 이 문서를 고친 뒤 Partner Center 에서 손으로 바꾸고 새 제출로 낸다.

문구는 [README](../../README.md) 와 [웹사이트](https://nexuscode.gradiendo.com/) 를 따른다. 그쪽 소개가 바뀌면 이 문서도 같이 고친다.

## 제품 ID

Partner Center → 제품 관리 → 제품 ID 의 값이 `electron-builder.yml` 의 `appx` 와 같아야 패키지가 올라간다.

| Partner Center | 값 |
|---|---|
| Package/Identity/Name | `moreih29.NexusCode` |
| Package/Identity/Publisher | `CN=787B1269-D052-4086-B365-5CF6F74571BE` |
| Package/Properties/PublisherDisplayName | `moreih29` |

## 가격 및 사용 가능 여부

- 가격: 무료
- 시장: 모든 시장
- 표시 여부: 공개 (Store 에서 검색 가능)

## 속성

| 칸 | 값 |
|---|---|
| 범주 | 개발자 도구 |
| 개인정보처리방침 URL | `https://nexuscode.gradiendo.com/privacy/` |
| 웹 사이트 | `https://nexuscode.gradiendo.com/` |
| 지원 연락처 | `https://nexuscode.gradiendo.com/support/` |
| 시스템 요구 사항 (하드웨어) | 최소: 키보드, 마우스 |
| 추가 시스템 요구 사항 | 최소: `Claude Code or Codex CLI (agent tabs), Git for Windows (source control)` |
| 제품 선언 | 기본값 그대로 |

Windows 버전과 아키텍처는 패키지가 정한다: Windows 11 이상 (`appx.minVersion`), x64. ARM PC 는 x64 에뮬레이션으로 실행한다.

## 연령 등급 (IARC 설문)

게시자가 직접 답한다. 사실에 맞게 답할 때 걸리는 항목:

- 앱 종류: 게임이 아닌 앱 (유틸리티/생산성)
- 폭력, 성적 콘텐츠, 도박, 약물 등: 모두 아니오
- 사용자 간 소통·콘텐츠 공유 기능: 아니오 — 원격은 같은 계정으로 로그인한 자기 컴퓨터끼리만 잇는다
- 위치 공유: 아니오
- 디지털 상품 구매: 아니오
- **제한 없는 인터넷 접근: 예** — 브라우저 탭 주소창에 아무 URL 이나 넣을 수 있다.

## 제출 옵션

### 제한된 기능 (`runFullTrust`) 사유

인증 담당자가 읽으므로 영어로 쓴다.

```
NexusCode is a desktop app for running Claude Code and Codex across many
projects, built with Electron and packaged as MSIX (a full-trust Win32 app).
runFullTrust is what its core features need: agent tabs start the user's
Claude Code and Codex CLIs, the integrated terminal starts the user's shells
(PowerShell, cmd) in a Windows pseudoconsole, source control runs the user's
Git for Windows, and a bundled helper process (the NexusCode agent) watches
and searches the workspace folders. None of these can run in an AppContainer.
```

### 인증 담당자 메모

```
NexusCode runs Claude Code and Codex sessions for many projects in one
window, next to an editor, terminal, Git and browser. It needs no account
or sign-in.

To try it: click "Add workspace" and pick any folder. The folder opens with
its file tree, an editor and a terminal tab (PowerShell).

Claude and Codex tabs run the Claude Code or Codex CLI the user installed.
Without them, a new Claude or Codex tab says the CLI was
not found and how to install it; the rest of the app works.

Source control needs Git for Windows (https://git-scm.com/downloads/win).
Without Git, the Source Control view says Git is not installed and links to
that download; the rest of the app works.

Optional features: SSH workspaces need an SSH host the tester can reach.
Remote access to the user's other computers, voice input and meeting
recording need a NexusCode account (Settings > Remote).

The UI follows the Windows display language (Korean or English) and can be
changed in Settings > Appearance.
```

## 스토어 등록 정보

한국어(ko-KR)와 영어(en-US) 둘 다 만든다. 패키지가 두 언어를 선언하므로 Partner Center 가 둘 다 요구한다.

칸마다 넣는 법:

- **짧은 설명**을 비워 두지 않는다. 비우면 Store 가 설명의 첫 줄을 맨 위에 대신 보여 준다.
- **설명**의 필요한 것 문단은 지우지 않는다. 다른 소프트웨어가 필요한 앱은 설명 앞부분에 밝혀야 한다 (Microsoft Store 정책 10.2.4).
- **제품 기능**은 한 줄을 한 칸에 넣는다. "기능 추가" 로 칸을 늘린다. 한 칸에 여러 줄을 붙여 넣으면 200자에서 잘린다.
- **검색어**는 한 칸에 하나, 최대 7개.

### 스크린샷

PNG, 1366×768 이상, 최대 10 장, 장마다 캡션 200자까지. 한국어 등록 정보에는 한국어 UI, 영어 등록 정보에는 영어 UI 의 **Windows 화면**을 올린다. README 의 `docs/images/` 는 macOS 화면(창 버튼, ⌘ 단축키)이라 쓰지 않는다.

README 와 같은 장면을 같은 순서로 찍는다. 첫 장이 Store 목록에 대표로 보인다.

| 순서 | 장면 | 캡션 (ko) | Caption (en) |
|---|---|---|---|
| 1 | 에이전트 뷰: 세션 세 개를 분할 패널에, 파일 수정 권한 요청 | 여러 워크스페이스의 Claude Code·Codex 세션을 한 화면에서 보고, 권한 요청에 바로 답합니다. | See Claude Code and Codex sessions from every workspace on one screen and answer permission requests in place. |
| 2 | 새 작업 창: 에이전트, 이름, 첫 프롬프트 | 작업마다 브랜치와 Git 워크트리를 만들어 에이전트가 동시에 일합니다. | Each task gets its own branch and Git worktree, so agents work in parallel. |
| 3 | 다른 컴퓨터 목록에서 연결한 컴퓨터의 세션 | 같은 계정으로 연결한 다른 컴퓨터의 대화, 터미널, 파일을 이 창에서 엽니다. | Open chats, terminals and files from your other computers signed in to the same account. |
| 4 | 워크스페이스: 파일 트리, 편집기, 터미널, 에이전트 탭 | 프로젝트마다 파일 트리, 편집기, 터미널을 따로 두고 단축키로 오갑니다. | Every project keeps its own file tree, editors and terminals; one shortcut switches between them. |
| 5 | 소스 제어의 수정 전후 비교 | 에이전트가 바꾼 코드를 수정 전후로 나란히 비교합니다. | Compare what an agent changed, side by side. |
| 6 | 내장 브라우저 탭의 개발 서버 페이지 | 개발 서버 페이지를 앱 안 브라우저 탭에서 확인합니다. | Check your dev server in a browser tab inside the app. |
| 7 | 노트 옆 회의 녹취록 | 회의를 녹음하면 화자별로 받아써 노트에 남깁니다. | Record a meeting and keep the transcript, grouped by speaker, in your notes. |
| 8 | 메시지 입력창에 받아쓰는 음성 입력 | 한국어와 영어가 섞인 말도 실시간으로 받아써 메시지를 씁니다. | Dictate messages with live transcription, even when you mix Korean and English. |

### ko-KR

**짧은 설명**

```
Claude Code와 Codex로 여러 프로젝트를 동시에 진행하는 데스크톱 앱입니다. 여러 워크스페이스의 에이전트 세션을 한 화면에서 보고, 권한 요청에 그 자리에서 답하고, 고친 코드와 실행 결과를 같은 창의 편집기, 터미널, Git, 브라우저에서 확인합니다.
```

**설명**

```
NexusCode는 Claude Code와 Codex로 여러 프로젝트를 동시에 진행하는 데스크톱 앱입니다. 프로젝트마다 터미널 탭을 오가며 진행 상태를 확인할 필요 없이, 여러 워크스페이스의 에이전트 세션을 한 화면에서 보고 권한 요청에도 그 자리에서 답합니다.

※ 필요한 것
• Claude·Codex 탭: 직접 설치한 Claude Code 또는 Codex CLI가 필요합니다. 없으면 탭이 설치 방법을 안내합니다.
• 소스 제어: Git for Windows가 필요합니다. 없으면 앱이 설치 방법을 안내합니다.
• 원격, 음성 입력, 회의 녹음: NexusCode 계정이 필요합니다. 나머지 기능은 계정 없이 씁니다.

에이전트
• 응답이 필요한 세션이 맨 위에 오고, Claude Code와 Codex를 나란히 봅니다.
• 작업마다 브랜치와 Git 워크트리를 만들어 여러 에이전트가 서로의 변경과 섞이지 않고 동시에 일합니다.
• 탭마다 계정, 모델, 지시를 따로 두고, 한 에이전트가 nexus 명령으로 다른 탭에 일을 맡기고 결과를 받습니다.
• 설정에서 켜 두면 구독 한도에 걸려 멈춘 대화를 한도가 풀릴 때 자동으로 이어 갑니다.

내 컴퓨터 여러 대를 한 창에서
• 같은 계정으로 연결한 컴퓨터의 대화, 터미널, 파일, 노트를 이 창에서 봅니다.
• 받는 컴퓨터가 허용한 만큼만 메시지를 보내고, 권한 요청에 답하고, 터미널에 입력합니다.
• 기기 사이에 오가는 채팅, 터미널, 파일, 세션 목록은 종단 간 암호화됩니다. 서버는 대화 기록을 저장하지 않습니다.

편집기·터미널·Git·브라우저
• 워크스페이스마다 파일 트리, Monaco 편집기, 터미널, 에이전트 탭을 따로 두고 단축키로 오갑니다.
• 로컬 폴더, SSH 호스트, WSL 배포판의 폴더를 같은 방식으로 엽니다.
• 수정 전후 비교, 커밋 기록, 언어 서버, 원격 포트 자동 포워딩, 앱 안 브라우저를 갖췄습니다.

노트와 음성
• 워크스페이스마다 메모, 할 일, 파일을 모으고, 할 일을 에이전트에게 맡겨 결과를 노트에서 받습니다.
• 회의를 녹음하면 화자별로 받아써 노트에 남깁니다.
• 한국어와 영어가 섞인 말도 실시간으로 받아써 메시지를 씁니다.

음성 입력과 회의 녹음은 종단 간 암호화 대상이 아닙니다. 소리는 서버를 거쳐 음성 인식 서비스 Soniox로 갑니다. 자세한 내용은 개인정보처리방침에 있습니다.
```

**새 기능**: 릴리스 CI 가 `build/store-release-notes.json` 의 값으로 채운다. 손으로 고치지 않는다.

**제품 기능** (한 줄에 한 칸)

```
여러 워크스페이스의 Claude Code·Codex 세션을 한 화면에서 보기
권한 요청에 그 세션 패널에서 바로 답하기
작업마다 브랜치와 Git 워크트리를 만들어 에이전트 병렬 작업
탭마다 계정, 모델, 지시를 따로 두고 에이전트끼리 일 맡기기
구독 사용량 보기, 한도가 풀리면 Claude·Codex 탭 자동 이어하기 (설정)
같은 계정으로 연결한 다른 컴퓨터의 대화, 터미널, 파일 열기
기기 사이 채팅, 터미널, 파일 종단 간 암호화
워크스페이스마다 파일 트리, 편집기, 터미널
로컬, SSH, WSL 워크스페이스
수정 전후 비교와 커밋 기록
편집기와 언어 서버
원격 포트 자동 포워딩과 앱 안 브라우저
워크스페이스별 노트와 할 일, 할 일을 에이전트에게 맡기기
회의 녹음과 화자별 받아쓰기
한국어·영어가 섞인 말도 받아쓰는 음성 입력
에이전트와 사용자가 쓰는 nexus CLI
한국어·영어 UI
```

**검색어**

```
claude code
codex
AI 코딩
코딩 에이전트
코드 에디터
git worktree
terminal
```

**저작권 및 상표 정보**

```
© 2026 moreih29. MIT License.
```

### en-US

**Short description**

```
A desktop app for running Claude Code and Codex across many projects at once. See agent sessions from every workspace on one screen, answer permission requests in place, and check the code and results in the same window's editor, terminal, Git and browser.
```

**Description**

```
NexusCode is a desktop app for running Claude Code and Codex across many projects at once. Instead of switching terminal tabs to check on each project, you see agent sessions from every workspace on one screen and answer permission requests right where they appear.

Requirements
• Claude and Codex tabs need the Claude Code or Codex CLI installed on your computer. Without it, the tab shows how to install it.
• Source control needs Git for Windows. Without it, the app shows how to install it.
• Remote access, voice input and meeting recording need a NexusCode account. Everything else works without one.

Agents
• Sessions that need you come first, with Claude Code and Codex side by side.
• Each task gets its own branch and Git worktree, so several agents work at once without mixing their changes.
• Give each tab its own account, model and instructions, and let one agent hand work to another with the nexus command and get the result back.
• Turn it on in Settings and chats stopped at a subscription limit resume on their own when the limit resets.

All your computers, one window
• Open chats, terminals, files and notes from every computer signed in to your account.
• Send messages, answer permission requests and type into terminals, as far as the other computer allows.
• Chats, terminals, files and session lists are end-to-end encrypted between your devices. The server doesn't store your conversations.

Editor, terminal, Git and browser
• Every workspace keeps its own file tree, Monaco editor, terminals and agent tabs, and one shortcut switches between them.
• Open folders on this computer, on SSH hosts or in WSL distributions the same way.
• Diffs, commit history, language servers, automatic port forwarding and an in-app browser are built in.

Notes and voice
• Collect notes, to-dos and files per workspace, hand a to-do to an agent and get the result back in the note.
• Record a meeting and keep the transcript, grouped by speaker, in your notes.
• Dictate messages with live transcription, even when you mix Korean and English.

Voice input and meeting recording aren't end-to-end encrypted. Audio goes through the server to Soniox for speech recognition. See the privacy policy for details.
```

**What's new in this version**: the release CI fills it from `build/store-release-notes.json`. Don't edit it by hand.

**Product features** (one line per box)

```
Claude Code and Codex sessions from every workspace on one screen
Answer permission requests in the session's own panel
A branch and Git worktree per task, so agents work in parallel
Per-tab accounts, models and instructions; agents hand work to each other
Subscription usage, and Claude and Codex tabs that resume after usage limits (optional)
Open chats, terminals and files on your other computers
End-to-end encryption for chats, terminals and files between devices
A file tree, editors and terminals for every workspace
Local, SSH and WSL workspaces
Diffs and commit history
Editor with language servers
Automatic port forwarding and an in-app browser
Notes and to-dos per workspace; hand a to-do to an agent
Meeting recording, transcribed by speaker
Voice input that handles mixed Korean and English
The nexus CLI for agents and you
English and Korean UI
```

**Search terms**

```
claude code
codex
ai coding
coding agent
code editor
git worktree
terminal
```

**Copyright and trademark info**

```
© 2026 moreih29. MIT License.
```
