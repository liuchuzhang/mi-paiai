import { MiGPT, type MiGPTConfig } from '@mi-gpt/next';
import { ChatBot } from '@mi-gpt/chat';
import { randomUUID } from 'node:crypto';
import { getMIoT, type MIoT } from '@mi-gpt/miot';
import { panelMatches, relayQuestion, speakPanel } from './panel.js';
import { panelReaders, watchPanel } from './panel-input.js';
import type { SpeakerConfig, ThinkingLevel } from './config.js';
import { handleVoiceCommand } from './voice-control.js';
import { applyOpenAISelection } from './runtime-selection.js';
import { sanitizeSecretText } from './sanitize.js';

interface WorkerInput {
  relayTo?: string;
  speaker: SpeakerConfig;
  openai: { model: string; baseURL: string; apiKey: string };
  prompt: { system: string };
  callAIKeywords: string[];
  models: string[];
  ttsCommand?: [number, number];
  tts?: {
    provider?: 'volcano';
    volcano?: { appId: string; accessToken: string };
    defaultSpeaker?: string;
  };
  publicURL?: string;
  ttsSecretPath: string;
}

interface WorkerEvent {
  type: 'state' | 'log' | 'selection';
  speakerId: string;
  state?: 'starting' | 'running' | 'stopped' | 'error';
  error?: string;
  logType?: 'user' | 'ai' | 'system';
  content?: string;
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

interface VoiceEngine {
  speaker: {
    play(options: { text?: string; url?: string }): Promise<boolean>;
    abortXiaoAI(): Promise<boolean>;
  };
  MiOT: { doAction(...args: unknown[]): Promise<unknown> };
}

let input: WorkerInput | undefined;
// A normal shutdown must bypass the startup error handler installed by main().
const exitWorker = process.exit.bind(process);
let panel: MIoT | undefined;
let busy = false;
let stopping = false;
let activeProbe = '';

async function probePanel(requestId: string, id: string, did: string) {
  const done = (error?: string, answer?: string) =>
    process.send?.({ type: 'panel-result', requestId, error, answer });
  if (!input || input.speaker.panelMode || !MiGPT.MiNA) return void done('请先启动对照音箱');
  if (activeProbe) {
    activeProbe = '';
    return void done(undefined, '已停止本次麦克风试用');
  }
  activeProbe = requestId;
  let verified = false;
  try {
    const result = await watchPanel({
      ...panelReaders(MiGPT.MiNA, did),
      alive: () => !stopping && activeProbe === requestId,
      keywords: input.callAIKeywords,
      verified: () => {
        verified = true;
        done(undefined, '检测到独立测试句，接下来 30 分钟仅转发以唤醒关键词开头的问题。再次点检测可停止。');
      },
      ask: (question) => process.send?.({ type: 'panel-relay', question, verifiedId: id, did }),
    });
    if (!verified) done(result);
    else sendLog('system', result);
  } catch {
    if (!verified) done('麦克风验证未完成');
    else sendLog('system', '中控屏麦克风试用中断');
  } finally {
    if (activeProbe === requestId) activeProbe = '';
  }
}

async function startPanel(payload: WorkerInput): Promise<void> {
  const { userId, password, passToken, did, id } = payload.speaker;
  try {
    if (!/^\d+$/.test(did)) throw new Error();
    const client = await getMIoT({ userId, password, passToken, did });
    if (!panelMatches(client, did) || stopping) throw new Error();
    ChatBot.init({ openai: payload.openai, prompt: payload.prompt });
    applySelection();
    panel = client;
    sendLog('system', 'OH4W 米家播报已就绪，未接入中控屏麦克风。');
    send({ type: 'state', speakerId: id, state: 'running' });
  } catch {
    send({ type: 'state', speakerId: id, state: 'error', error: '米家连接失败，请核对账号及 OH4W 数字 DID' });
  }
}

async function answerPanel(requestId: string, question: string): Promise<void> {
  const done = (error?: string, answer?: string) =>
    process.send?.({ type: 'panel-result', requestId, error, answer });
  if (!panel || !input?.speaker.panelMode || stopping) return void done('中控屏尚未就绪');
  if (busy) return void done('中控屏正在处理上一条问题');
  if (!question?.trim() || question.length > 500) return void done('请输入 1 到 500 个字符');
  busy = true;
  try {
    const answer = await ChatBot.chat({
      id: randomUUID(),
      text: question,
      timestamp: Date.now(),
      sender: 'user',
    });
    if (!answer?.trim()) return void done('AI 没有返回有效文本');
    if (stopping) return void done('服务已停止');
    const ok = await speakPanel(panel, input.speaker.did, answer).catch(() => false);
    sendLog('ai', '中控屏回答：' + answer);
    done(ok ? undefined : 'AI 已回答，但米家未确认播报', answer);
  } catch {
    done('中控屏 AI 请求失败');
  } finally {
    busy = false;
  }
}
let runtime = {
  model: '',
  models: [] as string[],
  thinkingLevel: 'default' as ThinkingLevel,
  voiceControl: true,
};

function sanitize(value: string): string {
  return sanitizeSecretText(value);
}

function send(event: WorkerEvent): void {
  if (process.send) process.send(event);
}

function isStartupNoise(value: string): boolean {
  // Upstream prints a large ASCII banner on boot; keep it out of the conversation log.
  const looksLikeBanner = value.includes('$') && (value.includes('|__') || value.includes('___'));
  return looksLikeBanner;
}

function sendLog(type: 'user' | 'ai' | 'system', content: string): void {
  if (!input) return;
  const clean = sanitize(content);
  if (!clean.trim() || isStartupNoise(clean)) return;
  send({ type: 'log', speakerId: input.speaker.id, logType: type, content: clean });
}

for (const level of ['log', 'warn', 'error'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    original(...args);
    sendLog('system', args.map((value) => String(value)).join(' '));
  };
}

function applySelection(): void {
  applyOpenAISelection(runtime);
}

async function speakReply(engine: VoiceEngine, text: string): Promise<void> {
  if (!input) return;
  const useCustomTTS = input.tts?.provider === 'volcano' && input.publicURL;
  if (useCustomTTS && input.publicURL) {
    const speaker = input.tts?.defaultSpeaker || 'zh_female_daimengchuanmei_moon_bigtts';
    const ttsUrlObject = new URL(input.publicURL + input.ttsSecretPath + '/tts/tts.mp3');
    ttsUrlObject.searchParams.set('speaker', speaker);
    ttsUrlObject.searchParams.set('text', text);
    await engine.speaker.play({ url: ttsUrlObject.toString() });
    return;
  }
  if (input.ttsCommand) {
    await engine.MiOT.doAction(input.ttsCommand[0], input.ttsCommand[1], text);
    return;
  }
  await engine.speaker.play({ text });
}

async function onMessage(
  engine: VoiceEngine,
  msg: { id: string; text: string; timestamp: number; sender: 'user' },
): Promise<{ handled?: boolean } | undefined> {
  if (!input) return undefined;
  const question = input.relayTo && relayQuestion(msg.text);
  if (question) {
    process.send?.({ type: 'panel-relay', question });
    return { handled: true };
  }
  sendLog('user', `🎤 ${input.speaker.name}：${msg.text}`);
  const command = handleVoiceCommand(msg.text, {
    enabled: runtime.voiceControl,
    model: runtime.model,
    models: runtime.models,
    thinkingLevel: runtime.thinkingLevel,
  });
  if (command.handled) {
    if (command.model) runtime.model = command.model;
    if (command.thinkingLevel) runtime.thinkingLevel = command.thinkingLevel;
    if (command.model || command.thinkingLevel) {
      applySelection();
      send({
        type: 'selection',
        speakerId: input.speaker.id,
        model: runtime.model,
        thinkingLevel: runtime.thinkingLevel,
      });
    }
    const reply = command.reply || '指令已执行';
    sendLog('system', command.log || reply);
    await engine.speaker.abortXiaoAI();
    await speakReply(engine, reply);
    return { handled: true };
  }

  if (!input.callAIKeywords.some((keyword) => msg.text.startsWith(keyword))) return undefined;

  try {
    applySelection();
    await engine.speaker.abortXiaoAI();
    const text = await ChatBot.chat(msg);
    if (!text) return { handled: true };
    sendLog('ai', `🤖 ${input.speaker.name}：${text}`);
    await speakReply(engine, text);
    return { handled: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendLog('system', `❌ AI 请求失败：${message}`);
    return { handled: true };
  }
}

async function main(payload: WorkerInput): Promise<void> {
  input = payload;
  runtime = {
    model: payload.speaker.model,
    models: payload.models.length ? payload.models : [payload.speaker.model],
    thinkingLevel: payload.speaker.thinkingLevel,
    voiceControl: payload.speaker.voiceControl,
  };

  if (payload.speaker.panelMode) return startPanel(payload);
  const originalExit = process.exit;
  process.exit = ((_code?: string | number | null) => {
    process.exit = originalExit;
    throw new Error(`音箱 ${payload.speaker.name} 初始化失败：请检查小米账号、passToken 和设备名称`);
  }) as typeof process.exit;

  send({ type: 'state', speakerId: payload.speaker.id, state: 'starting' });
  const config: MiGPTConfig = {
    speaker: {
      userId: payload.speaker.userId,
      password: payload.speaker.password,
      passToken: payload.speaker.passToken,
      did: payload.speaker.did,
    },
    openai: payload.openai,
    prompt: payload.prompt,
    callAIKeywords: payload.callAIKeywords,
    onMessage,
  } as MiGPTConfig;

  let readinessTimer: NodeJS.Timeout | undefined;
  try {
    const running = MiGPT.start(config);
    readinessTimer = setTimeout(() => {
      send({ type: 'state', speakerId: payload.speaker.id, state: 'running' });
    }, 1500);
    await running;
    if (readinessTimer) clearTimeout(readinessTimer);
    send({ type: 'state', speakerId: payload.speaker.id, state: 'stopped' });
  } catch (error) {
    if (readinessTimer) clearTimeout(readinessTimer);
    send({
      type: 'state',
      speakerId: payload.speaker.id,
      state: 'error',
      error: sanitize(error instanceof Error ? error.message : String(error)),
    });
  } finally {
    process.exit = originalExit;
  }
}

process.on(
  'message',
  (message: {
    type?: string;
    payload?: WorkerInput;
    requestId?: string;
    question?: string;
    did?: string;
    id?: string;
  }) => {
    if (message?.type === 'panel-probe' && message.requestId && message.did && message.id) {
      void probePanel(message.requestId, message.id, message.did);
      return;
    }
    if (message?.type === 'panel-ask' && message.requestId && message.question) {
      void answerPanel(message.requestId, message.question);
      return;
    }
    if (message?.type === 'init' && message.payload) {
      if (process.env.MIPAIAI_WORKER_TEST_MODE === '1') {
        input = message.payload;
        send({ type: 'state', speakerId: input.speaker.id, state: 'running' });
        sendLog('system', 'TEST_CWD=' + process.cwd());
        if (input.ttsCommand) {
          sendLog('system', 'TEST_TTS_CMD=' + input.ttsCommand.join(','));
        }
        return;
      }
      void main(message.payload);
      return;
    }
    if (message?.type === 'stop') {
      stopping = true;
      if (input?.speaker.panelMode) {
        ChatBot.dispose();
        process.exit(0);
      }
      void MiGPT.stop().finally(() => exitWorker(0));
    }
  },
);

process.on('uncaughtException', (error) => {
  send({
    type: 'state',
    speakerId: input?.speaker.id || 'unknown',
    state: 'error',
    error: sanitize(error.message),
  });
});
process.on('unhandledRejection', (reason) => {
  send({
    type: 'state',
    speakerId: input?.speaker.id || 'unknown',
    state: 'error',
    error: sanitize(String(reason)),
  });
});
