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

  let mode = null;      // "reading", "post", "recipe" or "video": what the phone is casting
  let loadedKind = null; // the kind of the last LOAD (customData.kind): a recipe's reading and doc/chunk/end messages are not drawn
  let heldDoc = null;   // a reading's doc that came while a recipe was loaded: drawn if a reading is loaded next
  let recipe = null;    // recipe: the last recipe message
  let screen = "idle";
  let speed = 1;
  let doc = null;       // reading: the last doc message
  let chunk = null;     // reading: the chunk being shown
  let sents = [];       // reading: the chunk's sentences [{ start, end, from, to, words }]
  let shownSentence = -2;
  let words = [];       // the words of the sentence on screen: [{ el, start, end }]
  let readRoll = null;  // reading, F13: a sentence too long for its box, moved along by followSpoken (null: it fits)
  let postRoll = null;  // the same for a post's text
  let post = null;      // post: the last post message
  let postSpans = [];
  let postWords = [];
  let postEmbeds = []; // [{ el, start, end }]: the card, quote or photo a sentence reads from (D-134)
  let vid = { title: "", site: "", live: false, discreet: false };   // video: the last video message
  let filmTitle = "";       // video: the loaded one's title, for a message without one
  let film = null;      // F5: the video that is loaded or loading: { id, ready, at, movedAt, state, sentAt }
  let controlsUntil = 0;
  let paused = false;
  let stoppedBy = null; // F36: "sleep" while what is on stands paused by the phone's sleep timer
  let playsOn = null;   // the timer that forgets it once the item plays again

  function show(name) {
    screen = name;
    for (const id of ["idle", "reading", "post", "recipe", "video", "end", "starting"]) $(id).hidden = id !== name;
    document.body.classList.toggle("mode-video", name === "video");
    document.body.classList.toggle("mode-recipe", name === "recipe");
    if (name !== "video") { $("subtitle").hidden = true; }
    // F44: the paused chip stands in the progress row of a reading or a post, before the time; no other screen has one.
    const row = $(name).querySelector(".progress");
    if (row) row.insertBefore($("paused"), row.firstChild);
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
    refit();
  }

  // F13: a text too long for its place is set smaller; if the smallest size is still too long, whole lines of it show and
  // they move along with the spoken word, so nothing is heard that was not seen.
  const READING_SIZES = [42, 38, 34, 30, 28];
  const POST_SIZES = [42, 38, 34, 30, 26];
  const AIR = 24; // between the title, the text and the progress row
  const setSize = (box, px) => { box.style.fontSize = `calc(${px}px * var(--scale))`; };

  /** Whole again, before it is measured. */
  function unroll(box) {
    box.classList.remove("moves"); box.style.maxHeight = "";
    if (box.firstElementChild) box.firstElementChild.style.transform = "";
  }

  /** As many whole lines as the height takes; followSpoken moves the text behind them. */
  function roll(box, height) {
    const line = parseFloat(getComputedStyle(box).lineHeight);
    const rows = Math.max(1, Math.floor((height + 1) / line));
    box.classList.add("moves"); box.style.maxHeight = `${rows * line}px`;
    return { inner: box.firstElementChild, line, rows, lines: Math.round(box.firstElementChild.offsetHeight / line), top: 0 };
  }

  /** Keeps the spoken word on the second line shown. el is the word, or a sentence without word times and how far in it (0 to 1) the voice is. */
  function followSpoken(r, el_, part) {
    if (!r || !el_) return;
    const y = el_.offsetTop + (part == null ? Math.min(el_.offsetHeight, r.line) / 2 : Math.min(0.999, Math.max(0, part)) * el_.offsetHeight);
    const top = Math.max(0, Math.min(r.lines - r.rows, Math.floor(y / r.line) - 1));
    if (top === r.top) return;
    r.top = top;
    r.inner.style.transform = `translateY(${-top * r.line}px)`;
  }

  /** How far the voice is in a sentence (or a word) at t, 0 to 1. */
  const partOf = (s, t) => (s.end > s.start ? (t - s.start) / (s.end - s.start) : 0);

  function refit() { fitReading(); fitPost(); }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);

  // F36: the phone's status (a reading, a thread) and controls (a video) say why it stands paused; each one counts anew.
  const pausedWords = () => (stoppedBy === "sleep" ? "Stopped by the sleep timer" : "Paused");
  function stopReason(m) {
    stoppedBy = m.stoppedBy || null;
    $("pausedWords").textContent = pausedWords();
    document.body.classList.toggle("slept", stoppedBy === "sleep");
  }
  /** Playing again for 3 s ends the reason, if the phone sends no word of it; the player may still say "playing" just after the timer's stop. */
  function onPaused(p) {
    paused = p;
    if (p) { clearTimeout(playsOn); playsOn = null; } // said again and again while it plays: the first one counts
    else if (stoppedBy && !playsOn) playsOn = setTimeout(() => { playsOn = null; stopReason({}); }, 3000);
    lostHelp();
  }

  /**
   * Live Threads' LT-296: with the reading or the film paused, or a film stopped, Android puts the app to sleep after some minutes, and only
   * opening it on the phone brings it back. While it plays or waits it stays awake, and so does the phone of a cook: then it is the Wi-Fi.
   */
  function lostHelp() {
    const quiet = !!kit && (((screen === "reading" || screen === "post" || screen === "video") && kit.isPaused()) || (screen === "video" && !!kit.player && kit.playerState() === "IDLE"));
    $("lostHelp").textContent = quiet ? "Open Page Ally on your phone to go on." : "Keep Page Ally open on the same Wi-Fi. It picks up again by itself.";
  }

  // ---- reading ------------------------------------------------------------------------------------------------------

  function renderDoc(m) {
    mode = "reading";
    doc = m;
    settings(m);
    $("title").textContent = m.title || "";
    $("site").textContent = m.site || "";
    fitReading(); // a title of two lines leaves less room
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
    lastSecond = -1; // B-152: paused right after a jump, the clock stands in the second it was drawn in with the text before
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
      now_.replaceChildren(el("div", "inner", text)); words = []; $("before").textContent = ""; $("after").textContent = "";
      fitReading();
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
    fitReading();
  }

  /** F13: the largest size at which the sentence is seen whole. The one after it gives way first, then the one before. */
  function fitReading() {
    if (screen !== "reading" || !chunk) return;
    const box = $("lines"), now_ = $("now"), before = $("before"), after = $("after");
    readRoll = null; unroll(now_);
    const fits = () => {
      const on = [before, now_, after].filter((e) => e.offsetHeight > 0);
      if (!on.length) return true;
      const last = on[on.length - 1];
      return last.offsetTop + last.offsetHeight - on[0].offsetTop <= box.clientHeight - AIR;
    };
    for (const px of READING_SIZES) {
      setSize(now_, px);
      for (const around of [2, 1, 0]) {
        before.hidden = around < 1; after.hidden = around < 2;
        if (fits()) return;
      }
    }
    readRoll = roll(now_, box.clientHeight - AIR);
  }

  function markWord(t) {
    let wi = -1;
    for (let i = 0; i < words.length; i++) if (words[i].start <= t && t < words[i].end + 60) wi = i;
    words.forEach((w, i) => w.el.classList.toggle("now", i === wi));
    if (!readRoll) return;
    if (words.length) followSpoken(readRoll, wi >= 0 ? words[wi].el : null);
    // No word times: as far down the text as the voice is in the sentence, or in the whole chunk.
    else followSpoken(readRoll, readRoll.inner, shownSentence >= 0 ? partOf(sents[shownSentence], t) : t / 1000 / ($("player").duration || Infinity));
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
    renderAvatar(m.avatar);
    $("live").hidden = !m.live;
    const text = m.text || "";
    const sourced = (m.sentences || []).filter((s) => s.from != null && s.to != null);
    const built = VediKit.spokenText(text, sourced);
    postSpans = built.spans;
    postWords = built.words;
    $("postText").replaceChildren(built.el);
    renderSide(m);
    postEmbeds = embedSpans(m);
    const note = m.note || "";
    $("postNote").hidden = !note;
    $("postNote").textContent = note;
    threadBar(m.index, m.total);
    behind(m.behindPosts);
    show("post");
    fitSide(); // the first post is laid out only now
    fitPost();
  }

  /** F34: the author's picture beside the name, once it is here. No address (or one that isn't https), or no picture there: the name alone. */
  function renderAvatar(url) {
    const img = $("avatar");
    if (!/^(https:|data:image\/)/.test(url || "")) { img.hidden = true; img.removeAttribute("src"); return; }
    if (img.getAttribute("src") === url) return; // the thread's next post: the picture stays
    img.hidden = true;
    img.onload = () => { img.hidden = false; };
    img.onerror = () => { img.hidden = true; };
    img.src = url;
  }

  /** F13, for a post: 42 px down to 26, then it moves along with the spoken word. */
  function fitPost() {
    if (screen !== "post" || !post) return;
    const box = $("postText"), room = box.parentElement.clientHeight - AIR;
    postRoll = null; unroll(box);
    for (const px of POST_SIZES) { setSize(box, px); if (box.firstElementChild.offsetHeight <= room) return; }
    postRoll = roll(box, room);
  }

  /**
   * V-4, Live Threads' side column (D-117): the post's photo, the thread's abbreviations (this post's first, marked), the
   * post's link card and its quoted post. Nothing in it, no column.
   */
  function renderSide(m) {
    const img = (m.images || [])[0];
    $("photo").hidden = !img;
    if (img) { $("photoImg").onload = fitSide; $("photoImg").src = img.url; $("photoImg").alt = img.alt || ""; }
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
    const info = $("info"); // it shrinks inside the column and hides its own overflow, so the column alone never looks full
    const full = () => side.scrollHeight > side.clientHeight + 1 || info.scrollHeight > info.clientHeight + 1;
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

  /** F39: "6 posts left"; only a thread that is live now has a live edge to be behind. */
  function behind(posts) {
    const words = post && post.live ? `${posts} behind live` : `${posts} ${posts === 1 ? "post" : "posts"} left`;
    $("postBehind").textContent = posts > 0 ? words : "";
  }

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
    if (postRoll && si >= 0) {
      if (postSpans[si].words.length) followSpoken(postRoll, wi >= 0 ? postWords[wi].el : null);
      else followSpoken(postRoll, postSpans[si].el, partOf(postSpans[si], t));
    }
    // A card or quote is lit while its sentence is read, and a moment after (as the sentence's own tint lingers).
    postEmbeds.forEach((e) => e.el.classList.toggle("lit", t >= e.start && t < e.end + 200));
  }

  // ---- a recipe -----------------------------------------------------------------------------------------------------

  /** One segment per step (at most 40), the steps done dim, the one being cooked in the accent. */
  function recipeBar(index, total) {
    total = Math.max(1, total || 1); index = Math.min(Math.max(0, index || 0), total - 1);
    const n = Math.min(total, 40);
    const at = Math.min(n - 1, Math.floor(index * n / total));
    $("rSegs").replaceChildren(...Array.from({ length: n }, (_, i) => el("i", i < at ? "done" : i === at ? "now" : null)));
  }

  /** "3 cups all-purpose flour": the amount in bold, then the name. */
  function usesLine(u) {
    const li = el("li");
    if (u.amount) li.append(el("b", null, u.amount), document.createTextNode(" " + (u.name || "")));
    else li.textContent = u.name || "";
    return li;
  }

  const RECIPE_SIZES = [48, 42, 38, 34, 30, 28];

  /**
   * The step is as large as the room allows: 48 down to 28 (times the TV text size), then a line clamp with an ellipsis. The
   * list of ingredients shows as many as fit, then "+N more".
   */
  function fitRecipe() {
    if (screen !== "recipe") return;
    const scale = Number(getComputedStyle(document.documentElement).getPropertyValue("--scale")) || 1;
    const text = $("rText"), main = $("rMain");
    text.style.webkitLineClamp = ""; text.style.display = ""; text.style.webkitBoxOrient = "";
    const full = () => main.scrollHeight > main.clientHeight + 1;
    let fitted = false;
    for (const px of RECIPE_SIZES) {
      text.style.fontSize = `${px * scale}px`;
      if (!full()) { fitted = true; break; }
    }
    if (!fitted) {
      const px = RECIPE_SIZES[RECIPE_SIZES.length - 1] * scale;
      text.style.display = "-webkit-box"; text.style.webkitBoxOrient = "vertical";
      for (let lines = 12; lines > 1; lines--) {
        text.style.webkitLineClamp = String(lines);
        if (!full()) break;
      }
      text.style.fontSize = `${px}px`;
    }
    const items = $("rUsesList").children, count = items.length, side = $("rUses");
    if (side.hidden) return;
    const over = () => side.scrollHeight > side.clientHeight + 1;
    const keep = (k) => {
      for (let i = 0; i < count; i++) items[i].hidden = i >= k;
      $("rUsesMore").hidden = k >= count;
      $("rUsesMore").textContent = k < count ? `+${count - k} more` : "";
    };
    let k = count;
    keep(k);
    while (k > 1 && over()) keep(--k);
  }

  function renderRecipe(m) {
    mode = "recipe";
    recipe = m;
    settings(m);
    const total = Math.max(1, m.total || 1), index = Math.min(Math.max(0, m.index || 0), total - 1);
    $("rTitle").textContent = m.title || "";
    const count = $("rCount");
    count.replaceChildren(document.createTextNode(`Step ${index + 1} `), el("span", "of", `of ${total}`));
    recipeBar(index, total);
    $("rSection").hidden = !m.section;
    $("rSection").textContent = m.section || "";
    $("rText").textContent = m.text || "";
    const uses = m.uses || [];
    $("rUses").hidden = !uses.length;
    $("rUsesList").replaceChildren(...uses.map(usesLine));
    $("rNext").hidden = !m.next;
    $("rNext").textContent = m.next ? `Next: ${m.next}` : "";
    $("rCredit").textContent = [m.site, m.author ? `by ${m.author}` : "", "Page Ally"].filter((x) => x).join(" · ");
    if (kit) kit.cancelRest();
    show("recipe");
    fitRecipe();
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitRecipe());

  // ---- video --------------------------------------------------------------------------------------------------------

  function renderVideo(m) {
    mode = "video";
    // L-13: a discreet cast has no title or site on the page, only the pill "Playing from a phone".
    vid = { title: m.discreet ? "" : m.title || filmTitle, site: m.discreet ? "" : m.site || "", live: !!m.live, discreet: !!m.discreet };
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
    document.body.classList.toggle("controls-up", up); // a touch display's Play comes and goes with them
    if (!up) return;
    const d = controlsData;
    const live = d.live != null ? !!d.live : vid.live;
    const b = document.body.classList;
    const state = d.state && d.state !== "Paused" ? d.state : (d.state || b.contains("vk-paused-held") ? pausedWords() : b.contains("vk-waiting-held") || (film && film.state === "loading") ? "Buffering" : "Playing");
    $("vstate").textContent = state;
    const pos = d.positionMs != null ? d.positionMs : film && film.ready ? $("player").currentTime * 1000 : now();
    // The phone sends no length: the player's own then.
    const own = $("player").duration * 1000;
    const total = d.durationMs || (isFinite(own) ? own : 0);
    $("vtime").textContent = live ? "Live" : VediKit.clock(pos / 1000) + (total ? ` of ${VediKit.clock(total / 1000)}` : "");
    $("vfill").style.width = `${live ? 100 : total ? Math.min(100, Math.max(0, pos / total * 100)) : 0}%`;
  }

  // F5 (PROTOCOL.md, videoState): the phone hears what the film really does. Cast goes on saying "playing" and counting while
  // the TV stands still, so the word here goes by the video element's own time: it says "loading" while that doesn't move.
  const REPORT_MS = 2000;  // how often, without a change
  const STILL_MS = 750;    // this long at one time is standing still

  /** A video's LOAD, or what is loaded when it is one: the reports are about it from now on. */
  function filmIs(kind, id, ready) {
    if (kind !== "video" || !id) film = null;
    else film = { id, ready, at: 0, movedAt: 0, state: null, sentAt: 0 };
  }
  // Until the new film's own data is here the element may still have the time of the one before.
  $("player").addEventListener("loadedmetadata", () => { if (film) film.ready = true; });

  function reportFilm() {
    if (!film || !kit || !kit.player || kit.hasLeft()) return;
    const v = $("player"), t = Date.now();
    let state = "loading", at = 0;
    if (film.ready) {
      if (v.ended || kit.playerState() === "IDLE") return; // over, or stopped: Cast says that
      at = v.currentTime * 1000;
      if (Math.abs(at - film.at) > 1) film.movedAt = t;
      film.at = at;
      if (film.movedAt && kit.playerState() === "PAUSED") { state = "paused"; film.movedAt = t; }
      else if (!v.seeking && t - film.movedAt < STILL_MS) state = "playing";
    }
    if (state === film.state && t - film.sentAt < REPORT_MS) return;
    film.state = state; film.sentAt = t;
    const m = { id: film.id, state, positionMs: Math.round(at) };
    if (film.ready && isFinite(v.duration)) m.durationMs = Math.round(v.duration * 1000);
    ask("videoState", m);
  }
  setInterval(reportFilm, 250);

  function raiseControls() { controlsUntil = Date.now() + 5000; drawControls(); }
  // A touch display has no remote: a tap on the video raises the controls (and Play with them), as any key does.
  document.addEventListener("click", () => { if (screen === "video") raiseControls(); });

  function onControls(m) {
    controlsData = m;
    stopReason(m);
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

  let caughtUp = false; // the end screen says "You're caught up": the thread goes on, and so does the remote (onKey)

  /** ui-tv-end: the end screen; the waiting screen after 5 minutes (the kit's rest). */
  function renderEnd(label, title, nextLabel, next, hint) {
    caughtUp = false;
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
    if (k === "reading" || k === "post" || k === "video" || k === "recipe") return k;
    return media && /^video\//.test(media.contentType || "") ? "video" : (mode === "post" ? "post" : "reading");
  }

  function onMessage(m) {
    if (!m || !m.type) return;
    if (kit && ["doc", "chunk", "post", "recipe", "video", "caughtUp"].indexOf(m.type) >= 0) kit.cancelRest();
    switch (m.type) {
      case "doc":
        // A recipe's reading has its doc too; the recipe view draws the recipe message, not the outline (PA-239).
        // Drawn, it is the newest: a doc still held from the recipe before it must not be drawn over it.
        if (loadedKind === "recipe") heldDoc = m; else { heldDoc = null; renderDoc(m); }
        break;
      case "recipe": renderRecipe(m); break;
      case "chunk": {
        if (loadedKind === "recipe") break;
        // A late chunk for an item that's no longer playing is dropped (D-113).
        const playing = kit && kit.playingId();
        if (!playing || m.id === playing) renderChunk(m);
        break;
      }
      case "post": renderPost(m); break;
      case "status":
        stopReason(m);
        // A thread's status carries a total; a reading's the pause and the voicing.
        if (m.total != null) { if (post) { threadBar(post.index, m.total); behind(m.behindPosts); } settings(m); }
        else { settings(m); if (kit) { kit.setPaused(!!m.paused); kit.setWaiting(!!m.voicing); } }
        break;
      case "caughtUp": settings(m); renderEnd("You're caught up", m.headline, "Latest post", m.latest, "The next post plays here when it comes."); caughtUp = true; break;
      case "end":
        // The recipe stays on its step: the reading of a step finishing is not the end of cooking; the phone's Stop ends the cast.
        if (loadedKind === "recipe") break;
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
   * ui-tv-remote-keys: reading, a post and a recipe: Left/Right step (a sentence, a post, a step of the recipe: F11, the
   * phone answers with the new step), OK and Play/Pause play or pause. Video:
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
    // Caught up with a live thread (PA-558): Left plays the last post again, OK stops or resumes the wait, as on the post itself.
    if (screen === "end" && caughtUp) { if (toggle) ask("toggle"); else if (k === "left" || k === "previous" || k === "rewind") ask("previous"); return; }
    if (screen !== "reading" && screen !== "post" && screen !== "recipe") return;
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
    loadedKind = kind;
    if (!film || film.id !== id || kind !== "video") filmIs(kind, id, $("player").readyState >= 1);
    // A reading's doc that came while a recipe was loaded is drawn now that a reading is.
    if (kind !== "recipe" && heldDoc) { const d = heldDoc; heldDoc = null; if (kind === "reading") renderDoc(d); }
    if (kind !== mode) { mode = kind; chunk = null; post = null; if (kind !== "video") showStarting(mediaTitle(media)); }
    // A discreet LOAD's title is the pill's words (PA-120); the page never draws them as a title.
    if (kind === "video") { const t = mediaTitle(media); if (t === DISCREET) { vid.discreet = true; filmTitle = ""; } else { if (t || vid.title === filmTitle) vid.title = t; filmTitle = t; } drawVideoNames(); show("video"); drawControls(); }
    else if (screen === "idle" || screen === "end") showStarting(mediaTitle(media));
    if (kind === "reading") ask("want", { id });
    else if (kind === "post") ask("post", { post: id });
    else if (kind === "recipe") { ask("want", { id }); ask("recipe"); }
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
    // A recipe never ends by its voice running out: the phone's Stop ends it.
    onEnded: (id) => { if (loadedKind !== "recipe") ask("ended", id ? { id } : undefined); },
    onLoading: (media) => {
      const kind = kindOf(media);
      loadedKind = kind;
      filmIs(kind, media && media.customData && media.customData.mediaId, false);
      if (screen === "idle" || screen === "end" || kind !== mode) { mode = kind; showStarting(mediaTitle(media)); }
    },
    onKey: onKey,
    // G-012, L-13: the hello carries the phone's Reduce motion and Discreet casting, so the waiting bar already stands still
    // and no title is drawn before the first message.
    onHello: (m) => {
      if (m.reducedMotion != null) document.body.classList.toggle("still", !!m.reducedMotion);
      if (m.discreet) { vid.discreet = true; drawVideoNames(); }
    },
    onPaused: onPaused,
    onTouch: refit, // the buttons take room from the text
    onPhoneLost: (on) => { lostHelp(); $("lost").hidden = !on; },
    // The phone is gone (or the end screen has sat 5 minutes): the waiting screen, ready for the next cast.
    onRest: () => {
      doc = null; chunk = null; post = null; recipe = null; heldDoc = null; loadedKind = null; film = null; mode = null; sents = []; words = [];
      $("now").replaceChildren(); $("lost").hidden = true; show("idle");
    },
    // Lost contact matters while something is playing or about to, not on the waiting or end screen.
    watching: () => screen === "reading" || screen === "post" || screen === "recipe" || screen === "video" || screen === "starting",
    // A browser with ?preview=: the kit calls this before start() returns, so the page takes the kit here.
    // &paused=1 draws any state while the player stands paused, &sleep=1 while the sleep timer stopped it.
    preview: (state, k) => {
      kit = k; preview(state);
      const slept = params.get("sleep") === "1";
      if (slept) stopReason({ stoppedBy: "sleep" });
      if (slept || params.get("paused") === "1") kit.setPaused(true);
    }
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
    // film: one with a length, playing, the controls up for a moment (F33).
    if (state === "film") {
      $("fake").hidden = false;
      onMessage({ type: "video", title: "Big Buck Bunny", site: "commons.wikimedia.org", live: false });
      show("video");
      previewControls = true; controlsData = { positionMs: 43000, durationMs: 634000 };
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
    if (state === "recipe" || state === "recipelong" || state === "recipesection" || state === "recipelast") {
      // The board TV's moment: step 5 of 8 of the cookies; a long step; a step with a section and no ingredients; the last step.
      const base = { type: "recipe", title: "Best Chocolate Chip Cookies", site: "allrecipes.com", author: "Dora", index: 4, total: 8,
        text: "Stir in flour, chocolate chips and walnuts.",
        uses: [{ amount: "3 cups", name: "all-purpose flour" }, { amount: "2 cups", name: "chocolate chips" }, { amount: "1 cup", name: "chopped walnuts" }],
        next: "Drop spoonfuls of dough 2 inches apart onto ungreased baking sheets.", scale: Number(params.get("scale") || 1), reducedMotion: true };
      if (state === "recipelong") {
        base.text = "Beat the butter, brown sugar and white sugar with an electric mixer in a large bowl until smooth, scraping down the sides as you go. Beat in the eggs one at a time, then stir in the vanilla and the baking soda dissolved in hot water. The batter will look glossy and a little loose; that is right. Let it rest for five minutes before you add anything else, so the sugar has time to dissolve and the flour does not clump when it goes in.";
        base.uses = [{ amount: "1 cup", name: "butter, softened" }, { amount: "1 cup", name: "packed brown sugar" }, { amount: "½ cup", name: "white sugar" }, { amount: "2", name: "eggs" },
          { amount: "2 tsp", name: "vanilla extract" }, { amount: "1 tsp", name: "baking soda" }, { amount: "2 tsp", name: "hot water" }, { name: "a pinch of salt" }];
        base.index = 2;
      } else if (state === "recipesection") {
        base.section = "For the sauce"; base.uses = []; base.index = 3; base.author = null;
        base.text = "Simmer gently for 20 minutes, stirring now and then, until the sauce is thick enough to coat a spoon.";
      } else if (state === "recipelast") { base.index = 7; base.next = null; base.text = "Cool on the baking sheet for 5 minutes, then move to a wire rack. Enjoy warm."; base.uses = []; }
      return onMessage(base);
    }
    if (state === "videoend") { onMessage({ type: "video", title: "Winter storm coverage across the region", site: "Riverside News 8", live: false }); show("video"); return onMessage({ type: "end" }); }
    if (state === "post" || state === "photo" || state === "cards" || state === "cardlit" || state === "quotelit" || state === "postlong" || state === "postold") {
      const a = "The state grant came through this morning.";
      // postlong (F13): as long as a Bluesky post can be, beside its cards.
      const b = state === "postlong" ? "Construction on the trail extension can start in the spring, the first mile opens by summer, the bridge at Mill Street follows in the autumn, and the county has asked everyone who lives along the east bank to come and look at the plans on Thursday evening at the old boathouse."
        : "Construction on the trail extension can start in the spring, and the first mile opens by summer.";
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
      const extra = state === "cards" || state === "postlong" || lit ? { glossary: [{ short: "BOS", long: "Board of Supervisors", inPost: true }, { short: "DOT", long: "Department of Transportation" }, { short: "TIF", long: "Tax increment financing" }],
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
      // postold (F39, F34): a thread that is over, by an author whose picture the phone hasn't.
      if (state === "postold") Object.assign(extra, { live: false, behindPosts: 5, avatar: null });
      return onMessage(Object.assign({ type: "post", id: "p3", headline: "Riverside trail update", author: "Riverside Ledger",
        avatar: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30"><rect width="30" height="30" fill="#3A6E99"/><path d="M0 21q7.500-6 15 0t15 0v9H0z" fill="#CCE6FF"/></svg>'),
        index: 3, total: 8, live: true, text,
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
    // readinglong and readinglonger (F13): a sentence that needs the smaller type, and one that has to move along too.
    const longer = ", and it asked the city to hear the families on the east bank first, to count the trees that would have to go, to keep the old boathouse and its landing, to write down who pays when the river is high, to light the path without lighting the water, and to come back with all of it";
    const b = state === "readinglong" ? "On April 13 the commission certified the project proposals, including memorial perimeters, the historical significance of the memorial, the competition, the plan for the land along the river, the parking on the east side, the footbridge, the lighting, the new trees, and a budget of thirty million dollars."
      : state === "readinglonger" ? `On April 13 the commission certified the project proposals, including memorial perimeters, the historical significance of the memorial, the competition, and a budget of thirty million dollars${longer}${longer.replace("the city", "the county")} before the summer ends.`
      : "Construction is expected to start in the spring, pending a state grant.";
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
