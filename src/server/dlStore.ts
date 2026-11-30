import * as crypto from "crypto";

/**
 * 下载暂存（2026-11-29 水印包一次性链接，2026-11-30 加图片 inline 显示）。
 *
 * 为什么不放磁盘：网页版 publicDir 是 src/webview/mobile（源码目录），往里写 zip 会污染
 * 工作区、还可能被打进 vsix；单独开一个下载目录又要管清理。内存 Map 最简单 ——
 * 浏览器拿到 key 立刻来取，TTL 到了也会在下次写入时顺手清掉。
 *
 * 两种取法：
 *   · takeDownload：取走即删（水印包 zip，一次性）——旧行为不变
 *   · peekDownload：取了不删（inline 图片，供 <img> 反复显示/长按存相册，靠 TTL 清理）
 */
type DlItem = { buf: Buffer; name: string; at: number; mime?: string };

const store = new Map<string, DlItem>();
const TTL = 15 * 60 * 1000;

/** 存一份，回一个随机 key（浏览器拿它拼 /api/dl?key=...）。mime 不传 = zip */
export function putDownload(buf: Buffer, name: string, mime?: string): string {
  const key = crypto.randomBytes(12).toString("hex");
  store.set(key, { buf, name, at: Date.now(), mime });
  const now = Date.now();
  for (const [k, v] of store) {
    if (now - v.at > TTL) store.delete(k);
  }
  return key;
}

function get(key: string): DlItem | null {
  const it = store.get(key);
  if (!it) return null;
  if (Date.now() - it.at > TTL) {
    store.delete(key);
    return null;
  }
  return it;
}

/** 取走即删（一次性链接）：水印包 zip 走这条 */
export function takeDownload(key: string): DlItem | null {
  const it = get(key);
  if (!it) return null;
  store.delete(key);
  return it;
}

/** 取但不删（可重复显示）：inline 水印图走这条，靠 TTL 过期回收 */
export function peekDownload(key: string): DlItem | null {
  return get(key);
}
