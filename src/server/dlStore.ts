import * as crypto from "crypto";

/**
 * 批量导出的一次性下载暂存（2026-11-29）。
 *
 * 为什么不放磁盘：网页版 publicDir 是 src/webview/mobile（源码目录），往里写 zip 会污染
 * 工作区、还可能被打进 vsix；单独开一个下载目录又要管清理。内存 Map 最简单 ——
 * 浏览器拿到 key 立刻来取，取走就删，万一没来取，TTL 到了也会在下次写入时顺手清掉。
 *
 * 一次导出一个 zip，几十 MB 上下，存一份没问题；不会堆很多份（都是一次性立即取）。
 */
type DlItem = { buf: Buffer; name: string; at: number };

const store = new Map<string, DlItem>();
const TTL = 15 * 60 * 1000;

/** 存一份，回一个随机 key（浏览器拿它拼 /api/dl?key=...） */
export function putDownload(buf: Buffer, name: string): string {
  const key = crypto.randomBytes(12).toString("hex");
  store.set(key, { buf, name, at: Date.now() });
  const now = Date.now();
  for (const [k, v] of store) {
    if (now - v.at > TTL) store.delete(k);
  }
  return key;
}

/** 取一份：取走即删（一次性链接），过期也当没有 */
export function takeDownload(key: string): DlItem | null {
  const it = store.get(key);
  if (!it) return null;
  store.delete(key);
  if (Date.now() - it.at > TTL) return null;
  return it;
}
