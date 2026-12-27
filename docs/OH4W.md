# 小爱中控版 · OH4W

本分支以 mi-paiai v0.10.0 为基础，适配 `xiaomi.controller.oh4w`。原生音箱仍使用 MiGPT-Next。从米家列表能查到 OH4W 而从 MiNA 音箱列表查不到时，原版在开始读取对话前即退出。本版让 OH4W 单独通过 MIoT 初始化，验证完整型号和数字 DID 后方可调用播放文本动作。它不依赖中控屏也出现在 MiNA 列表中。

## 独立试用

在安装了 Docker Compose v2 和 OpenSSL 的主机上执行。用一个全新目录，避免复用上游配置。下列命令用于首次部署。当前目录下已有 `panel-data` 时不要重新生成密码。

```sh
git clone https://github.com/liuchuzhang/mi-paiai.git xiaoai-panel
cd xiaoai-panel
sh scripts/init-panel.sh
docker compose up -d --build
```

访问部署主机的 `36593` 端口，使用账号 `admin` 登录。在主机终端执行 `cat panel-data/secrets/auth_password` 查看初始密码，不要把密码粘贴到日志、聊天或 GitHub。控制台仅限可信内网。构建使用本仓库的 Dockerfile。原版的 36592 端口、容器及数据目录均不需要修改。

- **只试中控屏**。在「AI 服务」填写大模型接口并测试。在「音箱管理」选择「OH4W 中控屏 · 网页提问」，填写中控屏的米家数字 DID、小米 ID 和登录凭证，选择模型，保存并启动。名称只用于显示。网页提问会发给配置的模型，米家通过 `[5, 3]` 接收文本。超过 180 个字符只播报摘要前段，网页保留完整回答。接收确认不能证明实际出声。
- **用 Pro 提问**。先停止旧版对同一台 Pro 的接管，避免重复处理。把 Pro 设置为「小爱音箱 · 原生对话」，把同账号的中控屏设为「网页提问和音箱转问」。每个账号限一个启用的中控屏，转问还须有一台且仅一台启用的原生音箱。保存启动后，向 Pro 说「小爱同学，中控屏回答，为什么天空是蓝色的」。前缀匹配的转问交给中控屏的独立模型处理，其余对话走原音箱逻辑。小米自带回答可能仍然响起。
- **切回旧版**。在中控版目录执行 `docker compose down`，保留 `panel-data`。如果旧版曾停用，再从旧版控制台启动。两个版本的登录 Cookie 名称互相独立。

## 中控屏麦克风实验

需要同账号的一台原生音箱作对照。点击中控屏卡片的「检测麦克风 / 停止试用」，确认后在 45 秒内只对中控屏说「小爱同学，七百三十一加二十六等于多少」。不要让 Pro 同时听到。

程序在原生音箱进程里使用当前账号的 MiNA 会话，按 OH4W 和米家 DID 读取近期对话，并与对照音箱的记录比较。测试句本身不通过检测流程发送给 AI。读不到新记录、两边收到相同测试句或对照不可用时，不启用转发。识别来自时间和文本的比较，不能保证所有固件都能区分设备。

通过后试用 30 分钟，只有以「对话行为」中配置的关键词开头的中控屏新问题才会发给模型并由中控屏播报。请避免讨论敏感内容。再次点击同一按钮可提前停止，重启或保存时也会终止。实际环境里已有 OH4W 查询返回空列表的情况。若检测失败，网页和音箱转问依旧可用，调整 TTS 参数不会补上缺失的语音输入。

## 代码与测试

- [panel.ts](../apps/web/src/panel.ts) 校验型号、路由和播报动作。[panel-input.ts](../apps/web/src/panel-input.ts) 处理测试句、时间窗口和重复记录。
- [speaker-manager.ts](../apps/web/src/speaker-manager.ts) 负责跨进程请求和超时。[speaker-worker.ts](../apps/web/src/speaker-worker.ts) 独立管理中控屏的登录、模型上下文和米家播报。
- 已登录网页调用 `POST /api/speakers/:id/panel`。问题字段为 `question`，最长 500 字符。麦克风实验由 `probe: true` 触发。请求沿用原有身份验证、同源校验与限流。
- 使用 Node.js 20.19+ 和 pnpm 9.15.9。在仓库根目录运行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm test` 和 `pnpm privacy-check`。模拟集成测试使用两个真实子进程、本地模型服务与模拟小米接口，无须真实账号。
- [MIoT 设备规格](https://home.miot-spec.com/spec/xiaomi.controller.oh4w) · [上游 MiNA 客户端](https://github.com/idootop/migpt-next/blob/main/packages/miot/src/mi/mina.ts)

本分支没有内置任何家庭的设备 ID、地址或登录凭证。旧版多语言文档保留作原版功能参考。
