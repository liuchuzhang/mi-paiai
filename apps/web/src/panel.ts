import type { SpeakerConfig } from './config.js';
import type { MIoT } from '@mi-gpt/miot';

export function relayTarget(source: SpeakerConfig, all: SpeakerConfig[]): string | undefined {
  if (!source.enabled || source.panelMode || !source.userId) return;
  const active = all.filter((x) => x.enabled && x.userId === source.userId);
  const panels = active.filter((x) => x.panelMode === 'relay');
  // Require an unambiguous one-to-one route. Never guess a target.
  if (panels.length === 1 && active.filter((x) => !x.panelMode).length === 1) return panels[0].id;
}

export function relayQuestion(text: string): string | undefined {
  const match = text.trim().match(/^中控屏回答[，,。！!：:\s]*(.+)$/u);
  return match?.[1].trim() || undefined;
}

export function panelMatches(client: MIoT | undefined, did: string): boolean {
  const device = client?.account?.device;
  return /^\d+$/.test(did) && device?.model === 'xiaomi.controller.oh4w' && String(device.did) === did;
}

export async function speakPanel(client: MIoT, did: string, text: string): Promise<boolean> {
  if (!panelMatches(client, did) || !text.trim()) return false;
  const chars = Array.from(text.trim());
  const spoken = chars.length > 180 ? chars.slice(0, 160).join('') + '。完整回答请看控制台。' : text.trim();
  return client.doAction(5, 3, spoken);
}
