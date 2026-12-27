import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PanelCursor, watchPanel, isChallenge } from '../apps/web/dist/panel-input.js';
import { relayTarget, relayQuestion, panelMatches, speakPanel } from '../apps/web/dist/panel.js';
import { SpeakerManager } from '../apps/web/dist/speaker-manager.js';
import { saveConfig, loadConfig } from '../apps/web/dist/config.js';

const speaker = {
  id: 'a',
  name: 'Pro',
  userId: '11',
  enabled: true,
  did: 'Pro',
  model: 'one',
  password: 'fake',
  thinkingLevel: 'default',
  voiceControl: true,
};
const panel = { ...speaker, id: 'b', name: 'Panel', did: '42', panelMode: 'relay', model: 'two' };
const config = {
  provider: 'openai',
  openai: { model: 'one', apiKey: 'mock', baseURL: 'https://example.com/v1' },
  speakers: [speaker, panel],
  prompt: { system: 'test' },
  callAIKeywords: ['请问'],
  models: ['one', 'two'],
};

test('explicit relay only with a unique same-account pair and exact prefix', () => {
  assert.equal(relayTarget(speaker, [speaker, panel]), 'b');
  for (const speakers of [
    [speaker, { ...panel, userId: '22' }],
    [speaker, panel, { ...speaker, id: 'c' }],
    [speaker, { ...panel, panelMode: 'web' }],
    [speaker, { ...panel, enabled: false }],
  ]) {
    assert.equal(relayTarget(speaker, speakers), undefined);
  }
  assert.equal(relayQuestion('中控屏回答，问题'), '问题');
  assert.equal(relayQuestion('你好中控屏回答，问题'), undefined);
  assert.equal(relayQuestion('中控屏回答'), undefined);
});

test('save and restore panel settings, reject ambiguous or malformed configurations before writing', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'panel-test-')), 'test.yaml');
  saveConfig(file, config);
  for (const invalid of [{ did: 'name' }, { panelMode: 'other' }, { userId: '22' }]) {
    assert.throws(() => saveConfig(file, { ...config, speakers: [speaker, { ...panel, ...invalid }] }));
  }
  assert.equal(loadConfig(file).speakers[1].panelMode, 'relay');
  assert.equal(loadConfig(file).speakers[0].panelMode, undefined);
});

test('reject wrong model and DID, limit speech, respect negative MIoT acknowledgement', async () => {
  let calls = 0;
  const c = {
    account: { device: { model: 'xiaomi.controller.oh4w', did: '42' } },
    doAction: async (s, a, q) => {
      calls++;
      assert.equal(s, 5);
      assert.equal(a, 3);
      assert.ok([...q].length <= 180);
      return false;
    },
  };
  assert.equal(panelMatches(c, '43'), false);
  assert.equal(await speakPanel(c, '42', '长'.repeat(400)), false);
  c.account.device.model = 'xiaomi.wifispeaker.oh2p';
  assert.equal(await speakPanel(c, '42', 'other'), false);
  assert.equal(calls, 1);
});

test('speaker overlap, duplicate and old records cannot trigger panel actions', () => {
  const now = Date.now(),
    cursor = new PanelCursor(now - 30000);
  const rec = (time, query = '请问天气') => ({ time, query });
  assert.equal(cursor.take([rec(now - 26000)], [], now), undefined);
  assert.equal(cursor.take([rec(now - 6000)], [rec(now - 5000)], now), undefined);
  assert.equal(cursor.take([rec(now - 3000)], [], now), '请问天气');
  assert.equal(cursor.take([rec(now - 3000)], [], now), undefined);
  assert.ok(isChallenge('七百三十一加二十六等于多少？'));
  assert.ok(isChallenge('731+26'));
});

test('probe needs an independent challenge, gates by keyword, stops without replaying', async () => {
  for (const mode of ['positive', 'overlap', 'empty', 'failed']) {
    const base = Date.now();
    let i = 0,
      verified = 0;
    const asks = [];
    const msg = () => ({ time: base + i * 4000, query: ['', '731加26等于多少', '随便说说', '请问测试'][i] });
    await watchPanel({
      now: () => base + i * 4000,
      wait: async () => {
        i++;
      },
      alive: () => i < 4,
      panel: async () => (mode === 'empty' ? [] : [msg()]),
      reference: async () =>
        mode === 'failed'
          ? undefined
          : mode === 'overlap'
            ? [msg()]
            : [{ time: base - 50000, query: 'other' }],
      verified: () => verified++,
      ask: (q) => asks.push(q),
      keywords: ['请问'],
    });
    assert.equal(verified, mode === 'positive' ? 1 : 0);
    assert.deepEqual(asks, mode === 'positive' ? ['请问测试'] : []);
  }
});

test('two actual child processes, simulated Xiaomi services, local OpenAI endpoint and authenticated API', async (t) => {
  const requests = [],
    logs = [];
  const mock = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const content = body.messages.at(-1).content.includes('拒绝') ? 'NO' : 'OK';
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'reply',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      }),
    );
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  t.after(() => mock.close());
  const manager = new SpeakerManager({ ttsSecretPath: '/mock', onEvent: (e) => logs.push(e.content) });
  t.after(() => manager.stop());
  const old = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = '--import=' + new URL('./fixtures/panel-register.mjs', import.meta.url).href;
  try {
    await manager.start({
      ...config,
      openai: { ...config.openai, baseURL: 'http://127.0.0.1:' + mock.address().port + '/v1' },
    });
  } finally {
    if (old == null) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = old;
  }
  for (let i = 0; i < 180 && !logs.includes('MIOT OK'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(logs.includes('MIOT OK'), JSON.stringify({ logs, status: manager.getStatuses() }));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'two');
  assert.match(requests[0].messages.at(-1).content, /地球/);
  assert.ok((await manager.askPanel('a', 'question')).error);
  Object.assign(process.env, {
    AUTH_USERNAME: 'tester',
    AUTH_PASSWORD: 'unit-test-password',
    AUTH_SECRET: 'unit-test-only-very-long-random-key-321',
    MIPAIAI_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'paiai-api-')),
  });
  const { createApp } = await import('../apps/web/dist/index.js');
  const app = createApp({ runtimeController: manager });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const route = '/api/speakers/b/panel';
  let cookie = '';
  const post = (path, body) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
      body: JSON.stringify(body),
    });
  assert.equal((await post(route, { question: 'test' })).status, 401);
  const login = await post('/api/login', { username: 'tester', password: 'unit-test-password' });
  cookie = login.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ');
  assert.equal((await post(route, { question: 'x'.repeat(501) })).status, 400);
  const ok = await post(route, { question: '你好' });
  assert.deepEqual(await ok.json(), { answer: 'OK' });
  const no = await post(route, { question: '拒绝' });
  assert.equal(no.status, 409);
  assert.equal((await no.json()).answer, 'NO');
  assert.equal(requests.length, 3);
});
