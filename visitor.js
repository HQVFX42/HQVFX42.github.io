// Discord visitor tracker (via Cloudflare Worker)
//  - 방문 알림: 세션당 1회 (/visit)
//  - 방문 요약: 본 페이지·프로젝트·머문 시간을 사이트를 떠날 때 전송 (/summary)
//  - 내 방문 제외: 주소 뒤에 ?notrack 을 붙여 한 번 접속하면 이 브라우저는 이후 알림 없음 (?track 으로 해제)
// 사이트마다 아래 SITE 설정만 다르고, 나머지 코드는 두 사이트(HQVFX42 / Jay)가 동일합니다.
(function () {
  // ===============================================================
  // 사이트별 설정
  // ===============================================================
  var SITE = {
    fallbackTitle: "INHO PLAY",
    // true: 주소 해시(#profile 등)를 별도 페이지로 기록
    hashRoutes: true,
    // 해시 → 프로젝트 { key, name } (프로젝트가 아니면 null)
    projectFromHash: function (hash) {
      var m = /^#(library|notes)\/([^/?#]+)/.exec(hash);
      if (!m) return null;
      var list = window.PORTFOLIO_PROJECTS || [];
      var name = m[2];
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === m[2]) { name = list[i].name || name; break; }
      }
      return m[1] === "notes" ? { key: "notes:" + m[2], name: name + " · 제작 기록" } : { key: m[2], name: name };
    },
    // 카드 클릭 → 팝업으로 프로젝트를 여는 사이트용 (사용 안 함)
    projectCards: null
  };

  // ===============================================================
  // 공통 코드
  // ===============================================================
  var ENDPOINT = "https://discord-notifier.ford6313.workers.dev";

  var store = function (storage, key, value) {
    try {
      if (value === undefined) return storage.getItem(key);
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    } catch (e) {}
    return null;
  };

  // iframe 안에 들어간 페이지(제작 기록 미리보기 등)는 기록하지 않음
  try { if (window.self !== window.top) return; } catch (e) { return; }

  // ---------------------------------------------------------------
  // 1. 내 방문 제외 (?notrack / ?track)
  // ---------------------------------------------------------------
  var params = new URLSearchParams(location.search);
  if (params.has("notrack") || params.has("track")) {
    store(localStorage, "visitor_notrack", params.has("notrack") ? "1" : null);
    console.info(params.has("notrack") ? "[visitor] 이 브라우저는 방문 알림에서 제외됩니다." : "[visitor] 방문 알림 제외가 해제되었습니다.");
    params.delete("notrack");
    params.delete("track");
    var query = params.toString();
    history.replaceState(history.state, "", location.pathname + (query ? "?" + query : "") + location.hash);
  }
  if (store(localStorage, "visitor_notrack") === "1") return;
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1" || location.protocol === "file:") return;

  // ---------------------------------------------------------------
  // 2. 봇 거르기
  // ---------------------------------------------------------------
  var ua = navigator.userAgent;
  if (navigator.webdriver || /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly|python|curl|wget/i.test(ua)) return;

  // ---------------------------------------------------------------
  // 3. 기기 / OS / 브라우저 판별 (앱 내 브라우저 포함)
  // ---------------------------------------------------------------
  var isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  var device = "Desktop (PC)";
  if (isIPad || /Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) device = "Tablet";
  else if (/Mobi|Android|iPhone/i.test(ua)) device = "Mobile";

  if (isIPad) device += " / iPadOS";
  else if (/iPhone/i.test(ua)) device += " / iOS";
  else if (/Android/i.test(ua)) device += " / Android";
  else if (/Macintosh/i.test(ua)) device += " / macOS";
  else if (/Windows/i.test(ua)) device += " / Windows";
  else if (/CrOS/i.test(ua)) device += " / ChromeOS";
  else if (/Linux/i.test(ua)) device += " / Linux";

  var browser = "기타 브라우저";
  var browsers = [
    [/KAKAOTALK/i, "카카오톡 앱"],
    [/LinkedInApp/i, "LinkedIn 앱"],
    [/Instagram/i, "Instagram 앱"],
    [/FBAN|FBAV|FB_IAB/i, "Facebook 앱"],
    [/NAVER\(inapp|NAVER\//i, "네이버 앱"],
    [/DaumApps/i, "다음 앱"],
    [/\bLine\//i, "LINE 앱"],
    [/Slack/i, "Slack 앱"],
    [/Discord/i, "Discord 앱"],
    [/Whale/i, "Naver Whale"],
    [/SamsungBrowser/i, "Samsung Internet"],
    [/Edg(e|A|iOS)?\//i, "Microsoft Edge"],
    [/OPR\/|Opera/i, "Opera"],
    [/FxiOS|Firefox/i, "Firefox"],
    [/CriOS|Chrome/i, "Chrome"],
    [/Safari/i, "Safari"]
  ];
  for (var i = 0; i < browsers.length; i++) {
    if (browsers[i][0].test(ua)) { browser = browsers[i][1]; break; }
  }

  var post = function (path, data, useBeacon) {
    var body = JSON.stringify(data);
    // text/plain → CORS 사전 요청 없이 전송, 페이지를 떠나는 중에도 전송되도록 sendBeacon 우선
    if (useBeacon && navigator.sendBeacon) {
      try {
        if (navigator.sendBeacon(ENDPOINT + path, new Blob([body], { type: "text/plain" }))) return;
      } catch (e) {}
    }
    fetch(ENDPOINT + path, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: body,
      keepalive: true
    }).catch(function () {});
  };

  // ---------------------------------------------------------------
  // 4. 세션 상태 (같은 탭 안에서 페이지를 옮겨도 유지)
  // ---------------------------------------------------------------
  var SESSION_KEY = "visitor_session";
  var session = null;
  try { session = JSON.parse(store(sessionStorage, SESSION_KEY) || "null"); } catch (e) {}
  var isNewSession = !session;
  if (isNewSession) {
    session = {
      sid: Math.random().toString(36).slice(2, 8),
      start: Date.now(),
      entry: location.href,
      title: document.title || SITE.fallbackTitle,
      referrer: document.referrer || "",
      pages: [],
      projects: {},
      order: [],
      sentSig: ""
    };
  }
  var save = function () { store(sessionStorage, SESSION_KEY, JSON.stringify(session)); };

  var recordPage = function () {
    var page = location.pathname.replace(/index\.html$/, "");
    if (SITE.hashRoutes) {
      var route = location.hash.slice(1).split("/")[0];
      if (route) page += "#" + route;
    }
    if (session.pages[session.pages.length - 1] !== page) {
      session.pages.push(page);
      save();
    }
  };
  recordPage();
  save();

  // ---------------------------------------------------------------
  // 5. 방문 알림 (세션당 1회)
  // ---------------------------------------------------------------
  if (isNewSession) {
    var totalVisits = parseInt(store(localStorage, "total_site_visits") || "0", 10) + 1;
    store(localStorage, "total_site_visits", String(totalVisits));
    session.visitCount = totalVisits;
    save();

    post("/visit", {
      sid: session.sid,
      url: location.href,
      title: session.title,
      referrer: session.referrer,
      device: device,
      browser: browser,
      screen: screen.width + "x" + screen.height,
      lang: navigator.language || "ko-KR",
      visitCount: totalVisits
    });
  }

  // ---------------------------------------------------------------
  // 6. 프로젝트 열람 기록 (열림 ~ 닫힘 시간)
  // ---------------------------------------------------------------
  var openProject = null; // { key, since }
  var leaveProject = function () {
    if (!openProject) return;
    session.projects[openProject.key].sec += Math.round((Date.now() - openProject.since) / 1000);
    openProject = null;
    save();
  };
  var enterProject = function (key, name) {
    if (openProject && openProject.key === key) return;
    leaveProject();
    if (!session.projects[key]) {
      session.projects[key] = { name: name, sec: 0, views: 0 };
      session.order.push(key);
    }
    session.projects[key].views += 1;
    openProject = { key: key, since: Date.now() };
    save();
  };

  // 6-1. 카드 클릭 → 팝업 방식
  if (SITE.projectCards) {
    document.addEventListener("click", function (event) {
      var card = event.target.closest && event.target.closest(SITE.projectCards.card);
      if (!card) return;
      var heading = card.querySelector(SITE.projectCards.title);
      var id = card.dataset.project;
      enterProject(id, (heading && heading.textContent.trim()) || id);
    });
    var dialog = document.querySelector(SITE.projectCards.dialog);
    if (dialog) dialog.addEventListener("close", leaveProject);
  }

  // 6-2. 주소 해시 방식 (#library/<id> 등)
  if (SITE.hashRoutes) {
    var lastHash = null;
    var onRoute = function () {
      if (location.hash === lastHash) return;
      lastHash = location.hash;
      recordPage();
      var project = SITE.projectFromHash ? SITE.projectFromHash(location.hash) : null;
      if (project) enterProject(project.key, project.name);
      else leaveProject();
    };
    ["pushState", "replaceState"].forEach(function (method) {
      var original = history[method];
      history[method] = function () {
        var result = original.apply(this, arguments);
        onRoute();
        return result;
      };
    });
    window.addEventListener("hashchange", onRoute);
    window.addEventListener("popstate", onRoute);
    // 프로젝트 이름 데이터가 늦게 로드될 수 있어 첫 판정은 로드 후에
    if (document.readyState === "complete") onRoute();
    else window.addEventListener("load", onRoute);
  }

  // ---------------------------------------------------------------
  // 7. 방문 요약 (사이트를 떠나거나 탭을 숨길 때)
  // ---------------------------------------------------------------
  // 사이트 안에서 다른 페이지로 옮길 때는 요약을 보내지 않음
  var internalNavAt = 0;
  document.addEventListener("click", function (event) {
    var link = event.target.closest && event.target.closest("a[href]");
    if (!link || (link.target && link.target !== "_self" && link.target !== "_top")) return;
    try {
      var dest = new URL(link.href, location.href);
      if (dest.origin === location.origin && dest.pathname !== location.pathname) internalNavAt = Date.now();
    } catch (e) {}
  }, true);

  var sendSummary = function () {
    if (Date.now() - internalNavAt < 3000) return;

    // 아직 열려 있는 프로젝트는 지금까지의 시간을 포함
    var projects = session.order.map(function (key) {
      var p = session.projects[key];
      var sec = p.sec + (openProject && openProject.key === key ? Math.round((Date.now() - openProject.since) / 1000) : 0);
      return { name: p.name, sec: sec, views: p.views };
    });
    var totalSec = Math.round((Date.now() - session.start) / 1000);

    // 프로젝트를 안 봤고 5초 미만이면 생략, 내용이 바뀌지 않았으면 중복 전송 안 함
    if (!projects.length && totalSec < 5) return;
    var sig = session.pages.join(",") + "|" + projects.map(function (p) { return p.name + ":" + p.views; }).join(",");
    if (sig === session.sentSig) return;
    var isUpdate = !!session.sentSig;
    session.sentSig = sig;
    save();

    post("/summary", {
      sid: session.sid,
      url: session.entry,
      title: session.title,
      device: device,
      browser: browser,
      screen: screen.width + "x" + screen.height,
      visitCount: session.visitCount || 1,
      totalSec: totalSec,
      pages: session.pages,
      projects: projects,
      update: isUpdate
    }, true);
  };

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") sendSummary();
  });
  window.addEventListener("pagehide", sendSummary);
})();
