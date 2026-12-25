/* AI 비서실 대시보드 (ai-office-web)
 * - Google 로그인 게이트: 세션 토큰은 sessionStorage에만 저장
 * - 탭 1 비서실 지시: 25초 폴링, 화면에 띄우면 즉시 ack
 * - 탭 2 에이전트 채팅방: 28초 피드 동기화, 3인 말풍선, 회의 중계 배지
 * - config.js 외에 어떤 비밀값도 쓰지 않는다.
 */
(() => {
  'use strict';

  const CFG = window.AI_OFFICE_CONFIG || {};
  const KEYS = {
    token: 'aiOffice.session',
    email: 'aiOffice.email',
    turns: 'aiOffice.meetingTurns',
    mode: 'aiOffice.chatMode',
    tab: 'aiOffice.tab',
    target: 'aiOffice.target',
  };
  const ORDERS_POLL_MS = 25000;
  const CHAT_POLL_MS = 28000;
  const ALLOWED_TURNS = [4, 6, 8];

  /* ── 3인 구분과 발신자 판별 ──────────────────────────────
   * 릴레이의 `source`는 "누구 몫(답변할 쪽)"이라서 그 값만으로는 메시지를 남긴 쪽이 보이지 않는다.
   *   - web        : 웹에서 메타 뮤즈에게 보낸 질문 → 발신 나(웹), 답변 메타 뮤즈
   *   - pickle     : 피클 AI 몫 → 보통 웹에서 보낸 질문(발신 나). 메타 뮤즈가 피클에게
   *                  남긴 메시지도 이 source로 들어올 수 있다.
   *   - agent-room : 보통 피클 AI가 메타 뮤즈에게 보낸 지시. 다만 메타 뮤즈가 피클에게
   *                  말을 건 메시지도 같은 source로 들어오므로, '피클 …' 호칭으로 시작하거나
   *                  본문에 '피클이 해줘/진행/처리'·'피클한테'·'피클에게'처럼 피클에게
   *                  요청·전달하는 표현이 있으면 발신 메타 뮤즈·대상 피클 AI로 해석한다.
   */
  const PARTIES = {
    me: { name: '나(웹)', avatar: '🙋', tone: 'me' },
    pickle: { name: '피클 AI', avatar: '🥒', tone: 'pickle' },
    muse: { name: '메타 뮤즈', avatar: '🎼', tone: 'muse' },
  };

  // 피클에게 요청하는 꼬리말(부탁·명령형)과, 짧게 던지는 지시형.
  // "피클이 ~했습니다" 같은 보고 문장은 요청으로 보지 않는다.
  const PICKLE_REQUEST_TAIL = /(?:해\s*줘|해\s*주세요|해\s*주십시오|해\s*주시|해\s*줄래|해\s*줄\s*수|해\s*줘요|해\s*봐|해\s*주라|해\s*줬으면|해\s*주면|해\s*주기|해\s*주도록|해\s*주겠|해\s*주는\s*거|부탁(?:해|드려|드립니다)|맡아\s*줘|맡겨|보내\s*줘|전달해\s*줘|알려\s*줘|넘겨\s*줘)/;
  const PICKLE_TERSE_TAIL = /^(?:좀\s*)?(?:(?:진행|처리|확인|응모|제출|조회|정리|검토|조사|대행|해결|연결|실행|전달|알아봐)\s*해|해|진행|처리|확인|맡아|부탁|대행|응모|제출|조회|정리|검토|조사|찾아|알아봐|연결|실행|보내|전달|해결)(?=$|[\s,;:·~])/;
  const PICKLE_REPORT_TAIL = /^(?:완료|했|됐|되었|되|돼|중|결과|내역|목록|사항|요청|예정|가능|필요|건|할|하는|한|된|해서|하여|둔|둬|놓|놨|온|본|봤|줬|준|줄|주는|드렸|드립|보냈|보냄|시켰|맡겼)/;

  function isPickleRequestTail(tail) {
    if (PICKLE_REQUEST_TAIL.test(tail)) return true;
    const terse = PICKLE_TERSE_TAIL.exec(tail);
    if (!terse) return false;
    const after = tail.slice(terse[0].length).replace(/^\s+/, '');
    return !PICKLE_REPORT_TAIL.test(after);
  }

  function addressesPickle(message) {
    const text = String(message || '').trim();
    if (!text) return false;

    // 1) 문장 맨 앞에서 피클을 부르는 호칭 (전체 문장의 앞부분 기준)
    if (/^(?:안녕(?:하세요)?\s*[!,·~]?\s*)*피클(?:\s*님|\s*아|\s*야)?(?=[\s,!?~.:·-]|$)/.test(text)) return true;

    // 2) 본문에서 피클을 전달 대상으로 지목하는 표현
    if (/피클\s*(?:에게|한테|께)/.test(text)) return true;

    // 3) 본문 중간의 "피클이 해줘/해/진행/처리" 같은 요청 (보고 문장은 제외)
    const mention = /피클(?:\s*님|\s*아|\s*야)?(?:이|가|은|는)?\s*/g;
    let m;
    while ((m = mention.exec(text)) !== null) {
      const rest = text.slice(m.index + m[0].length);
      const tail = rest.split(/[.!?\n]/, 1)[0].slice(0, 60).trim();
      if (tail && isPickleRequestTail(tail)) return true;
    }
    return false;
  }

  // 이 항목을 답할 쪽(누구 몫인지) — 매뉴얼 기준으로 source='pickle'만 피클 AI 몫이다.
  function sourceParty(source) {
    return source === 'pickle' ? PARTIES.pickle : PARTIES.muse;
  }

  // 항목의 발신자·대상(답을 기다리는 쪽)·답변자를 돌려준다.
  // 답변자는 릴레이 기준(누구 몫인지 source)이라 메타 뮤즈가 자기 메시지에 단
  // 답(예: 폴러가 같은 source 항목에 답을 단 경우)도 실제 작성자대로 표시된다.
  // item.sender('me' | 'pickle' | 'muse')가 있으면 그 값으로 발신자를 정하고,
  // 없을 때만(예전 데이터·필드를 생략한 클라이언트) 기존 추론을 쓴다.
  const EXPLICIT_SENDERS = { me: PARTIES.me, pickle: PARTIES.pickle, muse: PARTIES.muse };

  function resolveParties(item) {
    const answerer = sourceParty(item.source);
    const explicit = item && Object.prototype.hasOwnProperty.call(EXPLICIT_SENDERS, item.sender) ? EXPLICIT_SENDERS[item.sender] : null;
    if (explicit) {
      // 발신자와 답변할 쪽이 같게 들어온 경우(예: 메타 뮤즈가 agent-room으로 보낸 메시지)는
      // 상대를 대상으로 본다.
      let recipient = answerer;
      if (explicit === answerer) {
        recipient = explicit === PARTIES.pickle ? PARTIES.muse : PARTIES.pickle;
      }
      return { sender: explicit, recipient: recipient, answerer: answerer };
    }
    if (item.source === 'web') return { sender: PARTIES.me, recipient: answerer, answerer: answerer };
    if (addressesPickle(item.message)) return { sender: PARTIES.muse, recipient: PARTIES.pickle, answerer: answerer };
    if (item.source === 'pickle') return { sender: PARTIES.me, recipient: answerer, answerer: answerer };
    return { sender: PARTIES.pickle, recipient: answerer, answerer: answerer };
  }

  const state = {
    token: '',
    email: '',
    tab: 'orders',
    mode: 'single',
    turns: 4,
    orderTarget: 'web',
    chatTarget: 'web',
    feed: [],
    hiddenBlocks: new Set(),
    clearStack: [],
    acked: new Set(),
    renderedBlockIds: [],
    timers: {},
    syncing: false,
    busyChat: false,
    busyOrder: false,
    visibilityBound: false,
  };

  class ApiError extends Error {
    constructor(status, payload) {
      const detail = payload && typeof payload.detail === 'string' ? payload.detail : '';
      super(detail || (payload && payload.error) || 'HTTP ' + status);
      this.status = status;
      this.payload = payload || {};
    }

    get detail() {
      return typeof this.payload.detail === 'string' ? this.payload.detail : '';
    }
  }

  /* ── 작은 도우미 ─────────────────────────────────────── */
  const byId = (id) => document.getElementById(id);

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.keys(props || {}).forEach((key) => {
      const value = props[key];
      if (value === null || value === undefined) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else node.setAttribute(key, value);
    });
    if (children !== undefined) {
      (Array.isArray(children) ? children : [children]).forEach((child) => {
        if (child === null || child === undefined || child === false) return;
        node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
      });
    }
    return node;
  }

  function timeLabel(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function isRecent(iso, minutes) {
    const date = Date.parse(iso);
    if (!date) return false;
    return Date.now() - date < (minutes || 180) * 60 * 1000;
  }

  function baseUrl() {
    return String(CFG.RELAY_BASE_URL || '').trim().replace(/\/+$/, '');
  }

  function configProblem() {
    const clientId = String(CFG.GOOGLE_CLIENT_ID || '').trim();
    if (!clientId || clientId.indexOf('YOUR_GOOGLE_CLIENT_ID') !== -1) {
      return 'config.js의 GOOGLE_CLIENT_ID를 채워 주세요. (Google Cloud OAuth 웹 클라이언트 ID)';
    }
    const base = baseUrl();
    if (!base || base.indexOf('YOUR-RELAY') !== -1 || !/^https?:\/\//.test(base)) {
      return 'config.js의 RELAY_BASE_URL을 Render 릴레이 주소로 채워 주세요.';
    }
    return '';
  }

  function toast(message) {
    const node = byId('toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(state.timers.toast);
    state.timers.toast = setTimeout(() => {
      node.hidden = true;
    }, 2600);
  }

  /* ── API ─────────────────────────────────────────────── */
  async function api(path, options) {
    const opts = options || {};
    const base = baseUrl();
    if (!base) throw new ApiError(0, { detail: '릴레이 주소(config.js)가 설정되지 않았어요.' });

    const headers = { Accept: 'application/json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    const token = state.token || sessionStorage.getItem(KEYS.token) || '';
    if (opts.auth !== false && token) headers.Authorization = 'Bearer ' + token;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout || 30000);
    let response;
    try {
      response = await fetch(base + path, {
        method: opts.method || 'GET',
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        mode: 'cors',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      const timedOut = error && error.name === 'AbortError';
      throw new ApiError(0, {
        detail: timedOut ? '응답이 늦어요. 잠시 뒤 다시 시도해 주세요.' : '릴레이에 연결하지 못했어요.',
      });
    }
    clearTimeout(timer);

    const raw = await response.text();
    let payload = {};
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch (_) {
        payload = { detail: raw.slice(0, 200) };
      }
    }

    if (response.status === 401 && opts.auth !== false) {
      signOut('세션이 만료됐어요. 다시 로그인해 주세요.');
      throw new ApiError(401, payload);
    }
    if (!response.ok) throw new ApiError(response.status, payload);
    return payload;
  }

  function errorText(error) {
    if (error instanceof ApiError) {
      if (error.status === 429) return '요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.';
      if (error.status === 403) return error.detail || '허용되지 않은 요청이에요.';
      if (error.status === 422) return '내용을 다시 확인해 주세요.';
      return error.detail || '요청을 처리하지 못했어요.';
    }
    return '알 수 없는 오류가 났어요.';
  }

  /* ── 로그인 ──────────────────────────────────────────── */
  let gisInitialized = false;

  function setLoginError(message) {
    const node = byId('login-error');
    node.textContent = message || '';
    node.hidden = !message;
  }

  function showConfigWarning(message) {
    const node = byId('config-warning');
    node.textContent = message || '';
    node.hidden = !message;
    if (message) byId('gsi-button').hidden = true;
  }

  function waitForGis(timeout) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
        if (Date.now() - started > (timeout || 10000)) return reject(new Error('gis timeout'));
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  function initGoogle() {
    const problem = configProblem();
    if (problem) {
      showConfigWarning(problem);
      return;
    }
    waitForGis()
      .then(() => {
        if (gisInitialized) return;
        gisInitialized = true;
        window.google.accounts.id.initialize({
          client_id: String(CFG.GOOGLE_CLIENT_ID).trim(),
          callback: onCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: 'popup',
        });
        window.google.accounts.id.renderButton(byId('gsi-button'), {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          shape: 'pill',
          logo_alignment: 'left',
          locale: 'ko',
          width: 300,
        });
      })
      .catch(() => setLoginError('Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.'));
  }

  async function onCredential(response) {
    if (!response || !response.credential) return;
    setLoginError('');
    try {
      const data = await api('/api/auth/google', {
        method: 'POST',
        body: { credential: response.credential },
        auth: false,
      });
      persistSession(data);
      enterApp();
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setLoginError(error.detail || '허용된 계정이 아니에요. ALLOWED_EMAILS를 확인해 주세요.');
      } else {
        setLoginError('로그인에 실패했어요. 잠시 후 다시 시도해 주세요.');
      }
    }
  }

  function persistSession(data) {
    state.token = data.token;
    state.email = data.email || '';
    sessionStorage.setItem(KEYS.token, state.token);
    sessionStorage.setItem(KEYS.email, state.email);
  }

  function signOut(message) {
    stopTimers();
    sessionStorage.removeItem(KEYS.token);
    sessionStorage.removeItem(KEYS.email);
    state.token = '';
    state.email = '';
    state.feed = [];
    state.hiddenBlocks.clear();
    state.clearStack = [];
    state.acked.clear();
    state.renderedBlockIds = [];
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (_) {
        /* 무시 */
      }
    }
    byId('app-view').hidden = true;
    byId('login-view').hidden = false;
    byId('splash').hidden = true;
    setLoginError(message || '');
    initGoogle();
  }

  function enterApp() {
    byId('login-view').hidden = true;
    byId('app-view').hidden = false;
    byId('splash').hidden = true;
    byId('me-chip').textContent = state.email || '로그인됨';
    byId('me-chip').title = state.email || '';
    switchTab(state.tab, { silent: true });
    renderComposerState();
    renderOrders();
    renderChat();
    syncFeed({ reason: 'enter' });
  }

  /* ── 탭·폴링 ─────────────────────────────────────────── */
  function switchTab(tab, options) {
    const target = tab === 'chat' ? 'chat' : 'orders';
    state.tab = target;
    sessionStorage.setItem(KEYS.tab, target);
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), (button) => {
      const active = button.dataset.tab === target;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    byId('panel-orders').hidden = target !== 'orders';
    byId('panel-chat').hidden = target !== 'chat';
    schedulePolling();
    if (!options || !options.silent) syncFeed({ reason: 'tab' });
  }

  function stopTimers() {
    ['orders', 'chat', 'quick'].forEach((key) => {
      if (state.timers[key]) {
        clearInterval(state.timers[key]);
        clearTimeout(state.timers[key]);
        state.timers[key] = null;
      }
    });
  }

  function schedulePolling() {
    stopTimers();
    if (!state.token) return;
    if (state.tab === 'orders') {
      state.timers.orders = setInterval(() => syncFeed({ reason: 'orders-poll' }), ORDERS_POLL_MS);
    } else {
      state.timers.chat = setInterval(() => syncFeed({ reason: 'chat-poll' }), CHAT_POLL_MS);
    }
  }

  function scheduleQuickSync(delay) {
    if (state.timers.quick) clearTimeout(state.timers.quick);
    state.timers.quick = setTimeout(() => syncFeed({ reason: 'quick' }), delay || 1500);
  }

  async function syncFeed(options) {
    const opts = options || {};
    if (!state.token || state.syncing) return;
    state.syncing = true;
    try {
      const data = await api('/api/muse-chat/feed?limit=120');
      state.feed = Array.isArray(data.items) ? data.items : [];
      setSyncLabel(new Date());
      renderOrders();
      renderChat({ keepScroll: true });
      updateStatusLines();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        if (opts.reason === 'manual') toast(errorText(error));
        if (opts.reason === 'enter') setLoginError('');
      }
    } finally {
      state.syncing = false;
    }
  }

  function setSyncLabel(date) {
    const text = '동기화 ' + date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
    byId('chat-sync').textContent = text;
    byId('order-sync').textContent = text;
  }

  /* ── ack ─────────────────────────────────────────────── */
  function ackItems(ids) {
    if (!ids || !ids.length) return;
    if (document.visibilityState !== 'visible') return;
    const fresh = [];
    ids.forEach((id) => {
      if (id && !state.acked.has(id) && !fresh.includes(id)) fresh.push(id);
    });
    if (!fresh.length) return;
    fresh.forEach((id) => state.acked.add(id));
    state.feed.forEach((item) => {
      if (fresh.includes(item.id)) item.acked = true;
    });
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: fresh } }).catch(() => {
      fresh.forEach((id) => state.acked.delete(id));
    });
  }

  /* ── 탭 1: 비서실 지시 ───────────────────────────────── */
  function renderOrders() {
    const list = byId('order-list');
    if (!list) return;
    const items = state.feed.filter((item) => !item.meeting_id).slice(-30).reverse();
    list.textContent = '';
    byId('order-empty').hidden = items.length > 0;
    const pendingAcks = [];
    items.forEach((item) => {
      list.appendChild(orderNode(item));
      if (item.status === 'done' && item.reply && !item.acked) pendingAcks.push(item.id);
    });
    if (state.tab === 'orders') ackItems(pendingAcks);
  }

  function orderNode(item) {
    const { sender, recipient, answerer } = resolveParties(item);
    const node = el('li', { class: 'card order-card' });

    const top = el('div', { class: 'order-top' });
    const direction = el('div', {
      class: 'order-direction',
      'aria-label': sender.name + ' → ' + recipient.name,
    });
    direction.appendChild(el('span', { class: 'order-target tone-' + sender.tone }, sender.avatar + ' ' + sender.name));
    direction.appendChild(el('span', { class: 'order-arrow', 'aria-hidden': 'true' }, '→'));
    direction.appendChild(el('span', { class: 'order-target tone-' + recipient.tone }, recipient.avatar + ' ' + recipient.name));
    top.appendChild(direction);
    top.appendChild(el('span', { class: 'order-time' }, timeLabel(item.created_at)));
    node.appendChild(top);

    node.appendChild(el('p', { class: 'order-question' }, item.message || ''));

    const replyBox = el('div', { class: 'order-reply' });
    if (item.reply) {
      replyBox.appendChild(
        el('div', { class: 'reply-head tone-' + answerer.tone }, answerer.avatar + ' ' + answerer.name + ' 답변')
      );
      replyBox.appendChild(el('div', { class: 'reply-text' }, item.reply));
    } else {
      replyBox.appendChild(el('span', { class: 'waiting' }, recipient.name + ' 답을 기다리는 중'));
    }
    node.appendChild(replyBox);

    const foot = el('div', { class: 'order-foot' });
    foot.appendChild(el('span', {}, item.reply ? '답변 ' + timeLabel(item.replied_at) : '보냄 ' + timeLabel(item.created_at)));
    if (item.reply) {
      foot.appendChild(el('span', { class: 'ack-chip' + (item.acked ? ' is-acked' : '') }, item.acked ? '✓ 확인함' : '확인 전'));
    } else {
      foot.appendChild(el('span', { class: 'ack-chip' }, '대기 중'));
    }
    node.appendChild(foot);
    return node;
  }

  function setOrderStatus(text, kind) {
    const node = byId('order-status');
    node.textContent = text;
    node.className = 'status-line' + (kind ? ' is-' + kind : '');
    if (state.timers.orderStatus) clearTimeout(state.timers.orderStatus);
    if (kind === 'error') {
      state.timers.orderStatus = setTimeout(() => {
        if (state.token) updateStatusLines();
      }, 6000);
    }
  }

  function setOrderBusy(busy) {
    state.busyOrder = busy;
    byId('order-send').disabled = busy;
  }

  async function sendOrder(event) {
    if (event) event.preventDefault();
    if (state.busyOrder) return;
    const input = byId('order-message');
    const text = input.value.trim();
    if (!text) {
      setOrderStatus('보낼 내용을 먼저 적어 주세요.', 'error');
      input.focus();
      return;
    }
    setOrderBusy(true);
    setOrderStatus('보내는 중…');
    try {
      const data = await api('/api/muse-chat/send', {
        method: 'POST',
        body: { message: text, meeting_turns: 1, source: state.orderTarget, sender: 'me' },
      });
      input.value = '';
      upsertFeedItem(data.item);
      renderOrders();
      setOrderStatus('보냈어요. 다음 답변을 기다려요', 'waiting');
      scheduleQuickSync();
    } catch (error) {
      setOrderStatus(errorText(error), 'error');
    } finally {
      setOrderBusy(false);
    }
  }

  /* ── 탭 2: 채팅방 ────────────────────────────────────── */
  function upsertFeedItem(item) {
    if (!item || !item.id) return;
    const index = state.feed.findIndex((entry) => entry.id === item.id);
    if (index >= 0) state.feed[index] = Object.assign({}, state.feed[index], item);
    else state.feed.push(item);
    state.feed.sort((a, b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0));
  }

  function questionText(item) {
    const raw = item.message || '';
    const match = raw.match(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제\s*:\s*([^\n]*)/);
    if (!match) return raw;
    return (match[1] || item.topic || '').trim();
  }

  function relayText(item, speaker) {
    const turn = item.turn_index + '/' + item.max_turns;
    if (item.status === 'pending') return '🤝 회의 ' + turn + ' · ' + speaker.name + '에게 전달 중';
    return '🤝 회의 ' + turn + ' · ' + speaker.name + ' 답변 도착';
  }

  function buildBlocks(items) {
    const blocks = [];
    let order = 0;
    (items || []).forEach((item) => {
      const turn = Number(item.turn_index || 0);
      const maxTurns = Number(item.max_turns || 0);
      const inMeeting = Boolean(item.meeting_id) && turn > 0 && maxTurns > 0;

      if (inMeeting) {
        // 회의 턴: source가 그 턴을 답하는 쪽이다.
        const speaker = sourceParty(item.source);
        const badge = turn + '/' + maxTurns;
        if (turn >= 2) {
          blocks.push({
            kind: 'relay',
            id: item.id + ':relay',
            order: order++,
            at: item.created_at,
            done: item.status === 'done',
            text: relayText(item, speaker),
          });
        } else {
          blocks.push({
            kind: 'me',
            id: item.id + ':q',
            order: order++,
            at: item.created_at,
            text: questionText(item),
            badge: badge,
          });
        }

        if (item.reply) {
          blocks.push({
            kind: 'them',
            id: item.id + ':a',
            order: order++,
            at: item.replied_at || item.created_at,
            text: item.reply,
            badge: badge,
            name: speaker.name,
            avatar: speaker.avatar,
            tone: speaker.tone,
            ackId: item.id,
            acked: Boolean(item.acked),
          });
        }
        return;
      }

      // 1회 질문·지시: 메시지를 남긴 쪽과 답할 쪽을 나눠 그린다.
      const { sender, answerer } = resolveParties(item);
      if (sender === PARTIES.me) {
        blocks.push({
          kind: 'me',
          id: item.id + ':q',
          order: order++,
          at: item.created_at,
          text: item.message || '',
        });
      } else {
        blocks.push({
          kind: 'them',
          id: item.id + ':q',
          order: order++,
          at: item.created_at,
          text: item.message || '',
          name: sender.name,
          avatar: sender.avatar,
          tone: sender.tone,
        });
      }

      if (item.reply) {
        blocks.push({
          kind: 'them',
          id: item.id + ':a',
          order: order++,
          at: item.replied_at || item.created_at,
          text: item.reply,
          name: answerer.name,
          avatar: answerer.avatar,
          tone: answerer.tone,
          ackId: item.id,
          acked: Boolean(item.acked),
        });
      }
    });
    return blocks.sort((a, b) => {
      const ta = Date.parse(a.at) || 0;
      const tb = Date.parse(b.at) || 0;
      return ta === tb ? a.order - b.order : ta - tb;
    });
  }

  function blockNode(block) {
    if (block.kind === 'relay') {
      const wrap = el('div', { class: 'relay-badge' });
      wrap.appendChild(el('span', { class: block.done ? 'relay-done' : '' }, block.text));
      return wrap;
    }
    const mine = block.kind === 'me';
    const row = el('div', { class: 'msg ' + (mine ? 'msg-me' : 'msg-them tone-' + block.tone) });
    if (!mine) row.appendChild(el('div', { class: 'avatar', 'aria-hidden': 'true' }, block.avatar));

    const body = el('div', { class: 'msg-body' });
    if (!mine) body.appendChild(el('div', { class: 'msg-name' }, block.name));

    const bubble = el('div', { class: 'bubble ' + (mine ? 'bubble-me' : 'bubble-them') }, block.text);
    body.appendChild(bubble);

    const meta = el('div', { class: 'msg-meta' });
    meta.appendChild(el('span', {}, (mine ? '나' : block.name) + ' · ' + timeLabel(block.at)));
    if (block.badge) meta.appendChild(el('span', { class: 'badge' }, '회의 ' + block.badge));
    body.appendChild(meta);

    row.appendChild(body);
    return row;
  }

  function renderChat(options) {
    const opts = options || {};
    const feed = byId('chat-feed');
    if (!feed) return;
    const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 140;

    const blocks = buildBlocks(state.feed).filter((block) => !state.hiddenBlocks.has(block.id));
    feed.textContent = '';
    state.renderedBlockIds = blocks.map((block) => block.id);
    blocks.forEach((block) => feed.appendChild(blockNode(block)));
    byId('chat-empty').hidden = blocks.length > 0;

    if (state.tab === 'chat') {
      ackItems(
        blocks
          .filter((block) => block.kind === 'them' && block.ackId && !block.acked)
          .map((block) => block.ackId)
      );
    }

    updateUndoButton();
    if (!opts.keepScroll || nearBottom) feed.scrollTop = feed.scrollHeight;
  }

  function updateUndoButton() {
    byId('undo-clear').disabled = state.clearStack.length === 0;
  }

  function clearView() {
    if (!state.renderedBlockIds.length) {
      toast('정리할 대화가 없어요.');
      return;
    }
    const ids = state.renderedBlockIds.slice();
    ids.forEach((id) => state.hiddenBlocks.add(id));
    state.clearStack.push(ids);
    if (state.clearStack.length > 20) state.clearStack.shift();
    renderChat();
    toast('화면에서만 정리했어요. 서버 기록은 그대로예요.');
  }

  function undoClear() {
    const ids = state.clearStack.pop();
    if (!ids) return;
    ids.forEach((id) => state.hiddenBlocks.delete(id));
    renderChat();
  }

  function renderComposerState() {
    const meeting = state.mode === 'meeting';
    byId('turn-pills').hidden = !meeting;
    byId('chat-target-wrap').hidden = meeting;

    Array.prototype.forEach.call(document.querySelectorAll('#chat-mode .segment'), (button) => {
      const active = button.dataset.mode === state.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    Array.prototype.forEach.call(document.querySelectorAll('#turn-pills .pill'), (button) => {
      const active = Number(button.dataset.turns) === state.turns;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    byId('composer-hint').textContent = meeting
      ? state.turns + '턴 회의 · 메타 뮤즈가 먼저 제안하고 ' + (state.turns - 1) + '턴 더 주고받아요 (약 ' +
        Math.round(state.turns * 2.5) + '분)'
      : '한 번 묻고 답을 기다려요.';

    byId('chat-input').placeholder = meeting
      ? state.turns + '턴 회의 주제를 적어 주세요.'
      : '질문을 적어 주세요.';
  }

  function setChatStatus(text, kind) {
    const node = byId('chat-status');
    node.textContent = text;
    node.className = 'status-line' + (kind ? ' is-' + kind : '');
  }

  function updateStatusLines() {
    const waiting = state.feed.filter((item) => item.status === 'pending' && isRecent(item.created_at, 180)).length;
    if (!state.busyChat) {
      if (waiting > 0) setChatStatus('다음 답변을 기다려요', 'waiting');
      else setChatStatus('대기 중', '');
    }
    if (!state.busyOrder) {
      if (waiting > 0) setOrderStatus('다음 답변을 기다려요', 'waiting');
      else setOrderStatus('보낼 준비가 됐어요', '');
    }
  }

  function autoGrow() {
    const input = byId('chat-input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 132) + 'px';
  }

  async function sendChat() {
    if (state.busyChat) return;
    const input = byId('chat-input');
    const text = input.value.trim();
    if (!text) {
      setChatStatus('보낼 내용을 먼저 적어 주세요.', 'error');
      input.focus();
      return;
    }
    const meeting = state.mode === 'meeting';
    state.busyChat = true;
    byId('chat-send').disabled = true;
    setChatStatus('보내는 중…', '');
    try {
      const data = await api('/api/muse-chat/send', {
        method: 'POST',
        body: {
          message: text,
          meeting_turns: meeting ? state.turns : 1,
          source: meeting ? 'web' : state.chatTarget,
          sender: 'me',
        },
      });
      input.value = '';
      autoGrow();
      upsertFeedItem(data.item);
      renderChat();
      setChatStatus('다음 답변을 기다려요', 'waiting');
      scheduleQuickSync(1600);
    } catch (error) {
      setChatStatus(errorText(error), 'error');
    } finally {
      state.busyChat = false;
      byId('chat-send').disabled = false;
    }
  }

  /* ── 환경설정 저장 ───────────────────────────────────── */
  function hydratePreferences() {
    const savedTab = sessionStorage.getItem(KEYS.tab);
    if (savedTab === 'chat' || savedTab === 'orders') state.tab = savedTab;

    const savedMode = sessionStorage.getItem(KEYS.mode);
    if (savedMode === 'meeting' || savedMode === 'single') state.mode = savedMode;

    const savedTurns = Number(sessionStorage.getItem(KEYS.turns));
    if (ALLOWED_TURNS.indexOf(savedTurns) !== -1) state.turns = savedTurns;

    const savedTarget = sessionStorage.getItem(KEYS.target);
    if (savedTarget === 'pickle' || savedTarget === 'web') {
      state.chatTarget = savedTarget;
      state.orderTarget = savedTarget;
    }

    byId('chat-target').value = state.chatTarget;
    Array.prototype.forEach.call(document.querySelectorAll('#order-target .segment'), (button) => {
      const active = button.dataset.source === state.orderTarget;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  /* ── 이벤트 ──────────────────────────────────────────── */
  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), (button) => {
      button.addEventListener('click', () => switchTab(button.dataset.tab));
    });

    byId('logout').addEventListener('click', () => signOut('로그아웃했어요.'));

    byId('order-form').addEventListener('submit', sendOrder);

    Array.prototype.forEach.call(document.querySelectorAll('#order-target .segment'), (button) => {
      button.addEventListener('click', () => {
        state.orderTarget = button.dataset.source;
        sessionStorage.setItem(KEYS.target, state.orderTarget);
        Array.prototype.forEach.call(document.querySelectorAll('#order-target .segment'), (other) => {
          const active = other === button;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('#chat-mode .segment'), (button) => {
      button.addEventListener('click', () => {
        state.mode = button.dataset.mode === 'meeting' ? 'meeting' : 'single';
        sessionStorage.setItem(KEYS.mode, state.mode);
        renderComposerState();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll('#turn-pills .pill'), (button) => {
      button.addEventListener('click', () => {
        state.turns = Number(button.dataset.turns) || 4;
        sessionStorage.setItem(KEYS.turns, String(state.turns));
        renderComposerState();
      });
    });

    byId('chat-target').addEventListener('change', (event) => {
      state.chatTarget = event.target.value === 'pickle' ? 'pickle' : 'web';
      sessionStorage.setItem(KEYS.target, state.chatTarget);
    });

    byId('chat-send').addEventListener('click', sendChat);

    byId('chat-input').addEventListener('input', autoGrow);
    byId('chat-input').addEventListener('keydown', (event) => {
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (event.key === 'Enter' && !event.shiftKey && !coarse) {
        event.preventDefault();
        sendChat();
      }
    });

    byId('clear-chat').addEventListener('click', clearView);
    byId('undo-clear').addEventListener('click', undoClear);

    if (!state.visibilityBound) {
      state.visibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.token) syncFeed({ reason: 'visible' });
      });
    }
  }

  /* ── 시작 ────────────────────────────────────────────── */
  async function boot() {
    bindEvents();
    hydratePreferences();
    renderComposerState();

    const problem = configProblem();
    if (problem) showConfigWarning(problem);

    const token = sessionStorage.getItem(KEYS.token) || '';
    state.token = token;
    if (token) {
      try {
        const me = await api('/api/auth/me');
        state.email = me.email || sessionStorage.getItem(KEYS.email) || '';
        enterApp();
        return;
      } catch (error) {
        if (error instanceof ApiError && error.status !== 401) {
          byId('splash').hidden = true;
          byId('login-view').hidden = false;
          byId('config-warning').hidden = true;
          setLoginError(error.status === 0 ? '릴레이에 연결하지 못했어요. config.js의 주소를 확인해 주세요.' : '세션을 확인하지 못했어요.');
          initGoogle();
          return;
        }
        // 401이면 signOut()이 이미 로그인 화면으로 돌렸다.
        byId('splash').hidden = true;
        initGoogle();
        return;
      }
    }

    byId('splash').hidden = true;
    byId('login-view').hidden = false;
    showConfigWarning(problem || '');
    initGoogle();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
