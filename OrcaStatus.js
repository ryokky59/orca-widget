// Orca 稼働状況と Grok Bot 返答待ちのウィジェット（Scriptable 用）
// Mac の server.py に Tailscale 経由でアクセスして表示する。
// ホーム画面（小・中・大）とロック画面（丸・長方形・1行）に対応。

// Mac の Tailscale IP（Mac で ./install.sh を実行すると表示される）。
// ウィジェットの「Parameter」欄に IP を入れれば、ここは空のままでよい。
const MAC_HOST = "";
const PORT = 8765;
const HOST = String((typeof args !== "undefined" && args.widgetParameter) || MAC_HOST).trim();
const URL_STATUS = `http://${HOST}:${PORT}/status`;
const CACHE_FILE = "orca-status-cache.json";
const REFRESH_MIN = 5;
// iPhone の Orca アプリ内での Mac のホスト ID（例: "host-1792051353050"）。
// 空のままならタップで Orca アプリのホームが開く。調べ方は README 参照。
const ORCA_HOST_ID = "";
// 入力待ち・承認待ちがこの分数を超えたら赤で強調する
const LONG_WAIT_MIN = 30;
// 使用量を出すサービス（この順に並ぶ。使わないものは消してよい）。
// url: タップで開く先。各アプリが受け付けているリンクなので、アプリがあればアプリが、なければ Safari が開く。
// appId: アイコンを取ってくる App Store の番号
const USAGE_APPS = [
  { id: "claude", name: "Claude", url: "https://claude.ai/new", appId: "6473753684", color: "#d97757" },
  { id: "codex", name: "Codex", url: "https://chatgpt.com/open-app", appId: "6448311069", color: "#10a37f" },
  { id: "grok", name: "Grok", url: "https://grok.com/", appId: "6670324846", color: "#4a4a4f" },
];

// 色は [ライト, ダーク] の組で持つ。状態の色はそのまま文字・帯・うすい背景に使う
const PAL = {
  working: ["#2167cc", "#5aa2ff"],
  attention: ["#b65900", "#ffa424"],
  error: ["#ca2830", "#ff6259"],
  done: ["#158343", "#3ddc84"],
  idle: ["#8e8e93", "#8e8e93"],
};

function dyn(pair, alpha = 1) {
  return Color.dynamic(new Color(pair[0], alpha), new Color(pair[1], alpha));
}

const C = {
  bg: dyn(["#ffffff", "#141518"]),
  // 要対応があるときの背景（うっすら橙）
  attentionBg: dyn(["#fff6ea", "#221a11"]),
  text: dyn(["#16171a", "#f4f4f6"]),
  sub: dyn(["#62646d", "#9b9da6"]),
  // カードやバーの下地。背景色が変わってもなじむよう半透明にする
  card: Color.dynamic(new Color("#000000", 0.045), new Color("#ffffff", 0.075)),
  track: Color.dynamic(new Color("#000000", 0.09), new Color("#ffffff", 0.14)),
  // 使用量バーの平常時の色（80% を超えるまでは色をつけない）
  meter: dyn(["#5b5d66", "#c6c8d0"]),
};
for (const k in PAL) C[k] = dyn(PAL[k]);

const STATE_LABEL = {
  working: "稼働中",
  waiting: "入力待ち",
  "needs-input": "入力待ち",
  blocked: "承認待ち",
  error: "エラー",
  done: "完了",
  idle: "待機",
};

// 状態 → PAL のキー
function stateKey(s) {
  if (s === "working") return "working";
  if (s === "error") return "error";
  if (["waiting", "blocked", "needs-input"].includes(s)) return "attention";
  if (s === "done") return "done";
  return "idle";
}

function isLongWait(a) {
  return a.attention && a.since && Date.now() - a.since > LONG_WAIT_MIN * 60000;
}

function rowKey(a) {
  return isLongWait(a) ? "error" : stateKey(a.state);
}

// 例: 「承認待ち · Bash · 12分」「稼働中 +2 · 3分」
function stateText(a, withAgo = true, compact = false) {
  const sep = compact ? " " : " · ";
  let t = a.source === "grokbot" ? "返答待ち" : STATE_LABEL[a.state] || a.state;
  if (a.subagentsWorking) t += ` +${a.subagentsWorking}`;
  if (a.state === "done" && a.unread) t += "・未読";
  if (a.attention && a.tool) t += sep + a.tool;
  if (withAgo && a.since) t += sep + ago(a.since);
  return t;
}

function ago(ms) {
  if (!ms) return "";
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return "今";
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}時間`;
  return `${Math.floor(h / 24)}日`;
}

// Grok Bot の agent ルートは Bot の ID を使う。古いキャッシュではアプリを開く。
function agentLink(a) {
  if (a && a.source === "grokbot") {
    if (typeof a.agentId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(a.agentId)) return "grokbot://";
    return `grokbot://app/v1/agent?id=${encodeURIComponent(a.agentId)}`;
  }
  if (!ORCA_HOST_ID || !a || !a.worktreeId) return "orca://";
  let url = `orca://h/${encodeURIComponent(ORCA_HOST_ID)}/session/${encodeURIComponent(a.worktreeId)}`;
  if (a.paneKey) url += `?paneKey=${encodeURIComponent(a.paneKey)}`;
  return url;
}

function hhmm(ms) {
  const df = new DateFormatter();
  df.dateFormat = "HH:mm";
  return df.string(new Date(ms));
}

// Parameter に「demo」と入れると例のデータで表示する（スクリーンショット用）
function demoData() {
  const now = Date.now();
  const m = (n) => now - n * 60000;
  const a = (repo, wt, title, state, min, extra = {}) => ({
    repo, worktree: wt, worktreeId: `demo-${repo}-${wt}`, paneKey: null, title, state,
    attention: ["waiting", "blocked", "needs-input", "error"].includes(state),
    unread: false, agentType: "claude", tool: null, subagentsWorking: 0,
    message: null, since: m(min), updatedAt: m(min), automation: null, ...extra,
  });
  const agents = [
    a("todo-app", "feature/sync", "同期処理のリトライを追加", "blocked", 42,
      { tool: "Bash", message: "npm test を実行してよいですか？" }),
    a("todo-app", "main", "設定画面のダークモード対応", "working", 6,
      { subagentsWorking: 2, message: "色のトークンを置き換えています" }),
    { source: "grokbot", repo: "Grok Bot", title: "記事チェック担当",
      state: "waiting", attention: true, since: m(3), updatedAt: m(3) },
    a("api-server", "fix/login", "ログインの不具合を調べる", "working", 15,
      { message: "トークンの有効期限の比較を確認しています" }),
    a("api-server", "main", "依存パッケージの更新", "done", 25,
      { unread: true, message: "更新して PR を作りました" }),
  ];
  const claude = {
    status: "ok",
    session: { usedPercent: 64, resetsAt: now + 95 * 60000 },
    weekly: { usedPercent: 38, resetsAt: now + 4 * 86400000 },
    fableWeekly: { usedPercent: 0, resetsAt: now + 4 * 86400000 },
    updatedAt: now,
  };
  return {
    ok: true, generatedAt: now, appRunning: true, runtimeReady: true,
    grokBot: { status: "ok", updatedAt: now, attention: 1 },
    counts: { working: 2, attention: 2, done: 1, idle: 3, subagents: 2, unreadDone: 1, doneToday: 7 },
    agents,
    usage: claude,
    usages: {
      claude,
      codex: { status: "ok", monthly: { usedPercent: 18, resetsAt: now + 17 * 86400000 }, updatedAt: now },
      grok: { status: "ok", weekly: { usedPercent: 83, resetsAt: now + 2 * 86400000 }, updatedAt: now },
    },
  };
}

async function load() {
  if (HOST.toLowerCase() === "demo") return { data: demoData(), stale: false };
  if (!HOST) return { data: null, stale: true, error: "no-host" };
  const fm = FileManager.local();
  const path = fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
  try {
    const req = new Request(URL_STATUS);
    req.timeoutInterval = 15;
    const data = await req.loadJSON();
    if (!data.ok) throw new Error(data.error || "server error");
    fm.writeString(path, JSON.stringify(data));
    return { data, stale: false };
  } catch (e) {
    if (fm.fileExists(path)) {
      return { data: JSON.parse(fm.readString(path)), stale: true, error: String(e) };
    }
    return { data: null, stale: true, error: String(e) };
  }
}

// DESIGN.md の実装値。Scriptable にこのファイルだけを貼れるよう、寸法はここに集約する（pt）。
const UI = {
  inset: { compact: 11, large: 16 },
  gap: {
    tight: 2, compact: 3, label: 4, inline: 5, item: 6, detail: 7,
    text: 8, group: 9, section: 10, column: 12,
  },
  type: { body: 11, label: 12, title: 12.5, lock: 13, brand: 13.5, ring: 20, tile: 22, hero: 32 },
  scale: { normal: 0.85, title: 0.9, fixed: 1 },
  dot: { connection: 7, stat: 6 },
  tile: { radius: 11, vertical: 7, leading: 8, trailing: 4, tint: 0.16 },
  stripe: { width: 3, height: 24 },
  icon: { small: 12, size: 15, radius: 3.5, top: 1.5, line: 13 },
  usage: { label: 44, shortBar: 28, bar: 88, height: 5 },
  ring: { size: 60, stroke: 5, inset: 1, numberY: 13, numberH: 24, labelY: 36, labelH: 14, track: 0.25 },
  small: { repo: 44 },
  medium: { summary: 88, repo: 56 },
  lock: { repo: 44 },
  // 大の一覧に使える高さ。ヘッダー・カード・外周を引き、使用量と残件表示を先に確保する。
  large: { available: 210, repo: 132, heading: 14, row: 29, more: 14, textWidth: 278 },
};
const { gap, type } = UI;

// 数字と「Orca」は丸ゴシック系、本文は標準のシステムフォント
const FONT = {
  regular: "systemFont",
  medium: "mediumSystemFont",
  semibold: "semiboldSystemFont",
  bold: "boldSystemFont",
  num: "boldRoundedSystemFont",
  numSemi: "semiboldRoundedSystemFont",
};

function addText(stack, str, size, color, weight = "regular", minScale = UI.scale.normal) {
  const t = stack.addText(str);
  const name = FONT[weight];
  t.font = Font[name] ? Font[name](size) : Font.boldSystemFont(size);
  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = minScale;
  return t;
}

// 角の丸い塗り（点・帯・バー）を画像で描く
function shapeImage(w, h, layers) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const r = Math.min(w, h) / 2;
  for (const [width, color] of layers) {
    if (width <= 0) continue;
    const p = new Path();
    p.addRoundedRect(new Rect(0, 0, Math.max(width, r * 2), h), r, r);
    ctx.addPath(p);
    ctx.setFillColor(color);
    ctx.fillPath();
  }
  return ctx.getImage();
}

function addShape(stack, w, h, color) {
  const img = stack.addImage(shapeImage(w, h, [[w, color]]));
  img.imageSize = new Size(w, h);
  return img;
}

function botReady(d) {
  return !!(d && d.grokBot && d.grokBot.status === "ok");
}

// 要対応がある間は、ほかの作業で待ち項目を押し出さない。
function visibleAgents(d) {
  const active = (d.agents || []).filter((a) => a.state !== "idle");
  const pending = active.filter((a) => a.attention);
  if (!pending.length) return active;
  const bot = (a) => a.source === "grokbot";
  const other = pending.findIndex((a) => bot(a) !== bot(pending[0]));
  if (other > 1) pending.splice(1, 0, pending.splice(other, 1)[0]);
  return pending;
}

function header(w, res, family) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const d = res.data;
  let key = "done";
  if (!d || res.stale) key = "error";
  else if (!d.runtimeReady || (d.grokBot && !botReady(d))) key = "idle";
  addShape(row, UI.dot.connection, UI.dot.connection, C[key]);
  row.addSpacer(gap.item);
  const small = family === "small";
  let brand = "Orca";
  if (botReady(d)) {
    if (!d.runtimeReady) brand = small ? "Bot" : "Grok Bot";
    else brand = small ? "Orca+Bot" : "Orca + Grok Bot";
  }
  if (small && d && res.stale) brand = "前回";
  addText(row, brand, type.brand, C.text, "numSemi");
  row.addSpacer();
  let right;
  if (!d) right = res.error === "no-host" ? "IP 未設定" : "接続できません";
  else if (res.stale) right = `${hhmm(d.generatedAt)} 時点（${ago(d.generatedAt)}前）`;
  else if (!d.runtimeReady) right = d.appRunning ? "Orca 起動中" : "Orca 停止中";
  else if (d.grokBot && !botReady(d)) right = small ? "Bot 未取得" : "Grok Bot 未取得";
  else right = `${hhmm(d.generatedAt)} 更新`;
  // 小は幅がないので短くする
  if (small && d && res.stale) right = `${ago(d.generatedAt)}前時点`;
  else if (small && d && d.runtimeReady && (!d.grokBot || botReady(d))) right = hhmm(d.generatedAt);
  addText(row, right, type.body, res.stale ? C.error : C.sub, res.stale ? "medium" : "regular");
}

// ---- 件数 ----
function statList(d) {
  const c = d.counts || {};
  const longWait = (d.agents || []).some(isLongWait);
  const orcaCount = (n) => d.runtimeReady ? n || 0 : "—";
  return [
    { id: "working", label: "稼働", hero: "稼働中", tile: "稼働", n: orcaCount(c.working), key: "working" },
    { id: "attention", label: "要対応", hero: "要対応", tile: "要対応", n: c.attention || 0, key: longWait ? "error" : "attention" },
    { id: "unread", label: "未読", hero: "未読の完了", tile: "未読の完了", n: orcaCount(c.unreadDone), key: "done" },
    // 今日終わった数（Orca に残っているエージェントだけ数える）
    { id: "today", label: "今日完了", tile: "今日の完了", n: orcaCount(c.doneToday), key: null },
  ];
}

function statColor(s) {
  if (!(s.n > 0)) return C.sub;
  return s.key ? C[s.key] : C.text;
}

// 「● 未読 1」
function miniStat(stack, s) {
  const row = stack.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addShape(row, UI.dot.stat, UI.dot.stat, s.n > 0 ? (s.key ? C[s.key] : C.meter) : C.track);
  row.addSpacer(gap.inline);
  addText(row, s.label, type.body, C.sub);
  row.addSpacer(gap.label);
  addText(row, String(s.n), type.body, s.n > 0 ? C.text : C.sub, "numSemi");
  return row;
}

// 小・中: いちばん大事な数字を大きく出し、残りは小さく添える。
// 大きく出すのは 要対応 → 稼働 → 未読の完了 の順で、最初に 1 件以上あるもの
function heroBlock(stack, d, family) {
  const stats = statList(d);
  const byId = (id) => stats.find((s) => s.id === id);
  const hero = ["attention", "working", "unread"].map(byId).find((s) => s.n > 0) || byId("working");
  const top = stack.addStack();
  top.layoutHorizontally();
  top.bottomAlignContent();
  addText(top, String(hero.n), type.hero, statColor(hero), "num");
  top.addSpacer(gap.inline);
  const lab = top.addStack();
  lab.setPadding(0, 0, gap.item, 0); // 数字のベースラインにそろえる
  addText(lab, hero.hero, type.label, statColor(hero), "semibold");
  top.addSpacer();
  stack.addSpacer(gap.tight);
  const rest = stats.filter((s) => s !== hero && (family !== "small" || s.id !== "today"));
  if (family === "small") {
    const row = stack.addStack();
    row.layoutHorizontally();
    rest.forEach((s, i) => {
      if (i > 0) row.addSpacer(gap.section);
      miniStat(row, s);
    });
    row.addSpacer();
  } else {
    rest.forEach((s, i) => {
      if (i > 0) stack.addSpacer(gap.compact);
      miniStat(stack, s).addSpacer();
    });
  }
}

// 大: 同じ幅のカードを 4 枚並べる
function tiles(w, d) {
  const row = w.addStack();
  row.layoutHorizontally();
  statList(d).forEach((s, i) => {
    if (i > 0) row.addSpacer(gap.item);
    const t = row.addStack();
    t.layoutHorizontally();
    t.setPadding(UI.tile.vertical, UI.tile.leading, UI.tile.vertical, UI.tile.trailing);
    t.cornerRadius = UI.tile.radius;
    t.backgroundColor = s.id === "attention" && s.n > 0 ? dyn(PAL[s.key], UI.tile.tint) : C.card;
    const col = t.addStack();
    col.layoutVertically();
    addText(col, String(s.n), type.tile, statColor(s), "num");
    addText(col, s.tile, type.body, C.sub, "medium");
    t.addSpacer(); // 中に伸びる余白を入れると 4 枚が同じ幅になる
  });
}

// ---- 使用上限（Claude / Codex / Grok） ----
function usageKey(p) {
  if (p >= 95) return "error";
  if (p >= 80) return "attention";
  return null;
}

// 24時間以内なら「1:00」、1 週間以内なら「土 3:00」、それより先は「1/14」
function resetText(ms) {
  if (!ms) return "";
  const df = new DateFormatter();
  const left = ms - Date.now();
  df.dateFormat = left < 24 * 3600000 ? "H:mm" : left < 7 * 24 * 3600000 ? "E H:mm" : "M/d";
  df.locale = "ja_JP";
  return df.string(new Date(ms));
}

function barImage(pct, width) {
  const key = usageKey(pct);
  const used = Math.max(0, Math.min(100, pct)) / 100 * width;
  return shapeImage(width, UI.usage.height, [[width, C.track], [used, key ? C[key] : C.meter]]);
}

// 取れている枠だけを並べる。プランによっては 5 時間枠がない（Claude Ultra、Codex Go など）。
// Fable の週枠は、使っているときか、ほかに枠がないときだけ出す
function usageWindows(u) {
  if (!u) return [];
  const out = [];
  if (u.session) out.push({ label: "5h", short: "5h", win: u.session });
  if (u.weekly) out.push({ label: "週", short: "週", win: u.weekly });
  if (u.monthly) out.push({ label: "月", short: "月", win: u.monthly });
  if (u.fableWeekly && (u.fableWeekly.usedPercent > 0 || !out.length)) {
    out.push({ label: "Fable 週", short: "Fable", win: u.fableWeekly });
  }
  return out;
}

// USAGE_APPS のうち、サーバーが返してきたものに枠（wins）を付けて返す
function usageApps(d) {
  // 古い server.py は Claude の usage しか返さない
  const all = d.usages || (d.usage ? { claude: d.usage } : {});
  return USAGE_APPS.filter((app) => all[app.id]).map((app) => {
    const u = all[app.id];
    return { ...app, wins: usageWindows(u), note: u.status === "signed-out" ? "未ログイン" : "取得できません" };
  });
}

// いちばん上限に近い枠（中・小は 1 サービス 1 枠しか出せない）
function tightest(wins) {
  return wins.reduce((a, b) => (b.win.usedPercent > a.win.usedPercent ? b : a));
}

// アプリのアイコン。App Store から 1 回だけ取り、iPhone に保存して使い回す
const ICONS = {};

async function loadIcon(app) {
  const fm = FileManager.local();
  const path = fm.joinPath(fm.documentsDirectory(), `orca-icon-${app.id}.png`);
  try {
    if (fm.fileExists(path)) {
      ICONS[app.id] = fm.readImage(path);
      return;
    }
    const lookup = new Request(`https://itunes.apple.com/lookup?id=${app.appId}`);
    lookup.timeoutInterval = 5;
    const image = new Request((await lookup.loadJSON()).results[0].artworkUrl100);
    image.timeoutInterval = 5;
    const icon = await image.loadImage();
    ICONS[app.id] = icon;
    fm.writeImage(path, icon);
  } catch (e) {
    // 取れないときは頭文字のアイコンで代用し、次の更新でもう一度試す
  }
}

function letterIcon(app) {
  const S = UI.icon.size;
  const ctx = new DrawContext();
  ctx.size = new Size(S, S);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const p = new Path();
  p.addRoundedRect(new Rect(0, 0, S, S), UI.icon.radius, UI.icon.radius);
  ctx.addPath(p);
  ctx.setFillColor(new Color(app.color));
  ctx.fillPath();
  ctx.setTextAlignedCenter();
  ctx.setTextColor(Color.white());
  ctx.setFont(Font.boldSystemFont(type.body));
  ctx.drawTextInRect(app.name[0], new Rect(0, UI.icon.top, S, UI.icon.line));
  return ctx.getImage();
}

function addIcon(stack, app, size = UI.icon.size) {
  const img = stack.addImage(ICONS[app.id] || letterIcon(app));
  img.imageSize = new Size(size, size);
  img.cornerRadius = UI.icon.radius;
}

function addPercent(stack, win) {
  const key = usageKey(win.usedPercent);
  addText(stack, `${win.usedPercent}%`, type.body, key ? C[key] : C.text, key ? "num" : "numSemi");
}

function addBar(stack, win, width) {
  const img = stack.addImage(barImage(win.usedPercent, width));
  img.imageSize = new Size(width, UI.usage.height);
}

// 大: 1 枠 1 行「[アイコン] 5h ▬▬▬▬ 18%      1:00 リセット」。アイコンは各サービスの最初の行だけ
function usageTable(w, apps) {
  apps.forEach((app, ai) => {
    (app.wins.length ? app.wins : [null]).forEach((x, i) => {
      if (ai + i > 0) w.addSpacer(gap.inline);
      const row = w.addStack();
      row.layoutHorizontally();
      row.centerAlignContent();
      row.url = app.url;
      if (i === 0) addIcon(row, app);
      else row.addSpacer(UI.icon.size);
      row.addSpacer(gap.detail);
      if (!x) {
        addText(row, `${app.name} ${app.note}`, type.body, C.sub);
        row.addSpacer();
        return;
      }
      const l = row.addStack();
      l.size = new Size(UI.usage.label, 0);
      addText(l, x.label, type.body, C.sub);
      l.addSpacer();
      addBar(row, x.win, UI.usage.bar);
      row.addSpacer(gap.item);
      addPercent(row, x.win);
      row.addSpacer();
      if (x.win.resetsAt) addText(row, `${resetText(x.win.resetsAt)} リセット`, type.body, C.sub);
    });
  });
}

// 中・小: 1 行に全サービスを並べる。中は「[アイコン] 5h ▬▬ 18%」、小は幅がないので「[アイコン] 18%」
function usageStrip(w, apps, family) {
  const small = family === "small";
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  apps.forEach((app, i) => {
    if (i > 0) row.addSpacer();
    const cell = row.addStack();
    cell.layoutHorizontally();
    cell.centerAlignContent();
    if (!small) cell.url = app.url; // 小は場所ごとのタップ先を持てない
    addIcon(cell, app, small ? UI.icon.small : UI.icon.size);
    cell.addSpacer(small ? gap.tight : gap.inline);
    if (!app.wins.length) {
      addText(cell, small ? "—" : app.note, type.body, C.sub);
      return;
    }
    const x = tightest(app.wins);
    if (!small) {
      addText(cell, x.short, type.body, C.sub);
      cell.addSpacer(gap.label);
      addBar(cell, x.win, UI.usage.shortBar);
      cell.addSpacer(gap.label);
    }
    addPercent(cell, x.win);
  });
  if (apps.length === 1) row.addSpacer();
}

// ロック画面の丸型: 5h の使用率をリングで、件数を中央に描く
function ringImage(pct, centerText, label) {
  const { size: S, stroke: lw } = UI.ring;
  const ctx = new DrawContext();
  ctx.size = new Size(S, S);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const inset = lw / 2 + UI.ring.inset;
  ctx.setLineWidth(lw);
  ctx.setStrokeColor(new Color("#ffffff", UI.ring.track));
  ctx.strokeEllipse(new Rect(inset, inset, S - inset * 2, S - inset * 2));
  if (pct != null && pct > 0) {
    const r = S / 2 - inset;
    const pts = [];
    const end = Math.max(0, Math.min(100, pct)) / 100 * 2 * Math.PI;
    for (let a = 0; a <= end + 1e-6; a += Math.PI / 60) {
      pts.push(new Point(S / 2 + r * Math.sin(a), S / 2 - r * Math.cos(a)));
    }
    if (pts.length > 1) {
      const path = new Path();
      path.addLines(pts);
      ctx.addPath(path);
      ctx.setStrokeColor(Color.white());
      ctx.strokePath();
    }
  }
  ctx.setTextAlignedCenter();
  ctx.setTextColor(Color.white());
  ctx.setFont(Font.boldSystemFont(type.ring));
  ctx.drawTextInRect(centerText, new Rect(0, UI.ring.numberY, S, UI.ring.numberH));
  ctx.setFont(Font.systemFont(type.body));
  ctx.drawTextInRect(label, new Rect(0, UI.ring.labelY, S, UI.ring.labelH));
  return ctx.getImage();
}

// 同じプロジェクト（リポジトリ）をまとめる。並びは優先度順のまま、最初に出てきた順
function groupByRepo(agents) {
  const groups = [];
  const byRepo = {};
  for (const a of agents) {
    const key = a.repo || a.worktree || "?";
    if (!byRepo[key]) groups.push((byRepo[key] = { repo: key, agents: [] }));
    byRepo[key].agents.push(a);
  }
  return groups;
}

// 大サイズのプロジェクト見出し: 左に「orca-widget」、右に「要対応 1 · 稼働 2」
function groupHeader(w, g) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addText(row, fitText(g.repo, UI.large.repo, type.body), type.body, C.sub, "semibold");
  row.addSpacer();
  const n = (f) => g.agents.filter(f).length;
  const parts = [];
  if (n((a) => a.attention)) parts.push(`要対応 ${n((a) => a.attention)}`);
  if (n((a) => a.state === "working")) parts.push(`稼働 ${n((a) => a.state === "working")}`);
  if (n((a) => a.state === "done")) parts.push(`完了 ${n((a) => a.state === "done")}`);
  addText(row, parts.join(" · "), type.body, C.sub);
}

// 左に状態の色の帯、右に 2 行（タイトル / 状態など）。
// opts.hideRepo: リポジトリ名を省く / opts.more: 同じプロジェクトの残り件数
// opts.message: 2 行目に使える幅。指定すると状態の右に最後のメッセージを続ける / opts.noAgo: 経過時間を省く
function agentRow(w, a, opts = {}) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  row.url = agentLink(a); // 中・大サイズでは行ごとにタップ先を分けられる
  const key = rowKey(a);
  addShape(row, UI.stripe.width, UI.stripe.height, C[key]);
  row.addSpacer(gap.text);
  const body = row.addStack();
  body.layoutVertically();
  const repo = a.repo || a.worktree || "?";
  // 1 行目: セッションのタイトル
  const prefix = opts.compact && a.source === "grokbot" ? "Bot · " : "";
  addText(body, prefix + (a.title || repo), type.title, C.text, "semibold", UI.scale.title);
  // 2 行目: リポジトリ · 状態 · 時間（大はそのあとに最後のメッセージ）
  const meta = body.addStack();
  meta.layoutHorizontally();
  const name = fitText(repo, opts.compact ? UI.small.repo : UI.medium.repo, type.body);
  const leading = opts.hideRepo ? "" : `${name} · `;
  if (leading) addText(meta, leading, type.body, C.sub);
  const strong = isLongWait(a) || (a.state === "done" && a.unread);
  addText(meta, stateText(a, !opts.noAgo, opts.compact), type.body, C[key], strong ? "bold" : "medium");
  if (opts.more) addText(meta, opts.compact ? ` 他${opts.more}` : ` · 他${opts.more}`, type.body, C.sub);
  if (opts.message && a.message) {
    // 状態の文字が押しつぶされないよう、メッセージは残りの幅に収まる長さに切ってから出す
    const state = stateText(a, !opts.noAgo);
    const msg = fitText(a.message, opts.message - textWidth(leading + state, type.body) - gap.detail, type.body);
    if (msg) {
      meta.addSpacer(gap.detail);
      addText(meta, msg, type.body, C.sub, "regular", UI.scale.fixed);
    }
  }
  meta.addSpacer();
}

// 文字幅のおおよその見積もり（全角は 1 文字ぶん、半角は 0.6 文字ぶん）
function textWidth(str, size) {
  let w = 0;
  for (const ch of str) w += ch.codePointAt(0) > 0x2e7f ? size : size * 0.6;
  return w;
}

// 幅に収まる長さで切って「…」を付ける
function fitText(str, width, size) {
  if (textWidth(str, size) <= width) return str;
  let out = "";
  for (const ch of str) {
    if (textWidth(out + ch, size) > width - size) break;
    out += ch;
  }
  return out ? out.trimEnd() + "…" : "";
}

function emptyNote(stack) {
  addText(stack, "動いているエージェントはありません", type.body, C.sub);
}

// ---- サイズごとの組み立て ----
function buildSmall(w, d, active, groups, apps) {
  w.addSpacer(gap.item);
  heroBlock(w, d, "small");
  if (groups.length) {
    // 小サイズは行ごとのタップ先を持てないので、先頭の 1 件を開く
    w.url = agentLink(active[0]);
    w.addSpacer(gap.item);
    const a = groups[0].agents[0];
    // 幅が狭いので、要対応のときはリポジトリ名を、それ以外は経過時間を省く
    agentRow(w, a, { compact: true, more: groups[0].agents.length - 1, hideRepo: a.attention, noAgo: !a.attention });
  }
  w.addSpacer();
  if (apps.length) usageStrip(w, apps, "small");
}

function buildMedium(w, d, active, groups, apps) {
  w.addSpacer(gap.item);
  const body = w.addStack();
  body.layoutHorizontally();
  body.topAlignContent();
  const left = body.addStack();
  left.layoutVertically();
  left.size = new Size(UI.medium.summary, 0);
  heroBlock(left, d, "medium");
  body.addSpacer(gap.column);
  const right = body.addStack();
  right.layoutVertically();
  // 1 プロジェクト 1 行。一番急ぎのものを出して残りは「他N」
  let shown = 0;
  groups.slice(0, 2).forEach((g, i) => {
    if (i > 0) right.addSpacer(gap.detail);
    agentRow(right, g.agents[0], { more: g.agents.length - 1 });
    shown += g.agents.length;
  });
  if (!groups.length) {
    right.addSpacer(gap.compact);
    emptyNote(right);
  }
  if (active.length - shown > 0) {
    right.addSpacer(gap.inline);
    addText(right, `ほか ${active.length - shown} 件`, type.body, C.sub);
  }
  // 使用量は一番下に固定
  w.addSpacer();
  if (apps.length) usageStrip(w, apps, "medium");
}

// 大サイズで一覧に何件出すかを、残りの高さから決める。
// 表示時と同じ間隔を使い、見出しだけが残らないよう先頭行と一緒に数える。
function pickForLarge(groups, budget) {
  const out = [];
  let h = 0;
  for (const g of groups) {
    const first = g.single ? (out.length ? gap.item : 0) + UI.large.row :
      (out.length ? gap.group : 0) + UI.large.heading + gap.label + UI.large.row;
    if (h + first > budget) break;
    h += first;
    const picked = { group: g, agents: [g.agents[0]] };
    for (const a of g.agents.slice(1)) {
      const next = gap.item + UI.large.row;
      if (h + next > budget) break;
      h += next;
      picked.agents.push(a);
    }
    out.push(picked);
    if (picked.agents.length < g.agents.length) break;
  }
  return out;
}

function buildLarge(w, d, active, groups, apps) {
  w.addSpacer(gap.section);
  tiles(w, d);
  w.addSpacer(gap.column);
  const usageHeight = () => apps.reduce((n, app) => n + Math.max(1, app.wins.length), 0) * (UI.icon.size + gap.inline);
  // 使用枠が多くても要対応の先頭 2 件を確保する。
  const minRows = (UI.large.row + gap.item) * Math.min(2, active.length) + UI.large.more;
  if (d.counts.attention && UI.large.available - usageHeight() < minRows) {
    apps = apps.map((app) => app.wins.length ? { ...app, wins: [tightest(app.wins)] } : app);
  }
  const budget = UI.large.available - usageHeight();
  const total = active.length;
  const count = (p) => p.reduce((n, x) => n + x.agents.length, 0);
  let picked = pickForLarge(groups, budget);
  // 出し切れないときは「ほか N 件」の 1 行ぶんを空ける
  if (count(picked) < total) picked = pickForLarge(groups, budget - gap.item - UI.large.more);
  picked.forEach((p, gi) => {
    if (gi > 0) w.addSpacer(p.group.single ? gap.item : gap.group);
    if (!p.group.single) {
      groupHeader(w, p.group);
      w.addSpacer(gap.label);
    }
    p.agents.forEach((a, i) => {
      if (i > 0) w.addSpacer(gap.item);
      agentRow(w, a, { hideRepo: !p.group.single, message: UI.large.textWidth });
    });
  });
  if (!groups.length) emptyNote(w);
  const rest = total - count(picked);
  if (rest > 0) {
    w.addSpacer(gap.item);
    addText(w, `ほか ${rest} 件`, type.body, C.sub);
  }
  // 使用量は一番下に固定
  w.addSpacer();
  usageTable(w, apps);
}

// ロック画面用。色は iOS が単色に置き換えるので、文字の太さと記号で差をつける
function buildAccessory(res, family) {
  const w = new ListWidget();
  w.url = "orca://";
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MIN * 60000);
  const d = res.data;
  const ok = d && (d.runtimeReady || botReady(d));
  const c = (ok && d.counts) || {};
  const active = ok ? visibleAgents(d) : [];
  const longWait = active.some(isLongWait);
  let prefix = "Orca";
  if (d && d.grokBot && !botReady(d)) prefix = "Bot?";
  if (botReady(d) && !d.runtimeReady) prefix = "Bot";
  if (d && res.stale) prefix = "(古)";
  const wins = ok ? usageWindows(d.usage) : [];
  const u = wins[0] || null; // いちばん上の枠（ふつうは 5h、Ultra などでは週）
  if (active.length) w.url = agentLink(active[0]);
  else if (botReady(d) && !d.runtimeReady) w.url = "grokbot://";

  let summary;
  if (!d) summary = res.error === "no-host" ? "Orca IP 未設定" : "Orca 接続できません";
  else if (!ok) summary = `${prefix} 停止中`;
  else if (botReady(d) && !d.runtimeReady) summary = `${prefix} 要対応${c.attention || 0} Orca—`;
  else if (botReady(d) && d.grokBot.attention) {
    const mark = res.stale ? "(古)" : longWait ? "⚠" : "";
    summary = `${mark}要対応${c.attention} Orca${c.attention - d.grokBot.attention} Bot${d.grokBot.attention}`;
  } else if (c.attention) summary = `${prefix} ${longWait ? "⚠" : ""}要対応${c.attention} 稼働${c.working || 0}`;
  else summary = `${prefix} 稼働${c.working || 0}`;

  if (family === "accessoryInline") {
    const usage = u && !res.stale && !(botReady(d) && d.grokBot.attention) ? ` ${u.short}${u.win.usedPercent}%` : "";
    const line = w.addText(summary + usage);
    line.lineLimit = 1;
    line.minimumScaleFactor = UI.scale.normal;
    return w;
  }

  if (family === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true;
    const n = c.attention ? c.attention : c.working || 0;
    const label = !ok ? "Orca" : !d.runtimeReady ? "Bot" : c.attention ? (longWait ? "⚠待ち" : "要対応") : "稼働";
    // リング = Claude 5h の使用率、中央 = 要対応（なければ稼働）の件数
    w.addImage(ringImage(u ? u.win.usedPercent : null, ok ? String(n) : "—", label));
    return w;
  }

  // accessoryRectangular
  const head = w.addText(summary);
  head.font = Font.boldSystemFont(type.lock);
  head.lineLimit = 1;
  head.minimumScaleFactor = UI.scale.normal;
  active.slice(0, u ? 1 : 2).forEach((a) => {
    const repo = a.source === "grokbot" ? "Grok Bot" : fitText(a.repo || a.worktree || "?", UI.lock.repo, type.body);
    const t = w.addText(`${isLongWait(a) ? "⚠ " : a.attention ? "● " : ""}${repo} ${stateText(a, true, true)}`);
    t.font = isLongWait(a) ? Font.boldSystemFont(type.body) : Font.systemFont(type.body);
    t.lineLimit = 1;
    t.minimumScaleFactor = UI.scale.normal;
  });
  if (u) {
    const p = u.win.usedPercent;
    let line = `Claude ${u.short} ${p}%${p >= 80 ? "⚠" : ""} (${resetText(u.win.resetsAt)})`;
    if (wins[1]) line += ` · ${wins[1].short} ${wins[1].win.usedPercent}%`;
    const t = w.addText(line);
    t.font = p >= 80 ? Font.boldSystemFont(type.body) : Font.systemFont(type.body);
    t.lineLimit = 1;
    t.minimumScaleFactor = UI.scale.normal;
  }
  return w;
}

async function build() {
  const res = await load();
  const family = config.widgetFamily || "large";
  if (family.startsWith("accessory")) return buildAccessory(res, family);
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.url = "orca://"; // 行以外をタップしたらアプリを開くだけ
  const pad = family === "large" ? UI.inset.large : UI.inset.compact;
  w.setPadding(pad, pad, pad, pad);
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MIN * 60000);

  header(w, res, family);

  const d = res.data;
  if (!d || (!d.runtimeReady && !botReady(d))) {
    w.addSpacer(gap.section);
    const msg = res.error === "no-host"
      ? "Mac の IP を Parameter か MAC_HOST に入力してください"
      : !d ? "Tailscale が接続されているか確認してください" : "Orca のランタイムが動いていません";
    addText(w, msg, type.body, C.sub).lineLimit = 4;
    w.addSpacer();
    return w;
  }

  if (!d.runtimeReady) {
    w.url = "grokbot://";
    if (!d.counts.attention) {
      w.addSpacer(gap.section);
      addText(w, "返答待ちはありません", type.body, C.sub);
      return w;
    }
  }
  if (d.counts.attention) w.backgroundColor = C.attentionBg;
  const active = visibleAgents(d);
  const groups = d.counts.attention ? active.map((a) => ({ single: true, agents: [a] })) : groupByRepo(active);
  const apps = usageApps(d);
  await Promise.all(apps.map(loadIcon));
  if (family === "small") buildSmall(w, d, active, groups, apps);
  else if (family === "medium") buildMedium(w, d, active, groups, apps);
  else buildLarge(w, d, active, groups, apps);
  return w;
}

const widget = await build();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentLarge();
}
Script.complete();
