import * as fs from "fs";
import * as path from "path";
import Database from "better-sqlite3";
import { decideUpsert, net } from "./salesModel.js";

export interface Product {
  id: number;
  code: string;
  name: string;
  category: string;
  series: string;
  grade: number;
  cost_price: number;
  sale_price: number;
  price_manual: number;
  purchase_link: string;
  status: number;
  remark: string;
  created_at: string;
  stock_manual: number;
  // ===== 套装（可整体移除）=====
  // 0 = 普通商品，1 = 套装。用数字不用布尔：以后要加第三种（材料包/赠品）不必再动结构。
  // 编号前缀 T 是给**人**看的（一眼认出来），kind 是给**机器**判断的（筛选/分支/统计），
  // 两者互为冗余 —— 改号允许换前缀，光靠前缀判断会出现"改号顺带改了类型"这种隐蔽副作用。
  kind: number;
}

// ===== 套装（可整体移除）=====
/** 套装的一个成员：set_items 的一行 + 该子商品的当前信息（用编号 JOIN 出来） */
export interface SetMemberRow {
  code: string;
  name: string;
  cost_price: number;
  sale_price: number;
  status: number;
  sort: number;
}

/** 套装的汇总（含几件 / 合计进价 / 合计售价）。一次算全部套装，列表视图和画册共用 */
export interface SetSummary {
  count: number;
  sumCost: number;
  sumSale: number;
  /** 子编号清单（按 sort 排好）：画册套装卡片上直接显示组成 */
  members: string[];
}

export interface SaleRule {
  grade: number;
  label: string;
  expr: string;
  tail_mode: string;
  tail_value: string;
}

export interface StockIn {
  id: number;
  product_id: number;
  qty: number;
  date: string;
  remark: string;
}

export interface SalesRecord {
  id: number;
  product_id: number;
  date: string;
  sold_qty: number;
  refund_qty: number;
  cost_price: number;
  note: string;
  code?: string;
  name?: string;
}

export interface MonthlySettle {
  month: string;
  income_amount: number;
  extra_expense: number;
  goods_cost: number;
  sold_total: number;
  refund_total: number;
  profit: number;
  locked: number;
  created_at: string;
  updated_at: string;
  purchase_cost?: number;
  end_stock?: number;
  start_stock?: number;
}

export interface SettleSnapshot {
  sold_total: number;
  refund_total: number;
  goods_cost: number;
}

export interface LivePlanRow {
  group_no: number;
  slot_no: number;
  code: string;
}

// ===== 直播点单排款（2026-11-16）=====
export interface LiveOrderRow {
  code: string;
  /** 先填先排：插入顺序号（后端 MAX(seq)+1）。界面就按它从小到大排 */
  seq: number;
  /** 点了几次（同一编号重复加入就 +1）。**不改 seq、不挪位置**，只累计这个数 */
  qty: number;
  /**
   * 1 = 讲完置灰（手机上点一下置灰、再点还原，**可反悔**）；删除走 ✕。
   * ⚠️ 2026-11-16 晚老板定：**置灰就把 qty 归零**（这一轮讲完了），再输入同一个编号
   * = 激活他、qty 从 1 重新算。
   */
  done: 0 | 1;
  created_at: string;
}

// ===== 进货单（补货单，2026-10-15）=====
export interface PurchaseItemRow {
  sort: number;
  code: string;
  /** 要补多少（不是"库存补到多少"） */
  need: number;
  /** 实际拿到多少 */
  got: number;
  /** 这行是否已办（勾） */
  done: number;
  note: string;
  /** 手写名称：**只给现场新货行用**（kind=1）。补货行的名字永远现查商品库，不落库 */
  name: string;
  /** 进价（现场报价，只给新货行；补货行现查商品库的 cost_price） */
  price: number;
  /** 临时图片号：新货行拍的"认货照"存在 imageDir/<这个号>/ 下（kind=0 时为空） */
  img: string;
  /** 0=补货行（有编号，名字从库里查） 1=现场新货行（手写名字，可能没编号） */
  kind: number;
}
export interface PurchaseOrderRow {
  id: number;
  date: string;
  note: string;
  created_at: string;
  updated_at: string;
  items: PurchaseItemRow[];
}

// ===== 补货跟踪（客户订单欠货，2026-10-18）=====
/** status 只有三种：还等着 / 到了 / 关了。**没有"已催""已发货"** —— 那些是过程，不是结果 */
export type RestockStatus = "wait" | "done" | "closed";

export interface RestockRow {
  id: number;
  /** 快递单号（一行一个） */
  waybill: string;
  /** 缺的编号/物品，纯文本（`A058、四叶草` 这种混写是允许的） */
  items: string;
  /** 约定日期 YYYY-MM-DD —— **真实日期**，不是"明天发" */
  due: string;
  status: RestockStatus;
  note: string;
  /** 改过几次期 */
  due_changes: number;
  /** 最初那个约定日（第一次改期时记下，之后不再变）。空 = 从没改过 */
  due_first: string;
  created_at: string;
  updated_at: string;
}

export interface StockInRow {
  id: number;
  product_id: number;
  qty: number;
  date: string;
  remark: string;
  code?: string;
  name?: string;
}

/** 样品清单的一行（2026-12-05）：image 是图片**文件名**，不是 base64，落盘位置见 handlers/sample.ts */
export interface SampleRow {
  id: number;
  name: string;
  image: string;
  provided: string;
  note: string;
  sort: number;
  created_at: string;
}

/** 商家进货单的一行（2026-12-05，工具箱独立屏）：一次性发给商家的要货草稿。
 *  只有「需」，没有拿/差；picked=勾选（导出只带勾选行，勾不同的行发给不同商家）。
 *  名称/图片**不落库**，显示/导出时按编号现查 —— 跟 purchaseHandlers 同一口径。 */
export interface MerchantOrderRow {
  id: number;
  code: string;
  qty: number;
  note: string;
  /** 0/1：导出只带 1 的行 */
  picked: number;
  sort: number;
  created_at: string;
}

// 刻意播种为空：等级规则不是每家店都按「一级/二级/三级」分的，硬塞三条示例
// 反而会让新人以为自己就该这么用。默认走「自定义」——售价自己填，或先留空。
// 需要示例规则的人在「设置 → 售价规则」点「＋」自己加。
export const DEFAULT_SEED_RULES: SaleRule[] = [];

export interface ShopDB {
  getProducts(): Product[];
  getProductsWithTotals(ids?: number[]): Array<{ stockTotal: number; soldTotal: number; refundTotal: number } & Product>;
  getProductByCode(code: string): Product | undefined;
  getProductById(id: number): Product | undefined;
  addProduct(p: Omit<Product, "id" | "created_at">): number;
  updateProductField(id: number, field: string, value: any): void;
  deleteProduct(id: number): void;
  getRules(): SaleRule[];
  replaceRules(rules: SaleRule[]): void;
  ensureRule(grade: number): boolean;
  addStockIn(s: Omit<StockIn, "id">): number;
  deleteStockIn(id: number): void;
  getStockIns(): StockInRow[];
  updateStockQty(id: number, qty: number): void;
  sumStockCost(): number;
  getSales(date?: string): SalesRecord[];
  getSalesRange(from: string, to: string): SalesRecord[];
  upsertSale(r: {
    product_id: number;
    date: string;
    sold_qty: number;
    refund_qty: number;
    cost_price: number;
    note: string;
    mode: "overwrite" | "accumulate" | "skip";
  }): "created" | "updated" | "skipped";
  updateSalesField(
    id: number,
    field: "sold_qty" | "refund_qty" | "note",
    value: number | string,
  ): number | undefined;
  /** 删除销售，返回被删记录涉及的商品 id：让调用方只增量刷新这几条，而不是整库重载 */
  deleteSales(ids: number[]): number[];
  salesTrend(by: "month" | "day", month?: string, productId?: number): Array<{ period: string; sold: number; refund: number }>;
  getSettleMonths(): MonthlySettle[];
  getSettle(month: string): MonthlySettle | undefined;
  snapshotMonth(month: string): SettleSnapshot;
  saveSettle(m: Omit<MonthlySettle, "created_at" | "updated_at">): void;
  deleteSettle(month: string): void;
  setLock(month: string, locked: number): void;
  getSetting(key: string): string;
  setSetting(key: string, value: string): void;
  /** 一次读出 settings 全表。共享盘上 16 次 getSetting 就是 16 次网络往返，合并成 1 次 */
  getSettingsMap(): Record<string, string>;
  /** 丢弃销量汇总缓存（别人改了库、轮询发现变化后调用） */
  clearAggCache(): void;
  /** 读 SQLite 的 data_version：只在「别的连接提交过」时才变，自己写不动自己 */
  dataVersion(): number;
  getLiveStars(): string[];
  replaceLiveStars(codes: string[]): void;
  getLivePlan(): LivePlanRow[];
  replaceLivePlan(plan: LivePlanRow[]): void;
  // ===== 直播点单排款（2026-11-16）=====
  /** 点单列表（先填先排）。一晚的点单量级，很小，一次读全 */
  listLiveOrders(): LiveOrderRow[];
  /**
   * 加一笔：
   * · 新编号 → 插入（seq 递增），qty=1
   * · **已置灰的编号 → 激活他**：取消置灰、qty 从 1 重新算，**并挪到队尾**
   *   （2026-11-22 老板：激活后应该排到最后，不是在原位置复活）
   * · 还在排队的编号 → qty + 1（seq 一律不动，位置＝第一次点的位置）
   */
  addLiveOrder(code: string): { result: "added" | "bumped" | "reactivated"; qty: number };
  /** 置灰/还原（**可反悔**的 toggle）。置灰时 qty 归零、还原时 qty 从 1 起。返回是否真的改到了 */
  setLiveOrderDone(code: string, done: boolean): boolean;
  delLiveOrder(code: string): void;
  clearLiveOrders(): void;
  // ===== 进货单（补货单，2026-10-15）=====
  /** 全部进货单（新的在前，含行）。单量小，一次读全 */
  listPurchaseOrders(): PurchaseOrderRow[];
  /** 整张保存：id 为空则新建；**行整表替换**（跟 replaceLivePlan 一个套路）。返回这张单的 id */
  savePurchaseOrder(id: number | null, date: string, note: string, items: PurchaseItemRow[]): number;
  deletePurchaseOrder(id: number): void;
  /** 一次删掉多张进货单（清空整月用），一个事务里删完，返回删了几张 */
  deletePurchaseOrders(ids: number[]): number;
  // ===== 补货跟踪（客户订单欠货，2026-10-18）=====
  /** 全部**没删**的跟踪行（新的在前）。行数天然有限（几十到几百），一次读全 */
  listRestock(): RestockRow[];
  /** 新建一条。返回新 id */
  addRestock(row: Omit<RestockRow, "id" | "created_at" | "updated_at">): number;
  /** 改一条（整行覆盖式更新，id 之外的字段都传齐）。返回是否改到了 */
  updateRestock(id: number, row: Omit<RestockRow, "id" | "created_at" | "updated_at">): boolean;
  /** **软删除**（deleted=1）：界面看不见，行还在 —— 老板明确"你不能够自己直接删" */
  deleteRestock(ids: number[]): number;
  // ===== 样品清单（2026-12-05，工具箱独立屏）=====
  /** 全部样品行（按 sort、id 排，一次读全；行数小） */
  listSamples(): SampleRow[];
  /** 整张清单替换：删光旧行再按给定顺序插新行，一个事务里完成。返回行数 */
  replaceSamples(rows: Array<Omit<SampleRow, "id" | "created_at">>): number;
  // ===== 商家进货单（2026-12-05，工具箱独立屏）=====
  /** 全部草稿行（按 sort、id 排，一次读全）。单张草稿，没有"多张单"的概念 */
  listMerchantOrder(): MerchantOrderRow[];
  /** 整单备注（整条草稿一份，存 settings 表 key=merchantOrderNote；2026-12-05 晚老板要的） */
  merchantOrderNote(): string;
  /** 整张草稿替换：删光旧行再按给定顺序插新行，一个事务里完成（note 传了就一起换）。返回行数 */
  replaceMerchantOrder(rows: Array<Omit<MerchantOrderRow, "id" | "created_at">>, note?: string): number;
  // ===== 套装（可整体移除）=====
  /** 套装的成员清单（按 sort 排），带子商品**当前**的名称/进价/售价/状态 */
  listSetMembers(setCode: string): SetMemberRow[];
  /** 全部套装的汇总（含几件/合计进价/合计售价）。一次算完，列表和画册共用 */
  getSetSummaries(): Record<string, SetSummary>;
  /** 往套装里加一个子商品（已存在则只更新，幂等）。调用方负责校验：存在/不是套装/不是自己 */
  addSetMember(setCode: string, childCode: string): void;
  /** 把子商品从套装里移出（只删关联，不删商品） */
  removeSetMember(setCode: string, childCode: string): void;
  /** 这个商品属于哪些套装（子商品详情页显示"属于 T001、T002"用） */
  setsOfCode(childCode: string): string[];
  /** 改号后同步 set_items 里的引用（套装改号换 set_code、子商品改号换 child_code）。
   *  调用方须保证 newCode 是全新编号，否则会撞主键。 */
  renameSetCodes(oldCode: string, newCode: string): void;
  backupDB(destPath: string): Promise<void>;
  restoreDB(srcPath: string, storageDir: string): void;
  /** 把 fn 里的一组写包进单个事务：一次提交；中途出错整体回滚（共享盘上一个批量 = 一次网络提交，而非一行一次） */
  runInTx<T>(fn: () => T): T;
  /** 全表快照（撤销/重做用，仅内存） */
  snapshotAll(): ShopDBSnapshot;
  /** 用快照整体替换全部表（事务内 DELETE + INSERT，自动恢复主键计数） */
  restoreAll(snap: ShopDBSnapshot): void;
}

/** 撤销/重做快照：各表行数组，key 对应 SNAP_TABLES */
export interface ShopDBSnapshot {
  [key: string]: any[];
}

/** 快照覆盖的全部表与列（列名须与建表/迁移后的最终结构一致）
 *  覆盖：商品(含库存/价格)、售价规则、入库、销售流水、月报、设置、直播星标、排品 */
export const SNAP_TABLES: Array<{ key: string; table: string; cols: string[] }> = [
  {
    key: "products",
    table: "products",
    cols: [
      "id", "code", "name", "category", "series", "grade",
      "cost_price", "sale_price", "price_manual", "purchase_link",
      "status", "remark", "created_at", "stock_manual",
      "kind", // ===== 套装（可整体移除）=====
    ],
  },
  {
    key: "rules",
    table: "sale_rules",
    cols: ["grade", "label", "expr", "tail_mode", "tail_value"],
  },
  {
    key: "stockIn",
    table: "stock_in",
    cols: ["id", "product_id", "qty", "date", "remark", "created_at"],
  },
  {
    key: "sales",
    table: "sales_record",
    cols: ["id", "product_id", "date", "sold_qty", "refund_qty", "cost_price", "note"],
  },
  {
    key: "settles",
    table: "monthly_settle",
    cols: [
      "month", "income_amount", "extra_expense", "goods_cost",
      "sold_total", "refund_total", "profit", "locked",
      "created_at", "updated_at", "purchase_cost", "end_stock", "start_stock",
    ],
  },
  { key: "settings", table: "settings", cols: ["key", "value"] },
  { key: "liveStars", table: "live_star", cols: ["code", "created_at"] },
  { key: "livePlan", table: "live_plan", cols: ["group_no", "slot_no", "code"] },
  { key: "liveOrders", table: "live_order", cols: ["code", "seq", "qty", "done", "created_at"] },
  // ===== 套装（可整体移除）=====
  { key: "setItems", table: "set_items", cols: ["set_code", "child_code", "sort"] },
];

// 网络共享重试辅助：SQLITE_BUSY 时自动重试（最多3次，间隔200ms）
function withRetry<T>(fn: () => T, retries = 3, delayMs = 200): T {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (err: any) {
      if (i < retries && String(err?.code) === "SQLITE_BUSY") {
        constSync(delayMs);
        continue;
      }
      throw err;
    }
  }
}
function constSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* spin */ }
}

let db: Database.Database | null = null;
let dbPath: string | null = null;
let cached: ShopDB | null = null;

// 销量合计聚合缓存：首次懒加载全量 GROUP BY，之后在各写入路径增量维护，
// 避免每次「改一个字段」都全表聚合。库存不缓存——直接读 stock_manual 列，口径单一。
interface AggTotals {
  loaded: boolean;
  sale: Map<number, { sold: number; refund: number }>;
}
let aggCache: AggTotals = { loaded: false, sale: new Map() };

function resetAggCache(): void {
  aggCache = { loaded: false, sale: new Map() };
}

export function closeDB(): void {
  cached = null;
  if (db) {
    try {
      db.close();
    } catch {
      /* 忽略 */
    }
    db = null;
    dbPath = null;
  }
  resetAggCache();
}

export function getDBPath(): string {
  if (!dbPath) {
    throw new Error("数据库尚未初始化");
  }
  return dbPath;
}

export function initDB(storageDir: string): boolean {
  if (db) {
    return false;
  }
  if (!fs.existsSync(storageDir)) {
    fs.mkdirSync(storageDir, { recursive: true });
  }
  const p = path.join(storageDir, "shop.db");
  const isNew = !fs.existsSync(p);
  db = new Database(p, { timeout: 10000 }); // 10秒忙等待，支持网络共享
  dbPath = p;
  db.pragma("journal_mode = DELETE");
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      series TEXT NOT NULL DEFAULT '',
      grade INTEGER NOT NULL DEFAULT 0,
      cost_price REAL NOT NULL DEFAULT 0,
      sale_price REAL NOT NULL DEFAULT 0,
      price_manual INTEGER NOT NULL DEFAULT 0,
      purchase_link TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL DEFAULT 0,
      remark TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      stock_manual REAL NOT NULL DEFAULT 0,
      kind INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sale_rules (
      grade INTEGER PRIMARY KEY,
      label TEXT NOT NULL DEFAULT '',
      expr TEXT NOT NULL DEFAULT 'cost*1.5',
      tail_mode TEXT NOT NULL DEFAULT 'raw',
      tail_value TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS stock_in (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      qty INTEGER NOT NULL,
      date TEXT NOT NULL,
      remark TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_stock_in_product ON stock_in(product_id);
    CREATE TABLE IF NOT EXISTS sales_record (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      sold_qty INTEGER NOT NULL DEFAULT 0,
      refund_qty INTEGER NOT NULL DEFAULT 0,
      cost_price REAL NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_date_product ON sales_record(date, product_id);
    CREATE INDEX IF NOT EXISTS idx_sales_product ON sales_record(product_id);
    CREATE TABLE IF NOT EXISTS monthly_settle (
      month TEXT PRIMARY KEY,
      income_amount REAL NOT NULL DEFAULT 0,
      extra_expense REAL NOT NULL DEFAULT 0,
      goods_cost REAL NOT NULL DEFAULT 0,
      sold_total INTEGER NOT NULL DEFAULT 0,
      refund_total INTEGER NOT NULL DEFAULT 0,
      profit REAL NOT NULL DEFAULT 0,
      locked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS live_star (
      code TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS live_plan (
      group_no INTEGER NOT NULL,
      slot_no INTEGER NOT NULL,
      code TEXT NOT NULL,
      PRIMARY KEY (group_no, slot_no)
    );
    -- ===== 套装（可整体移除）=====
    -- 套装与子商品是**多对多**：一对耳环可以同时在"婚礼套装"和"日常套装"里。
    -- 存**编号**而不是 products.id：跟 live_star/live_plan 一致，且编号是这套系统的锚点
    -- （图片夹名、导入锚点），改号本来就有连带逻辑（renameImageFolder），挂在那条链上最自然。
    -- 主键 (set_code, child_code) 天然防重复：同一个商品在一个套装里只能出现一次。
    CREATE TABLE IF NOT EXISTS set_items (
      set_code   TEXT NOT NULL,
      child_code TEXT NOT NULL,
      sort       INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (set_code, child_code)
    );
    CREATE INDEX IF NOT EXISTS idx_set_items_child ON set_items(child_code);
    -- ===== 进货单（补货单，2026-10-15）=====
    -- 一张单 + 若干行（行按 sort 排）。存**编号**不存 products.id —— 跟 live_plan/set_items 一致，
    -- 编号才是这套系统的锚点（图片夹名、导入锚点都认它）。名称/图片不落库、显示时现查，
    -- 所以改了商品，单子里立刻是新名字。
    CREATE TABLE IF NOT EXISTS purchase_order (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      date       TEXT NOT NULL DEFAULT '',
      note       TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS purchase_item (
      order_id INTEGER NOT NULL,
      sort     INTEGER NOT NULL DEFAULT 0,
      code     TEXT NOT NULL DEFAULT '',
      need     REAL NOT NULL DEFAULT 0,
      got      REAL NOT NULL DEFAULT 0,
      done     INTEGER NOT NULL DEFAULT 0,
      note     TEXT NOT NULL DEFAULT '',
      name     TEXT NOT NULL DEFAULT '',
      price    REAL NOT NULL DEFAULT 0,
      img      TEXT NOT NULL DEFAULT '',
      kind     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (order_id, sort)
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_item_order ON purchase_item(order_id);
    -- ===== 补货跟踪（客户订单欠货，2026-10-18）=====
    -- **一行 = 一个快递单号**，缺的编号写在 items 里（可能好几个，纯文本）。
    -- 老板的土办法就是 WPS 四列：单号 / 缺的编号 / 预期结果 / 实际情况 —— 这里只是把它搬进库里。
    --
    -- 三条口径（九轮谈下来的）：
    --   · due 存**真实日期**，绝不存"明天发/2天后"这种相对说法（过两天就漂了）
    --   · status: wait=还等着 / done=到了 / closed=关了（永远不来了，他手动关）
    --     ⚠️ 只有 done/closed 才算结束；"发货了没/催了没"是过程，不进状态
    --   · deleted 是**软删除**：界面看不见，但行还在（老板明确"你不能够自己直接删"）
    --
    -- ⚠️ 和进货单是**两回事**，别串：进货单是"我要去进多少货"，这张表是"哪个客户的单还欠着什么"。
    CREATE TABLE IF NOT EXISTS restock_track (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      waybill     TEXT NOT NULL DEFAULT '',
      items       TEXT NOT NULL DEFAULT '',
      due         TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'wait',
      note        TEXT NOT NULL DEFAULT '',
      -- 改期记录：次数 + 最初那个约定日（"2 次 · 原定 10-15"就靠这两格）
      due_changes INTEGER NOT NULL DEFAULT 0,
      due_first   TEXT NOT NULL DEFAULT '',
      created_at  TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL DEFAULT '',
      deleted     INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_restock_track_due ON restock_track(deleted, status, due);
    -- ===== 直播点单排款（2026-11-16）=====
    -- 直播下半段观众点单：老板输编号加进来，按**先填先排**展示（seq 递增）。
    -- 存**编号**不存 products.id —— 跟 live_star/live_plan 同一套口径（编号是锚点，
    -- 删商品时连带清行，挂在 deleteProduct 那条链上）。
    -- code 主键天然防重复：点过了再加 = **qty + 1**（不插第二行、不挪位置，老板要看急迫性）
    -- done = 讲完置灰，**可反悔**（再点一下还原）；删除要走卡片上的 ✕。
    CREATE TABLE IF NOT EXISTS live_order (
      code       TEXT PRIMARY KEY,
      seq        INTEGER NOT NULL DEFAULT 0,
      qty        INTEGER NOT NULL DEFAULT 1,
      done       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_live_order_seq ON live_order(seq);
    -- ===== 样品清单（2026-12-05，工具箱独立屏）=====
    -- 供应商给的样品：一行一件。图片落 <imageDir>/_样品清单/ 独立子夹，表里只存文件名
    -- （绝不落商品夹、不混进商品清单）；sort 是显示顺序，手柄拖拽排完**整表替换**重排。
    -- 整张表当一份清单用，没有"多张清单"的概念，所以不需要清单 id。
    CREATE TABLE IF NOT EXISTS sample_item (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL DEFAULT '',
      image      TEXT NOT NULL DEFAULT '',
      provided   TEXT NOT NULL DEFAULT '',
      note       TEXT NOT NULL DEFAULT '',
      sort       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_sample_item_sort ON sample_item(sort, id);
    -- ===== 商家进货单（2026-12-05，工具箱独立屏）=====
    -- 一次性发给商家的要货单草稿：一行一个商品编号，只有「需」。
    -- picked=勾选，导出只带勾选行（同一张草稿勾不同行发给不同商家）。
    -- 名称/图片不落库、按编号现查（跟 purchaseHandlers 同一口径）；整张表一份草稿，没有单 id。
    CREATE TABLE IF NOT EXISTS merchant_order_item (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      code       TEXT NOT NULL DEFAULT '',
      qty        INTEGER NOT NULL DEFAULT 0,
      note       TEXT NOT NULL DEFAULT '',
      picked     INTEGER NOT NULL DEFAULT 0,
      sort       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_merchant_order_item_sort ON merchant_order_item(sort, id);
  `);
  const settleCols = (db.prepare("PRAGMA table_info(monthly_settle)").all() as any[]).map(
    (r) => r.name,
  );
  for (const col of ["purchase_cost", "end_stock", "start_stock"]) {
    if (!settleCols.includes(col)) {
      db.exec(`ALTER TABLE monthly_settle ADD COLUMN ${col} REAL NOT NULL DEFAULT 0`);
    }
  }
  // 进货单「现场新货行」（2026-10-17）：手写名称/进价/认货照/行的种类。
  // 老库补列，老数据读出来 kind 默认 0 = 补货行，行为与以前完全一样。
  const purItemCols = (db.prepare("PRAGMA table_info(purchase_item)").all() as any[]).map(
    (r) => r.name,
  );
  if (!purItemCols.includes("name")) {
    db.exec("ALTER TABLE purchase_item ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  }
  if (!purItemCols.includes("price")) {
    db.exec("ALTER TABLE purchase_item ADD COLUMN price REAL NOT NULL DEFAULT 0");
  }
  if (!purItemCols.includes("img")) {
    db.exec("ALTER TABLE purchase_item ADD COLUMN img TEXT NOT NULL DEFAULT ''");
  }
  if (!purItemCols.includes("kind")) {
    db.exec("ALTER TABLE purchase_item ADD COLUMN kind INTEGER NOT NULL DEFAULT 0");
  }
  // 点单排款的「累计次数」（2026-11-16 下午老板要的：同一个编号再点一次就 +1）。
  // 老库（上午那版表没有 qty）补列，老行一律补成 1 —— 跟"点过一次"的事实一致。
  const liveOrderCols = (db.prepare("PRAGMA table_info(live_order)").all() as any[]).map(
    (r) => r.name,
  );
  if (liveOrderCols.length && !liveOrderCols.includes("qty")) {
    db.exec("ALTER TABLE live_order ADD COLUMN qty INTEGER NOT NULL DEFAULT 1");
    db.exec("UPDATE live_order SET qty = 1 WHERE qty < 1");
  }
  const prodCols = (db.prepare("PRAGMA table_info(products)").all() as any[]).map(
    (r) => r.name,
  );
  if (!prodCols.includes("stock_manual")) {
    db.exec("ALTER TABLE products ADD COLUMN stock_manual REAL NOT NULL DEFAULT 0");
    db.exec(`
      UPDATE products SET stock_manual = MAX(0,
        (SELECT IFNULL(SUM(s.qty), 0) FROM stock_in s WHERE s.product_id = products.id)
        - (SELECT IFNULL(SUM(r.sold_qty - r.refund_qty), 0) FROM sales_record r WHERE r.product_id = products.id)
      )
    `);
  }
  // ===== 套装（可整体移除）=====
  // 老库升级：老数据一律默认 0（都是普通商品），不用手工做任何事、也不用改库版本号。
  if (!prodCols.includes("kind")) {
    db.exec("ALTER TABLE products ADD COLUMN kind INTEGER NOT NULL DEFAULT 0");
  }
  if (isNew) {
    const ins = db.prepare(
      "INSERT OR IGNORE INTO sale_rules (grade, label, expr, tail_mode, tail_value) VALUES (@grade, @label, @expr, @tail_mode, @tail_value)",
    );
    for (const r of DEFAULT_SEED_RULES) {
      ins.run(r);
    }
    const setIns = db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)");
    setIns.run("image_dir", "");
    setIns.run("name_template", "{name}{series}{grade}{code}");
    setIns.run("stock_alert", "0");
    setIns.run("col_visible", "");
  }
  return true;
}

function core(): Database.Database {
  if (!db) {
    throw new Error("数据库尚未初始化");
  }
  return db;
}

function nowStr(): string {
  return new Date().toISOString();
}

function isValidSqliteFile(fp: string): boolean {
  try {
    const fd = fs.openSync(fp, "r");
    const buf = Buffer.alloc(16);
    try {
      fs.readSync(fd, buf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.slice(0, 16).equals(Buffer.from("SQLite format 3\0"));
  } catch {
    return false;
  }
}

function mapProduct(r: any): Product {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    category: r.category,
    series: r.series,
    grade: r.grade,
    cost_price: r.cost_price,
    sale_price: r.sale_price,
    price_manual: r.price_manual,
    purchase_link: r.purchase_link,
    status: r.status,
    remark: r.remark,
    created_at: r.created_at,
    stock_manual: Number(r.stock_manual ?? 0),
    kind: Number(r.kind ?? 0) === 1 ? 1 : 0, // ===== 套装（可整体移除）=====
  };
}

function mapSales(r: any): SalesRecord {
  return {
    id: r.id,
    product_id: r.product_id,
    date: r.date,
    sold_qty: r.sold_qty,
    refund_qty: r.refund_qty,
    cost_price: r.cost_price,
    note: r.note,
    code: r.code,
    name: r.name,
  };
}

export function getDB(): ShopDB {
  if (cached !== null) {
    return cached;
  }
  const c = core();
  // 编号排序必须数值序：补零只有 3 位，A1000（4 位）按字典序会插到 A101 前面
  // （2026-11-19 商品过千后真实踩到）。字母段排前、段内比数字，段内同号不可能（主键）。
  const productList = c.prepare(
    "SELECT * FROM products ORDER BY substr(code, 1, 1), CAST(substr(code, 2) AS INTEGER), code",
  );
  const loadProducts = (): Product[] => {
    const rows = productList.all() as any[];
    return rows.map(mapProduct);
  };
  const pInsert = c.prepare(`
    INSERT INTO products (code, name, category, series, grade, cost_price, sale_price, price_manual, purchase_link, status, remark, created_at, stock_manual, kind)
    VALUES (@code, @name, @category, @series, @grade, @cost_price, @sale_price, @price_manual, @purchase_link, @status, @remark, @created_at, @stock_manual, @kind)
  `);
  const pDelete = c.prepare("DELETE FROM products WHERE id = ?");
  const sByCode = c.prepare("SELECT * FROM products WHERE code = ?");
  const sById = c.prepare("SELECT * FROM products WHERE id = ?");
  const stockInInsert = c.prepare(`
    INSERT INTO stock_in (product_id, qty, date, remark, created_at)
    VALUES (@product_id, @qty, @date, @remark, @created_at)
  `);
  const stockInDelete = c.prepare("DELETE FROM stock_in WHERE id = ?");
  const stockInGet = c.prepare("SELECT * FROM stock_in WHERE id = ?");
  const stockAdjustStmt = c.prepare(
    "UPDATE products SET stock_manual = MAX(0, stock_manual + ?) WHERE id = ?",
  );
  const stockSetStmt = c.prepare("UPDATE products SET stock_manual = ? WHERE id = ?");
  const stockCostStmt = c.prepare("SELECT SUM(stock_manual * cost_price) AS v FROM products");
  const productSalesDel = c.prepare("DELETE FROM sales_record WHERE product_id = ?");
  const productStockDel = c.prepare("DELETE FROM stock_in WHERE product_id = ?");
  const saleById = c.prepare("SELECT * FROM sales_record WHERE id = ?");
  const stockInsList = c.prepare(`
    SELECT s.*, p.code, p.name FROM stock_in s
    JOIN products p ON p.id = s.product_id
    ORDER BY s.date DESC, s.id DESC
  `);
  const saleGroupStmt = c.prepare(`
    SELECT product_id, SUM(sold_qty) AS sold, SUM(refund_qty) AS refund FROM sales_record GROUP BY product_id
  `);
  const pFieldStmts = new Map<string, Database.Statement>();
  for (const f of [
    "code",
    "name",
    "category",
    "series",
    "grade",
    "cost_price",
    "sale_price",
    "price_manual",
    "purchase_link",
    "status",
    "remark",
  ]) {
    pFieldStmts.set(f, c.prepare(`UPDATE products SET ${f} = @value WHERE id = @id`));
  }
  const ensureAggLoaded = () => {
    if (aggCache.loaded) {
      return;
    }
    const sale = new Map<number, { sold: number; refund: number }>();
    for (const r of saleGroupStmt.all() as any[]) {
      sale.set(Number(r.product_id), {
        sold: Number(r.sold || 0),
        refund: Number(r.refund || 0),
      });
    }
    aggCache = { loaded: true, sale };
  };
  const salesInsert = c.prepare(`
    INSERT INTO sales_record (product_id, date, sold_qty, refund_qty, cost_price, note)
    VALUES (@product_id, @date, @sold_qty, @refund_qty, @cost_price, @note)
  `);
  const salesByDateProduct = c.prepare("SELECT * FROM sales_record WHERE date = ? AND product_id = ?");
  const salesUpdate = c.prepare(`
    UPDATE sales_record SET sold_qty = @sold_qty, refund_qty = @refund_qty, cost_price = @cost_price, note = @note
    WHERE date = @date AND product_id = @product_id
  `);
  const salesDateAll = c.prepare(`
    SELECT s.*, p.code, p.name FROM sales_record s
    JOIN products p ON p.id = s.product_id
    WHERE s.date = ? ORDER BY substr(p.code, 1, 1), CAST(substr(p.code, 2) AS INTEGER), p.code
  `);
  const salesAll = c.prepare(`
    SELECT s.*, p.code, p.name FROM sales_record s
    JOIN products p ON p.id = s.product_id
    ORDER BY s.date DESC, substr(p.code, 1, 1), CAST(substr(p.code, 2) AS INTEGER), p.code
  `);
  const salesRange = c.prepare(`
    SELECT s.*, p.code, p.name FROM sales_record s
    JOIN products p ON p.id = s.product_id
    WHERE s.date >= ? AND s.date <= ?
    ORDER BY s.date, substr(p.code, 1, 1), CAST(substr(p.code, 2) AS INTEGER), p.code
  `);
  const salesDel = c.prepare("DELETE FROM sales_record WHERE id = ?");
  const salesRowUpdate = c.prepare("UPDATE sales_record SET sold_qty = ?, refund_qty = ? WHERE id = ?");
  const salesRowNote = c.prepare("UPDATE sales_record SET note = ? WHERE id = ?");
  const trendMonth = c.prepare(`
    SELECT substr(date, 1, 7) AS period, SUM(sold_qty) AS sold, SUM(refund_qty) AS refund
    FROM sales_record WHERE (? IS NULL OR product_id = ?)
    GROUP BY period ORDER BY period
  `);
  const trendDay = c.prepare(`
    SELECT date AS period, SUM(sold_qty) AS sold, SUM(refund_qty) AS refund
    FROM sales_record WHERE date LIKE ? AND (? IS NULL OR product_id = ?)
    GROUP BY date ORDER BY date
  `);
  const rulesList = c.prepare("SELECT * FROM sale_rules ORDER BY grade");
  const rulesDelete = c.prepare("DELETE FROM sale_rules");
  const rulesInsert = c.prepare(`
    INSERT OR REPLACE INTO sale_rules (grade, label, expr, tail_mode, tail_value)
    VALUES (@grade, @label, @expr, @tail_mode, @tail_value)
  `);
  const monthList = c.prepare("SELECT * FROM monthly_settle ORDER BY month");
  const monthGet = c.prepare("SELECT * FROM monthly_settle WHERE month = ?");
  const monthInsert = c.prepare(`
    INSERT INTO monthly_settle (month, income_amount, extra_expense, goods_cost, sold_total, refund_total, profit, locked, purchase_cost, end_stock, start_stock, created_at, updated_at)
    VALUES (@month, @income_amount, @extra_expense, @goods_cost, @sold_total, @refund_total, @profit, @locked, @purchase_cost, @end_stock, @start_stock, @created_at, @updated_at)
  `);
  const monthUpdate = c.prepare(`
    UPDATE monthly_settle SET income_amount = @income_amount, extra_expense = @extra_expense,
      goods_cost = @goods_cost, sold_total = @sold_total, refund_total = @refund_total,
      profit = @profit, locked = @locked, purchase_cost = @purchase_cost,
      end_stock = @end_stock, start_stock = @start_stock, updated_at = @updated_at WHERE month = @month
  `);
  const monthDelete = c.prepare("DELETE FROM monthly_settle WHERE month = ?");
  const monthLock = c.prepare("UPDATE monthly_settle SET locked = ?, updated_at = ? WHERE month = ?");
  const settingGet = c.prepare("SELECT value FROM settings WHERE key = ?");
  const settingsAll = c.prepare("SELECT key, value FROM settings");
  const settingSet = c.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  const liveStarsList = c.prepare("SELECT code FROM live_star ORDER BY code");
  const liveStarsDel = c.prepare("DELETE FROM live_star");
const liveStarsIns = c.prepare("INSERT OR IGNORE INTO live_star (code, created_at) VALUES (@code, @created_at)");
  const livePlanList = c.prepare("SELECT group_no, slot_no, code FROM live_plan ORDER BY group_no, slot_no");
  const livePlanDel = c.prepare("DELETE FROM live_plan");
  const livePlanIns = c.prepare("INSERT OR REPLACE INTO live_plan (group_no, slot_no, code) VALUES (@group_no, @slot_no, @code)");
  const liveStarDelByCode = c.prepare("DELETE FROM live_star WHERE code = ?");
  const livePlanDelByCode = c.prepare("DELETE FROM live_plan WHERE code = ?");
  // ===== 直播点单排款（2026-11-16）=====
  const liveOrderList = c.prepare(
    "SELECT code, seq, qty, done, created_at FROM live_order ORDER BY seq, created_at, code",
  );
  const liveOrderMaxSeq = c.prepare("SELECT IFNULL(MAX(seq), 0) AS m FROM live_order");
  const liveOrderIns = c.prepare(
    "INSERT OR IGNORE INTO live_order (code, seq, qty, done, created_at) VALUES (@code, @seq, 1, 0, @created_at)",
  );
  // 重复加入：**只 +1，不动 seq**（先填先排的顺序是首次加入的位置）
  const liveOrderBump = c.prepare("UPDATE live_order SET qty = qty + 1 WHERE code = @code");
  // 重新输入一个**已置灰**的品 = 激活他：取消置灰、计数从 1 重新算（seq 同样不动）
  // 激活 = 取消置灰 + 计数从 1 起 + **挪到队尾**（2026-11-22 老板：激活应该排到最后，
  // 而不是在原位置复活——讲完的品再点，说明客户又要了，得跟着新一轮队伍走）。
  // seq 用子查询取 MAX+1，单条 UPDATE 原子完成，不用在外层先读再写。
  const liveOrderReactivate = c.prepare(
    "UPDATE live_order SET done = 0, qty = 1, seq = (SELECT IFNULL(MAX(seq), 0) + 1 FROM live_order) WHERE code = @code",
  );
  const liveOrderGet = c.prepare("SELECT done, qty FROM live_order WHERE code = ?");
  // 置灰就把计数归零（老板 2026-11-16 晚）；点回来还原 = 重新从 1 算
  const liveOrderSetDone = c.prepare("UPDATE live_order SET done = @done, qty = @qty WHERE code = @code");
  const liveOrderDelByCode = c.prepare("DELETE FROM live_order WHERE code = ?");
  const liveOrderClear = c.prepare("DELETE FROM live_order");
  // ===== 进货单（补货单，2026-10-15）=====
  const purchaseOrderList = c.prepare(
    "SELECT id, date, note, created_at, updated_at FROM purchase_order ORDER BY date DESC, id DESC",
  );
  const purchaseItemListAll = c.prepare(
    "SELECT order_id, sort, code, need, got, done, note, name, price, img, kind FROM purchase_item ORDER BY order_id, sort",
  );
  const purchaseOrderIns = c.prepare(
    "INSERT INTO purchase_order (date, note, created_at, updated_at) VALUES (@date, @note, @created_at, @updated_at)",
  );
  const purchaseOrderUpd = c.prepare(
    "UPDATE purchase_order SET date = @date, note = @note, updated_at = @updated_at WHERE id = @id",
  );
  const purchaseOrderDel = c.prepare("DELETE FROM purchase_order WHERE id = ?");
  const purchaseItemDel = c.prepare("DELETE FROM purchase_item WHERE order_id = ?");
  const purchaseItemIns = c.prepare(
    "INSERT OR REPLACE INTO purchase_item (order_id, sort, code, need, got, done, note, name, price, img, kind) VALUES (@order_id, @sort, @code, @need, @got, @done, @note, @name, @price, @img, @kind)",
  );
  // ===== 补货跟踪（客户订单欠货，2026-10-18）=====
  // 读的时候**直接滤掉 deleted**：软删除的行对界面来说不存在（但行还在库里，将来要恢复/翻旧账都还能翻）
  const restockList = c.prepare(
    "SELECT id, waybill, items, due, status, note, due_changes, due_first, created_at, updated_at " +
      "FROM restock_track WHERE deleted = 0 ORDER BY due ASC, id DESC",
  );
  const restockIns = c.prepare(
    "INSERT INTO restock_track (waybill, items, due, status, note, due_changes, due_first, created_at, updated_at, deleted) " +
      "VALUES (@waybill, @items, @due, @status, @note, @due_changes, @due_first, @created_at, @updated_at, 0)",
  );
  const restockUpd = c.prepare(
    "UPDATE restock_track SET waybill = @waybill, items = @items, due = @due, status = @status, " +
      "note = @note, due_changes = @due_changes, due_first = @due_first, updated_at = @updated_at " +
      "WHERE id = @id AND deleted = 0",
  );
  // 软删除：只把标记立起来。**绝不 DELETE** —— 删错了还能捞回来
  const restockSoftDel = c.prepare("UPDATE restock_track SET deleted = 1, updated_at = ? WHERE id = ? AND deleted = 0");
  // ===== 样品清单（2026-12-05）=====
  const sampleList = c.prepare(
    "SELECT id, name, image, provided, note, sort, created_at FROM sample_item ORDER BY sort, id",
  );
  const sampleClear = c.prepare("DELETE FROM sample_item");
  const sampleIns = c.prepare(
    "INSERT INTO sample_item (name, image, provided, note, sort, created_at) " +
      "VALUES (@name, @image, @provided, @note, @sort, @created_at)",
  );
  // ===== 商家进货单（2026-12-05）=====
  const merchantList = c.prepare(
    "SELECT id, code, qty, note, picked, sort, created_at FROM merchant_order_item ORDER BY sort, id",
  );
  const merchantClear = c.prepare("DELETE FROM merchant_order_item");
  const merchantIns = c.prepare(
    "INSERT INTO merchant_order_item (code, qty, note, picked, sort, created_at) " +
      "VALUES (@code, @qty, @note, @picked, @sort, @created_at)",
  );
  // ===== 套装（可整体移除）=====
  // 成员列表用编号 JOIN products 拿「当前」的名称/进价/售价/状态 —— 改了子商品，套装这边立刻是新值，
  // 不用任何同步动作。合计值同理：全靠这里现算，绝不落库（落库就会跟子商品真实值不同步）。
  const setMembersList = c.prepare(`
    SELECT i.child_code AS code, p.name AS name, p.cost_price AS cost_price,
           p.sale_price AS sale_price, p.status AS status, i.sort AS sort
    FROM set_items i
    JOIN products p ON p.code = i.child_code
    WHERE i.set_code = ?
    ORDER BY i.sort, i.child_code
  `);
  // 全部套装的汇总一次算完：画册卡片（含 N 件）和列表视图（汇总进价）共用，几百行数据是毫秒级
  const setSummaryAll = c.prepare(`
    SELECT i.set_code AS code, COUNT(*) AS cnt,
           IFNULL(SUM(p.cost_price), 0) AS sumCost,
           IFNULL(SUM(p.sale_price), 0) AS sumSale
    FROM set_items i
    JOIN products p ON p.code = i.child_code
    GROUP BY i.set_code
  `);
  const setItemsIns = c.prepare(
    "INSERT OR REPLACE INTO set_items (set_code, child_code, sort) VALUES (?, ?, ?)",
  );
  // 全部套装的成员清单：只取两列（随 getSetSummaries 下发，画册卡片显示组成用）
  const setMembersAll = c.prepare(
    "SELECT set_code, child_code FROM set_items ORDER BY set_code, sort, child_code",
  );
  const setItemsDelOne = c.prepare("DELETE FROM set_items WHERE set_code = ? AND child_code = ?");
  const setItemsDelBySet = c.prepare("DELETE FROM set_items WHERE set_code = ?");
  const setItemsDelByChild = c.prepare("DELETE FROM set_items WHERE child_code = ?");
  const setItemsOfChild = c.prepare("SELECT set_code FROM set_items WHERE child_code = ? ORDER BY set_code");
  const setMaxSort = c.prepare("SELECT IFNULL(MAX(sort), 0) AS m FROM set_items WHERE set_code = ?");
  // 改号时同步关联：改的是套装就换 set_code，改的是子商品就换 child_code。
  // 编号是这套系统的锚点，改号本来就有连带动作（renameImageFolder），关联表跟着走是同一条链上的事。
  const setItemsRenameSet = c.prepare("UPDATE set_items SET set_code = ? WHERE set_code = ?");
  const setItemsRenameChild = c.prepare("UPDATE set_items SET child_code = ? WHERE child_code = ?");
  const monthSnapshotSales = c.prepare(`
    SELECT SUM(sold_qty) AS sold, SUM(refund_qty) AS refund, SUM((sold_qty - refund_qty) * cost_price) AS cost
    FROM sales_record WHERE date LIKE ?
  `);
  // 撤销/重做：每表一条快照读 / 全清 / 回写语句，列序固定由 SNAP_TABLES 决定
  const snapStmts = SNAP_TABLES.map((t) => ({
    key: t.key,
    table: t.table,
    cols: t.cols,
    select: c.prepare(`SELECT ${t.cols.join(", ")} FROM ${t.table}`),
    del: c.prepare(`DELETE FROM ${t.table}`),
    ins: c.prepare(
      `INSERT INTO ${t.table} (${t.cols.join(", ")}) VALUES (${t.cols.map(() => "?").join(", ")})`,
    ),
  }));

  // 「销售自动扣库存」开关：关闭（"0"）后，录入/修改/删除销售记录都不再调整 stock_manual，
  // 库存只由补货入库与清点库存维护。缺省开启，与历史行为一致。
  const salesDeductsStock = (): boolean => {
    const v = String((settingGet.get("sales_deduct_stock") as any)?.value ?? "1");
    return v !== "0";
  };

  cached = {
    getProducts: loadProducts,
    getProductsWithTotals(ids?: number[]): Array<{ stockTotal: number; soldTotal: number; refundTotal: number } & Product> {
      ensureAggLoaded();
      const out: Array<{ stockTotal: number; soldTotal: number; refundTotal: number } & Product> = [];
      const rows = ids === undefined ? (productList.all() as any[]) : [];
      if (ids !== undefined) {
        for (const id of ids) {
          if (!Number.isInteger(id)) {
            continue;
          }
          const row = sById.get(id) as any;
          if (row) {
            rows.push(row);
          }
        }
      }
      for (const row of rows) {
        const p = mapProduct(row);
        const t = aggCache.sale.get(p.id);
        out.push({
          ...p,
          stockTotal: p.stock_manual,
          soldTotal: t?.sold ?? 0,
          refundTotal: t?.refund ?? 0,
        });
      }
      return out;
    },
    getProductByCode(code: string): Product | undefined {
      const r = sByCode.get(code) as any;
      return r ? mapProduct(r) : undefined;
    },
    getProductById(id: number): Product | undefined {
      const r = sById.get(id) as any;
      return r ? mapProduct(r) : undefined;
    },
    addProduct(p: Omit<Product, "id" | "created_at">): number {
      return withRetry(() => {
        // kind 兜底：调用方没传就当普通商品，别让绑定失败炸掉整条新建流程
        const info = pInsert.run({
          ...p,
          kind: Number(p.kind) === 1 ? 1 : 0,
          created_at: nowStr(),
        });
        return Number(info.lastInsertRowid);
      });
    },
    updateProductField(id, field, value) {
      const stmt = pFieldStmts.get(field);
      if (!stmt) {
        throw new Error(`不允许的字段: ${field}`);
      }
      withRetry(() => stmt.run({ value, id }));
    },
    deleteProduct(id) {
      withRetry(() => {
        const p = sById.get(id) as any;
        const code = p ? String(p.code) : "";
        const tx = c.transaction(() => {
          productSalesDel.run(id);
          productStockDel.run(id);
          pDelete.run(id);
          if (code) {
            liveStarDelByCode.run(code);
            livePlanDelByCode.run(code);
            // 点单里的行也跟着清（跟 live_plan 一个口径：编号没了，挂着它的行不再有意义）
            liveOrderDelByCode.run(code);
            // ===== 套装（可整体移除）=====
            // 两种情况都要清：它自己作为**套装**被删（整个清单没了）、
            // 或它作为**子商品**被删（从所有套装里摘掉）。
            // 硬删除不可逆，所以删除确认框里必须先把"它还挂在 T001、T002 里"列出来 —— 见 handlers。
            setItemsDelBySet.run(code);
            setItemsDelByChild.run(code);
          }
        });
        tx();
        if (aggCache.loaded) {
          aggCache.sale.delete(id);
        }
      });
    },
    getRules(): SaleRule[] {
      return (rulesList.all() as any[]).map((r) => ({
        grade: r.grade,
        label: r.label,
        expr: r.expr,
        tail_mode: r.tail_mode,
        tail_value: r.tail_value,
      }));
    },
    replaceRules(rules) {
      const tx = c.transaction(() => {
        rulesDelete.run();
        for (const r of rules) {
          rulesInsert.run(r);
        }
      });
      tx();
    },
    ensureRule(grade) {
      const g = Math.floor(Number(grade));
      if (!Number.isFinite(g) || g < 1 || g > 99) {
        return false;
      }
      const exists = (rulesList.all() as any[]).some((r) => Number(r.grade) === g);
      if (exists) {
        return false;
      }
      rulesInsert.run({
        grade: g,
        label: "等级" + g,
        expr: "cost*1.5",
        tail_mode: "p88",
        tail_value: "",
      });
      return true;
    },
    addStockIn(s) {
      const info = stockInInsert.run({ ...s, created_at: nowStr() });
      stockAdjustStmt.run(s.qty, s.product_id);
      return Number(info.lastInsertRowid);
    },
    deleteStockIn(id) {
      const r = stockInGet.get(id) as any;
      stockInDelete.run(id);
      if (r) {
        stockAdjustStmt.run(-Number(r.qty || 0), Number(r.product_id));
      }
    },
    getStockIns(): StockInRow[] {
      return (stockInsList.all() as any[]).map((r) => ({
        id: r.id,
        product_id: r.product_id,
        qty: r.qty,
        date: r.date,
        remark: r.remark,
        code: r.code,
        name: r.name,
      }));
    },
    updateStockQty(id, qty) {
      stockSetStmt.run(qty, id);
    },
    sumStockCost(): number {
      const r = stockCostStmt.get() as any;
      return Number(r?.v || 0);
    },
    getSales(date?: string): SalesRecord[] {
      const rows = (date ? salesDateAll.all(date) : salesAll.all()) as any[];
      return rows.map(mapSales);
    },
    getSalesRange(from: string, to: string): SalesRecord[] {
      return (salesRange.all(from, to) as any[]).map(mapSales);
    },
    upsertSale(r): "created" | "updated" | "skipped" {
      return withRetry(() => {
        const existing = salesByDateProduct.get(r.date, r.product_id) as any;
        const d = decideUpsert(existing, r, r.mode);
        if (d.action === "skipped") {
          return "skipped";
        }
        if (d.action === "created") {
          salesInsert.run(r);
        } else {
          salesUpdate.run({
            sold_qty: d.sold_qty,
            refund_qty: d.refund_qty,
            cost_price: r.cost_price,
            note: r.note,
            date: r.date,
            product_id: r.product_id,
          });
        }
        if (salesDeductsStock()) {
          stockAdjustStmt.run(d.stockDelta, r.product_id);
        }
        if (aggCache.loaded) {
          const t = aggCache.sale.get(r.product_id) || { sold: 0, refund: 0 };
          t.sold += d.saleDeltaSold;
          t.refund += d.saleDeltaRefund;
          aggCache.sale.set(r.product_id, t);
        }
        return d.action;
      });
    },
    updateSalesField(id, field, value) {
      const r = saleById.get(id) as any;
      if (!r) {
        return;
      }
      const pid = Number(r.product_id);
      if (field === "sold_qty" || field === "refund_qty") {
        const oldSold = Number(r.sold_qty || 0);
        const oldRefund = Number(r.refund_qty || 0);
        const newSold = field === "sold_qty" ? Number(value) : oldSold;
        const newRefund = field === "refund_qty" ? Number(value) : oldRefund;
        salesRowUpdate.run(newSold, newRefund, id);
        if (r.product_id !== undefined && salesDeductsStock()) {
          stockAdjustStmt.run(net(oldSold, oldRefund) - net(newSold, newRefund), pid);
        }
        if (aggCache.loaded) {
          const t = aggCache.sale.get(pid) || { sold: 0, refund: 0 };
          t.sold += newSold - oldSold;
          t.refund += newRefund - oldRefund;
          if (t.sold <= 0 && t.refund <= 0) {
            aggCache.sale.delete(pid);
          } else {
            aggCache.sale.set(pid, t);
          }
        }
      } else {
        salesRowNote.run(String(value ?? ""), id);
      }
      // 把这一条记录的所属商品退回给调用方，让它可以只增量刷新这一条
      return pid;
    },
    deleteSales(ids): number[] {
      const touched = new Set<number>();
      const tx = c.transaction(() => {
        for (const id of ids) {
          const r = saleById.get(id) as any;
          if (r) {
            touched.add(Number(r.product_id));
          }
          salesDel.run(id);
          if (r && salesDeductsStock()) {
            stockAdjustStmt.run(net(Number(r.sold_qty || 0), Number(r.refund_qty || 0)), Number(r.product_id));
          }
          if (r && aggCache.loaded) {
            const key = Number(r.product_id);
            const t = aggCache.sale.get(key) || { sold: 0, refund: 0 };
            t.sold -= Number(r.sold_qty || 0);
            t.refund -= Number(r.refund_qty || 0);
            if (t.sold <= 0 && t.refund <= 0) {
              aggCache.sale.delete(key);
            } else {
              aggCache.sale.set(key, t);
            }
          }
        }
      });
      tx();
      return [...touched];
    },
    salesTrend(by, month, productId): Array<{ period: string; sold: number; refund: number }> {
      const pid = productId ?? null;
      const rows =
        by === "day"
          ? (trendDay.all(`${month}%`, pid, pid) as any[])
          : (trendMonth.all(pid, pid) as any[]);
      return rows.map((r) => ({
        period: r.period,
        sold: Number(r.sold || 0),
        refund: Number(r.refund || 0),
      }));
    },
    getSettleMonths(): MonthlySettle[] {
      return (monthList.all() as any[]).map((r) => ({ ...r }));
    },
    getSettle(month): MonthlySettle | undefined {
      const r = monthGet.get(month) as any;
      return r ? { ...r } : undefined;
    },
    snapshotMonth(month): SettleSnapshot {
      const r = monthSnapshotSales.get(`${month}%`) as any;
      return {
        sold_total: Number(r?.sold || 0),
        refund_total: Number(r?.refund || 0),
        goods_cost: Number(r?.cost || 0),
      };
    },
    saveSettle(m) {
      const existing = monthGet.get(m.month) as any;
      const row = {
        ...m,
        updated_at: nowStr(),
        created_at: existing ? existing.created_at : nowStr(),
      };
      if (existing) {
        monthUpdate.run(row);
      } else {
        monthInsert.run(row);
      }
    },
    deleteSettle(month) {
      monthDelete.run(month);
    },
    setLock(month, locked) {
      monthLock.run(locked, nowStr(), month);
    },
    getSetting(key): string {
      const r = settingGet.get(key) as any;
      return r ? String(r.value) : "";
    },
    getSettingsMap(): Record<string, string> {
      const out: Record<string, string> = {};
      for (const r of settingsAll.all() as any[]) {
        out[String(r.key)] = String(r.value ?? "");
      }
      return out;
    },
    setSetting(key, value) {
      settingSet.run(key, value);
    },
    clearAggCache() {
      resetAggCache();
    },
    dataVersion(): number {
      // 必须用主连接读：PRAGMA data_version 的语义是「别的连接提交过就变」，
      // 自己通过这条连接写的不会让它变。换个独立只读连接的话自己写也会触发，
      // 每次自己改动后都白刷一遍。撞上别人提交中的排他锁会抛 SQLITE_BUSY，交给调用方跳过本轮。
      return Number(c.pragma("data_version", { simple: true }));
    },
    getLiveStars(): string[] {
      return (liveStarsList.all() as any[]).map((r) => String(r.code));
    },
    replaceLiveStars(codes) {
      withRetry(() => {
        const tx = c.transaction(() => {
          liveStarsDel.run();
          for (const code of codes) {
            if (code) {
              liveStarsIns.run({ code, created_at: nowStr() });
            }
          }
        });
        tx();
      });
    },
    getLivePlan(): LivePlanRow[] {
      return (livePlanList.all() as any[]).map((r) => ({
        group_no: Number(r.group_no),
        slot_no: Number(r.slot_no),
        code: String(r.code),
      }));
    },
    replaceLivePlan(plan) {
      withRetry(() => {
        const tx = c.transaction(() => {
          livePlanDel.run();
          for (const r of plan) {
            const g = Number(r.group_no);
            const s = Number(r.slot_no);
            if (!Number.isInteger(g) || g < 1 || !Number.isInteger(s) || s < 0 || s > 9) {
              continue;
            }
            const code = String(r.code ?? "").trim();
            if (s === 0) {
              livePlanIns.run({ group_no: g, slot_no: s, code: "" });
              continue;
            }
            if (!code) {
              continue;
            }
            livePlanIns.run({ group_no: g, slot_no: s, code });
          }
          // 最近排品更新时间（2026-11-17）：客户打开网页版看到可能是昨天排的单会误解，
          // 前端拿这个提醒「这是 M月D日 排的单」。存在 settings 表（key/value），ISO 串。
          // ⚠️ 手机端/电脑端所有排品写入都汇到本函数（保存/清空/导入），盖在这里全覆盖；
          //    撤销/重做是整库快照回退、不走这里，那种情况时间戳保持旧值（可接受）。
          settingSet.run("livePlanUpdated", nowStr());
        });
        tx();
      });
    },
    // ===== 直播点单排款（2026-11-16）=====
    listLiveOrders(): LiveOrderRow[] {
      return (liveOrderList.all() as any[]).map((r) => ({
        code: String(r.code),
        seq: Number(r.seq ?? 0),
        // ⚠️ 别写 `Number(r.qty) || 1`：qty=0（置灰归零）是**假值**，会被顶成 1 —— 栽过
        qty: r.qty === null || r.qty === undefined ? 1 : Number(r.qty),
        done: Number(r.done ?? 0) ? 1 : 0,
        created_at: String(r.created_at ?? ""),
      }));
    },
    addLiveOrder(code) {
      if (!code) {
        return { result: "bumped" as const, qty: 0 };
      }
      return withRetry(() => {
        let out: { result: "added" | "bumped" | "reactivated"; qty: number } = {
          result: "added",
          qty: 1,
        };
        const tx = c.transaction(() => {
          const m = liveOrderMaxSeq.get() as any;
          const info = liveOrderIns.run({
            code,
            seq: Number(m?.m ?? 0) + 1,
            created_at: nowStr(),
          });
          if (Number(info.changes) === 0) {
            const cur = liveOrderGet.get(code) as any;
            if (cur && Number(cur.done)) {
              // 已置灰（讲完了）又被点 → 激活他，计数从 1 重新算
              liveOrderReactivate.run({ code });
              out = { result: "reactivated", qty: 1 };
            } else {
              // 还在排队 → 只累计次数（**不碰 seq**：位置仍是第一次点的位置）
              liveOrderBump.run({ code });
              out = { result: "bumped", qty: Number(cur?.qty ?? 0) + 1 };
            }
          }
        });
        tx();
        return out;
      });
    },
    setLiveOrderDone(code, done) {
      // 置灰 = 这一轮讲完 → 计数归零；还原 = 重新排队 → 从 1 起（老板 2026-11-16 晚）
      const info = withRetry(() =>
        liveOrderSetDone.run({ code, done: done ? 1 : 0, qty: done ? 0 : 1 }),
      );
      return Number(info.changes) > 0;
    },
    delLiveOrder(code) {
      withRetry(() => liveOrderDelByCode.run(code));
    },
    clearLiveOrders() {
      withRetry(() => liveOrderClear.run());
    },
    // ===== 进货单（补货单，2026-10-15）=====
    listPurchaseOrders(): PurchaseOrderRow[] {
      const orders = purchaseOrderList.all() as any[];
      const items = purchaseItemListAll.all() as any[];
      const byOrder = new Map<number, PurchaseItemRow[]>();
      for (const it of items) {
        const oid = Number(it.order_id);
        let arr = byOrder.get(oid);
        if (!arr) {
          arr = [];
          byOrder.set(oid, arr);
        }
        arr.push({
          sort: Number(it.sort ?? 0),
          code: String(it.code ?? ""),
          need: Number(it.need ?? 0),
          got: Number(it.got ?? 0),
          done: Number(it.done ?? 0) ? 1 : 0,
          note: String(it.note ?? ""),
          name: String(it.name ?? ""),
          price: Number(it.price ?? 0) || 0,
          img: String(it.img ?? ""),
          kind: Number(it.kind ?? 0) ? 1 : 0,
        });
      }
      return orders.map((r) => ({
        id: Number(r.id),
        date: String(r.date ?? ""),
        note: String(r.note ?? ""),
        created_at: String(r.created_at ?? ""),
        updated_at: String(r.updated_at ?? ""),
        items: byOrder.get(Number(r.id)) ?? [],
      }));
    },
    savePurchaseOrder(id, date, note, items): number {
      // 整张单**一次事务提交**：共享盘上一个批量 = 一次网络提交，而不是一行一次（跟 replaceLivePlan 同理）
      return withRetry(() => {
        const now = nowStr();
        const tx = c.transaction((): number => {
          const oid = Number(id ?? 0);
          let realId = 0;
          if (Number.isInteger(oid) && oid > 0) {
            purchaseOrderUpd.run({
              id: oid,
              date: String(date ?? ""),
              note: String(note ?? ""),
              updated_at: now,
            });
            realId = oid;
          } else {
            const info = purchaseOrderIns.run({
              date: String(date ?? ""),
              note: String(note ?? ""),
              created_at: now,
              updated_at: now,
            });
            realId = Number(info.lastInsertRowid);
          }
          purchaseItemDel.run(realId);
          let s = 0;
          for (const it of items ?? []) {
            const code = String(it?.code ?? "").trim();
            const name = String(it?.name ?? "").trim();
            const kind = Number(it?.kind ?? 0) ? 1 : 0;
            // 空行直接丢，别在库里留垃圾。
            // 2026-10-17：现场新货行**可以没有编号**（名字就是它的身份），所以判空改成"编号和名字都空"。
            if (!code && !name) {
              continue;
            }
            purchaseItemIns.run({
              order_id: realId,
              sort: s,
              code,
              need: Number(it?.need ?? 0) || 0,
              got: Number(it?.got ?? 0) || 0,
              done: Number(it?.done ?? 0) ? 1 : 0,
              note: String(it?.note ?? ""),
              name,
              price: Number(it?.price ?? 0) || 0,
              img: String(it?.img ?? ""),
              kind,
            });
            s += 1;
          }
          return realId;
        });
        return tx();
      });
    },
    deletePurchaseOrder(id: number): void {
      withRetry(() => {
        const oid = Number(id);
        const tx = c.transaction(() => {
          purchaseItemDel.run(oid);
          purchaseOrderDel.run(oid);
        });
        tx();
      });
    },
    deletePurchaseOrders(ids: number[]): number {
      const list = (ids || []).map(Number).filter((x) => Number.isInteger(x) && x > 0);
      if (!list.length) return 0;
      return withRetry(() => {
        // 一个事务删完：清空整月要么全删、要么一张不动，不留半截
        const tx = c.transaction(() => {
          for (const oid of list) {
            purchaseItemDel.run(oid);
            purchaseOrderDel.run(oid);
          }
        });
        tx();
        return list.length;
      });
    },
    // ===== 补货跟踪（客户订单欠货，2026-10-18）=====
    listRestock(): RestockRow[] {
      return (restockList.all() as any[]).map((r) => ({
        id: Number(r.id),
        waybill: String(r.waybill ?? ""),
        items: String(r.items ?? ""),
        due: String(r.due ?? ""),
        // 库里存的是字符串，脏值一律当"还等着"（宁可多留一条在眼前，也别让它凭空消失）
        status: (String(r.status ?? "") === "done"
          ? "done"
          : String(r.status ?? "") === "closed"
            ? "closed"
            : "wait") as RestockStatus,
        note: String(r.note ?? ""),
        due_changes: Number(r.due_changes ?? 0) || 0,
        due_first: String(r.due_first ?? ""),
        created_at: String(r.created_at ?? ""),
        updated_at: String(r.updated_at ?? ""),
      }));
    },
    addRestock(row): number {
      return withRetry(() => {
        const now = nowStr();
        const status: RestockStatus =
          row?.status === "done" || row?.status === "closed" ? row.status : "wait";
        const info = restockIns.run({
          waybill: String(row?.waybill ?? "").trim(),
          items: String(row?.items ?? "").trim(),
          due: String(row?.due ?? "").trim(),
          status,
          note: String(row?.note ?? ""),
          due_changes: Number(row?.due_changes ?? 0) || 0,
          due_first: String(row?.due_first ?? "").trim(),
          created_at: now,
          updated_at: now,
        });
        return Number(info.lastInsertRowid);
      });
    },
    updateRestock(id, row): boolean {
      return withRetry(() => {
        const rid = Number(id);
        if (!Number.isInteger(rid) || rid <= 0) {
          return false;
        }
        const status: RestockStatus =
          row?.status === "done" || row?.status === "closed" ? row.status : "wait";
        const info = restockUpd.run({
          id: rid,
          waybill: String(row?.waybill ?? "").trim(),
          items: String(row?.items ?? "").trim(),
          due: String(row?.due ?? "").trim(),
          status,
          note: String(row?.note ?? ""),
          due_changes: Number(row?.due_changes ?? 0) || 0,
          due_first: String(row?.due_first ?? "").trim(),
          updated_at: nowStr(),
        });
        return info.changes > 0;
      });
    },
    deleteRestock(ids: number[]): number {
      // 一次事务：单条删和"清空已结束"走同一段代码，共享盘上只提交一次
      return withRetry(() => {
        const tx = c.transaction((list: number[]): number => {
          const now = nowStr();
          let n = 0;
          for (const raw of list) {
            const id = Number(raw);
            if (!Number.isInteger(id) || id <= 0) {
              continue;
            }
            n += restockSoftDel.run(now, id).changes;
          }
          return n;
        });
        return tx(ids);
      });
    },
    // ===== 样品清单（2026-12-05）=====
    listSamples(): SampleRow[] {
      return (sampleList.all() as any[]).map((r) => ({
        id: Number(r.id),
        name: String(r.name ?? ""),
        image: String(r.image ?? ""),
        provided: String(r.provided ?? ""),
        note: String(r.note ?? ""),
        sort: Number(r.sort ?? 0),
        created_at: String(r.created_at ?? ""),
      }));
    },
    replaceSamples(rows): number {
      // 整张清单替换：删光旧的 + 按前端给的顺序重插，一个事务、一次锁。
      return withRetry(() => {
        const tx = c.transaction((list: Array<Omit<SampleRow, "id" | "created_at">>): number => {
          sampleClear.run();
          const now = nowStr();
          for (let i = 0; i < list.length; i++) {
            const r = list[i];
            sampleIns.run({
              name: String(r?.name ?? ""),
              image: String(r?.image ?? ""),
              provided: String(r?.provided ?? ""),
              note: String(r?.note ?? ""),
              sort: Number.isInteger(r?.sort) ? r.sort : i,
              created_at: now,
            });
          }
          return list.length;
        });
        return tx(rows || []);
      });
    },
    // ===== 商家进货单（2026-12-05）=====
    listMerchantOrder(): MerchantOrderRow[] {
      return (merchantList.all() as any[]).map((r) => ({
        id: Number(r.id),
        code: String(r.code ?? ""),
        qty: Number(r.qty ?? 0),
        note: String(r.note ?? ""),
        picked: Number(r.picked ?? 0) ? 1 : 0,
        sort: Number(r.sort ?? 0),
        created_at: String(r.created_at ?? ""),
      }));
    },
    merchantOrderNote(): string {
      const r = settingGet.get("merchantOrderNote") as any;
      return String(r?.value ?? "");
    },
    replaceMerchantOrder(rows, note?): number {
      // 整张草稿替换：删光旧的 + 按前端给的顺序重插，一个事务、一次锁（note 传了就一起换）
      return withRetry(() => {
        const tx = c.transaction(
          (list: Array<Omit<MerchantOrderRow, "id" | "created_at">>, n?: string): number => {
            merchantClear.run();
            const now = nowStr();
            for (let i = 0; i < list.length; i++) {
              const r = list[i];
              merchantIns.run({
                code: String(r?.code ?? ""),
                qty: Number(r?.qty ?? 0) || 0,
                note: String(r?.note ?? ""),
                picked: Number(r?.picked ?? 0) ? 1 : 0,
                sort: Number.isInteger(r?.sort) ? r.sort : i,
                created_at: now,
              });
            }
            if (n !== undefined) {
              settingSet.run("merchantOrderNote", String(n ?? ""));
            }
            return list.length;
          },
        );
        return tx(rows || [], note);
      });
    },
    // ===== 套装（可整体移除）=====
    listSetMembers(setCode: string): SetMemberRow[] {      return (setMembersList.all(String(setCode)) as any[]).map((r) => ({
        code: String(r.code),
        name: String(r.name ?? ""),
        cost_price: Number(r.cost_price ?? 0),
        sale_price: Number(r.sale_price ?? 0),
        status: Number(r.status ?? 0),
        sort: Number(r.sort ?? 0),
      }));
    },
    getSetSummaries(): Record<string, SetSummary> {
      const out: Record<string, SetSummary> = {};
      for (const r of setSummaryAll.all() as any[]) {
        out[String(r.code)] = {
          count: Number(r.cnt ?? 0),
          sumCost: Number(r.sumCost ?? 0),
          sumSale: Number(r.sumSale ?? 0),
          members: [],
        };
      }
      // 子编号清单补进各套装汇总：只取两列的全表查询，随 productsLoaded 一起下发，
      // 画册套装卡片不用再为每个套装单独发一次 setMembers。
      for (const r of setMembersAll.all() as any[]) {
        const s = out[String(r.set_code)];
        if (s) {
          s.members.push(String(r.child_code));
        }
      }
      return out;
    },
    addSetMember(setCode: string, childCode: string): void {
      withRetry(() => {
        // 排序值取当前最大 +1：新加的排最后。想调顺序就是改这一列的活（现在界面上没做）
        const m = setMaxSort.get(String(setCode)) as any;
        setItemsIns.run(String(setCode), String(childCode), Number(m?.m ?? 0) + 1);
      });
    },
    removeSetMember(setCode: string, childCode: string): void {
      withRetry(() => setItemsDelOne.run(String(setCode), String(childCode)));
    },
    setsOfCode(childCode: string): string[] {
      return (setItemsOfChild.all(String(childCode)) as any[]).map((r) => String(r.set_code));
    },
    renameSetCodes(oldCode: string, newCode: string): void {
      // 两条都跑：改的可能是套装（换 set_code）、也可能是子商品（换 child_code），
      // 判断"到底哪一条命中"要多查一次库，不如两条都执行 —— 不命中的那条改 0 行，无副作用。
      withRetry(() => {
        setItemsRenameSet.run(String(newCode), String(oldCode));
        setItemsRenameChild.run(String(newCode), String(oldCode));
      });
    },
    async backupDB(destPath: string): Promise<void> {
      const c = core();
      const dir = path.dirname(destPath);
      if (dir && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      await c.backup(destPath);
    },
    restoreDB(srcPath: string, storageDir: string): void {
      const target = getDBPath();
      const src = path.resolve(srcPath);
      if (target.toLowerCase() === src.toLowerCase()) {
        throw new Error("目标文件就是当前数据库，不能自我恢复（请换一份备份文件）");
      }
      const tmp = path.join(path.dirname(target), `shop.db.restore.${Date.now()}.tmp`);
      try {
        fs.copyFileSync(src, tmp);
        if (!isValidSqliteFile(tmp)) {
          throw new Error("所选文件不是有效的 SQLite 数据库文件");
        }
        // 用只读连接确认是本工具的库（含 products 表），避免把别人的库換进来
        let probe: Database.Database | null = null;
        try {
          probe = new Database(tmp, { readonly: true });
          const row = probe.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='products'",
          ).get();
          if (!row) {
            throw new Error("所选备份不是本工具的数据库（缺少 products 表）");
          }
        } finally {
          if (probe) {
            try {
              probe.close();
            } catch {
              /* 忽略 */
            }
          }
        }
        // 关闭当前连接，清掉旧 WAL/SHM，再原子替换，避免旧 WAL 回放到新库上
        closeDB();
        for (const f of [target + "-wal", target + "-shm"]) {
          try {
            if (fs.existsSync(f)) {
              fs.rmSync(f, { force: true });
            }
          } catch {
            /* 忽略 */
          }
        }
        fs.renameSync(tmp, target);
        const ok = initDB(storageDir);
        if (!ok) {
          db = null;
          throw new Error("数据库文件已替换，但重新打开连接失败");
        }
      } catch (err) {
        if (fs.existsSync(tmp)) {
          try {
            fs.rmSync(tmp, { force: true });
          } catch {
            /* 忽略 */
          }
        }
        if (!db) {
          try {
            initDB(storageDir);
          } catch {
            /* 忽略 */
          }
        }
        throw err;
      }
    },
    runInTx<T>(fn: () => T): T {
      return c.transaction(fn)();
    },
    snapshotAll(): ShopDBSnapshot {
      const snap: ShopDBSnapshot = {};
      for (const st of snapStmts) {
        snap[st.key] = st.select.all() as any[];
      }
      return snap;
    },
    restoreAll(snap: ShopDBSnapshot): void {
      withRetry(() => {
        const tx = c.transaction(() => {
          for (const st of snapStmts) {
            st.del.run();
          }
          for (const st of snapStmts) {
            const rows = snap[st.key];
            if (!Array.isArray(rows)) {
              continue;
            }
            for (const row of rows) {
              st.ins.run(...st.cols.map((col) => row[col]));
            }
          }
        });
        tx();
        resetAggCache();
      });
    },
  };
  return cached;
}