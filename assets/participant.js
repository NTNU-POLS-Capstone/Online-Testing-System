/* 受試者版：裝置檢查 → 知情同意 → 背景問卷 → 作答說明（全螢幕）→ 練習題組 →
   正式題組依序作答（按「完成這個題組」並確認 → 心力評定；完成後不能返回）→ 回饋問卷 → 完成頁 */
(async () => {
  const CFG = window.APP_CONFIG;
  const app = document.getElementById("app");
  const SS_KEY = "nstc_progress", DONE_KEY = "nstc_done";
  // 作答進度存在 localStorage：關掉分頁或瀏覽器、重新開機後再開網址都能接續（同一個瀏覽器）。
  // 測試模式用另一個 key，研究團隊在同一台電腦開測試連結不會蓋掉受試者的進度。
  // 舊版存在 sessionStorage，讀不到時退回去讀，上線當下正在作答的人不受影響。
  let ssKey = SS_KEY;
  const ss = {
    get() {
      for (const st of ["localStorage", "sessionStorage"]) {
        try { const v = window[st].getItem(ssKey); if (v) return JSON.parse(v); } catch (e) {}
      }
      return null;
    },
    set(v) { const t = JSON.stringify(v); try { localStorage.setItem(ssKey, t); } catch (e) { try { sessionStorage.setItem(ssKey, t); } catch (e2) {} } },
    clear() { [localStorage, sessionStorage].forEach(st => { try { st.removeItem(ssKey); } catch (e) {} }); }
  };
  // 「已完成」紀錄：{ at, pid }。舊版只存時間字串（沒有 pid，無法查詢，視為已完成）
  const done = {
    get() { try { const v = localStorage.getItem(DONE_KEY); if (!v) return null; try { return JSON.parse(v); } catch (e) { return { at: v }; } } catch (e) { return null; } },
    set(pid) { try { localStorage.setItem(DONE_KEY, JSON.stringify({ at: new Date().toISOString(), pid })); } catch (e) {} },
    clear() { try { localStorage.removeItem(DONE_KEY); } catch (e) {} }
  };
  const show = html => { app.innerHTML = html; window.scrollTo(0, 0); };
  const nextClick = sel => new Promise(res => app.querySelector(sel).addEventListener("click", res, { once: true }));
  const formSubmit = form => new Promise(res => form.addEventListener("submit", e => {
    e.preventDefault();
    res(Object.fromEntries(new FormData(form)));
  }));
  /* 問卷的作答草稿：每次輸入都存進進度，重新整理後還原（含複選題的勾選狀態） */
  function bindDraft(form, key) {
    const d = ((S.draft ||= {})[key]) || {};
    Object.entries(d).forEach(([name, val]) => form.querySelectorAll(`[name="${CSS.escape(name)}"]`).forEach(el => {
      if (el.type === "radio" || el.type === "checkbox") el.checked = el.value === val;
      else if (el.type === "hidden") {
        el.value = val;
        const vs = String(val).split("、");
        form.querySelectorAll(`.multi[data-id="${CSS.escape(name)}"] input[type=checkbox]`).forEach(b => { b.checked = vs.includes(b.value); });
      } else el.value = val;
    }));
    const save = () => { S.draft[key] = Object.fromEntries(new FormData(form)); saveState(); };
    form.addEventListener("input", save);
    form.addEventListener("change", save);   // 複選題的隱藏欄位在勾選框自己的 change 先更新，這裡才存
  }
  // fsPending：剛要求全螢幕、還沒切換完成（這段時間不要閃出遮罩）
  // fsArmed：這次開啟頁面後已經要求過全螢幕（重新整理後的接續頁，按「繼續作答」前不遮）
  let fsPending = false, fsArmed = false;
  const goFullscreen = () => {
    fsArmed = true;
    try {
      const p = document.documentElement.requestFullscreen?.();
      if (!p) return Promise.resolve(false);
      fsPending = true;
      const done = () => { fsPending = false; if (typeof updateFsBar === "function") updateFsBar(); };
      setTimeout(done, 1500);                            // 有些瀏覽器已在全螢幕時不回應：最多等 1.5 秒
      return p.then(() => true, () => false).finally(done);
    } catch (e) { return Promise.resolve(false); }
  };

  /* ---------- 載入題目、頁面文字、圖片 ---------- */
  let content;
  try { content = await API.getContent(); }
  catch (e) {
    show(`<div class="panel"><h2>目前無法開始作答</h2><p>題目載入失敗，請稍後重新整理頁面；若持續發生，請聯絡研究人員。</p><p class="muted">${esc(e.message)}</p></div>`);
    return;
  }
  const T = { ...DEFAULT_TEXTS, ...content.texts };
  const images = content.images || {};
  const practice = content.sets.find(s => String(s.booklet) === PRACTICE_BOOKLET && s.active !== false) || DEFAULT_PRACTICE;
  const formal = content.sets.filter(s => String(s.booklet) !== PRACTICE_BOOKLET);
  const setsOf = b => formal.filter(s => String(s.booklet) === String(b)).sort((x, y) => (x.order || 0) - (y.order || 0));
  // 題組順序：分派題本時（SHUFFLE_SETS）為每位受試者打亂一次，存在 S.order（set_id），重新整理後照同一個順序
  const orderedSets = (b, order) => {
    const all = setsOf(b);
    if (!Array.isArray(order)) return all;
    const list = order.map(id => all.find(s => s.set_id === id)).filter(Boolean);
    return list.concat(all.filter(s => !list.includes(s)));      // 作答期間管理者新增的題組放到最後
  };
  const shuffle = a => { for (let k = a.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [a[k], a[j]] = [a[j], a[k]]; } return a; };
  // {{DEVICE}}：觸控為主的裝置（平板）代入「平板」，其他代入「電腦」（與作答說明選電腦版或平板版的判斷相同）
  const TOUCH = matchMedia("(pointer: coarse)").matches;
  const varsFor = list => textVars(CFG, { DEMO: API.demo, N_SETS: list.length || "", ITEMS_RANGE: itemsRange(list), DEVICE: TOUCH ? "平板" : "電腦" });
  let V = varsFor(setsOf(formal[0]?.booklet));

  /* ---------- 測試模式（?test=TEST_KEY）：不擋重複作答、不記「已完成」、資料標記為測試；可用 &booklet= 指定題本 ---------- */
  const qs = new URLSearchParams(location.search);
  const TEST = !!CFG.TEST_KEY && qs.get("test") === CFG.TEST_KEY;
  const testBooklet = TEST ? qs.get("booklet") : null;
  /* ---------- 實體施測（?onsite=代碼，比對 ONSITE_KEY_SHA256）：允許平板、不記「已完成」、進度另外存；多人輪流用同一台裝置 ---------- */
  // 開過一次實體施測連結的裝置會記住（共用裝置）：之後即使網址少了 ?onsite=（書籤、分頁還原、重新輸入網址）仍是實體施測。
  // 網址加 ?onsite=off 取消。裝置上記的是代碼的雜湊，設定檔換了代碼，舊的共用裝置就失效
  const ONSITE_DEV = "nstc_onsite_device";
  const KEY_HASH = CFG.ONSITE_KEY_SHA256 || "";
  const sha256 = async s => {
    try { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join(""); }
    catch (e) { return ""; }
  };
  const qOnsite = qs.get("onsite");
  const keyOk = !!KEY_HASH && !!qOnsite && qOnsite !== "off" && (await sha256(qOnsite)) === KEY_HASH;
  try {
    if (qOnsite === "off") localStorage.removeItem(ONSITE_DEV);
    else if (keyOk) localStorage.setItem(ONSITE_DEV, KEY_HASH);
  } catch (e) {}
  const onsiteDevice = () => { try { return !!KEY_HASH && localStorage.getItem(ONSITE_DEV) === KEY_HASH; } catch (e) { return false; } };
  const ONSITE = keyOk || (qOnsite !== "off" && onsiteDevice());
  // 網址列拿掉 ?onsite=…：設定一次後網址就只剩一般網址，受試者看不到代碼；之後重新整理、換下一位都用一般網址
  if (qOnsite != null) {
    const u = new URL(location.href); u.searchParams.delete("onsite");
    try { history.replaceState(null, "", u.pathname + u.search + u.hash); } catch (e) {}
  }
  if (TEST) ssKey += "_test";
  if (ONSITE) ssKey += "_onsite";
  // ?reset=TEST_KEY：清除這台電腦的「已完成」紀錄與進度，回到一般的受試者網址（研究團隊用）
  if (CFG.TEST_KEY && qs.get("reset") === CFG.TEST_KEY) { done.clear(); try { localStorage.removeItem(ONSITE_DEV); } catch (e) {} ["", "_test", "_onsite", "_test_onsite"].forEach(x => { ssKey = SS_KEY + x; ss.clear(); }); location.replace(location.pathname); return; }
  if (TEST) {
    const bar = document.createElement("div");
    bar.className = "testbar";
    bar.textContent = "測試模式：作答資料會標記為測試，不納入分析，也不會擋重複作答" + (testBooklet ? `（題本 ${testBooklet}）` : "");
    document.body.prepend(bar);
  }

  /* ---------- 同一台電腦已完成過：不再作答 ----------
     研究者在試算表刪除這位受試者（Sessions 的那一列）後，這台電腦可以重新作答；查詢失敗（例如沒有網路）時仍視為已完成 */
  const prev = TEST || ONSITE ? null : done.get();
  if (prev && prev.pid && await API.sessionExists(prev.pid).then(x => !x, () => false)) done.clear();
  if (done.get() && !TEST && !ONSITE) {
    show(PAGE_HTML.already_done(T, V));
    app.querySelector("[data-reset]")?.addEventListener("click", () => { done.clear(); ss.clear(); location.reload(); });
    return;
  }

  /* ---------- 作答狀態（存在 localStorage，重新整理或關掉瀏覽器後都能接續）----------
     store：每個題組的作答、畫記、離開紀錄與累計時間。時間一律是「停留在該題組的累計時間」：
     rt_ms＝停留時間總和；log 裡的 t、離開的 at_ms 都以累計時間計。 */
  let S = ss.get();
  if (S && S.stage === "done") { S = null; ss.clear(); }   // 舊版交卷後可能留下的進度
  // 同一個分頁先後開一般連結與測試連結（或換了指定題本）時，不接續另一種模式的進度
  if (S && (!!S.test !== TEST || (testBooklet && S.booklet && S.booklet !== testBooklet))) { S = null; ss.clear(); }
  let sets = S ? orderedSets(S.booklet, S.order) : [];
  let store = S ? S.store : [];
  let visit = null;                                   // 目前題組頁：{ i, start(performance), st, practice }
  let effortClock = null;                             // 正式題組的心力評定頁：{ start(performance), base }
  const effortMs = () => effortClock ? effortClock.base + performance.now() - effortClock.start : (S && S.effortMs) || 0;
  const away = { active: false, open: null, lastFs: -1e9, leaves: [], fsExits: 0, t0: 0 };
  const saveState = () => {
    if (!S || S.stage === "done") return;              // 已交卷：離開頁面時不要把進度存回去
    if (visit && !visit.practice) {
      const s = store[visit.i];
      S.curActive = s.activeMs + (performance.now() - visit.start);
      s.runs = visit.st.runs;
      S.openLeave = away.open ? { via: away.open.via, at_ms: Math.round(away.open.start - away.t0), wall: Date.now() - (performance.now() - away.open.start) } : null;
    }
    if (effortClock) S.effortMs = effortMs();
    S.store = store; S.savedAt = Date.now();
    ss.set(S);
  };
  window.addEventListener("pagehide", saveState);
  document.addEventListener("visibilitychange", () => { if (document.hidden) saveState(); });
  setInterval(() => { if ((visit && !visit.practice) || effortClock) saveState(); }, 2000);
  // 作答期間離開頁面前提醒（瀏覽器多半只顯示固定的提醒文字）
  window.addEventListener("beforeunload", e => { if (S && S.stage !== "done") { e.preventDefault(); e.returnValue = T.leave_warning; } });

  /* ---------- 監測：複製、離開視窗、全螢幕（只在正式題組頁計算離開）---------- */
  const testing = () => S && ["practice", "set", "effort"].includes(S.stage);
  // 觸控長按會觸發 contextmenu：一樣擋下選單，但不算複製嘗試（平板上長按多半是想畫重點）
  let lastPointer = "mouse";
  document.addEventListener("pointerdown", e => { lastPointer = e.pointerType; }, true);
  ["copy", "cut", "contextmenu"].forEach(ev => document.addEventListener(ev, e => {
    if (!testing()) return;
    e.preventDefault();
    if (ev === "contextmenu" && lastPointer !== "mouse") return;
    S.copyN = (S.copyN || 0) + 1;
  }));
  // 把選取的文字拖到其他分頁或網址列（不會觸發 copy）：擋下，有選取文字時算一次複製嘗試
  document.addEventListener("dragstart", e => {
    if (!testing()) return;
    e.preventDefault();
    if (String(window.getSelection() || "").trim()) S.copyN = (S.copyN || 0) + 1;
  });
  // 切換全螢幕後 1.5 秒內的失焦不計
  const leaveStart = via => {
    if (!away.active || away.open) return;
    if (via === "blur" && performance.now() - away.lastFs < 1500) return;
    away.open = { via, start: performance.now() };
  };
  const leaveEnd = () => {
    if (!away.open) return;
    away.leaves.push({ via: away.open.via, at_ms: Math.round(away.open.start - away.t0), duration_ms: Math.round(performance.now() - away.open.start) });
    away.open = null;
  };
  window.addEventListener("blur", () => leaveStart("blur"));
  window.addEventListener("focus", leaveEnd);
  document.addEventListener("visibilitychange", () => document.hidden ? leaveStart("hidden") : leaveEnd());
  document.addEventListener("fullscreenchange", () => {
    away.lastFs = performance.now();
    if (away.active && !document.fullscreenElement) away.fsExits++;
    updateFsBar();
  });

  /* ---------- 退出全螢幕提示列：按一下回到全螢幕 ---------- */
  const fsbar = document.getElementById("fsbar");
  fsbar.textContent = T.fullscreen_bar;
  fsbar.addEventListener("click", goFullscreen);
  /* 練習與正式作答期間（含心力評定、練習結束、正式開始等頁）不在全螢幕時，用遮罩蓋住畫面，按「回到全螢幕」才看得到；計時照常進行。
     瀏覽器不支援全螢幕（例如 iPad 的 Safari），或按了仍無法進入全螢幕時，不遮（只顯示提示列），避免受試者卡住 */
  const fscover = document.createElement("div");
  fscover.className = "fscover"; fscover.hidden = true;
  fscover.innerHTML = PAGE_HTML.fullscreen_cover(T, V);
  document.body.appendChild(fscover);
  let fsBroken = false;
  fscover.querySelector("[data-fs]").addEventListener("click", async () => {
    if (!(await goFullscreen()) && !document.fullscreenElement) fsBroken = true;
    updateFsBar();
  });
  const updateFsBar = () => {
    const off = testing() && document.fullscreenEnabled && !document.fullscreenElement;
    const cover = off && fsArmed && !fsPending && !fsBroken;
    fsbar.hidden = !off || cover;
    fscover.hidden = !cover;
    document.body.classList.toggle("has-fsbar", !fsbar.hidden);      // 版面往下讓出提示列的高度
    document.body.classList.toggle("fs-covered", cover);
  };

  /* ---------- 右上角計時：正式題組的累計作答時間（含評定心力的時間，練習不計）----------
     TIME_LIMIT_MIN > 0 時倒數剩餘時間；用完時正在作答的題組自動結束（visits 記 via: "timeout"），
     評定這個題組的心力後直接進入回饋問卷，後面的題組不作答。
     只計算題組頁與心力評定頁開著的時間（確認視窗、切到其他視窗都算）；關掉頁面的時間計不到，會記在離開紀錄裡。
     時間若在評定心力時用完，評完後顯示 time_up_effort，直接進入回饋問卷 */
  const LIMIT_MS = Math.max(0, Number(CFG.TIME_LIMIT_MIN) || 0) * 60000;
  const timer = document.getElementById("timer");
  const fmt = ms => { const t = Math.floor(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
  const usedMs = () => store.reduce((a, s) => a + s.activeMs, 0) + (visit && !visit.practice ? performance.now() - visit.start : 0) + effortMs();
  const timeLeft = () => LIMIT_MS - usedMs();
  // 計時器：時鐘圖示＋標籤＋時間，底部細條顯示剩餘比例；進入「剩 10 分鐘」「剩 5 分鐘」時輕輕閃兩下提醒
  timer.innerHTML = `<svg class="t-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="9" r="5.8"/><path d="M8 6v3l2 1.3M6.3 1.6h3.4"/></svg>`
    + `<span class="t-lbl"></span><span class="t-val"></span><span class="t-bar"><i></i></span>`;
  const tLbl = timer.querySelector(".t-lbl"), tVal = timer.querySelector(".t-val"), tBar = timer.querySelector(".t-bar"), tFill = tBar.firstChild;
  timer.addEventListener("animationend", () => timer.classList.remove("ping"));
  let tLevel = null;
  const setTimer = (lbl, val, frac = null, level = "") => {
    if (tLbl.textContent !== lbl) tLbl.textContent = lbl;
    if (tVal.textContent !== val) tVal.textContent = val;
    tBar.hidden = frac == null;
    if (frac != null) tFill.style.transform = `scaleX(${Math.max(0, Math.min(1, frac)).toFixed(4)})`;
    if (level !== tLevel) {
      if (tLevel !== null && level) { timer.classList.remove("ping"); void timer.offsetWidth; timer.classList.add("ping"); }
      timer.classList.toggle("warn", level === "warn");
      timer.classList.toggle("low", level === "low");
      tLevel = level;
    }
  };
  const tick = () => {
    if (LIMIT_MS && visit && visit.timeUp && timeLeft() <= 0) visit.timeUp();
    const on = CFG.SHOW_TIMER && S && ["set", "effort"].includes(S.stage);
    timer.hidden = !on;
    document.body.classList.toggle("timed", !!on);                   // 窄螢幕時版面讓出計時器的位置
    if (!on) return;
    if (LIMIT_MS) {
      const left = Math.max(0, timeLeft());
      // 無條件進位到秒：剛開始顯示 60:00，最後一秒顯示 0:01。剩 10 分鐘：橘色；剩 5 分鐘：紅底白字
      setTimer("剩餘時間", fmt(left + 999), left / LIMIT_MS, left < 5 * 60000 ? "low" : left < 10 * 60000 ? "warn" : "");
    } else setTimer("已用時間", fmt(usedMs()));
  };
  setInterval(tick, 250);

  /* ---------- 上方進度圓圈（只顯示進度，不能點）---------- */
  const stepsEl = document.getElementById("steps");
  let preStage = "consent";
  const drawSteps = () => {
    const stage = !S ? preStage : ["set", "effort"].includes(S.stage) ? "set" + S.cur : ["finishing", "done"].includes(S.stage) ? "end" : S.stage;
    // 只有正式作答時展開成題組 1、2、3…；作答前後都收成一個「題組」（不透露題組數，題組多時也不雜亂）
    const started = /^set\d/.test(stage);
    const n = sets.length || (Number(V.N_SETS) || 0);
    const list = [["consent", "同意"], ["background", "背景"], ["instructions", "說明"], ["practice", "練習"],
      ...(started ? Array.from({ length: n }, (_, k) => ["set" + k, `題組 ${k + 1}`]) : [["sets", "題組"]]), ["post", "回饋"]];
    const at = stage === "end" ? list.length : list.findIndex(([k]) => k === stage);
    stepsEl.innerHTML = list.map(([k, label], i) => {
      const cls = i < at ? "done" : i === at ? "current" : "todo";
      const mark = /^set\d/.test(k) ? String(+k.slice(3) + 1) : i < at ? "✓" : "";
      return `<li class="step ${cls}"><span class="dot"${i === at ? ' aria-current="step"' : ""}>${mark}</span><span class="lbl">${esc(label)}</span></li>`;
    }).join("");
    updateFsBar(); tick();
  };

  /* ---------- 裝置檢查：只限電腦 ---------- */
  const wideEnough = () => window.innerWidth >= CFG.MIN_WIDTH;
  const isComputer = () => {
    const ua = navigator.userAgent;
    const mobile = /Mobi|Android|iPhone|iPad|iPod|Tablet|Silk|Kindle|PlayBook/i.test(ua);
    const iPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
    const touchOnly = matchMedia("(pointer: coarse)").matches && !matchMedia("(any-pointer: fine)").matches;
    return !mobile && !iPadOS && !touchOnly;
  };
  // 實體施測：只看畫面寬度，不看是不是 Android、有沒有滑鼠（觸控可以畫重點）；轉成橫向後自動繼續
  async function onsiteCheck() {
    if (wideEnough()) return;
    show(PAGE_HTML.device_onsite("width", V));
    while (!wideEnough()) await new Promise(r => setTimeout(r, 300));
  }
  async function deviceCheck() {
    if (ONSITE) return onsiteCheck();
    if (!isComputer()) {
      show(PAGE_HTML.device(T, V, API.demo));
      if (API.demo) await nextClick("[data-next]");
      else await new Promise(() => {});              // 正式施測時停在這頁
    } else if (!wideEnough()) {                      // 是電腦但畫面太窄（例如縮放 150%）：調整好自動繼續
      show(PAGE_HTML.device_narrow(T, V));
      while (!wideEnough()) await new Promise(r => setTimeout(r, 300));
    }
  }

  // 同意後就開始保存進度：之後重新整理會回到背景問卷，不必再看一次知情同意
  async function consent(startWall) {
    preStage = "consent"; drawSteps();
    show(PAGE_HTML.consent(T, V));
    await formSubmit(app.querySelector("form"));
    S = { pid: Math.random().toString(36).slice(2, 12), stage: "background", cur: 0, store: [], seq: 0, lastSeq: {}, copyN: 0, nReloads: 0,
      startWall, examStartWall: null, savedAt: Date.now(), draft: {}, test: TEST };
    saveState();
  }

  async function background() {
    drawSteps();
    show(PAGE_HTML.background(T, V, CFG));
    const form = app.querySelector("form");
    bindDraft(form, "background");          // 先還原草稿，下面複選題的檢查才會讀到已勾的選項
    // 複選題：勾選的值以「、」串起來放進同名隱藏欄位；必答時至少要勾一個
    form.querySelectorAll(".multi").forEach(group => {
      const boxes = [...group.querySelectorAll("input[type=checkbox]")], hidden = form.querySelector(`input[type=hidden][name="${CSS.escape(group.dataset.id)}"]`);
      const sync = () => {
        const picked = boxes.filter(b => b.checked).map(b => b.value);
        hidden.value = picked.join("、");
        if (boxes[0]) boxes[0].setCustomValidity(group.dataset.required === "true" && !picked.length ? "請至少勾選一項" : "");
      };
      boxes.forEach(b => b.addEventListener("change", sync)); sync();
    });
    const raw = await formSubmit(form);
    // 內建題目存在 Sessions 同名欄位；管理者新增的題目放在 bg_extra
    const answers = {}, extra = {};
    Object.entries(raw).forEach(([k, v]) => { (BG_COLUMNS.includes(k) ? answers : extra)[k] = v; });
    if (!TEST || ONSITE) extra["施測方式"] = ONSITE ? "實體" : "遠端";      // 依網址自動記錄，不是受試者填的
    if (Object.keys(extra).length) answers.bg_extra = extra;
    const btn = form.querySelector("button[type=submit]"); btn.disabled = true; btn.textContent = "載入中…";
    let booklet;
    try {
      booklet = testBooklet && setsOf(testBooklet).length ? testBooklet : await API.assign();
      if (!setsOf(booklet).length) throw new Error("題本中沒有題組");
    } catch (e) {
      show(`<div class="panel"><h2>目前無法開始作答</h2><p>題目分派失敗，請稍後重新整理頁面；若持續發生，請聯絡研究人員。</p><p class="muted">${esc(e.message)}</p></div>`);
      return new Promise(() => {});
    }
    sets = setsOf(booklet);
    if (CFG.SHUFFLE_SETS) shuffle(sets);
    S.order = sets.map(s => s.set_id);
    answers.bg_extra = { ...(answers.bg_extra || {}), "題組順序": S.order.join("、") };   // 受試者.csv 會展開成一欄
    store = sets.map(() => ({ responses: {}, ansLog: [], hlLog: [], runs: [], leaves: [], fsExits: 0, visits: [], activeMs: 0, firstRtMs: null, effort: null, effortRtMs: null, uploaded: false, confirmed: false }));
    Object.assign(S, { booklet, stage: "instructions", store });
    delete S.draft.background;
    V = varsFor(sets);
    saveState();
    S.session = { pid: S.pid, booklet, ...answers, ...(TEST ? { is_test: true } : {}), user_agent: navigator.userAgent, screen: `${screen.width}x${screen.height}` };
    saveState();
    sendStart();
  }
  // 上傳背景資料；成功後記下 startOk。後端以 pid 判斷，重送不會產生重複的列
  function sendStart() {
    if (!S.session || S.startOk) return;
    send(API.start, S.session).then(r => { if (!(r && r.failed)) { S.startOk = true; saveState(); } });
  }

  async function instructions() {
    S.stage = "instructions"; saveState(); drawSteps();
    // 觸控為主的裝置（平板）顯示平板版說明
    show(PAGE_HTML.instructions(TOUCH ? { ...T, instructions: T.instructions_touch } : T, V));
    await nextClick("[data-next]");
    goFullscreen();
  }

  /* 題組頁（練習與正式共用）。resolve 時題組已完成（按「完成這個題組」並確認） */
  function setPage(set, { i = null, label, startNo }) {
    return new Promise(resolve => {
      const isFormal = i != null;
      const s = isFormal ? store[i] : { responses: {}, ansLog: [], hlLog: [], runs: [], activeMs: 0 };
      show(renderSet(set, { idx: i ?? 0, total: sets.length, startNo, label, showSource: CFG.SHOW_SOURCE_NOTE, images })
        + `<div class="set-actions"><p class="answered"></p><button class="btn" type="button" data-done>完成這個題組</button></div>`);
      const screenEl = app.querySelector(".set-screen");
      set.items.forEach(it => {
        const v = s.responses[it.id];
        const r = v && [...screenEl.querySelectorAll("input[type=radio]")].find(x => x.name === it.id && x.value === v);
        if (r) r.checked = true;                         // 程式設定不會觸發 change，不會寫進 answer_log
      });
      const start = performance.now();
      const t0 = start - s.activeMs;                     // performance.now() - t0 ＝ 在這個題組的累計時間
      const st = attachHighlighter(screenEl, t0, isFormal ? s : null);
      visit = { i, start, st, practice: !isFormal };
      updateFsBar();
      if (isFormal) {
        Object.assign(away, { active: true, open: null, leaves: s.leaves, fsExits: s.fsExits, t0 });
        S.visit = { i, wall: Date.now(), active0: s.activeMs };
        saveState();
      }
      const counter = app.querySelector(".answered");
      const nAns = () => set.items.filter(it => s.responses[it.id] != null).length;
      const update = () => { const n = nAns(); counter.textContent = `已作答 ${n} / ${set.items.length} 題` + (n < set.items.length ? "（不確定的題目可以留空）" : ""); };
      update();
      screenEl.addEventListener("change", e => {
        if (e.target.type !== "radio") return;
        s.responses[e.target.name] = e.target.value;
        s.ansLog.push({ t: Math.round(performance.now() - t0), item: e.target.name, value: e.target.value });
        update();
        if (isFormal) saveState();
      });
      // 再點一次已選的選項＝取消選取（點已選的單選鈕不會觸發 change，只有 click）
      screenEl.addEventListener("click", e => {
        const r = e.target;
        if (r.type !== "radio" || s.responses[r.name] !== r.value) return;
        r.checked = false;
        delete s.responses[r.name];
        s.ansLog.push({ t: Math.round(performance.now() - t0), item: r.name, value: "" });
        update();
        if (isFormal) saveState();
      });
      // 結束這個題組：via 是 "done"（按完成並確認）或 "timeout"（作答時間用完）
      let holder = null;
      const close = () => { if (holder) { holder.remove(); holder = null; } };
      const finishSet = via => {
        close();
        if (isFormal) {
          leaveEnd(); away.active = false;
          const end = performance.now();
          s.activeMs += end - start;
          s.visits.push({ start_ms: Math.round(S.visit.wall - S.examStartWall), duration_ms: Math.round(end - start), via });
          s.fsExits = away.fsExits;
          s.runs = st.runs;
          s.firstRtMs = Math.round(s.activeMs);        // 完成題組（評定心力前）的累計時間
          S.visit = null; S.openLeave = null;
        }
        visit = null;
        updateFsBar();
        resolve();
      };
      if (isFormal && LIMIT_MS) visit.timeUp = () => { S.timedOut = true; finishSet("timeout"); };
      app.querySelector("[data-done]").addEventListener("click", () => {
        // 頁面內的確認視窗（不用瀏覽器的 confirm）；開著的時間仍算在這個題組
        close();
        holder = document.createElement("div");
        holder.innerHTML = PAGE_HTML.confirm(T, { ...V, N: set.items.length - nAns() });
        document.body.appendChild(holder);
        holder.querySelector("[data-cancel]").focus();     // 預設在「返回作答」：習慣按 Enter 也不會直接完成
        holder.querySelector("[data-cancel]").addEventListener("click", close);
        holder.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
        holder.querySelector("[data-ok]").addEventListener("click", () => finishSet("done"));
      });
    });
  }

  async function effortPage(label, formal = false) {
    show(PAGE_HTML.effort(T, { ...V, LABEL: label }));
    const shown = performance.now();
    if (formal) effortClock = { start: shown, base: S.effortMs || 0 };   // 正式題組：評定心力的時間也計入作答時間
    const ans = await formSubmit(app.querySelector("form"));
    if (formal) { S.effortMs = effortMs(); effortClock = null; }
    return { effort: Number(ans.effort), rt: Math.round(performance.now() - shown) };
  }

  async function practiceRun() {
    S.stage = "practice"; saveState(); drawSteps();
    show(PAGE_HTML.practice_intro(T, V));
    await nextClick("[data-next]");
    goFullscreen();
    await setPage(practice, { label: "練習題組", startNo: 1 });
    await effortPage("練習");
    show(PAGE_HTML.practice_end(T, V));
    await nextClick("[data-next]");
    show(PAGE_HTML.formal_start(T, V));
    await nextClick("[data-next]");
    S.stage = "set"; S.cur = 0; S.examStartWall = Date.now(); saveState();
  }

  // 每個題組評完心力後上傳一次完整資料；save_seq 逐次遞增，後端同一題組只保留最新的一列
  const pending = [];
  const send = (fn, ...args) => { const p = fn(...args).catch(e => ({ failed: true, fn, args, e })); pending.push(p); return p; };
  function upload(i) {
    const s = store[i], set = sets[i];
    s.uploaded = true;
    const seq = (S.lastSeq[set.set_id] = ++S.seq);
    const row = {
      pid: S.pid, booklet: S.booklet, set_id: set.set_id, set_order: i + 1, save_seq: seq,
      rt_ms: Math.round(s.activeMs), first_rt_ms: s.firstRtMs,
      n_visits: s.visits.length, visits: s.visits,
      n_items: set.items.length,
      n_blank: set.items.filter(it => s.responses[it.id] == null).length,
      responses: Object.fromEntries(set.items.map(it => [it.id, s.responses[it.id] ?? null])),
      first_answer_ms: Object.fromEntries(set.items.map(it => [it.id, (s.ansLog.find(a => a.item === it.id) || {}).t ?? null])),
      highlights: s.runs, highlight_log: s.hlLog, answer_log: s.ansLog,
      leaves: s.leaves, n_leaves: s.leaves.length,
      leave_ms: s.leaves.reduce((a, l) => a + l.duration_ms, 0),
      n_fullscreen_exits: s.fsExits,
      effort: s.effort, effort_rt_ms: s.effortRtMs
    };
    send(API.submitSet, JSON.parse(JSON.stringify(row)))
      .then(r => { if (!(r && r.failed) && S.lastSeq[set.set_id] === seq) { s.confirmed = true; saveState(); } });
  }

  async function formalRun() {
    while (S.cur < sets.length) {
      const i = S.cur, s = store[i], set = sets[i];
      drawSteps();
      if (S.stage === "set") {
        if (LIMIT_MS && timeLeft() <= 0) {               // 時間在評定上一題組的心力時用完
          S.timedOut = true; saveState();
          show(PAGE_HTML.time_up_effort(T, V)); await nextClick("[data-next]");
          break;
        }
        await setPage(set, { i, startNo: startNoFor(set, sets) });
        S.stage = "effort"; saveState(); drawSteps();
        if (S.timedOut) { show(PAGE_HTML.time_up(T, V)); await nextClick("[data-next]"); }
      }
      const { effort, rt } = await effortPage("", true);
      s.effort = effort; s.effortRtMs = rt;
      upload(i);
      // 時間到：評完這個題組的心力就結束正式作答，後面的題組不作答（沒有作答紀錄）
      S.cur = S.timedOut ? sets.length : i + 1; S.stage = S.cur < sets.length ? "set" : "post"; saveState();
    }
    S.stage = "post"; saveState();
  }

  async function postSurvey() {
    drawSteps();
    show(PAGE_HTML.post(T, V));
    const form = app.querySelector("form");
    bindDraft(form, "post");
    S.post = await formSubmit(form);
    delete S.draft.post;
    S.stage = "finishing"; saveState();
  }

  async function finish() {
    drawSteps();
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (e) {}
    show(`<div class="panel"><h1>正在儲存作答資料…</h1><p class="muted">請先不要關閉這個頁面。</p></div>`);
    // 還沒確認送達的題組（含重新整理前送出、結果不明的）再上傳一次
    store.forEach((s, k) => { if (s.effort != null && !s.confirmed) upload(k); });
    sendStart();                                         // 背景資料還沒確認送達（例如重新整理前失敗）時再送一次
    // 等所有上傳完成，失敗的重試一次；仍失敗的記在 Sessions 的 save_failed，管理者頁預設排除這位受試者
    const results = await Promise.all(pending);
    const failed = results.filter(r => r && r.failed);
    const retry = await Promise.all(failed.map(f => f.fn(...f.args).then(() => null).catch(() => f)));
    const lost = retry.filter(f => f && f.fn !== API.start && !(f.fn === API.submitSet && f.args[0].save_seq !== S.lastSeq[f.args[0].set_id]))
      .map(f => f.fn === API.submitSet ? "題組 " + f.args[0].set_id : "其他");
    const patch = {
      total_ms: Date.now() - S.startWall, copy_attempts: S.copyN || 0, n_reloads: S.nReloads || 0,
      save_failed: lost.join("、"), ...(S.post || {}),
      // 作答時間用完（含在評定心力時用完、沒有 timeout 紀錄的情形）記在 bg_extra，管理者頁標「時間到」
      ...(S.timedOut ? { bg_extra: { ...((S.session || {}).bg_extra || {}), "作答時間到": "是" } } : {})
    };
    // 交卷紀錄本身也失敗時，這位受試者會停在「未完成」，同樣不會納入分析
    // 一併附上背景資料：後端找不到這位受試者（背景資料始終沒送達）時，用它補建一列
    const session = { ...(S.session || { pid: S.pid, booklet: S.booklet }), started_at: new Date(S.startWall).toISOString() };
    await API.complete(S.pid, patch, session).catch(() => API.complete(S.pid, patch, session)).catch(() => {});
    S.stage = "done"; ss.clear();
    if (!TEST && !ONSITE) done.set(S.pid);
    drawSteps();
    show(PAGE_HTML.complete(T, V, CFG) + (ONSITE ? PAGE_HTML.next_person : ""));
    app.querySelector("[data-nextperson]")?.addEventListener("click", () => location.reload());
  }

  /* ---------- 重新整理後接續：中斷的這段時間記為一次離開（via: reload），不算作答時間 ---------- */
  async function resume() {
    if (sets.length) V = varsFor(sets);
    sendStart();                                         // 重新整理前背景資料沒送達時，接續時再送
    S.nReloads = (S.nReloads || 0) + 1;
    drawSteps();
    show(PAGE_HTML.resume(T, V));
    // 共用電腦：前一位沒做完就離開時，下一位可以放棄這份進度、從頭開始（前一位的資料留在試算表，狀態是未完成）
    const restart = app.querySelector("[data-restart]");
    let armed = null;
    restart.addEventListener("click", () => {
      if (!armed) {
        restart.textContent = "確定放棄剛才的作答、從頭開始？再按一次";
        armed = setTimeout(() => { armed = null; restart.textContent = "不是你開始的作答？從頭開始"; }, 4000);
        return;
      }
      ss.clear(); S = null; location.reload();
    });
    await nextClick("[data-next]");
    if (testing()) goFullscreen();
    if (S.visit) {
      const s = store[S.visit.i];
      s.activeMs = S.curActive;
      s.visits.push({ start_ms: Math.round(S.visit.wall - S.examStartWall), duration_ms: Math.round(S.curActive - S.visit.active0), via: "reload" });
      // 中斷前若已經離開視窗（例如先切走才關掉），從那時起算，整段記成一次離開
      const from = S.openLeave ? { at: S.openLeave.at_ms, wall: S.openLeave.wall } : { at: Math.round(S.curActive), wall: S.savedAt };
      s.leaves.push({ via: "reload", at_ms: from.at, duration_ms: Math.round(Date.now() - from.wall) });
      S.visit = null; S.openLeave = null;
    }
    saveState();
  }

  /* ---------- 流程 ---------- */
  drawSteps();
  if (!S) {
    await deviceCheck();
    await consent(Date.now());
    await background();
  } else {
    await deviceCheck();
    if (S.stage === "background") {      // 還在背景問卷：直接回到問卷（不需要全螢幕，不顯示接續頁）
      if (ONSITE) await resume();        // 多人共用：先確認是不是同一個人，避免下一位接到前一位的問卷
      else { S.nReloads = (S.nReloads || 0) + 1; saveState(); }
      await background();
    } else await resume();
  }
  if (S.stage === "instructions") { await instructions(); S.stage = "practice"; }
  if (S.stage === "practice") await practiceRun();
  if (S.stage === "set" || S.stage === "effort") await formalRun();
  if (S.stage === "post") await postSurvey();
  await finish();
})();
