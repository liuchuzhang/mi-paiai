import { MiNA } from '@mi-gpt/miot';

type RecordItem = { time: number; query: string };
type Read = () => Promise<RecordItem[] | undefined>;
const normalize = (q: string) => q.replace(/[，。？！、,.?!\s]/gu, '');
const epoch = (t: number) => (t < 1e11 ? t * 1000 : t);
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function isChallenge(q: string) {
  return /^(小爱同学)?(731|七百三十一)(加|\+)(26|二十六)(等于多少|是多少)?$/u.test(normalize(q));
}

// Use a separate timestamp cursor for the panel. Never consume the reference
// speaker's questions and never replay records already seen before activation.
export class PanelCursor {
  constructor(private since: number) {}
  take(records: RecordItem[], reference: RecordItem[], now: number): string | undefined {
    const item = records
      .filter((x) => x?.query && Number.isFinite(x.time))
      .sort((a, b) => b.time - a.time)[0];
    if (!item) return;
    const t = epoch(item.time);
    if (t <= this.since || t > now + 5000) return;
    this.since = t;
    if (
      now - t > 18000 ||
      reference.some(
        (x) =>
          x?.query &&
          (epoch(x.time) === t ||
            (Math.abs(epoch(x.time) - t) < 30000 && normalize(x.query) === normalize(item.query))),
      )
    )
      return;
    return item.query.trim();
  }
}

export async function watchPanel(options: {
  panel: Read;
  reference: Read;
  alive: () => boolean;
  verified: () => void;
  ask: (text: string) => void;
  keywords: string[];
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}): Promise<string> {
  const now = options.now || Date.now;
  const wait = options.wait || delay;
  const start = now();
  const cursor = new PanelCursor(start);
  let end = start + 45000;
  let verified = false;
  let failures = 0;
  while (options.alive() && now() < end) {
    await wait(4000);
    if (!options.alive() || now() > end) break;
    const records = await options.panel().catch(() => undefined);
    if (Array.isArray(records) && records.length === 0) {
      if (verified) return '中控屏不再返回记录，试用已停止';
      failures = 0;
      continue;
    }
    const ref = await options.reference().catch(() => undefined);
    if (!Array.isArray(records) || !Array.isArray(ref) || !ref.length) {
      if (++failures >= 2) return '小爱对话接口未返回有效数据，已停止检测';
      continue;
    }
    failures = 0;
    if (!options.alive() || now() > end) break;
    const text = cursor.take(records, ref, now());
    if (!text) continue;
    if (!verified) {
      if (!isChallenge(text)) continue;
      verified = true;
      end = now() + 30 * 60 * 1000;
      options.verified();
    } else if (!isChallenge(text) && options.keywords.some((k) => k.trim() && text.startsWith(k))) {
      options.ask(text);
    }
  }
  return verified ? '本次中控屏麦克风试用已结束' : '未检测到中控屏独立上报的测试句，仍可使用网页或音箱转问';
}

export function panelReaders(source: MiNA, did: string) {
  if (!source?.account?.device || !/^\d+$/.test(did)) throw new Error('请核对对照音箱和中控屏 DID');
  const device = { deviceId: did, hardware: 'OH4W' } as MiNA['account']['device'];
  const candidate = new MiNA({ ...source.account, device });
  const read =
    (client: MiNA): Read =>
    async () =>
      (await client.getConversations({ limit: 5 }))?.records;
  return { panel: read(candidate), reference: read(source) };
}
