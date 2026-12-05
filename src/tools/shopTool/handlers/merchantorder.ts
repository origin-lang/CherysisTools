// ===== 商家进货单（2026-12-05，工具箱独立屏）=====
// 一次性发给商家的要货单草稿：**不是真实进货**，只保留「需」，没有拿/差。
// 勾选哪几行，导出长图就带哪几行 —— 同一张草稿勾不同的行发给不同的商家（老板拍板）。
//
// ⭐ 2026-12-05 晚老板改版：**界面照抄进货**（手机端行结构复用 purchase.css）、
//    **导出只留长图**（前端 canvas 现画，见 mobile/merchantorder.js 的 exportImage）
//    ——「不需要导出 excel」。所以这边只剩草稿的存取三条消息，没有 Excel 出口了
//    （曾有过 merchantOrderExportB64，已随改版删掉，别加回）。
//
// 口径：
//   · 名称/图片**不落库**，按编号现查（跟 purchaseHandlers 同一口径）—— 改了商品，长图里立刻是新值
//   · 编号必须是商品库里有的（前端 change 时拦下），空行不落库（前端 save 时已滤掉）
//   · 单张草稿（merchant_order_item 一张表，没有单 id），整表替换保存
//
// 想整体摘掉：删本文件 + index.ts 注册行 + WRITE_ACTIONS 两条，
// 再删 db.ts 里带「商家进货单」标记的建表/接口/预编译/实现，
// 以及手机端 merchantorder.js/.css + index.html 里那一屏 + toolkit.js 那张卡。
import { Handler, HandlerCtx } from "./types.js";

export function merchantOrderHandlers(h: HandlerCtx): Record<string, Handler> {
  const { db, log, post } = h;

  /** 把当前草稿推给前端（进屏、每次改动之后）。echo=保存回声号，发起端用来忽略自己的广播 */
  const postList = (echo?: number) => {
    post({
      type: "merchantOrderState",
      rows: db.listMerchantOrder(),
      note: db.merchantOrderNote(),
      echo: Number(echo) || 0,
    });
  };

  return {
    /** 读整张草稿 */
    merchantOrderList() {
      postList();
    },

    /**
     * 整张草稿替换（加行/删行/改需改备注/勾选/输编号/整单备注，全走这一条）。
     * 前端把当前**所有**非空行按顺序发来，后端一个事务删旧插新（整单备注随单存取）。
     */
    merchantOrderSave(msg) {
      const raw = (msg && msg.rows) || [];
      if (!Array.isArray(raw)) {
        return;
      }
      const rows = raw.map((r: any, i: number) => ({
        code: String(r?.code ?? "").trim(),
        qty: Number(r?.qty ?? 0) || 0,
        note: String(r?.note ?? "").trim(),
        picked: Number(r?.picked ?? 0) ? 1 : 0,
        sort: Number.isInteger(r?.sort) ? r.sort : i,
      }));
      const n = db.replaceMerchantOrder(rows, String(msg?.note ?? ""));
      log(`🛒商家进货单已保存：${n} 行`);
      post({ type: "merchantOrderSaved", count: n });
      // 带回声号广播：别的页面收到直接重画，发起端按 saveSeq 忽略（跟样品做货单同一套）
      postList(Number(msg?.saveSeq) || 0);
    },

    /** 一键清空（前端已二次确认）：事务清表，整单备注也跟着清。图片在商品夹里，不动商品库 */
    merchantOrderClear(msg?: any) {
      const removed = db.replaceMerchantOrder([], "");
      log(`🧹商家进货单已清空（${removed} 行）`);
      post({ type: "merchantOrderSaved", count: 0 });
      postList(Number(msg?.saveSeq) || 0);
    },
  };
}
