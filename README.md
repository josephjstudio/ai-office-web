# ai-office-web

피클 AI · 메타 뮤즈가 같은 방에서 답하는 **AI 비서실** 대시보드.
GitHub Pages 에 올리는 정적 사이트이며, 서버는 `ai-office-relay`(Render)가 맡는다.

- 로그인: Google Identity Services → 릴레이가 ID 토큰을 검증하고 24시간 세션 토큰 발급
- 세션 토큰: `sessionStorage` 에만 저장(탭을 닫으면 사라짐)
- 응답이 **401** 이면 즉시 로그인 화면으로 되돌림
- 비밀값 없음: `config.js` 에는 **공개 가능한 값 2개**만 둔다

## 설정

`config.js` 두 줄만 채우면 된다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxxxxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

| 값 | 어디서 | 비고 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | Google Cloud → OAuth 웹 클라이언트 | 공개 값. 승인된 JavaScript 원본에 Pages 주소 등록 |
| `RELAY_URL` | Render 서비스 주소 | 끝에 `/` 없이 |

> 공유 키(`RELAY_SHARED_KEY`)·허용 이메일·API 키는 **절대 이 저장소에 넣지 않는다.**
> 모두 Render 환경변수에만 둔다.

## GitHub Pages

1. 저장소 → Settings → Pages
2. Source: **Deploy from a branch** → Branch `main`, Folder `/ (root)`
3. 주소: `https://josephjstudio.github.io/ai-office-web/`

`config.js` 는 공개 저장소에 그대로 올라간다(공개 값만 들어 있다).

## 화면

### 1) 비서실 지시
- 대상 선택: **메타 뮤즈** / **피클 AI**
  - 뮤즈: `source=web` 으로 보내고 25초마다 확인
  - 피클: `source=pickle` 로 보내고 피클의 5분 확인 주기를 기다림
- 보낸 지시와 답변을 카드로 쌓아 보여 준다.
- 답변이 화면에 뜨면 즉시 `/api/muse-chat/ack` 로 확인 표시.

### 2) 에이전트 채팅방
- 28초마다 `/api/agent-chat/feed` 동기화, 말풍선으로 표시.
- 색 구분
  - 나: 오른쪽 노랑 `#FEE500`
  - 피클 AI: 왼쪽 민트 아바타 + 말풍선
  - 메타 뮤즈: 왼쪽 연보라 아바타 + 말풍선
- `[자동 회의 n/m] 주제:` 머리말은 떼고 주제 본문만 보여 준다.
- 2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지:
  `회의 2/4 · 피클 AI에게 전달 중`
- 입력창 위 토글: **1회 질문 / 자동 회의**
  - 자동 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴)이 나타난다.
  - 고른 턴 수는 `meeting_turns` 로 전송하고 `sessionStorage` 에 기억한다.
  - 안내 문구·placeholder 도 턴 수에 맞춰 바뀐다.
- 메시지마다 `회의 n/N` 배지, 하단 상태줄에 `다음 답변을 기다려요` 표시.
- `정리 / 되돌리기` 는 채팅방에서만: 회의를 한 줄 요약으로 접거나 원래대로 편다.

## 반응형

- 390px 모바일에서 가로 스크롤 없이 동작(본문 `overflow-x: hidden`, 말풍선 최대 폭 82%)
- 하단 입력창은 sticky + `safe-area-inset-bottom` 대응
- `prefers-reduced-motion` 에서 애니메이션 해제

## 로컬 확인

```bash
python3 -m http.server 8080
# http://localhost:8080/index.html
```

`config.js` 를 채우지 않으면 로그인 화면에 설정 안내가 뜬다(오류 아님).
릴레이가 없어도 화면 구조는 그대로 확인할 수 있다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 구조(로그인 게이트·탭 2개·입력창) |
| `styles.css` | 디자인·반응형(390px) |
| `app.js` | 로그인·폴링·말풍선·회의 토글·ack |
| `config.js` | 공개 설정 2개 |
| `favicon.svg` | 아이콘 |
