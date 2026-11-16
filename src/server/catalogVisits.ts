import * as fs from "fs";
import * as path from "path";

/**
 * 客户页的访问记录（2026-11-14 老板要的：「是否可以看到是否有外部人员访问」）。
 *
 * 记三样：什么时候、哪个 IP、什么设备。**不记看了哪个商品** —— 客户一翻就是几十个，
 * 记下来文件涨得快，翻起来也吵，而且他真正想知道的只有"有没有人来"。
 *
 * 三条口径：
 *   · 同一个 IP **60 秒内只记一次**：客户在页面上翻几页、刷新几次，不该算成十次访问；
 *   · 只留最近 `KEEP` 条，落盘成一个普通 JSON 数组（人可以直接打开看，坏了删掉即可）；
 *   · 落盘是**延迟**的（`FLUSH_MS`）：访问记录不值得为它每个请求写一次盘。
 *
 * ⚠️ 这份数据只给内网看。客户要是能看到"谁什么时候来过"，等于把别的客户的信息卖给他。
 */
export type Visit = {
  /** 毫秒时间戳 */
  t: number;
  /** 来源 IP（隧道请求取 `cf-connecting-ip`，局域网取 socket 地址） */
  ip: string;
  /** 设备类型：iPhone / iPad / 安卓手机 / Windows 电脑 / Mac / 其他 */
  dev: string;
};

/** 留最近多少条 */
const KEEP = 200;
/** 同一个 IP 多久算同一次访问（毫秒） */
const SAME_IP_MS = 60_000;
/** 落盘延迟 */
const FLUSH_MS = 5_000;

/** UA → 一句人话。不求准，只求"这是手机还是电脑、是苹果还是安卓"能分辨出来。 */
export function devOf(ua: string): string {
  const s = String(ua || "");
  if (/iPhone|iPod/i.test(s)) {
    return "iPhone";
  }
  if (/iPad/i.test(s)) {
    return "iPad";
  }
  if (/Android/i.test(s)) {
    return "安卓手机";
  }
  if (/Windows/i.test(s)) {
    return "Windows 电脑";
  }
  if (/Macintosh|Mac OS X/i.test(s)) {
    return "Mac";
  }
  if (/Linux/i.test(s)) {
    return "Linux";
  }
  return "其他";
}

export class VisitLog {
  private items: Visit[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly file: string) {
    this.load();
  }

  private load(): void {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, "utf-8"));
      if (Array.isArray(j)) {
        this.items = j
          .filter((v: any) => v && typeof v.t === "number")
          .map((v: any) => ({
            t: Number(v.t),
            ip: String(v.ip || ""),
            dev: String(v.dev || "其他"),
          }))
          .slice(-KEEP);
      }
    } catch {
      this.items = []; // 没有 / 读坏了：当空的，下次写就重建
    }
  }

  /** 记一次访问。同 IP 一分钟内重复打开不重复计数。 */
  record(ip: string, ua: string, now = Date.now()): void {
    const last = this.items[this.items.length - 1];
    if (last && last.ip === ip && now - last.t < SAME_IP_MS) {
      return;
    }
    this.items.push({ t: now, ip, dev: devOf(ua) });
    if (this.items.length > KEEP) {
      this.items = this.items.slice(-KEEP);
    }
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.timer) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, FLUSH_MS);
    // 别拿这个定时器吊着进程：服务该退就退
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  flush(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.items), "utf-8");
    } catch {
      /* 写不了就算了：这只是个统计，不该连累服务 */
    }
  }

  /** 最近的访问（新的在前）。给面板/手机直接渲染。 */
  list(limit = 20): Visit[] {
    return this.items.slice(-limit).reverse();
  }

  /** 今天（本机时区自然日）来过几次 —— 面板上"今天 3 次"这个数 */
  countToday(now = Date.now()): number {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    const from = d.getTime();
    let n = 0;
    for (const v of this.items) {
      if (v.t >= from) {
        n++;
      }
    }
    return n;
  }
}
