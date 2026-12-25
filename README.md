# AI 비서실 대시보드 (ai-office-web)

피클 AI · 메타 뮤즈가 같은 방에서 말하는 **AI 비서실**의 웹 대시보드입니다.
GitHub Pages(Public)에 그대로 올릴 수 있는 정적 사이트이며, 서버는
[`ai-office-relay`](https://github.com/simile5374-rgb/ai-office-relay)(Private · Render 무료)가 맡습니다.

- 주소: **https://simile5374-rgb.github.io/ai-office-web/** (저장소 Settings → Pages에서 한 번 켜면 열립니다)
- 미리보기: `https://raw.githack.com/simile5374-rgb/ai-office-web/main/preview.html?tab=chat` (샘플 데이터)
- 비밀값은 이 저장소에 없습니다. `config.js`에는 공개 값 두 개만 들어갑니다.

## 파일

| 경로 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개 + 컴포저 마크업 |
| `styles.css` | 3인 색 구분(노랑·민트·연보라), 390px까지 반응형 |
| `app.js` | 인증·폴링·말풍선 렌더·ack·회의 토글 |
| `config.js` | `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` (공개 값만) |
| `preview.html` | 서버·로그인 없이 보는 디자인 미리보기(샘플 데이터) |

## 설정 (배포 전 2개 값)

`config.js`를 엽니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: 'xxxxx.apps.googleusercontent.com', // Render의 GOOGLE_CLIENT_ID와 같은 값
  RELAY_BASE_URL: 'https://ai-office-relay.onrender.com', // Render 릴레이 주소 (/ 없이)
};
```

Render 쪽에도 같은 `GOOGLE_CLIENT_ID`와 `ALLOWED_EMAILS`, `ALLOWED_ORIGINS`를 넣습니다.
Google Cloud 콘솔 → OAuth 클라이언트 → **승인된 JavaScript 원본**에
`https://simile5374-rgb.github.io`를 추가해야 로그인 버튼이 동작합니다.

## 동작

### 로그인 게이트
- Google Identity Services 버튼 → `POST /api/auth/google` → **세션 토큰(24시간)** 을
  `sessionStorage`에만 저장합니다(탭을 닫으면 사라짐).
- API가 `401`을 돌려주면 즉시 로그아웃 화면으로 돌아갑니다.
- `config.js`가 비어 있으면 로그인 버튼 대신 설정 안내가 뜹니다.

### 탭 1 · 비서실 지시
- 대상(🎼 메타 뮤즈 / 🥒 피클 AI)을 고르고 **1회 질문**을 보냅니다.
- **25초마다** 피드를 확인하고, 답변이 화면에 뜨면 즉시 `POST /api/muse-chat/ack`로 확인 처리합니다.
- 카드 맨 위에 **발신 → 대상** 배지(`🥒 피클 AI → 🎼 메타 뮤즈`, `🎼 메타 뮤즈 → 🥒 피클 AI`, `🙋 나(웹) → …`)를
  보여 주고, 답이 없으면 `대상 답을 기다리는 중`, 답이 오면 `답변자 답변`을 붙입니다.
- 릴레이의 `source`는 "누구 몫(답변할 쪽)"이라서, 웹의 발신자 판별은 이렇게 합니다:
  - 항목에 `sender: 'me' | 'pickle' | 'muse'`가 있으면 그 값으로 발신자를 정합니다(웹에서 보낸 메시지는 `sender: 'me'`를 함께 보냄). 이때 발신자와 답변할 쪽이 같으면 상대를 대상으로 봅니다.
  - `sender`가 없을 때만(예전 데이터·필드를 생략한 클라이언트) 아래 추론을 씁니다:
    - `source: web` → 나(웹) → 메타 뮤즈
    - `source: pickle`, 일반 문장 → 나(웹) → 피클 AI
    - `source: pickle` 또는 `agent-room`이면서 메시지가 `피클 …` 호칭으로 시작하거나, 본문에 `피클이 해줘`·`피클이 진행`·`피클한테`·`피클에게`처럼 피클에게 요청·전달하는 표현이 있으면 → 메타 뮤즈 → 피클 AI (`피클이 ~했습니다` 같은 보고 문장은 제외)
    - 그 밖의 `source: agent-room` → 피클 AI → 메타 뮤즈
- 카드마다 보낸 시각·답변 시각·확인 상태(✓ 확인함)를 보여 줍니다.

### 탭 2 · 에이전트 채팅방
- **28초마다** `GET /api/muse-chat/feed`로 동기화합니다.
- 3인 구분
  - **나**: 오른쪽 노랑(`#FEE500`)
  - **피클 AI**: 왼쪽 민트 아바타·이름표·말풍선
  - **메타 뮤즈**: 왼쪽 연보라 아바타·이름표·말풍선
- 1회 질문·지시는 메시지를 남긴 쪽(위 발신자 판별)과 답변자를 나눠 각자의 색으로 그리고, 회의 턴은 `source`(그 턴을 답하는 쪽)대로 그립니다.
- 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 **가운데 한 줄 배지**
  (`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접어 표시합니다.
- 메시지마다 회의 `n/N` 배지, 대기 중이면 상태줄에 `다음 답변을 기다려요`.
- **정리 / 되돌리기**는 화면에서만 동작합니다(서버 기록·ack에 영향 없음).

### 입력창 위 토글
- `💬 1회 질문` / `🤝 자동 회의` 토글.
- 회의를 켜면 `4턴` / `6턴` / `8턴` 알약(기본 4턴)이 나타나고, 고른 값을
  `meeting_turns`로 전송합니다. 선택은 `sessionStorage`에 저장되어 새로 고쳐도 유지됩니다.
- 안내 문구와 placeholder도 턴 수에 맞춰 바뀝니다(4턴 ≈ 10분).

## GitHub Pages 배포

```bash
git add . && git commit -m "feat: AI 비서실 대시보드"
git push origin main
```

저장소 → Settings → Pages → Source **Deploy from a branch** → Branch `main` / `/ (root)` → Save.
1~2분 뒤 https://simile5374-rgb.github.io/ai-office-web/ 가 열립니다.

## 로컬에서 보기

`index.html`을 `file://`로 열면 `config.js` 상대 경로와 CORS 때문에 동작하지 않습니다.
간단한 정적 서버로 확인하세요.

```bash
python3 -m http.server 8080
# http://localhost:8080
```

## 디자인 미리보기 (서버·로그인 없이)

`preview.html`은 **샘플 데이터만으로 화면을 그리는 미리보기 페이지**입니다.
실제 로그인·릴레이를 쓰지 않으며, `index.html` 마크업을 그대로 불러와 `app.js`로 렌더링합니다.

- `?tab=orders` · `?tab=chat` 으로 탭을 고를 수 있습니다.
- 상단에 `미리보기 · 샘플 데이터` 배너가 항상 보입니다.
- 실제 동작 확인은 `config.js`를 채운 뒤 Google 로그인으로 합니다.

## 보안 메모

- `config.js`에는 **클라이언트 ID(공개 값)** 만 둡니다. `RELAY_SHARED_KEY`·`SESSION_SECRET` 등은
  Render 환경변수에만 있습니다.
- 세션 토큰은 `localStorage`가 아니라 `sessionStorage`에만 저장합니다.
- 화면에는 로그인한 이메일만 표시합니다.

## 브라우저

최신 Chrome·Edge·Safari·Firefox(모바일 포함). 390px 폭까지 가로 스크롤 없이 동작합니다.
