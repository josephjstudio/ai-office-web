/*
 * AI 비서실 — 대시보드 로직
 *
 * 원칙
 *  - 비밀값 없음. config.js 에는 GOOGLE_CLIENT_ID, RELAY_URL 만 둔다.
 *  - 세션 토큰은 sessionStorage 에만 저장한다(탭을 닫으면 사라진다).
 *  - API 가 401 을 주면 곧바로 로그인 화면으로 되돌린다.
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  var KEYS = {
    session: "aiOffice.session.v1",
    tab: "aiOffice.tab.v1",
    mode: "aiOffice.mode.v1",
    turns: "aiOffice.turns.v1",
    target: "aiOffice.target.v1",
    view: "aiOffice.view.v1"
  };

  var POLL_DESK_MS = 25000; // 비서실 지시: 25초
  var POLL_CHAT_MS = 28000; // 에이전트 채팅방: 28초
  var DEFAULT_TURNS = 4;

  var state = {
    session: null,
    tab: "desk",
    target: "muse",
    mode: "single",
    turns: DEFAULT_TURNS,
    view: "full",
    items: [],
    syncing: false,
    sending: false,
    deskTimer: null,
    chatTimer: null,
    googleTries: 0,
    lastSync: null
  };

  var els = {};

  // ────────────────────────────────────────────────────────────── DOM helpers
  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function cacheDom() {
    [
      "login-screen", "app-screen", "gsi-button", "login-message", "config-warning",
      "account-email", "logout-btn", "tab-desk", "tab-chat", "panel-desk", "panel-chat",
      "desk-form", "desk-input", "desk-send", "desk-hint", "desk-list", "desk-empty",
      "desk-status", "target-group", "chat-log", "chat-empty", "chat-sync",
      "btn-compact", "btn-restore", "composer", "mode-group", "turn-pills",
      "composer-hint", "chat-input", "chat-send", "wait-line", "toast"
    ].forEach(function (id) { els[id] = $(id); });
  }

  // ─────────────────────────────────────────────────────────────── session
  function readSession() {
    try {
      var raw = sessionStorage.getItem(KEYS.session);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expiresAt && Date.now() > parsed.expiresAt) {
        sessionStorage.removeItem(KEYS.session);
        return null;
      }
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function saveSession(session) {
    try { sessionStorage.setItem(KEYS.session, JSON.stringify(session)); } catch (err) { /* private mode */ }
  }

  function clearSession() {
    state.session = null;
    try { sessionStorage.removeItem(KEYS.session); } catch (err) { /* noop */ }
  }

  // ─────────────────────────────────────────────────────────────── api
  function api(path, options) {
    options = options || {};
    if (!RELAY) {
      return Promise.reject(new Error("config.js 의 RELAY_URL 이 비어 있습니다"));
    }

    var headers = {};
    var init = { method: options.method || "GET", headers: headers };
    if (state.session && state.session.token && path !== "/api/auth/google") {
      headers.Authorization = "Bearer " + state.session.token;
    }
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

    return fetch(RELAY + path, init).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.status === 401 && path !== "/api/auth/google") {
          handleUnauthorized(data && data.detail);
          throw new Error((data && data.detail) || "세션이 만료됐습니다");
        }
        if (!res.ok) {
          var detail = data && data.detail;
          var message;
          if (typeof detail === "string") message = detail;
          else if (Array.isArray(detail)) message = "입력 값을 확인해 주세요";
          else if (res.status === 429) message = "요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요";
          else message = "요청을 처리하지 못했어요 (" + res.status + ")";
          throw new Error(message);
        }
        return data || {};
      });
    });
  }

  // ─────────────────────────────────────────────────────────── login gate
  function showLogin(message) {
    stopPolling();
    if (els["app-screen"]) els["app-screen"].hidden = true;
    els["login-screen"].hidden = false;
    if (message) setLoginMessage(message, "error");
    window.scrollTo(0, 0);
  }

  function setLoginMessage(text, kind) {
    var node = els["login-message"];
    if (!node) return;
    if (!text) { node.hidden = true; node.textContent = ""; return; }
    node.hidden = false;
    node.textContent = text;
    node.dataset.kind = kind || "error";
  }

  function enterApp() {
    els["login-screen"].hidden = true;
    els["app-screen"].hidden = false;
    setLoginMessage("");
    els["account-email"].textContent = state.session ? state.session.email || "" : "";
    els["account-email"].title = state.session ? state.session.email || "" : "";
    applyTab(state.tab, false);
    startPolling();
  }

  function handleUnauthorized(detail) {
    clearSession();
    showLogin(detail || "세션이 만료됐어요. 다시 로그인해 주세요.");
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      setLoginMessage("Google 로그인 응답을 받지 못했어요.", "error");
      return;
    }
    setLoginMessage("확인 중…", "info");
    els["gsi-button"].dataset.loading = "true";

    api("/api/auth/google", { method: "POST", body: { credential: response.credential } })
      .then(function (data) {
        var ttl = Number(data.expires_in) > 0 ? Number(data.expires_in) : 24 * 3600;
        var session = {
          token: data.token,
          email: data.email || "",
          name: data.name || "",
          picture: data.picture || "",
          expiresAt: Date.now() + ttl * 1000
        };
        saveSession(session);
        state.session = session;
        setLoginMessage("");
        enterApp();
      })
      .catch(function (err) {
        setLoginMessage(err.message || "로그인에 실패했어요.", "error");
      })
      .then(function () {
        els["gsi-button"].dataset.loading = "";
      });
  }

  function initGoogle() {
    if (!CLIENT_ID) return;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) {
      if (state.googleTries < 40) {
        state.googleTries += 1;
        window.setTimeout(initGoogle, 250);
      }
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
      ux_mode: "popup"
    });
    window.google.accounts.id.renderButton($("gsi-button"), {
      type: "standard",
      theme: "filled_black",
      size: "large",
      shape: "pill",
      text: "signin_with",
      logo_alignment: "left",
      locale: "ko",
      width: 280
    });
  }

  function warnConfig() {
    var problems = [];
    if (!RELAY) problems.push("RELAY_URL");
    if (!CLIENT_ID) problems.push("GOOGLE_CLIENT_ID");
    if (!problems.length) { els["config-warning"].hidden = true; return; }
    els["config-warning"].hidden = false;
    els["config-warning"].textContent =
      "config.js 에 " + problems.join(", ") + " 값이 비어 있어요. 값을 채운 뒤 새로 고침해 주세요.";
  }

  // ───────────────────────────────────────────────────────────────── tabs
  function applyTab(tab, persist) {
    state.tab = tab === "chat" ? "chat" : "desk";
    var isDesk = state.tab === "desk";

    els["tab-desk"].classList.toggle("is-active", isDesk);
    els["tab-chat"].classList.toggle("is-active", !isDesk);
    els["tab-desk"].setAttribute("aria-selected", isDesk ? "true" : "false");
    els["tab-chat"].setAttribute("aria-selected", isDesk ? "false" : "true");
    els["panel-desk"].hidden = !isDesk;
    els["panel-chat"].hidden = isDesk;

    if (persist) {
      try { sessionStorage.setItem(KEYS.tab, state.tab); } catch (err) { /* noop */ }
      startPolling();
    }
    renderAll();
  }

  function startPolling() {
    stopPolling();
    if (!state.session) return;
    syncFeed("enter");

    if (state.tab === "desk") {
      state.deskTimer = window.setInterval(function () {
        if (document.visibilityState !== "visible") return;
        if (state.tab !== "desk") return;
        if (!hasPendingDesk()) return;
        syncFeed("desk-poll");
      }, POLL_DESK_MS);
    } else {
      state.chatTimer = window.setInterval(function () {
        if (document.visibilityState !== "visible") return;
        syncFeed("chat-poll");
      }, POLL_CHAT_MS);
    }
  }

  function stopPolling() {
    if (state.deskTimer) { window.clearInterval(state.deskTimer); state.deskTimer = null; }
    if (state.chatTimer) { window.clearInterval(state.chatTimer); state.chatTimer = null; }
  }

  // ─────────────────────────────────────────────────────────────── 동기화
  function syncFeed(reason) {
    if (state.syncing || !state.session) return Promise.resolve();
    state.syncing = true;
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.items = Array.isArray(data.items) ? data.items : [];
        state.lastSync = new Date();
        renderAll();
        updateSyncLabel();
        return ackVisible();
      })
      .catch(function (err) {
        if (err && /세션이 만료|다시 로그인/.test(err.message || "")) return;
        updateSyncLabel("연결을 다시 시도하는 중");
      })
      .then(function () {
        state.syncing = false;
      });
  }

  function updateSyncLabel(text) {
    if (!els["chat-sync"]) return;
    if (text) { els["chat-sync"].textContent = text; return; }
    var stamp = state.lastSync
      ? state.lastSync.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })
      : "";
    els["chat-sync"].textContent = stamp
      ? "28초마다 새로 고침 · 마지막 " + stamp
      : "28초마다 새로 고침";
  }

  /* 화면에 뜬 답변은 즉시 확인(acked) 처리한다. */
  function ackVisible() {
    var scope = state.items.filter(function (item) {
      return state.tab === "chat" ? Boolean(item.meeting_id) : !item.meeting_id;
    });
    var targets = scope.filter(function (item) {
      return item.status === "done" && item.reply && !item.acked;
    }).map(function (item) { return item.id; });

    if (!targets.length) return Promise.resolve();

    return api("/api/muse-chat/ack", { method: "POST", body: { ids: targets } })
      .then(function () {
        state.items = state.items.map(function (item) {
          return targets.indexOf(item.id) !== -1 ? Object.assign({}, item, { acked: true }) : item;
        });
      })
      .catch(function () { /* 확인 표시 실패는 조용히 넘긴다 */ });
  }

  // ────────────────────────────────────────────────────────── 전송
  function sendDesk(event) {
    if (event) event.preventDefault();
    var text = els["desk-input"].value.trim();
    if (!text) { els["desk-input"].focus(); return; }
    if (state.sending) return;

    setSending(true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: text,
        source: state.target === "pickle" ? "pickle" : "web",
        meeting_turns: 1
      }
    })
      .then(function () {
        els["desk-input"].value = "";
        autoGrow(els["desk-input"]);
        toast(state.target === "pickle"
          ? "피클 AI에게 보냈어요. 5분 안에 확인합니다"
          : "뮤즈에게 보냈어요. 25초마다 답을 확인합니다");
        return syncFeed("sent");
      })
      .catch(function (err) { toast(err.message, "error"); })
      .then(function () { setSending(false); });
  }

  function sendChat(event) {
    if (event) event.preventDefault();
    var text = els["chat-input"].value.trim();
    if (!text) { els["chat-input"].focus(); return; }
    if (state.sending) return;

    var meeting = state.mode === "meeting";
    setSending(true);
    api("/api/muse-chat/send", {
      method: "POST",
      body: {
        message: text,
        source: "web",
        meeting_turns: meeting ? state.turns : 1
      }
    })
      .then(function () {
        els["chat-input"].value = "";
        autoGrow(els["chat-input"]);
        toast(meeting ? state.turns + "턴 회의를 시작했어요" : "보냈어요");
        return syncFeed("sent");
      })
      .catch(function (err) { toast(err.message, "error"); })
      .then(function () { setSending(false); });
  }

  function setSending(flag) {
    state.sending = flag;
    els["desk-send"].disabled = flag;
    els["chat-send"].disabled = flag;
  }

  // ─────────────────────────────────────────────────────── 보내기 방식 UI
  function applyMode(mode, persist) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    var meeting = state.mode === "meeting";

    Array.prototype.forEach.call(els["mode-group"].querySelectorAll("[data-mode]"), function (btn) {
      var active = btn.dataset.mode === state.mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    els["turn-pills"].hidden = !meeting;
    updateComposerText();
    if (persist) {
      try { sessionStorage.setItem(KEYS.mode, state.mode); } catch (err) { /* noop */ }
    }
  }

  function applyTurns(turns, persist) {
    var value = [4, 6, 8].indexOf(Number(turns)) !== -1 ? Number(turns) : DEFAULT_TURNS;
    state.turns = value;

    Array.prototype.forEach.call(els["turn-pills"].querySelectorAll("[data-turns]"), function (btn) {
      var active = Number(btn.dataset.turns) === value;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    updateComposerText();
    if (persist) {
      try { sessionStorage.setItem(KEYS.turns, String(value)); } catch (err) { /* noop */ }
    }
  }

  function updateComposerText() {
    var meeting = state.mode === "meeting";
    els["composer-hint"].textContent = meeting
      ? state.turns + "턴 자동 회의 · 메타 뮤즈가 기획하고 피클 AI와 번갈아 답해요."
      : "한 번 묻고 한 번 답해요.";
    els["chat-input"].placeholder = meeting
      ? state.turns + "턴 회의 주제 (예: 겨울 스냅 프로모션 문구)"
      : "뮤즈에게 한 번 물어보기";
    els["chat-input"].setAttribute("aria-label", meeting ? state.turns + "턴 자동 회의 주제" : "메시지");
  }

  function applyTarget(target, persist) {
    state.target = target === "pickle" ? "pickle" : "muse";
    Array.prototype.forEach.call(els["target-group"].querySelectorAll("[data-target]"), function (btn) {
      var active = btn.dataset.target === state.target;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    els["desk-hint"].textContent = state.target === "pickle"
      ? "피클이 5분마다 확인해요 · 답이 오면 여기에 표시"
      : "한 번 묻고 한 번 답해요 · 25초마다 확인";
    els["desk-input"].placeholder = state.target === "pickle"
      ? "피클 AI에게 한 번 물어보기 (예: 이번 주 납품 일정 정리)"
      : "뮤즈에게 한 번 물어보기 (예: 이번 주 릴스 소재 3개)";
    if (persist) {
      try { sessionStorage.setItem(KEYS.target, state.target); } catch (err) { /* noop */ }
    }
  }

  function applyView(view, persist) {
    state.view = view === "compact" ? "compact" : "full";
    els["btn-compact"].disabled = state.view === "compact";
    els["btn-restore"].disabled = state.view !== "compact";
    renderChat();
    if (persist) {
      try { sessionStorage.setItem(KEYS.view, state.view); } catch (err) { /* noop */ }
    }
  }

  // ─────────────────────────────────────────────────────────────── 렌더
  function renderAll() {
    renderDesk();
    renderChat();
    updateWaitLine();
    updateDeskStatus();
  }

  function stripHeader(text) {
    var source = String(text || "");
    var match = /^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*(?:주제\s*:\s*([^\n]*))?\n*/.exec(source);
    if (!match) return { body: source.trim(), turn: null, max: null, topic: null };
    return {
      body: source.slice(match[0].length).trim(),
      turn: Number(match[1]),
      max: Number(match[2]),
      topic: (match[3] || "").trim()
    };
  }

  function timeText(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
  }

  function badge(text, className) {
    return el("span", className || "badge", text);
  }

  function userBubble(item) {
    var parts = stripHeader(item.message);
    var wrap = el("div", "msg msg--right");
    var bubble = el("div", "bubble bubble--me");
    bubble.appendChild(el("p", "bubble-text", parts.body || item.topic || "(빈 메시지)"));

    var meta = el("div", "bubble-meta");
    if (item.meeting_id) {
      meta.appendChild(badge("회의 " + (parts.turn || item.turn_index || 1) + "/" + (parts.max || item.max_turns || 1)));
    }
    var stamp = timeText(item.created_at);
    if (stamp) meta.appendChild(el("span", "", stamp));
    bubble.appendChild(meta);
    wrap.appendChild(bubble);
    return wrap;
  }

  function aiBubble(item) {
    var who = item.source === "pickle" ? "pickle" : "muse";
    var label = who === "pickle" ? "피클 AI" : "메타 뮤즈";

    var wrap = el("div", "msg msg--left");
    wrap.appendChild(el("div", "avatar avatar--" + who, who === "pickle" ? "피" : "뮤"));

    var body = el("div", "bubble-wrap");
    var nameRow = el("div", "name-row");
    nameRow.appendChild(el("span", "name", label));
    if (item.meeting_id) {
      nameRow.appendChild(badge("회의 " + (item.turn_index || 1) + "/" + (item.max_turns || 1), "badge badge--" + who));
    }
    body.appendChild(nameRow);

    var bubble = el("div", "bubble bubble--" + who);
    bubble.appendChild(el("p", "bubble-text", stripHeader(item.reply).body || "(빈 답변)"));
    var meta = el("div", "bubble-meta", timeText(item.replied_at || item.created_at));
    bubble.appendChild(meta);
    body.appendChild(bubble);
    wrap.appendChild(body);
    return wrap;
  }

  function relayBadge(item) {
    var target = item.source === "pickle" ? "피클 AI" : "메타 뮤즈";
    var pending = item.status === "pending";
    var node = el("div", "relay-badge");
    node.dataset.state = pending ? "pending" : "done";
    node.appendChild(el("span", "dot"));
    node.appendChild(el("span", "", "회의 " + (item.turn_index || 1) + "/" + (item.max_turns || 1) +
      " · " + target + (pending ? "에게 전달 중" : " 답변 도착")));
    node.title = item.topic ? "주제: " + item.topic : "";
    return node;
  }

  function renderDesk() {
    var list = els["desk-list"];
    var items = state.items.filter(function (item) { return !item.meeting_id; }).slice().reverse();

    list.textContent = "";
    els["desk-empty"].hidden = items.length > 0;

    items.forEach(function (item) {
      var row = el("li", "qa-item");

      var head = el("div", "qa-head");
      var target = el("span", "qa-target", item.source === "pickle" ? "피클 AI" : "메타 뮤즈");
      target.dataset.target = item.source === "pickle" ? "pickle" : "muse";
      head.appendChild(target);
      head.appendChild(el("span", "qa-time", timeText(item.created_at)));
      var status = el("span", "qa-state", item.status === "done" ? "답변 도착" : "답변 대기");
      status.dataset.state = item.status;
      head.appendChild(status);
      row.appendChild(head);

      row.appendChild(el("p", "qa-q", stripHeader(item.message).body));

      if (item.reply) {
        var answer = el("div", "qa-a");
        answer.appendChild(el("span", "who", item.source === "pickle" ? "피클 AI" : "메타 뮤즈"));
        answer.appendChild(el("p", "", stripHeader(item.reply).body));
        row.appendChild(answer);
      } else {
        row.appendChild(el("p", "qa-wait", "답변을 기다리는 중"));
      }

      list.appendChild(row);
    });
  }

  function renderChat() {
    var log = els["chat-log"];
    log.textContent = "";
    els["chat-empty"].hidden = state.items.length > 0;

    if (!state.items.length) return;
    if (state.view === "compact") renderCompact(log);
    else renderFull(log);
  }

  function renderFull(log) {
    state.items.forEach(function (item) {
      if (item.meeting_id && (item.turn_index || 1) >= 2) {
        log.appendChild(relayBadge(item));
      } else {
        log.appendChild(userBubble(item));
      }
      if (item.reply) log.appendChild(aiBubble(item));
    });
  }

  function renderCompact(log) {
    var lastByMeeting = {};
    state.items.forEach(function (item) {
      if (item.meeting_id) lastByMeeting[item.meeting_id] = item.id;
    });

    state.items.forEach(function (item) {
      if (!item.meeting_id) {
        log.appendChild(userBubble(item));
        if (item.reply) log.appendChild(aiBubble(item));
        return;
      }
      if (lastByMeeting[item.meeting_id] !== item.id) return;

      var summary = el("div", "meeting-summary");
      summary.appendChild(badge("회의 " + (item.turn_index || 1) + "/" + (item.max_turns || 1)));
      summary.appendChild(el("span", "topic", item.topic || "자동 회의"));
      summary.appendChild(el("span", "state", item.turns_left ? "진행 중" : "마무리됨"));
      log.appendChild(summary);
      if (item.reply) log.appendChild(aiBubble(item));
    });
  }

  function updateWaitLine() {
    var pending = state.items.filter(function (item) { return item.status === "pending"; });
    if (!pending.length) {
      els["wait-line"].hidden = true;
      els["wait-line"].textContent = "";
      return;
    }
    var item = pending[pending.length - 1];
    var who = item.source === "pickle" ? "피클 AI" : "메타 뮤즈";
    els["wait-line"].hidden = false;
    els["wait-line"].textContent = "다음 답변을 기다려요 · " + who +
      (item.meeting_id ? " (회의 " + (item.turn_index || 1) + "/" + (item.max_turns || 1) + ")" : "");
  }

  function updateDeskStatus() {
    var pending = state.items.filter(function (item) {
      return !item.meeting_id && item.status === "pending";
    });
    els["desk-status"].textContent = pending.length
      ? "답변 대기 " + pending.length + "건"
      : "대기 중인 질문 없음";
  }

  function hasPendingDesk() {
    return state.items.some(function (item) {
      return !item.meeting_id && item.status === "pending";
    });
  }

  // ────────────────────────────────────────────────────────────── utils
  function autoGrow(textarea) {
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 160) + "px";
  }

  var toastTimer = null;
  function toast(message, kind) {
    if (!message) return;
    var node = els["toast"];
    node.hidden = false;
    node.textContent = message;
    node.dataset.kind = kind || "info";
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { node.hidden = true; }, 3200);
  }

  function restorePrefs() {
    try {
      var tab = sessionStorage.getItem(KEYS.tab);
      if (tab === "chat") state.tab = "chat";
      var mode = sessionStorage.getItem(KEYS.mode);
      if (mode === "meeting") state.mode = "meeting";
      var turns = Number(sessionStorage.getItem(KEYS.turns));
      if ([4, 6, 8].indexOf(turns) !== -1) state.turns = turns;
      var target = sessionStorage.getItem(KEYS.target);
      if (target === "pickle") state.target = "pickle";
      var view = sessionStorage.getItem(KEYS.view);
      if (view === "compact") state.view = "compact";
    } catch (err) { /* noop */ }
  }

  function bindEvents() {
    els["tab-desk"].addEventListener("click", function () { applyTab("desk", true); });
    els["tab-chat"].addEventListener("click", function () { applyTab("chat", true); });

    els["target-group"].addEventListener("click", function (event) {
      var btn = event.target.closest("[data-target]");
      if (btn) applyTarget(btn.dataset.target, true);
    });

    els["mode-group"].addEventListener("click", function (event) {
      var btn = event.target.closest("[data-mode]");
      if (btn) applyMode(btn.dataset.mode, true);
    });

    els["turn-pills"].addEventListener("click", function (event) {
      var btn = event.target.closest("[data-turns]");
      if (btn) applyTurns(btn.dataset.turns, true);
    });

    els["desk-form"].addEventListener("submit", sendDesk);
    els["composer"].addEventListener("submit", sendChat);

    [els["desk-input"], els["chat-input"]].forEach(function (input) {
      input.addEventListener("input", function () { autoGrow(input); });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (input === els["desk-input"]) sendDesk();
          else sendChat();
        }
      });
    });

    els["btn-compact"].addEventListener("click", function () { applyView("compact", true); });
    els["btn-restore"].addEventListener("click", function () { applyView("full", true); });

    els["logout-btn"].addEventListener("click", function () {
      clearSession();
      state.items = [];
      showLogin("로그아웃했어요.");
    });

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && state.session) syncFeed("visible");
    });
  }

  // ────────────────────────────────────────────────────────────── boot
  function boot() {
    cacheDom();
    bindEvents();
    restorePrefs();
    warnConfig();
    applyTarget(state.target, false);
    applyMode(state.mode, false);
    applyTurns(state.turns, false);
    applyView(state.view, false);

    var session = readSession();
    if (session) {
      state.session = session;
      enterApp();
      applyView(state.view, false);
      api("/api/auth/me").catch(function (err) {
        if (/세션이 만료|다시 로그인/.test(err.message || "")) return;
      });
    } else {
      showLogin("");
    }

    initGoogle();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
