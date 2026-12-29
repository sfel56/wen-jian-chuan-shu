# 文件传输（wen-jian-chuan-shu）

一个为个人工具站准备的浏览器点对点文件传输页面。两台设备进入同一个房间后，优先通过 WebRTC 直连传输；直连失败且配置了 Cloudflare TURN 时，自动使用加密中继兜底。

它不是 DashBeam 的复刻，也不兼容 DashBeam 的票据或原生应用。目标是简单、方便自己使用。

## 功能

- 创建房间，生成房间码、分享链接和二维码
- 输入房间码加入
- 发送多个文件，显示进度、速度和预计剩余时间
- 发送文字
- 4 MB 测速
- 显示连接路径：本地直连、公网直连或 TURN 中继
- 深色 / 浅色切换
- 适配手机浏览器和 Via 的保守写法；文件保存提供普通下载链接，可长按保存

## 工作方式

- `public/` 是页面文件。
- `src/index.js` 是 Cloudflare Worker。
- Worker 只负责：
  - 提供页面
  - 用 Durable Object WebSocket 房间交换 WebRTC 连接信息
  - 在配置了 TURN 密钥时生成短期 TURN 凭据
- 文件不经过 Worker，也不保存到服务器。
- 直连成功时，文件只在两台设备之间传输。
- 走 TURN 时，Cloudflare 只转发 WebRTC 加密数据，不能读取文件内容。

## 部署到 Cloudflare Workers

这个项目使用 Workers Static Assets + Durable Objects，不是普通 Pages 静态站。

### 方法一：在 Cloudflare 控制台连接 GitHub

1. 打开 Cloudflare 控制台，进入 **Workers & Pages**。
2. 选择 **Create**，再选择从 Git 仓库导入 / 连接 GitHub。
3. 选择仓库 `sfel56/wen-jian-chuan-shu`。
4. 项目名填 `wen-jian-chuan-shu`。
5. 构建命令可以留空，或填 `npm install`。
6. 部署命令填：

   ```bash
   npx wrangler deploy
   ```

7. 部署完成后，先打开 Cloudflare 给出的 `workers.dev` 地址测试。
8. 测试正常后，在该 Worker 的 **Settings → Domains & Routes** 中添加自定义域名，例如：

   ```text
   wenjianchuanshu.sluck.cc.cd
   ```

如果控制台界面和上面文字不完全一致，以页面实际按钮为准。关键是部署命令必须是 `npx wrangler deploy`，这样 Durable Object 绑定和迁移才会一起发布。

### 方法二：本机用 Wrangler 部署

需要 Node.js 22 或更新版本。

```bash
npm install
npx wrangler login
npm run deploy
```

本地开发：

```bash
npm install
npm run dev
```

然后打开 Wrangler 输出的本地地址。测试时用两个浏览器窗口或两台设备进入同一个房间。

## 可选：配置 TURN 中继兜底

不配置 TURN 也能部署，页面会只用 STUN 尝试直连。跨网络、移动网络或严格 NAT 下，直连可能失败。

配置 Cloudflare TURN 后，直连失败时会自动走中继。

1. 在 Cloudflare 控制台进入 **Realtime → TURN Server**。
2. 创建一个 TURN key。
3. 把 key ID 和 secret 保存为 Worker secrets。不要把它们写进 GitHub 仓库，也不要发到聊天里。

```bash
npx wrangler secret put TURN_KEY_ID
npx wrangler secret put TURN_KEY_API_TOKEN
```

也可以在 Cloudflare 控制台的 Worker 设置里添加同名 secrets。

添加后重新部署一次。页面顶部的“中继兜底”应显示“已配置”。

注意：页面公开时，任何打开页面的人都可能让 Worker 生成短期 TURN 凭据，从而消耗你的 TURN 流量额度。个人使用时请留意 Cloudflare 用量；如果以后公开给很多人使用，应再加登录、限流或访问控制。

## 使用方法

1. 第一台设备打开页面，点“创建房间”。
2. 第二台设备扫二维码、打开分享链接，或输入房间码加入。
3. 等页面显示“已连接，可以发送文件”。
4. 选择文件并发送。接收方收到后点“保存文件”。
5. 也可以先点“测速 4 MB”，确认当前是直连还是中继，以及实际速度。

## 限制

- 双方必须同时在线，发送页面不能关闭。
- 手机切后台后，浏览器可能暂停或断开连接。
- 接收方先把文件放在浏览器内存里，大文件可能失败。手机上建议从小文件开始测试。
- 文件夹不能整包直接发送；可以先用文件打包工具压成 zip 再传。
- 房间链接相当于取件钥匙。任何先进入房间的人都能和创建者连接，所以不要把链接发给不相干的人。
- 对方能看到连接所需的网络候选信息，这是 WebRTC 直连的正常现象。

## 文件说明

- `public/index.html`：页面结构和样式
- `public/app.js`：WebRTC、文件分块、进度和测速逻辑
- `public/qrcode.js`：二维码生成库，MIT 许可证，版权信息保留在文件内
- `src/index.js`：Worker、房间信令和 TURN 凭据接口
- `wrangler.jsonc`：Cloudflare 部署配置
