import * as fs from "fs";
import * as path from "path";
import sharp from "sharp";
import { Handler, HandlerCtx, runLongTask } from "./types.js";
import { LivePlanRow, Product } from "../db.js";
import { canonicalCode, sanitizePrefix } from "../pricing.js";
import { firstImageFile, previewThumbPath } from "../images.js";
import { renderLiveGrid, renderLiveGridBuffer, renderLiveHtml, renderLiveLongBuffer, renderLiveLongImage, renderStarOverviewBuffer, renderStarOverviewGrid, localStamp, StarLabelOptions, LiveHtmlGroup } from "../liveGrid.js";
import { putDownload } from "../../../server/dlStore.js";
import { buildStoreZip } from "./zipStore.js";

// 同一时刻只准一个九宫格生成任务在跑。
// 必须挂在模块上而不是 liveHandlers 闭包里：index.ts 每条消息都重新调一次
// liveHandlers(h) 组装 handlers 表，闭包里的标记每次都是新的，等于没写。
//
// 为什么需要它：确认框是模态的，VS Code 会把第二个 showWarningMessage 排队，
// 等前一个关掉再弹。用户看到的就是「我点了确定，怎么又弹了一个」——
// 一次点击进来两条 generateLiveGrid（双击、按钮置灰前的那一瞬、或上游重复投递）
// 就会这样。这里把后来者直接拒掉，屏幕上永远只有一个框。
let gridJobActive = false;

// 直播域：选品星标、排品九宫格、星标/排品开关与生成
export function liveHandlers(h: HandlerCtx): Record<string, Handler> {
  const { db, log, post } = h;
  const ctx = h.ctx;

  // 星标总览图＝「先预览，点生成才落盘」：两份 handler 共用解析星标行/分页逻辑
  // 拆成两步是有意的：starSelection 只读库不碰图片目录，starRowsOf 才去列文件夹。
  // 共享盘上一次 readdir 几十毫秒，预览只要当前这一页，没必要为出第 1 张把几十个星标
  // 编号的目录全列一遍（改一次排版/翻一页就重来一次，纯浪费）。
  type StarRow = { code: string; img: string | null; price: number; costPrice: number };
  /** 星标编号 + 顺带查出来的商品行。products 是无缓存全表读，共享盘上一次几十毫秒，
   *  一次请求里只读一次：这里查出来的 Map 直接透给 starRowsOf，别再读第二遍。 */
  type StarSelection = { codes: string[]; byCode: Map<string, Product> };

  const starSelection = (): StarSelection => {
    const byCode = new Map<string, Product>();
    const dir = h.imageDir();
    if (!dir || !fs.existsSync(dir)) {
      log("❌未设置有效的图片根目录（规则与设置里选）");
      return { codes: [], byCode };
    }
    const stars = db.getLiveStars();
    for (const p of db.getProducts()) {
      byCode.set(p.code, p);
    }
    const codes = stars.filter((code) => byCode.has(code)).sort();
    if (codes.length === 0) {
      log("❌还没有打星标的商品（列表/画册点 ⭐，或右键商品行标记）");
    }
    return { codes, byCode };
  };

  // 每行一次 readdir（{图片根目录}/{编号} 里最早一张当封面）
  const starRowsOf = (codes: string[], byCode: Map<string, Product>): StarRow[] => {
    const dir = h.imageDir();
    return codes.map((code) => {
      const p = byCode.get(code);
      return {
        code,
        img: dir ? firstImageFile(dir, code) : null,
        price: Number(p?.sale_price || 0),
        costPrice: Number(p?.cost_price || 0),
      };
    });
  };
  const parseLabels = (msg: any): StarLabelOptions => {
    const rawFs = Number(msg?.labels?.fontSize);
    return {
      code: msg?.labels?.code !== false,
      costPrice: msg?.labels?.costPrice === true,
      salePrice: msg?.labels?.salePrice !== false,
      fontSize: Number.isFinite(rawFs) && rawFs > 0 ? Math.min(50, Math.max(1, Math.round(rawFs))) : 0,
    };
  };
  // 没记过排版时的默认档。自动档按款数开方，星标 60 款就是首屏 8×8=64 格，
  // 每格从共享盘拉一张 4.5MB 原图 ≈ 290MB（512 缩略图缓存只救第二次，首次必走原图）。
  // 3×3 只读 9 张，是数量级的差别；想要一屏塞满的人显式选「自动（智能）」。
  const DEFAULT_GRID = { cols: 3, rows: 3 };
  // 排版解析：0/0＝自动（方形）；否则每张固定 cols×rows，末页留空
  const resolveGrid = (msg: any): { cols: number; rows: number } => {
    const clamp = (n: number) => Math.min(10, Math.max(1, Math.round(n) || 1));
    // 前端显式点了「自动（智能）」：必须在这里就停住。否则 cols/rows 是 0/0，
    // 会掉到下面「上次记的固定排版」那档，自动档从此选不到（历史行为就是个坑）。
    if (msg?.auto === true) {
      return { cols: 0, rows: 0 };
    }
    const mc = Number(msg?.cols);
    const mr = Number(msg?.rows);
    if (mc > 0 && mr > 0) {
      return { cols: clamp(mc), rows: clamp(mr) };
    }
    // 只有上次用的也是固定排版才回落；记的是 auto 就继续保持自动
    if (h.getSetting("star_grid_mode") !== "auto") {
      const sc = Number(h.getSetting("star_grid_cols") || "0");
      const sr = Number(h.getSetting("star_grid_rows") || "0");
      if (sc > 0 && sr > 0) {
        return { cols: clamp(sc), rows: clamp(sr) };
      }
    }
    return { ...DEFAULT_GRID };
  };
  // 分页：按编号切，不按行切 —— 切完再按需解析那一页的图片
  const chunksOf = (
    codes: string[],
    cols: number,
    rowsN: number,
  ): Array<{ codes: string[]; cols: number; rowsN: number }> => {
    if (cols > 0 && rowsN > 0) {
      const cap = cols * rowsN;
      const chunks: Array<{ codes: string[]; cols: number; rowsN: number }> = [];
      for (let i = 0; i < codes.length; i += cap) {
        chunks.push({ codes: codes.slice(i, i + cap), cols, rowsN });
      }
      return chunks;
    }
    // 自动排版最多 10×10=100 款/张，超出自动拆多张：单张画布 ≤10240px，
    // 避免超过 sharp 像素上限（0x3FFF²）导致「Input image exceeds pixel limit」
    const side = Math.min(10, Math.max(3, Math.ceil(Math.sqrt(codes.length))));
    const cap = side * side;
    const chunks: Array<{ codes: string[]; cols: number; rowsN: number }> = [];
    for (let i = 0; i < codes.length; i += cap) {
      chunks.push({ codes: codes.slice(i, i + cap), cols: side, rowsN: side });
    }
    return chunks;
  };

  // 星标总览图：先出第 1 张预览 → 前端翻页时按需单页渲染（renderStarOverviewPage）
  const renderPagePreview = async (
    chunk: { codes: string[]; cols: number; rowsN: number },
    byCode: Map<string, Product>,
    labels: StarLabelOptions,
    pageNo: number,
    total: number,
  ): Promise<{ name: string; data: string }> => {
    const buf = await renderStarOverviewBuffer(starRowsOf(chunk.codes, byCode), chunk.cols, chunk.rowsN, labels, {
      preview: true,
      // 每格换成本机 512 等比小图：共享盘上原图动辄几 MB，9~25 格逐张拉+解码能到好几秒，
      // 而预览格子最大才 360px，喂本机小图看不出差别，还顺带让改排版/翻页变成纯本地操作。
      imgFor: (code, src) => previewThumbPath(src || "", ctx.defaultStorageDir, code),
    });
    const small = await sharp(buf, { limitInputPixels: false })
      .resize({ width: 900, withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return {
      name: `星标总览_${total}款_第${pageNo + 1}张.jpg`,
      data: `data:image/jpeg;base64,${small.toString("base64")}`,
    };
  };

  // 九宫格生成的进度回传：前端据此把按钮置灰并显示「第 n/N 组」。
  // 硬规矩：generateLiveGrid 的每一条退出路径都必须发一条终态
  // （done / error / cancelled），否则前端会一直卡在「生成中」，按钮再也点不动。
  const gridStatus = (
    phase: "start" | "dialog" | "running" | "done" | "error" | "cancelled",
    extra: Record<string, unknown> = {},
  ): void => {
    post({ type: "liveGridStatus", phase, ...extra });
  };

  // generateLiveGrid 整体跑在这里收口：handler 里任何一处抛出（读库、建目录、渲染、写文件…）
  // 都要补一条终态 —— toolRegistry 的兜底 catch 只写日志，前端按钮会永远停在「生成中」点不动。
  const runGridJob = async (job: () => Promise<void>): Promise<void> => {
    try {
      await job();
    } catch (err: any) {
      log(`❌生成九宫格出错：${err?.message ?? err}`);
      gridStatus("error", { text: "生成过程出错，已中止" });
    }
  };

  /**
   * 把排品行归拢成「组号 → 格子号 → 编号」，顺手滤掉库里已不存在的编号。
   * 九宫格（jpg）和 HTML 样品两条路共用这一份 —— 口径分叉过一次就很难再对齐。
   */
  const groupsFromPlan = (
    plan: LivePlanRow[],
    byCode: Map<string, Product>,
  ): Map<number, Map<number, string>> => {
    const groups = new Map<number, Map<number, string>>();
    for (const r of plan) {
      if (!byCode.has(r.code)) {
        continue;
      }
      let slots = groups.get(r.group_no);
      if (!slots) {
        slots = new Map();
        groups.set(r.group_no, slots);
      }
      slots.set(r.slot_no, r.code);
    }
    return groups;
  };

  /** 输出目录（本机偏好 live_out_dir）：能用就用，不能用就现场要一个。九宫格 / HTML 样品共用 */
  const resolveOutDir = async (): Promise<string> => {
    const usable = (d: string): boolean => {
      if (!d) {
        return false;
      }
      try {
        return fs.statSync(d).isDirectory();
      } catch {
        return false;
      }
    };
    const saved = String(h.getSetting("live_out_dir") || "").trim();
    if (usable(saved)) {
      return saved;
    }
    gridStatus("dialog", {
      text: saved ? `原输出目录已不可用（${saved}），请重新选择…` : "请选择输出目录…",
    });
    const picked = await ctx.selectFolder("选择直播排品输出目录");
    if (!picked) {
      return "";
    }
    await h.setSetting("live_out_dir", picked);
    h.postLiveState();
    return picked;
  };

  /**
   * 排品消息 → 渲染载荷（HTML 样品 / 长图两条**纯读**支路共用）：
   * 解析 plan、滤掉库里已不存在的编号、按组号排好、每组补齐 9 格并查出封面文件。
   */
  const livePayloadOf = (msg: any): { groupNos: number[]; payload: LiveHtmlGroup[] } => {
    const rawPlan = Array.isArray(msg.plan) ? (msg.plan as any[]) : [];
    const plan: LivePlanRow[] = rawPlan.map((r) => ({
      group_no: Number(r.group_no),
      slot_no: Number(r.slot_no),
      code: String(r.code ?? ""),
    }));
    const imageRoot = h.imageDir();
    const byCode = new Map<string, Product>();
    for (const p of db.getProducts()) {
      byCode.set(p.code, p);
    }
    const groups = groupsFromPlan(plan, byCode);
    const groupNos = [...groups.keys()].sort((a, b) => a - b);
    const payload = groupNos.map((g) => {
      const slots = groups.get(g)!;
      const cells: Array<{ code: string; img: string | null }> = [];
      for (let s = 1; s <= 9; s++) {
        const code = slots.get(s) ?? "";
        cells.push({ code, img: code ? firstImageFile(imageRoot, code) : null });
      }
      return { groupNo: g, cells };
    });
    return { groupNos, payload };
  };

  /** 标注模式（三种产物共用一份校验）：不认识的值一律按「序号」 */
  const liveLabelModeOf = (msg: any): "num" | "code" | "both" | "none" =>
    msg.labelMode === "code" || msg.labelMode === "both" || msg.labelMode === "none" ? msg.labelMode : "num";

  /**
   * 输出目录：拿到且建得出来就返回；拿不到/建不出来时把日志与终态一并发掉、回空串（调用方直接 return）。
   * 两条纯读支路（HTML 样品 / 长图）共用 —— 少一处就少一个"按钮卡在生成中"的机会。
   */
  const readyOutDir = async (): Promise<string> => {
    const outDir = await resolveOutDir();
    if (!outDir) {
      log("❌未选择输出目录，已取消");
      gridStatus("cancelled", { text: "未选择输出目录" });
      return "";
    }
    if (!fs.existsSync(outDir)) {
      try {
        fs.mkdirSync(outDir, { recursive: true });
      } catch (err: any) {
        log(`❌创建输出目录失败：${err.message}`);
        gridStatus("error", { text: "创建输出目录失败" });
        return "";
      }
    }
    return outDir;
  };

  /**
   * 「当前编号段」（2026-11-19 换段机制）：点单是现场输入，裸数字（如 356）要落到当批上。
   * 每次现查 settings 表（本机读共享盘也就毫秒级），不缓存 —— 电脑端一切段，这里立刻跟上。
   */
  const activePrefix = () => sanitizePrefix(db.getSetting("activeCodePrefix"));

  return {
    toggleLiveStar(msg) {
      const code = canonicalCode(String(msg.code ?? ""));
      if (!code) {
        log("❌编号格式错误");
        return;
      }
      const set = new Set(db.getLiveStars());
      const adding = !set.has(code);
      if (adding) {
        set.add(code);
      } else {
        set.delete(code);
      }
      db.replaceLiveStars([...set]);
      h.postLiveState();
      log(adding ? `⭐已选 ${code}` : `☆已取消 ${code}`);
    },

    setLiveStars(msg) {
      const codes = Array.isArray(msg.codes) ? (msg.codes as unknown[]) : [];
      const valid = new Set(db.getProducts().map((p) => p.code));
      const set = new Set<string>();
      for (const raw of codes) {
        const c = canonicalCode(raw);
        if (c && valid.has(c)) {
          set.add(c);
        }
      }
      db.replaceLiveStars([...set].sort());
      h.postLiveState();
    },

    clearLiveStars() {
      db.replaceLiveStars([]);
      h.postLiveState();
      log("🗑已取消全部星标");
    },

    /**
     * 只把排品状态回一条（2026-10-17，手机版「直播」那一格要读它）。
     * **纯读**：不碰库、不碰图片目录，只 `postLiveState()` 一次。
     * 为什么单开一条：原来只有 `loadAll` 和那几个写操作会回 `liveState`，
     * 手机只想拿一份 plan（几十行），不该顺带把整库商品再读一遍（共享盘上几十毫秒起）。
     */
    getLiveState() {
      h.postLiveState();
    },

    saveLivePlan(msg) {
      const raw = Array.isArray(msg.plan) ? (msg.plan as any[]) : [];
      db.replaceLivePlan(
        raw.map((r) => ({
          group_no: Number(r.group_no),
          slot_no: Number(r.slot_no),
          code: String(r.code ?? ""),
        })),
      );
      h.postLiveState();
    },

    clearLivePlan() {
      db.replaceLivePlan([]);
      h.postLiveState();
      log("🗑已清空排品格子（已选商品保留）");
    },

    // ===== 直播点单排款（2026-11-16）=====
    // 直播下半段观众点单：输编号加进来，先填先排；重复/库里没有都单独提示、不加入。
    // ⭐ 新单子走 liveState 广播（orders 搭车），但「这一笔到底加没加上、为什么没加上」
    //    必须**单独回点按钮的那一端**（toRequester:true）—— 广播里只有"新单子"。
    getLiveOrders() {
      // 纯读：orders 现在搭在 liveState 里，跟 getLiveState 同一条路
      h.postLiveState();
    },

    addLiveOrder(msg) {
      const raw = String(msg.code ?? "");
      const code = canonicalCode(raw, activePrefix());
      if (!code) {
        h.post(
          { type: "liveOrderResult", ok: false, code: raw.trim(), reason: "badcode" },
          { toRequester: true },
        );
        log(`❌点单：编号格式不对「${raw.trim()}」`);
        return;
      }
      const p = db.getProductByCode(code);
      if (!p) {
        h.post({ type: "liveOrderResult", ok: false, code, reason: "noproduct" }, { toRequester: true });
        log(`❌点单：库里没有 ${code}`);
        return;
      }
      // ⭐ 2026-11-16 下午老板：「连续输入同一个编号就 +1，累积显示在边上，这样我可以知道急迫性」
      //   → 重复**不算失败**：只把 qty +1，位置（seq）不动。
      // ⭐ 2026-11-16 晚老板：「重新输入已经被我置灰的品，你需要激活他。置灰就计数变为0，激活就重新1」
      //   → 已置灰的再点一次 = 取消置灰 + qty 从 1 重新算（db.addLiveOrder 里的 reactivated 分支）。
      const r = db.addLiveOrder(code);
      const reactivated = r.result === "reactivated";
      h.post(
        {
          type: "liveOrderResult",
          ok: true,
          code,
          name: p.name,
          qty: r.qty,
          bumped: r.result === "bumped",
          reactivated,
        },
        { toRequester: true },
      );
      log(
        reactivated
          ? `🔁点单重新开始 ${code}（原已置灰）`
          : r.result === "bumped"
            ? `🧾点单 +${code} ×${r.qty}`
            : `🧾点单 +${code}`,
      );
      h.postLiveState();
    },

    /**
     * 批量加单（2026-11-16 下午老板：「允许连续键入，以空格为标记，如 351 353  354 允许多个空格」）。
     * ⭐ 一批**一次事务、一次广播**：逐条发的话点 5 个编号就是 5 条 liveState、手机上整列刷 5 遍。
     * 规则跟单条完全一致：格式不对 → bad、库里没有 → missing、已在单子里 → qty+1（bumped）。
     * 顺序按输入顺序落库，所以"先填先排"就是"先打的在前"。
     */
    addLiveOrders(msg) {
      const raw = Array.isArray(msg.codes) ? (msg.codes as unknown[]) : [];
      const added: string[] = [];
      const bumped: Array<{ code: string; qty: number }> = [];
      // 已置灰的品又被人点 → 激活（取消置灰、计数从 1 起），跟新增分开报，手机上说法不一样
      const activated: string[] = [];
      const bad: string[] = [];
      const missing: string[] = [];
      // 上限兜一下（手滑粘一大段进来别把事务拖死）；正常一次也就几个
      for (const item of raw.slice(0, 200)) {
        const txt = String(item ?? "").trim();
        if (!txt) {
          continue;
        }
        const code = canonicalCode(txt, activePrefix());
        if (!code) {
          bad.push(txt);
          continue;
        }
        const p = db.getProductByCode(code);
        if (!p) {
          missing.push(code);
          continue;
        }
        // 同一批里写两遍同一个编号 = 点了两次 → 也累计（跟分两次输一个口径）
        const r = db.addLiveOrder(code);
        if (r.result === "bumped") {
          const hit = bumped.find((x) => x.code === code);
          if (hit) {
            hit.qty = r.qty;
          } else {
            bumped.push({ code, qty: r.qty });
          }
        } else if (r.result === "reactivated") {
          if (activated.indexOf(code) < 0) {
            activated.push(code);
          }
        } else {
          added.push(code);
        }
      }
      if (!added.length && !bumped.length && !activated.length && !bad.length && !missing.length) {
        return;
      }
      h.post(
        { type: "liveOrderBulkResult", ok: true, added, bumped, activated, bad, missing },
        { toRequester: true },
      );
      const got = added.length + bumped.length + activated.length;
      log(
        `🧾点单 +${got}` +
          (added.length ? `（${added.join(" ")}）` : "") +
          (bumped.length ? `（累计 ${bumped.map((b) => b.code + "×" + b.qty).join(" ")}）` : "") +
          (activated.length ? `（重新开始 ${activated.join(" ")}）` : "") +
          (missing.length ? ` ❌库里没有 ${missing.join(" ")}` : "") +
          (bad.length ? ` ❌格式不对 ${bad.join(" ")}` : ""),
      );
      if (got) {
        h.postLiveState();
      }
    },

    setLiveOrderDone(msg) {
      const code = canonicalCode(String(msg.code ?? ""));
      if (!code) {
        return;
      }
      const done = Boolean(msg.done);
      if (db.setLiveOrderDone(code, done)) {
        h.postLiveState();
        // 置灰 = 这一轮讲完 → 计数归零；点回来 = 重新排队 → 从 1 起
        log(done ? `✅${code} 讲完（置灰、计数清零）` : `↩️${code} 恢复排队（计数从 1 起）`);
      }
    },

    delLiveOrder(msg) {
      const code = canonicalCode(String(msg.code ?? ""));
      if (!code) {
        return;
      }
      db.delLiveOrder(code);
      h.postLiveState();
      log(`🗑点单移出 ${code}`);
    },

    clearLiveOrders() {
      db.clearLiveOrders();
      h.postLiveState();
      log("🗑已清空点单");
    },

    async pickLiveOutDir() {
      const dir = await ctx.selectFolder("选择直播排品九宫格输出目录");
      if (!dir) {
        return;
      }
      // 输出目录是本机偏好：各人生成到各自机器，不写共享盘（只读模式下也允许改）
      await h.setSetting("live_out_dir", dir);
      log(`📁直播排品输出目录：${dir}`);
      h.postLiveState();
    },

    generateLiveGrid(msg) {
      if (gridJobActive) {
        log("⏭️已有一个九宫格任务在跑，这一次点击已忽略（等它出完再点）");
        return;
      }
      gridJobActive = true;
      // 交给宿主（runLongTask 是长活儿的唯一入口）：VS Code 立刻跑，返回"跑完"的 Promise
      // ——与以前 return runGridJob(...) 的语义一字不差，想等的调用方照样等得到；
      // 网页版则进服务端队列并**立刻返回**，顺带修掉一个隐患：这个活儿原来是被 await 的，
      // 几十张原图渲染下来 /api/invoke 那个请求会挂几分钟。
      return runLongTask(h, "生成九宫格", () =>
        runGridJob(async () => {
        const rawPlan = Array.isArray(msg.plan) ? (msg.plan as any[]) : [];
        const plan: LivePlanRow[] = rawPlan.map((r) => ({
          group_no: Number(r.group_no),
          slot_no: Number(r.slot_no),
          code: String(r.code ?? ""),
        }));
        // 只读模式下不落库：plan 用前端传来的那份直接生成图片，输出到各人本机的 live_out_dir
        if (!h.readOnly()) {
          db.replaceLivePlan(plan);
        }
        const dir = h.imageDir();
        const products = db.getProducts();
        const byCode = new Map<string, Product>();
        for (const p of products) {
          byCode.set(p.code, p);
        }
        const groups = groupsFromPlan(plan, byCode);
        if (groups.size === 0) {
          log("❌先填至少一个排品格子再生成");
          gridStatus("error", { text: "没有可生成的格子" });
          return;
        }
        gridStatus("start");
        const dirUsable = (d: string): boolean => {
          if (!d) {
            return false;
          }
          try {
            return fs.statSync(d).isDirectory();
          } catch {
            return false;
          }
        };
        // 规矩：同一时刻屏幕上只准有一个框。原来的写法是「目录 statSync 失败 → 先自己弹一次
        // 目录选择器 → 再无条件弹一次确认框」，叠起来就是两个，取消要按两下。
        // 现在改成：有得确认就只确认，没得确认才直接要目录，两者绝不叠加。
        //
        // ⚠️⚠️ 2026-10-17 晚加了 `skipConfirm`（手机版这一屏要能自己出图）：
        //   网页版宿主（src/server/httpHost.ts）**没有对话框通道** —— chooseAction 一律返回
        //   undefined，而下面那条 else 分支把 undefined 当「取消」。于是手机上点「生成」会
        //   一路走到「❌已取消生成」，看起来就是**按钮点了没反应**。
        //   所以手机端发消息时带 skipConfirm:true，目录可用就直接出图。
        //   只在目录**可用**时才认这个标记：目录不可用还是要走选目录，选不了就只能失败。
        //
        // ⚠️⚠️ 2026-10-18 又加了一层 `inline`（老板：「和进货单那样子，就是生成直接出来显示嘛，
        //   为什么写的电脑上的目录里呢？我不想这样」）：手机上出图**根本不碰目录** ——
        //   内存里出 jpg，base64 随定向消息推回那台手机，电脑上不留任何文件
        //   （跟进货单导出 xlsx 同一个套路，见 handlers/purchase.ts 的 purchaseXlsxExport）。
        //   `inline` 为真时下面整块目录逻辑全跳过：既不弹确认，也不读 live_out_dir。
        const inline = msg.inline === true;
        // 2026-12-03 老板：网页版要「生成全部九宫格」打包 zip 给电脑 —— 只在 inline 模式生效，
        // 不写电脑目录、也不逐张弹图（原来 inline 的逐张弹路一个字不动）。
        const zip = inline && msg.zip === true;
        let outDir = "";
        if (!inline) {
        const saved = String(h.getSetting("live_out_dir") || "").trim();
        if (!dirUsable(saved)) {
          // 手上没有「待确认的目录」，这时候弹确认框是没话找话，直接要一个就够
          gridStatus("dialog", {
            text: saved
              ? `原输出目录已不可用（${saved}），请重新选择…`
              : "请选择输出目录…",
          });
          const picked = await ctx.selectFolder("选择直播排品九宫格输出目录");
          if (!picked) {
            log("❌未选择输出目录，已取消");
            gridStatus("cancelled", { text: "未选择输出目录" });
            return;
          }
          await h.setSetting("live_out_dir", picked);
          h.postLiveState();
          outDir = picked;
        } else if (msg.skipConfirm === true) {
          // 手机端：没有确认框通道，目录又是好的 → 直接用（上面那段注释说了为什么）
          outDir = saved;
        } else {
          gridStatus("dialog", { text: `确认输出目录：${saved}` });
          while (true) {
            const action = await ctx.chooseAction("确认生成九宫格", saved, [
              "确定生成",
              "更换目录",
              "取消",
            ]);
            if (action === "确定生成") {
              outDir = saved;
              break;
            }
            if (action !== "更换目录") {
              log("❌已取消生成");
              gridStatus("cancelled", { text: "已取消生成" });
              return;
            }
            // 换目录是用户自己点的，选完就出图，不再回头确认一遍
            const picked = await ctx.selectFolder("选择直播排品九宫格输出目录");
            if (!picked) {
              // 放弃换目录不等于放弃生成，退回确认框让用户再定
              continue;
            }
            await h.setSetting("live_out_dir", picked);
            h.postLiveState();
            outDir = picked;
            break;
          }
        }
        if (!fs.existsSync(outDir)) {
          try {
            fs.mkdirSync(outDir, { recursive: true });
          } catch (err: any) {
            log(`❌创建输出目录失败：${err.message}`);
            gridStatus("error", { text: "创建输出目录失败" });
            return;
          }
        }
        }
        const onlyGroups = Array.isArray(msg.groups) ? new Set((msg.groups as any[]).map(Number)) : null;
        const labelMode: "num" | "code" | "both" | "none" =
          msg.labelMode === "code" || msg.labelMode === "both" || msg.labelMode === "none"
            ? msg.labelMode
            : "num";
        let groupNos = [...groups.keys()].sort((a, b) => a - b);
        if (onlyGroups) {
          groupNos = groupNos.filter((g) => onlyGroups.has(g));
        }
        if (groupNos.length === 0) {
          log("❌没有可生成的组");
          gridStatus("error", { text: "没有可生成的组" });
          return;
        }
        const files: string[] = [];
        // inline 模式收的是内存里的字节，不是路径（一张一条定向消息推回手机）
        const shots: Array<{ file: string; buf: Buffer; group: number }> = [];
        let noPicGroups = 0;
        for (const [i, g] of groupNos.entries()) {
          const slots = groups.get(g)!;
          const cells: Array<{ code: string; img: string | null }> = [];
          for (let s = 1; s <= 9; s++) {
            const code = slots.get(s) ?? "";
            cells.push({ code, img: code ? firstImageFile(dir, code) : null });
          }
          // ⚠️⚠️ 2026-10-18 老板：「一个九宫格里没有任何图就不要让它拼接了，除非有一张」。
          //    整组一张图都没有 → 拼出来就是 9 个白格子（纯浪费一次生成、手机上还得存一张全是白的图），
          //    直接跳过并记一笔，最后把"跳过了几组"一起告诉他。
          if (!cells.some((c) => c.img)) {
            noPicGroups++;
            log(`⏭️第 ${g} 组一张图都没有，跳过（先给这几个商品补图）`);
            gridStatus("running", { group: g, done: i + 1, total: groupNos.length, ok: false, noPic: true });
            continue;
          }
          gridStatus("running", { group: g, done: i, total: groupNos.length });
          try {
            if (inline) {
              const buf = await renderLiveGridBuffer(cells, g, labelMode, true);
              const startNum = (g - 1) * 9 + 1;
              shots.push({ file: `${startNum}号-${startNum + 8}号_${localStamp()}.jpg`, buf, group: g });
            } else {
              files.push(await renderLiveGrid(cells, outDir, g, labelMode, true));
            }
            gridStatus("running", { group: g, done: i + 1, total: groupNos.length, ok: true });
          } catch (err: any) {
            log(`❌第 ${g} 组生成失败：${err.message}`);
            gridStatus("running", { group: g, done: i + 1, total: groupNos.length, ok: false });
          }
        }
        // 一组都没图 → 这不是"生成成功 0 张"，得说清楚是没图
        if (files.length === 0 && shots.length === 0) {
          log("❌选中的组里一张商品图都没有，没有可拼接的格子");
          gridStatus("error", {
            text: noPicGroups ? "这几组都还没有图（先给商品补图再生成）" : "没有可生成的组",
          });
          return;
        }
        if (inline) {
          if (zip) {
            // 内存里合一个 zip，存进下载暂存只回一次性 key（跟水印包同一条链路）。
            const bytes = shots.reduce((n, s) => n + s.buf.length, 0);
            if (bytes > 80 * 1024 * 1024) {
              gridStatus("error", {
                text: `九宫格共 ${Math.round(bytes / 1048576)}MB，太大了 —— 少排几组分两次生成`,
              });
              return;
            }
            try {
              const zbuf = buildStoreZip(shots.map((s) => ({ name: s.file, data: s.buf })));
              const name = `直播九宫格_${shots.length}张.zip`;
              const key = putDownload(zbuf, name);
              post(
                {
                  type: "liveGridZip",
                  url: "/api/dl?key=" + key,
                  name,
                  count: shots.length,
                  skipped: noPicGroups,
                },
                { toRequester: true },
              );
              log(`🗜直播九宫格已打包 ${shots.length} 张（下载链接已发，电脑目录没写文件）`);
              gridStatus("done", { count: shots.length, inline: true, zip: true, skipped: noPicGroups });
            } catch (err: any) {
              log(`❌直播九宫格打包失败：${err.message}`);
              gridStatus("error", { text: "打包失败，稍后再试" });
            }
            return;
          }
          // 只发给点按钮的那一端（toRequester）：别人没点，不该白收这几百 KB
          for (const it of shots) {
            post(
              {
                type: "liveInlineImage",
                kind: "grid",
                group: it.group,
                file: it.file,
                size: it.buf.length,
                b64: it.buf.toString("base64"),
              },
              { toRequester: true },
            );
          }
          log(`🖼九宫格已生成 ${shots.length} 张（直接发到手机上，电脑目录没写文件）`);
          gridStatus("done", { count: shots.length, inline: true, skipped: noPicGroups });
          return;
        }
        try {
          await ctx.revealInOS(outDir);
        } catch {
          /* 忽略打开失败 */
        }
        log(
          `🖼直播九宫格完成 ${files.length} 张（${groupNos.map((g) => `第${g}组`).join(" ")}）`,
        );
        post({ type: "liveGenerated", dir: outDir, count: files.length });
        gridStatus("done", { count: files.length, dir: outDir, skipped: noPicGroups });
        h.postLiveState();
        }).finally(() => {
          gridJobActive = false;
        }),
      );
    },

    /**
     * 网页版「生成全部九宫格」（2026-12-03 老板要的）：同一套渲染、同一份忙碌锁
     * （gridJobActive 是模块级的，两个入口共用一个任务），只是把结果合成 zip 回一条下载链接。
     * 强制 inline：不写电脑目录、不弹确认框、不逐张推图（那是「生成这组」的老行为）。
     */
    generateLiveGridZip(msg, hh) {
      return liveHandlers(hh).generateLiveGrid(
        { ...msg, inline: true, zip: true, skipConfirm: true, groups: undefined },
        hh,
      );
    },

    /**
     * 直播排品「HTML 样品」（2026-10-14 新增）：同一份排品数据，另出一条**自包含**的 html
     * （每格封面 base64 内嵌）—— 商家把它丢到别的平台转成网址给用户访问，所以要自包含。
     *
     * ⚠️ 九宫格 jpg 那条路**一个字不动**：这是并排的第二条支路，共用 groupsFromPlan / 输出目录 /
     *    标注口径 / 同一份忙碌态（gridJobActive：一次只准一个重活儿在跑）。
     * ⚠️ **纯读**：不落库、不写共享盘，只往本机 live_out_dir 写一个 html —— 所以它不在
     *    WRITE_ACTIONS 里（跟 generateLiveGrid 一样，落库那一步由前端 scheduleLivePlanSave 负责）。
     */
    generateLiveHtml(msg) {
      if (gridJobActive) {
        log("⏭️已有一个生成任务在跑，这一次点击已忽略（等它出完再点）");
        return;
      }
      gridJobActive = true;
      return runLongTask(h, "生成HTML样品", () =>
        (async () => {
          try {
            const { groupNos, payload } = livePayloadOf(msg);
            if (groupNos.length === 0) {
              log("❌先填至少一个排品格子再生成");
              gridStatus("error", { text: "没有可生成的格子" });
              return;
            }
            gridStatus("start");
            const outDir = await readyOutDir();
            if (!outDir) {
              return;
            }
            gridStatus("running", { done: 0, total: groupNos.length });
            const html = await renderLiveHtml(payload, {
              labelMode: liveLabelModeOf(msg),
              title: "直播排品",
            });
            const file = path.join(outDir, `直播排品样品_${localStamp()}.html`);
            fs.writeFileSync(file, html, "utf-8");
            try {
              await ctx.revealInOS(outDir);
            } catch {
              /* 忽略打开失败 */
            }
            const count = payload.reduce((n, g) => n + g.cells.filter((c) => c.code).length, 0);
            log(
              `🌐已生成 HTML 样品：${path.basename(file)}（${groupNos.length} 组 / ${count} 款，自包含可上传）`,
            );
            post({ type: "liveHtmlDone", dir: outDir, file, count, groups: groupNos.length });
            gridStatus("done", { count: groupNos.length, dir: outDir });
          } catch (err: any) {
            log(`❌生成 HTML 样品出错：${err?.message ?? err}`);
            gridStatus("error", { text: "生成过程出错，已中止" });
          }
        })().finally(() => {
          gridJobActive = false;
        }),
      );
    },

    /**
     * 直播排品「长图」（2026-10-15 新增）：同一份排品，所有组竖着拼成**一张** jpg ——
     * 跟 HTML 样品同一套排版（每组白卡 + 组号条 + 3×3 + 底部标注），但产物能直接发人。
     * ⚠️ 与 generateLiveHtml 同为**纯读**：不落库、不写共享盘，只往本机 live_out_dir 写一个 jpg。
     */
    generateLiveLong(msg) {
      if (gridJobActive) {
        log("⏭️已有一个生成任务在跑，这一次点击已忽略（等它出完再点）");
        return;
      }
      gridJobActive = true;
      return runLongTask(h, "生成长图", () =>
        (async () => {
          try {
            const { groupNos, payload } = livePayloadOf(msg);
            if (groupNos.length === 0) {
              log("❌先填至少一个排品格子再生成");
              gridStatus("error", { text: "没有可生成的格子" });
              return;
            }
            gridStatus("start");
            const labelMode = liveLabelModeOf(msg);
            // ⚠️ 2026-10-18 老板：「一个九宫格里没有任何图就不要让它拼接了，除非有一张」。
            //    长图是把每组竖着拼起来的 —— 一组全是白格子，拼进去只是把长图拉长、白占地方。
            //    所以先按"有没有至少一张图"筛一遍；一组都没有就直接说清楚，别拼出一张全白的图。
            const usable = payload.filter((g) => g.cells.some((c) => c.img));
            if (usable.length === 0) {
              log("❌一组商品图都没有，长图没得拼");
              gridStatus("error", { text: "一组图都没有（先给商品补图）" });
              return;
            }
            if (usable.length < payload.length) {
              log(`⏭️${payload.length - usable.length} 组一张图都没有，没拼进长图`);
            }
            // 手机端：内存出图，base64 直接推回这台手机（电脑上不留文件，见文件头 inline 注释）
            if (msg.inline === true) {
              gridStatus("running", { done: 0, total: usable.length });
              const buf = await renderLiveLongBuffer(usable, { labelMode });
              const count = usable.reduce((n, g) => n + g.cells.filter((c) => c.code).length, 0);
              log(
                `🖼已生成长图 ${Math.round(buf.length / 1024)}KB（直接发到手机上，电脑目录没写文件）`,
              );
              post(
                {
                  type: "liveInlineImage",
                  kind: "long",
                  file: `直播排品长图_${localStamp()}.jpg`,
                  size: buf.length,
                  count,
                  b64: buf.toString("base64"),
                },
                { toRequester: true },
              );
              gridStatus("done", { count: usable.length, inline: true, skipped: payload.length - usable.length });
              return;
            }
            const outDir = await readyOutDir();
            if (!outDir) {
              return;
            }
            gridStatus("running", { done: 0, total: usable.length });
            const file = await renderLiveLongImage(usable, outDir, { labelMode });
            try {
              await ctx.revealInOS(outDir);
            } catch {
              /* 忽略打开失败 */
            }
            const count = usable.reduce((n, g) => n + g.cells.filter((c) => c.code).length, 0);
            log(`🖼已生成长图：${path.basename(file)}（${usable.length} 组 / ${count} 款）`);
            post({ type: "liveLongDone", dir: outDir, file, count, groups: usable.length });
            gridStatus("done", { count: usable.length, dir: outDir, skipped: payload.length - usable.length });
          } catch (err: any) {
            log(`❌生成长图出错：${err?.message ?? err}`);
            gridStatus("error", { text: "生成过程出错，已中止" });
          }
        })().finally(() => {
          gridJobActive = false;
        }),
      );
    },

    // 星标总览图：先出第 1 张预览 → 前端翻页时按需单页渲染（renderStarOverviewPage）
    async previewStarOverview(msg) {
      const sel = starSelection();
      if (sel.codes.length === 0) {
        post({ type: "starOverviewPreview", total: 0, pageCount: 0, previews: [] });
        return;
      }
      const g = resolveGrid(msg);
      const labels = parseLabels(msg);
      await h.setSetting("star_label_options", JSON.stringify(labels));
      const chunks = chunksOf(sel.codes, g.cols, g.rows);
      const total = sel.codes.length;
      const previews: Array<{ name: string; data: string }> = [];
      if (chunks.length > 0) {
        try {
          const first = await renderPagePreview(chunks[0], sel.byCode, labels, 0, total);
          previews.push(first);
        } catch (err: any) {
          log(`⚠️第 1 张预览失败：${err.message}`);
        }
      }
      post({
        type: "starOverviewPreview",
        total,
        pageCount: chunks.length,
        previews,
        cols: g.cols || 0,
        rows: g.rows || 0,
        // 回传「现在是自动档」：cols/rows 为 0 只在前端才认得出是自动，
        // 光看一对 0 分不清「自动方阵」和「回落默认 3×3」，标题会写错。
        auto: g.cols === 0 && g.rows === 0,
      });
    },

    // 前端翻页：单页按需渲染（预览低分辨率），失败也回传，前端遮罩可显示并重试
    async renderStarOverviewPage(msg) {
      const sel = starSelection();
      if (sel.codes.length === 0) {
        post({ type: "starOverviewPagePreview", page: Number(msg?.page ?? 0), token: String(msg?.token ?? ""), error: "当前没有星标商品" });
        return;
      }
      const g = resolveGrid(msg);
      const labels = parseLabels(msg);
      const page = Number(msg?.page ?? 0);
      const token = String(msg?.token ?? "");
      const chunks = chunksOf(sel.codes, g.cols, g.rows);
      if (page < 0 || page >= chunks.length) {
        log(`⚠️第 ${page + 1} 张超出总览范围（共 ${chunks.length} 张）`);
        post({ type: "starOverviewPagePreview", page, token, error: "页码超出范围" });
        return;
      }
      try {
        const preview = await renderPagePreview(chunks[page], sel.byCode, labels, page, sel.codes.length);
        post({ type: "starOverviewPagePreview", page, token, preview });
      } catch (err: any) {
        log(`⚠️第 ${page + 1} 张渲染失败：${err.message}`);
        post({ type: "starOverviewPagePreview", page, token, error: err.message });
      }
    },

    // 预览确认后才落盘（每次弹文件夹选择器 → 写文件 → 打开输出目录）
    async generateStarOverview(msg) {
      const sel = starSelection();
      if (sel.codes.length === 0) {
        post({ type: "starOverviewCancelled" });
        return;
      }
      const g = resolveGrid(msg);
      const labels = parseLabels(msg);
      // 弹窗里选过排版 → 记住（含「选了自动」这件事本身），下次预览/生成直接用。
      // 都是本机偏好：各人屏幕宽窄不同，排版就该各选各的，且只读模式下也允许改
      if (msg?.auto === true) {
        await h.setSetting("star_grid_mode", "auto");
      } else if (Number(msg?.cols) > 0 && Number(msg?.rows) > 0) {
        await h.setSetting("star_grid_cols", String(g.cols));
        await h.setSetting("star_grid_rows", String(g.rows));
        await h.setSetting("star_grid_mode", "fixed");
      }
      await h.setSetting("star_label_options", JSON.stringify(labels));
      const outDir = await ctx.selectFolder("选择星标总览输出目录");
      if (!outDir) {
        log("❌未选择输出目录，已取消");
        post({ type: "starOverviewCancelled" });
        return;
      }
      if (!fs.existsSync(outDir)) {
        try {
          fs.mkdirSync(outDir, { recursive: true });
        } catch (err: any) {
          log(`❌创建输出目录失败：${err.message}`);
          post({ type: "starOverviewCancelled" });
          return;
        }
      }
      const files: string[] = [];
      const chunks = chunksOf(sel.codes, g.cols, g.rows);
      const pages = chunks.length;
      post({ type: "starOverviewProgress", page: 0, total: pages, name: "", ok: true });
      for (const [i, chunk] of chunks.entries()) {
        const fileName = `星标总览_${sel.codes.length}款_第${i + 1}张_${localStamp()}.jpg`;
        try {
          // 写盘用原图（不传 imgFor）：预览可以拿小图糊弄，成品必须清楚
          files.push(await renderStarOverviewGrid(starRowsOf(chunk.codes, sel.byCode), outDir, fileName, chunk.cols, chunk.rowsN, labels));
          post({ type: "starOverviewProgress", page: i + 1, total: pages, name: fileName, ok: true });
        } catch (err: any) {
          log(`❌第 ${i + 1} 张生成失败：${err.message}`);
          post({ type: "starOverviewProgress", page: i + 1, total: pages, name: fileName, ok: false });
        }
      }
      if (files.length === 0) {
        post({ type: "starOverviewCancelled" });
        return;
      }
      try {
        await ctx.revealInOS(outDir);
      } catch {
        /* 忽略打开失败 */
      }
      log(`🖼星标总览：${sel.codes.length} 款，已生成 ${files.length} 张 → ${outDir}`);
      post({ type: "starOverviewDone", dir: outDir, count: files.length });
    },

    async openStarOutDir(msg) {
      const dir =
        String(msg?.dir || "").trim() ||
        String(h.getSetting("live_out_dir") || "").trim();
      if (!dir || !fs.existsSync(dir)) {
        log("❌还没生成过总览图/九宫格（未设置输出目录）");
        return;
      }
      try {
        // 改成 await：原来没 await，catch 只盖得住同步抛出，异步失败会变成未处理拒绝
        await ctx.revealInOS(dir);
      } catch {
        /* 忽略打开失败 */
      }
    },
  };
}