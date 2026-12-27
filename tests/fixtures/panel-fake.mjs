export class MiNA {}
export async function getMIoT({ did }) {
  if (did !== '42') return;
  return {
    account: { device: { model: 'xiaomi.controller.oh4w', did } },
    async doAction(s, a, q) {
      if (s !== 5 || a !== 3 || !q) throw Error('Incorrect playback action');
      console.log('MIOT ' + q);
      return q !== 'NO';
    },
  };
}
export const MiGPT = {
  async start(config) {
    if (config.speaker.did !== 'Pro') throw Error('OH4W must not start the speaker engine');
    setTimeout(() => config.onMessage(this, { text: '中控屏回答，地球是什么形状？' }), 2000);
    await new Promise(() => {});
  },
  async stop() {},
};
