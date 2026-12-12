/* AI 비서실 대시보드 공개 설정
 *
 * 여기에는 **공개 값만** 둡니다.
 * RELAY_SHARED_KEY·SESSION_SECRET·GITHUB_TOKEN 같은 비밀값은 절대 넣지 마세요.
 * 비밀값은 Render의 환경변수에만 존재합니다.
 */
window.AI_OFFICE_CONFIG = {
  // Google Cloud 콘솔 > 사용자 인증 정보 > OAuth 2.0 클라이언트 ID (웹 애플리케이션)
  // Render의 GOOGLE_CLIENT_ID와 같은 값을 넣습니다. (공개 값)
  GOOGLE_CLIENT_ID: '574055867707-3r78b10j4o9cpc96casvv2sjmq834hra.apps.googleusercontent.com',

  // Render에서 만든 릴레이 주소. 끝에 / 를 붙이지 않습니다. (예: https://ai-office-relay.onrender.com)
  RELAY_BASE_URL: 'https://ai-office-relay-wubo.onrender.com',
};
