// Page Ally's TV page (SPEC.md On the TV; boards 17a to 17d), on the family's TV page kit (kit/kit.js: the Cast start, the
// last-sender ask (D-120), the 2 s finish hold (D-114), the keys, touch from the device's capabilities, the 960 x 540
// stage, the heartbeat and phone lost, the 5-minute rest). One page for what the phone casts: a page read aloud
// ("reading", Page Reader's messages), a Bluesky post and its thread ("post", Live Threads' messages) and a video
// ("video"). The messages, on urn:x-cast:com.vediapps.pageally, are in receiver/PROTOCOL.md; the reading and post
// shapes are the ported TvMessages.kt classes of :reader and :thread, unchanged. ES2017 only (old Cast firmware).
(() => {
  const NAMESPACE = "urn:x-cast:com.vediapps.pageally";
  const params = new URLSearchParams(location.search);
  const PREVIEW = params.get("preview");
  // Preview only: &at=SECONDS holds the clock at one moment; &run=1 lets it loop. Without either it holds the boards' moment.
  const AT = PREVIEW && params.get("at") != null ? Number(params.get("at")) : null;
  const RUN = PREVIEW && params.get("run") === "1";
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  let kit = null;
  /** Milliseconds into the playing item; in preview, held at the boards' moment (or looping with &run=1). */
  const now = () => (kit && kit.player ? kit.time() * 1000 : AT != null ? AT * 1000 : RUN ? Date.now() % 9000 : previewAt);
  let previewAt = 6100;

  let mode = null;      // "reading", "post" or "video": what the phone is casting
  let screen = "idle";
  let speed = 1;
  let doc = null;       // reading: the last doc message
  let chunk = null;     // reading: the chunk being shown
  let sents = [];       // reading: the chunk's sentences [{ start, end, from, to, words }]
  let shownSentence = -2;
  let words = [];       // the words of the sentence on screen: [{ el, start, end }]
  let post = null;      // post: the last post message
  let postSpans = [];
  let postWords = [];
  let postEmbeds = []; // [{ el, start, end }]: the card, quote or photo a sentence reads from (D-134)
  let vid = { title: "", site: "", live: false, discreet: false };   // video: the last video message
  let controlsUntil = 0;
  let paused = false;

  function show(name) {
    screen = name;
    for (const id of ["idle", "reading", "post", "video", "end", "starting"]) $(id).hidden = id !== name;
    document.body.classList.toggle("mode-video", name === "video");
    if (name !== "video") { $("subtitle").hidden = true; }
  }

  function ask(type, extra) { return kit ? kit.ask(type, extra) : console.log("ask", type, extra); }

  // ---- shared -------------------------------------------------------------------------------------------------------

  function minutes(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
  }

  /** What the messages carry about looks: the speed, the TV text size, the underline switch, reduced motion. */
  function settings(m) {
    if (m.speed != null && isFinite(Number(m.speed))) { speed = Number(m.speed) || speed; if (kit) kit.setSpeed(speed); }
    // ui-tv-text-size: Small, Medium, Large from the phone's "Text on TV" (0.85, 1, 1.2).
    if (m.scale != null && isFinite(Number(m.scale))) {
      document.documentElement.style.setProperty("--scale", String(Math.min(1.5, Math.max(0.75, Number(m.scale)))));
    }
    // ui-highlight-word-underline: the phone's switch; off, a line under the sentence instead of the word.
    if (m.underline != null) { $("now").classList.toggle("vk-word-mode", m.underline !== false); $("postText").classList.toggle("vk-word-mode", m.underline !== false); }
    if (m.reducedMotion != null) document.body.classList.toggle("still", !!m.reducedMotion);
  }

  // ---- reading ------------------------------------------------------------------------------------------------------

  function renderDoc(m) {
    mode = "reading";
    doc = m;
    settings(m);
    $("title").textContent = m.title || "";
    $("site").textContent = m.site || "";
    shownSentence = -2;
    // An outline with nothing to read yet (a cast just started, or a new item after the end): "Starting <title>".
    if (screen !== "reading") showStarting(m.title);
  }

  function renderChunk(m) {
    mode = "reading";
    chunk = m;
    const ws = m.words || [];
    sents = (m.sentences || []).map((s) => ({ start: s.start, end: s.end, from: s.from, to: s.to,
      words: ws.filter((w) => w.from >= s.from && w.to <= s.to) }));
    shownSentence = -2;
    if (screen !== "reading") show("reading");
    drawSentences(currentSentence(now()));
  }

  /** The spoken sentence: the last one started (the first before any). */
  function currentSentence(t) {
    let si = -1;
    for (let i = 0; i < sents.length; i++) if (sents[i].start <= t) si = i;
    return si < 0 && sents.length ? 0 : si;
  }

  /** The sentence being said, large with the tint and the word underline; the one before and after, dimmed. */
  function drawSentences(si) {
    if (si === shownSentence) return;
    shownSentence = si;
    const text = chunk.text || "";
    const slice = (s) => text.slice(s.from, s.to);
    const now_ = $("now");
    if (si < 0) {
      // No sentence times: the chunk's text, still.
      now_.textContent = text; words = []; $("before").textContent = ""; $("after").textContent = "";
      return;
    }
    const s = sents[si];
    const built = VediKit.spokenText(slice(s), [{ start: s.start, end: s.end, from: 0, to: s.to - s.from,
      words: s.words.map((w) => ({ start: w.start, end: w.end, from: w.from - s.from, to: w.to - s.from })) }]);
    built.spans.forEach((sp) => sp.el.classList.add("now"));
    now_.replaceChildren(built.el);
    words = built.words;
    $("before").textContent = si > 0 ? slice(sents[si - 1]) : "";
    $("after").textContent = si + 1 < sents.length ? slice(sents[si + 1]) : "";
  }

  function markWord(t) {
    let wi = -1;
    for (let i = 0; i < words.length; i++) if (words[i].start <= t && t < words[i].end + 60) wi = i;
    words.forEach((w, i) => w.el.classList.toggle("now", i === wi));
  }

  let lastSecond = -1;
  function tickReading(t) {
    drawSentences(currentSentence(t));
    markWord(t);
    const sec = Math.floor(t / 1000);
    if (sec === lastSecond) return;
    lastSecond = sec;
    const pr = chunk.progress || { heardMs: 0, totalMs: 0 };
    const heard = pr.heardMs + t;
    $("elapsed").textContent = VediKit.clock(heard / (speed || 1) / 1000);
    $("left").textContent = pr.totalMs ? `${minutes(Math.max(0, pr.totalMs - heard) / (speed || 1))} left` : "";
    $("fill").style.width = `${pr.totalMs ? Math.min(100, Math.max(0, heard / pr.totalMs * 100)) : 0}%`;
  }

  // ---- a post -------------------------------------------------------------------------------------------------------

  function renderPost(m) {
    const playing = kit && kit.playingId();
    if (playing && m.id && m.id !== playing) return; // a late message for a post that's no longer playing (D-113)
    mode = "post";
    post = m;
    settings(m);
    $("headline").textContent = m.headline || "";
    $("author").textContent = m.author || "";
    $("live").hidden = !m.live;
    const text = m.text || "";
    const sourced = (m.sentences || []).filter((s) => s.from != null && s.to != null);
    const built = VediKit.spokenText(text, sourced);
    postSpans = built.spans;
    postWords = built.words;
    $("postText").replaceChildren(built.el);
    $("postText").classList.toggle("small", text.length > 420);
    renderSide(m);
    postEmbeds = embedSpans(m);
    const note = m.note || "";
    $("postNote").hidden = !note;
    $("postNote").textContent = note;
    threadBar(m.index, m.total);
    behind(m.behindPosts);
    show("post");
  }

  /**
   * V-4, Live Threads' side column (D-117): the post's photo, the thread's abbreviations (this post's first, marked), the
   * post's link card and its quoted post. Nothing in it, no column.
   */
  function renderSide(m) {
    const img = (m.images || [])[0];
    $("photo").hidden = !img;
    if (img) { $("photoImg").src = img.url; $("photoImg").alt = img.alt || ""; }
    const terms = m.glossary || [];
    const dl = $("glossary");
    dl.replaceChildren();
    for (const t of terms) dl.append(el("dt", t.inPost ? "in" : null, t.short), el("dd", t.inPost ? "in" : null, t.long));
    $("terms").hidden = !terms.length;
    const cards = $("cardsSide");
    cards.replaceChildren();
    if (m.link) {
      const card = el("div", "card link");
      if (m.link.thumb) {
        const t = el("img");
        t.alt = "";
        t.onload = t.onerror = fitSide; // the picture takes its room only once it's here
        t.src = m.link.thumb;
        card.append(t);
      }
      card.append(el("div", "t", m.link.title), el("div", "d", m.link.domain));
      cards.append(card);
    }
    if (m.quote) {
      const card = el("div", "card quote");
      card.append(el("div", "d", `Quoting ${m.quote.author}`), el("div", "q", m.quote.text));
      cards.append(card);
    }
    $("pside").hidden = !img && !terms.length && !m.link && !m.quote;
    fitSide();
  }

  /**
   * Live Threads' D-134 (PA-212): the sentences read from the post's photo, link card or quoted post come
   * with `embed: true` and no place in the text, each tied here to what it reads, so the card is lit while it is read.
   * "Quoting ..." is the quote; "Photo...", "N photos", "GIF" and "Video" the photo; anything else the link card.
   */
  function embedSpans(m) {
    const quote = $("cardsSide").querySelector(".card.quote");
    const link = $("cardsSide").querySelector(".card.link");
    const out = [];
    for (const s of (m.sentences || []).filter((x) => x.embed)) {
      const say = s.say || "";
      const visual = /^(Photo|Video|GIF|\w+ photos)/.test(say);
      const target = /^Quoting/.test(say) ? quote : visual ? $("photoImg") : link;
      if (target) out.push({ el: target, start: s.start, end: s.end });
    }
    return out;
  }

  /** The column never scrolls: the last abbreviations go first ("+N more" stands for them), then the quote's lines. */
  function fitSide() {
    const side = $("pside");
    if (screen !== "post" || side.hidden) return;
    const names = $("glossary").children; // a dt and a dd each
    const count = names.length / 2;
    const full = () => side.scrollHeight > side.clientHeight + 1;
    const keep = (n) => {
      for (let i = 0; i < names.length; i++) names[i].hidden = i >= n * 2;
      $("termsMore").hidden = n >= count;
      $("termsMore").textContent = n < count ? `+${count - n} more` : "";
      $("terms").hidden = count === 0 || n < 1;
    };
    let shown = count;
    keep(shown);
    while (shown > 0 && full()) keep(--shown);
    const quote = $("cardsSide").querySelector(".q");
    if (!quote) return;
    quote.style.webkitLineClamp = "";
    for (let lines = 4; lines > 0 && full(); lines--) quote.style.webkitLineClamp = lines;
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitSide());

  function behind(posts) { $("postBehind").textContent = posts > 0 ? `${posts} behind live` : ""; }

  /** The author's thread as one segment per post (at most 30), the one being read in the accent. */
  function threadBar(index, total) {
    index = Math.max(1, index || 1); total = Math.max(index, total || 1);
    $("postCount").textContent = `Post ${index} of ${total}`;
    const n = Math.min(total, 30);
    const at = Math.min(n - 1, Math.floor((index - 1) * n / total));
    $("thread").replaceChildren(...Array.from({ length: n }, (_, i) => el("i", i < at ? "done" : i === at ? "now" : null)));
  }

  function tickPost(t) {
    let si = -1;
    for (let i = 0; i < postSpans.length; i++) if (postSpans[i].start <= t) si = i;
    if (si < 0 && postSpans.length) si = 0;
    postSpans.forEach((s, i) => s.el.classList.toggle("now", i === si));
    let wi = -1;
    for (let i = 0; i < postWords.length; i++) if (postWords[i].start <= t && t < postWords[i].end + 60) wi = i;
    postWords.forEach((w, i) => w.el.classList.toggle("now", i === wi));
    // A card or quote is lit while its sentence is read, and a moment after (as the sentence's own tint lingers).
    postEmbeds.forEach((e) => e.el.classList.toggle("lit", t >= e.start && t < e.end + 200));
  }

  // ---- video --------------------------------------------------------------------------------------------------------

  function renderVideo(m) {
    mode = "video";
    // L-13: a discreet cast has no title or site on the page, only the pill "Playing from a phone".
    vid = { title: m.discreet ? "" : m.title || vid.title, site: m.discreet ? "" : m.site || "", live: !!m.live, discreet: !!m.discreet };
    if (m.subtitleScale != null) document.documentElement.style.setProperty("--sub-scale", String(Math.min(2, Math.max(0.5, Number(m.subtitleScale) || 1))));
    if (m.subtitleBackground != null) document.body.classList.toggle("sub-plain", m.subtitleBackground === false);
    if (m.reducedMotion != null) document.body.classList.toggle("still", !!m.reducedMotion);
    drawVideoNames();
    $("vlive").hidden = !vid.live;
    if (screen !== "video") { if (screen === "idle" || screen === "end" || screen === "starting") showStarting(vid.title); else show("video"); }
    drawControls();
  }

  function drawVideoNames() {
    $("vtitle").textContent = vid.discreet ? "" : vid.title;
    $("vsite").textContent = vid.discreet ? "" : vid.site;
    $("discreetPill").hidden = !vid.discreet;
  }

  /** Controls (17d) are up while paused or waiting, and for 5 s after a key or a "controls" message. Never otherwise. */
  function controlsUp() {
    const b = document.body.classList;
    return b.contains("vk-paused-held") || b.contains("vk-waiting-held") || Date.now() < controlsUntil || previewControls;
  }
  let previewControls = false;
  let controlsData = {};

  function drawControls() {
    if (screen !== "video") return;
    const up = controlsUp();
    $("controls").hidden = !up;
    if (!up) return;
    const d = controlsData;
    const live = d.live != null ? !!d.live : vid.live;
    const b = document.body.classList;
    const state = d.state || (b.contains("vk-paused-held") ? "Paused" : b.contains("vk-waiting-held") ? "Buffering" : "Playing");
    $("vstate").textContent = state;
    const pos = d.positionMs != null ? d.positionMs : now();
    $("vtime").textContent = live ? "Live" : d.durationMs ? VediKit.clock(d.durationMs / 1000) : VediKit.clock(pos / 1000);
    $("vfill").style.width = `${live ? 100 : d.durationMs ? Math.min(100, Math.max(0, pos / d.durationMs * 100)) : 0}%`;
  }

  function raiseControls() { controlsUntil = Date.now() + 5000; drawControls(); }

  function onControls(m) {
    controlsData = m;
    if (m.show === false) controlsUntil = 0;
    else if (m.show) controlsUntil = Date.now() + 5000;
    drawControls();
  }

  function onSubtitle(m) {
    const box = $("subtitle");
    const text = (m && typeof m.text === "string" ? m.text : "").trim();
    box.textContent = text;
    box.hidden = !text || screen !== "video";
  }

  // ---- the end, starting, the loop ----------------------------------------------------------------------------------

  /** ui-tv-end: the end screen; the waiting screen after 5 minutes (the kit's rest). */
  function renderEnd(label, title, nextLabel, next, hint) {
    $("endLabel").textContent = label;
    $("endTitle").textContent = title || "";
    $("endNext").hidden = !next;
    $("endNextLabel").textContent = nextLabel;
    $("endNextTitle").textContent = next || "";
    $("endHint").textContent = hint;
    show("end");
    if (kit) kit.restAfter("end");
  }

  /** ui-tv-missing-states: nothing is on screen for the item yet: "Starting <title>". */
  function showStarting(title) {
    $("startTitle").textContent = title && title !== DISCREET ? `Starting ${title}` : "Starting…";
    if (kit) kit.cancelRest();
    show("starting");
  }
  const DISCREET = "Playing from a phone";
  const mediaTitle = (media) => (media && media.metadata && media.metadata.title) || (mode === "reading" && doc && doc.title) || "";

  /** What a LOAD is: customData.kind ("reading", "post" or "video") if the phone says, else by the media's type. */
  function kindOf(media) {
    const k = media && media.customData && media.customData.kind;
    if (k === "reading" || k === "post" || k === "video") return k;
    return media && /^video\//.test(media.contentType || "") ? "video" : (mode === "post" ? "post" : "reading");
  }

  function onMessage(m) {
    if (!m || !m.type) return;
    if (kit && ["doc", "chunk", "post", "video", "caughtUp"].indexOf(m.type) >= 0) kit.cancelRest();
    switch (m.type) {
      case "doc": renderDoc(m); break;
      case "chunk": {
        // A late chunk for an item that's no longer playing is dropped (D-113).
        const playing = kit && kit.playingId();
        if (!playing || m.id === playing) renderChunk(m);
        break;
      }
      case "post": renderPost(m); break;
      case "status":
        // A thread's status carries a total; a reading's the pause and the voicing.
        if (m.total != null) { if (post) { threadBar(post.index, m.total); behind(m.behindPosts); } if (m.speed != null) settings(m); }
        else { settings(m); if (kit) { kit.setPaused(!!m.paused); kit.setWaiting(!!m.voicing); } }
        break;
      case "caughtUp": settings(m); renderEnd("You're caught up", m.headline, "Latest post", m.latest, "The next post plays here when it comes."); break;
      case "end":
        if (m.headline != null || m.threads != null) {
          settings(m);
          const other = (m.threads || [])[0];
          renderEnd("Finished", m.headline, "Next", other && other.headline, "Choose it on your phone to keep going.");
        } else if (mode === "video") {
          // G-026: a video ends on the same Finished screen as a reading (nothing is up next); a discreet one names nothing.
          renderEnd("Finished", vid.discreet ? "" : vid.title, "Next", null, "");
        } else renderEnd("Finished", doc && doc.title, "Next", m.next, "Choose it on your phone to keep going.");
        break;
      case "video": renderVideo(m); break;
      case "controls": onControls(m); break;
      case "subtitle": onSubtitle(m); break;
    }
  }

  // ---- input: TV remote keys (the kit names them, one per press, at most every 0.7 s), smart display touch ---------

  /**
   * ui-tv-remote-keys: reading and a post: Left/Right step (a sentence, a post), OK and Play/Pause play or pause. Video:
   * OK and Play/Pause play or pause and raise the controls, Left/Right skip 10 s back and forward, any other key raises the
   * controls. Back is the kit's (stopOnLeave): it asks first, then stops casting.
   */
  function onKey(k) {
    const isPaused = kit ? kit.isPaused() : false;
    const toggle = k === "ok" || k === "playpause" || (k === "play" && isPaused) || (k === "pause" && !isPaused);
    if (screen === "video") {
      raiseControls();
      if (toggle) ask("toggle");
      else if (k === "left" || k === "rewind") ask("seek", { by: -10000 });
      else if (k === "right" || k === "forward") ask("seek", { by: 10000 });
      return;
    }
    if (screen !== "reading" && screen !== "post") return;
    if (k === "right" || k === "next" || k === "forward") ask("next");
    else if (k === "left" || k === "previous" || k === "rewind") ask("previous");
    else if (toggle) ask("toggle");
  }

  // D-113: the TV, not the phone, knows when an item starts and when the last one ends. A reading chunk asks the phone for
  // its text (`want`), a post for the post (`post`); the old text stays until the new arrives, so the screen never goes
  // blank mid-read. A video has nothing to ask for.
  function onItem(id, media) {
    lastSecond = -1;
    const kind = kindOf(media);
    if (kind !== mode) { mode = kind; chunk = null; post = null; if (kind !== "video") showStarting(mediaTitle(media)); }
    // A discreet LOAD's title is the pill's words (PA-120); the page never draws them as a title.
    if (kind === "video") { const t = mediaTitle(media); if (t === DISCREET) vid.discreet = true; else vid.title = t || vid.title; drawVideoNames(); show("video"); drawControls(); }
    else if (screen === "idle" || screen === "end") showStarting(mediaTitle(media));
    if (kind === "reading") ask("want", { id });
    else if (kind === "post") ask("post", { post: id });
  }

  // ---- every frame --------------------------------------------------------------------------------------------------

  function tick() {
    requestAnimationFrame(tick);
    const t = now();
    if (screen === "reading" && chunk) tickReading(t);
    else if (screen === "post" && post) tickPost(t);
    else if (screen === "video") drawControls();
  }

  // ---- start --------------------------------------------------------------------------------------------------------

  kit = VediKit.start({
    namespace: NAMESPACE,
    // Update plan T1 (FAM-82): Home on the TV ends the cast and the phone shows Paused at the TV's place; Back shows
    // "Press Back again to stop casting" and a second Back within 3 s does the same. Nothing is kept on the TV.
    stopOnLeave: true,
    mediaElement: "player",
    onMessage: onMessage,
    onItem: onItem,
    // The queue ran out (held 2 s by the kit, D-114): the phone answers with end, or extends the queue if still preparing.
    onEnded: (id) => ask("ended", id ? { id } : undefined),
    onLoading: (media) => {
      const kind = kindOf(media);
      if (screen === "idle" || screen === "end" || kind !== mode) { mode = kind; showStarting(mediaTitle(media)); }
    },
    onKey: onKey,
    // G-012, L-13: the hello carries the phone's Reduce motion and Discreet casting, so the waiting bar already stands still
    // and no title is drawn before the first message.
    onHello: (m) => {
      if (m.reducedMotion != null) document.body.classList.toggle("still", !!m.reducedMotion);
      if (m.discreet) { vid.discreet = true; drawVideoNames(); }
    },
    onPaused: (p) => { paused = p; },
    onPhoneLost: (on) => { $("lost").hidden = !on; },
    // The phone is gone (or the end screen has sat 5 minutes): the waiting screen, ready for the next cast.
    onRest: () => {
      doc = null; chunk = null; post = null; mode = null; sents = []; words = [];
      $("now").replaceChildren(); $("lost").hidden = true; show("idle");
    },
    // Lost contact matters while something is playing or about to, not on the waiting or end screen.
    watching: () => screen === "reading" || screen === "post" || screen === "video" || screen === "starting",
    // A browser with ?preview=: the kit calls this before start() returns, so the page takes the kit here.
    preview: (state, k) => { kit = k; preview(state); }
  });
  requestAnimationFrame(tick);

  // ---- preview (a browser, no Cast): the boards' own content --------------------------------------------------------

  function preview(state) {
    if (state === "idle") { if (!params.get("tv")) kit.setTvName("Living Room TV"); return show("idle"); }
    if (state === "starting") return showStarting("Council approves riverfront trail extension");
    if (state === "video" || state === "controls") {
      $("fake").hidden = false;
      onMessage({ type: "video", title: "Live: winter storm coverage across the region", site: "Riverside News 8", live: true });
      show("video");
      if (state === "video") onMessage({ type: "subtitle", text: "Crews are treating main roads ahead of the evening commute." });
      else { previewControls = true; kit.setPaused(true); controlsData = { state: "Paused", live: true }; }
      drawControls();
      return;
    }
    if (state === "discreet") {
      $("fake").hidden = false;
      onMessage({ type: "video", title: "", live: false, discreet: true });
      show("video");
      previewControls = true; kit.setPaused(true); controlsData = { state: "Paused" };
      drawControls();
      return;
    }
    if (state === "videoend") { onMessage({ type: "video", title: "Winter storm coverage across the region", site: "Riverside News 8", live: false }); show("video"); return onMessage({ type: "end" }); }
    if (state === "post" || state === "photo" || state === "cards" || state === "cardlit" || state === "quotelit") {
      const a = "The state grant came through this morning.";
      const b = "Construction on the trail extension can start in the spring, and the first mile opens by summer.";
      const text = `${a} ${b}`;
      const ws = [];
      let t = 3000;
      const re = /\S+/g;
      for (let m = re.exec(b); m; m = re.exec(b)) {
        const from = a.length + 1 + m.index;
        ws.push({ start: t, end: t + 340, from, to: from + m[0].replace(/[,.]$/, "").length });
        t += 360;
      }
      previewAt = 5200;
      const sentences = [{ start: 0, end: 2800, from: 0, to: a.length, words: [] }, { start: 3000, end: t, from: a.length + 1, to: text.length, words: ws }];
      const lit = state === "cardlit" || state === "quotelit";
      const extra = state === "cards" || lit ? { glossary: [{ short: "BOS", long: "Board of Supervisors", inPost: true }, { short: "DOT", long: "Department of Transportation" }, { short: "TIF", long: "Tax increment financing" }],
        link: { title: "Council approves riverfront trail extension", domain: "riversideledger.com" },
        quote: { author: "Riverside Ledger", text: "The first mile opens by summer, with the rest to follow once the state grant clears." } } : state === "photo" ? { images: [{ url: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260"><rect width="260" height="260" fill="#2C3D50"/><circle cx="130" cy="110" r="46" fill="#5CB8FF"/></svg>'), alt: "The river trail" }] } : {};
      // PA-212: the post's text is read first, then the link card's sentence and the quote's, each lighting its card.
      if (lit) {
        const end = ws[ws.length - 1].end;
        sentences.length = 0;
        sentences.push({ start: 0, end: 2800, from: 0, to: a.length, words: [] }, { start: 3000, end, from: a.length + 1, to: text.length, words: ws },
          { start: end + 200, end: end + 3200, say: "Council approves riverfront trail extension.", embed: true },
          { start: end + 3400, end: end + 8200, say: "Quoting Riverside Ledger: The first mile opens by summer, with the rest to follow once the state grant clears.", embed: true });
        previewAt = state === "cardlit" ? end + 1700 : end + 5800;
      }
      return onMessage(Object.assign({ type: "post", id: "p3", headline: "Riverside trail update", author: "Riverside Ledger", index: 3, total: 8, live: true, text,
        sentences,
        speed: Number(params.get("speed") || 1.25), behindPosts: 2, scale: Number(params.get("scale") || 1), underline: params.get("underline") !== "0" }, extra));
    }
    // reading: the board 17b's moment, "spring" being said
    const d = { type: "doc", id: "doc:1", title: "Council approves riverfront trail extension after two-year debate", site: "riversideledger.com",
      sections: [{ title: "Council approves riverfront trail extension after two-year debate", ms: 552000 }], speed: Number(params.get("speed") || 1.5), next: null };
    if (params.get("scale")) d.scale = Number(params.get("scale"));
    if (params.get("underline") === "0") d.underline = false;
    onMessage(d);
    const a = "The proposal ends a debate that began with a 2024 petition from residents on the east bank.";
    const b = "Construction is expected to start in the spring, pending a state grant.";
    const c = "Two council members asked for a lighting study before the vote, which the city has agreed to commission.";
    const text = `${a} ${b} ${c}`;
    const bFrom = a.length + 1;
    const ws = [];
    let t = 3200;
    const re = /\S+/g;
    for (let m = re.exec(b); m; m = re.exec(b)) {
      const from = bFrom + m.index;
      ws.push({ start: t, end: t + 380, from, to: from + m[0].replace(/[,.]$/, "").length });
      t += 400;
    }
    const cFrom = bFrom + b.length + 1;
    onMessage({ type: "chunk", id: "doc:1#12", section: 0, text,
      sentences: [{ start: 0, end: 3000, from: 0, to: a.length }, { start: 3200, end: t, from: bFrom, to: bFrom + b.length }, { start: t + 200, end: t + 5000, from: cFrom, to: text.length }],
      words: ws, progress: { heardMs: 185900, totalMs: 552000 } });
    if (state === "paused") kit.setPaused(true);
    else if (state === "voicing") kit.setWaiting(true);
    else if (state === "lost") kit.setLost(true, 24000);
    else if (state === "end") onMessage({ type: "end", next: "Q3 board packet" });
  }
})();
