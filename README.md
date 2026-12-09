# LibreChat for Dopame OS

把 [LibreChat](https://github.com/danny-avila/LibreChat)（多模型对话）打包成 Dopame OS 应用：窗口里是 LibreChat 自己的网页界面，背后是 LibreChat 自己的服务端，连同它用的搜索引擎 Meilisearch 一起装在应用里。另带一个不联网的演示模型，没有任何模型服务和密钥时也能发消息、看到流式回复。

## 原项目

- 地址：https://github.com/danny-avila/LibreChat
- 版本：v0.8.9（提交 `d4e85d22`），以 git 子模块放在 `upstream/`
- 许可证：MIT（见 `LICENSE`，原项目的许可证原文）

## 安装

前提：

- Dopame OS，带 `git`、`bun`、`acdev`。
- 本机装好并启动了 MongoDB（见下面「服务」一节，**请先看其中关于监听地址的说明**）。

步骤：

```sh
git clone https://github.com/0x00-Migration/app-librechat-seuclkzsd.git
cd app-librechat-seuclkzsd
bun install
acdev install
```

然后从应用启动器打开 **LibreChat**。

- `bun install` 会运行 `scripts/unpack.ts`，把仓库里 `prebuilt/` 下的归档解到 `vendor/` 和 `public/`。这一步不联网（归档就在仓库里，按 `prebuilt/SHA256SUMS` 校验），需要系统里有 `tar`。解开后约 700 MB。
- 不需要克隆子模块：`upstream/` 只在重新构建归档时用（`scripts/build-upstream.sh`）。
- 打开窗口后先看到“正在启动 LibreChat…”，在我们的虚拟机上约 10 秒后出现登录页。

## 改了什么

对原项目源码的改动只有一个补丁，其余都在适配层（`src/`、`public/acde-page/`、`scripts/`）。

| 改动 | 为什么 | 在哪里 |
| --- | --- | --- |
| 上传文件、生成的图片、头像的目录可由环境变量 `LIBRECHAT_DATA_DIR` 指定 | 原项目把它们写在代码旁边（`uploads/`、`client/public/images/`）；Dopame 应用不能往安装目录写 | `patches/0001-runtime-files-in-data-dir.patch` |
| 后端入口不运行 LibreChat 的代码，只负责：找到 MongoDB、启动 Meilisearch、启动演示模型服务、用同一个 Bun 启动 LibreChat 的服务端，并把页面的请求转给它 | Dopame 应用的后端是一个由 Bun 运行的入口；LibreChat 的服务端原样作为子进程运行 | `src/server.ts` |
| LibreChat 的全部配置由后端在启动时生成：密钥首次启动时随机生成并保存；站点地址为 `http://acde.local`；登录 Cookie 不带 Secure；关闭注册邮箱验证、社交登录、封禁、响应压缩；声明只有一个进程 | 页面来源是 `http://acde.local`（不是 https，带 Secure 的 Cookie 回不来）；单机单用户不需要封禁；其余是让它在本机无人值守地跑起来 | `src/server.ts` 的 `librechatEnv`，`src/settings.ts` |
| LibreChat 写文件时的当前目录、日志目录、配置文件都指到应用数据目录 | 数据只写应用数据目录 | `src/server.ts` |
| 网页界面的脚本、样式、字体、图片在安装时复制到 `public/`，随包成为应用自己的本地文件；`index.html` 仍由后端发出 | Dopame 的页面只从包内文件加载模块脚本，LibreChat 的界面是模块脚本构成的 | `scripts/unpack.ts` 的 `mirrorClient` |
| 后端发出的 `index.html` 比原版多三个标签（启动提示、等待 LibreChat 就绪、适配层的页面脚本），少一个标签（Service Worker 注册） | 窗口打开时 LibreChat 还没起来，页面要先有内容；Dopame 页面没有 Service Worker | `src/server.ts` 的 `indexHtml` |
| 转发请求时，给 User-Agent 补上浏览器内核标识 | LibreChat 拒绝它认不出是浏览器的请求（“Illegal request”），Dopame 页面的 User-Agent 它认不出 | `src/server.ts` 的 `hopHeaders` |
| 转发时去掉条件请求头，静态文件一律回 200 | Dopame 运行时把 304 当成坏响应 | `src/server.ts` |
| 登录页、注册页之间的普通链接改成页内跳转 | 在 Dopame 里整页跳转会重启应用后端，也就是重启 LibreChat，要等好几秒 | `public/acde-page/guard.js` |
| 鼠标悬停才出现的按钮（预设的固定/编辑/删除、会话的菜单、消息下方的按钮）改为一直显示 | 总管靠读页面操作，透明的、不接收点击的控件它用不了 | `public/acde-page/page.css` |
| LibreChat、Meilisearch、演示模型服务各自限定可用的处理器个数；LibreChat 的服务端关闭 JIT；Meilisearch 的索引内存限 64 MB | Dopame OS 给一个应用（页面加后端加所有子进程）一共 1 GiB 内存、256 个线程。不限的话，我们在虚拟机上发第一条消息时应用就被系统因内存超限杀掉了 | `src/server.ts` 的 `limited`、`startMeili`、`librechatEnv` |
| Meilisearch 可执行文件里的动态加载器路径在解包时改写，启动时指向系统实际的加载器；给 LibreChat 的原生模块补上系统库目录 | Dopame OS 的应用沙箱里没有 `/lib64/ld-linux-x86-64.so.2`，`libstdc++` 也不在默认搜索路径上 | `scripts/unpack.ts` 的 `patchLoader`，`src/server.ts` 的 `prepareLoader` |

没有改动的：LibreChat 的界面代码、服务端业务逻辑、数据库结构。

## 服务

### 随包带的

| 名称 | 版本 | 怎么通信 |
| --- | --- | --- |
| LibreChat 服务端 | v0.8.9，Bun 运行 | 绑 `127.0.0.1`，端口在启动时取一个空闲的；应用后端经它转发页面的请求。用 TCP 而不是套接字文件，是因为 LibreChat 要按自己的监听地址回调自己（定时触发智能体） |
| Meilisearch | v1.35.1，官方 linux-amd64 发布文件（SHA-256 记在 `scripts/build-upstream.sh`） | 只支持 TCP：绑 `127.0.0.1`，端口在启动时取空闲的，连同随机生成的主密钥一起交给 LibreChat。数据在应用数据目录的 `meili/` |
| 演示模型服务 | 本仓库的 `src/mock-llm.js`，Bun 运行 | 兼容 OpenAI 的 `/v1/chat/completions` 和 `/v1/models`；绑 `127.0.0.1`，端口由系统分配。只有 LibreChat 调用它 |

页面到应用后端走 Dopame 运行时给的套接字（`listen(3000)` 被运行时改成 `$ACDE_APP_SOCKETS/3000.sock`）；后端内部另有两个套接字文件 `http.sock`、`mongo.sock`（都在 `$ACDE_APP_SOCKETS` 下，文件名不超过 30 字节）。

关窗口时运行时结束后端的整个进程组，上面三个进程一起退出；它们都在前台运行，不脱离进程组。

### 现场安装的：MongoDB

- 版本：MongoDB 社区版 6.0 及以上。我们验证用的是 8.0.17（官方 Linux x86_64 发布包），单机模式，**不需要副本集**。
- 默认连接地址：`mongodb://127.0.0.1:27017/LibreChat`。
- 怎么改地址：连不上时应用会显示“连不上 MongoDB”的页面，页面上有地址输入框，填好点“保存并重新连接”即可（保存在应用数据目录的 `settings.json` 里）。也可以在应用没开时直接编辑该文件的 `mongoUri`。地址可以带用户名、密码和参数。
- 没装或没启动时：应用不会崩，显示上述页面，说明要装什么、启动什么，并每 1–2 秒重试；MongoDB 起来后页面自动继续，不用重开应用。

**关于监听地址（重要）。** 在我们测试用的 Dopame OS（acdes 0.2.1-ces.9）上，应用的后端运行在独立的网络环境里：它自己的 `127.0.0.1` 不是本机的 `127.0.0.1`，往外的连接都经系统代理，而系统代理拒绝回环地址（代理日志原文：`loopback, link-local and multicast are not`）；应用的 `/tmp` 也是私有的，看不到本机的 `/tmp/mongodb-27017.sock`。所以在这样的系统上，**只监听 `127.0.0.1` 的 MongoDB，应用是连不到的**；MongoDB 需要同时监听本机的一个网卡地址：

```sh
mongod --bind_ip_all ...          # 或者在 mongod.conf 里：net.bindIp: 0.0.0.0（或加上本机 IP）
```

应用不需要为此改任何设置：地址仍是默认的 `mongodb://127.0.0.1:27017/LibreChat`，后端按下面的顺序自己找：

1. 直连配置的地址（应用和本机共用网络的系统上，这一步就通）；
2. 本机的套接字文件 `/tmp/mongodb-27017.sock`；
3. 经系统代理连配置的主机；
4. 经系统代理依次连本机各网卡的地址（由页面用 `acde:network` 读出，例如 `10.0.2.15:27017`）。

第 3、4 步连通后，LibreChat 的数据库驱动连的是后端的套接字文件 `mongo.sock`，后端把每条连接经系统代理转到 MongoDB。

我们实际验证过的两种情况：MongoDB 以 `--bind_ip_all` 启动 → 走第 4 步连上，核心功能全部可用；MongoDB 只监听 `127.0.0.1` → 四步都不通，显示“连不上 MongoDB”页面（页面上写了上面这段说明和已尝试的地址）。第 1、2 步在 Dopame OS 上没有连通过，是为应用与本机共用网络的环境准备的。

## 核心功能怎么验

以下每一步都在 Dopame OS 虚拟机上实际做过。界面语言跟随系统，下面用中文界面的名称。

1. **注册登录**
   - 打开应用，登录页点“注册”→ 填姓名（至少 3 个字符）、邮箱、密码（至少 8 位）、确认密码 → 点提交按钮 → 回到登录页。
   - 填邮箱、密码 → 点“继续” → 进入对话界面，左下角是头像。
   - 关闭应用再打开 → 直接进入对话界面，不用再登录。
2. **选模型发消息，回复流式出现**
   - 点顶部的“模型选择”→ 展开 **Demo** → 选 `demo-echo`（默认已选中它）。
   - 在“消息输入”里写一句话，例如 `你好，算一下 12 + 30` → 点“发送消息”。
   - 应该看到：回复一小段一小段地出现（约 4 秒输出完），期间发送按钮变成“停止生成”；回复里有 `12 + 30 = 42` 和你发的原话。左侧“对话”列表里出现这条会话，标题取自你的第一句话。
   - `demo-fast` 是同一个演示模型，输出更快。要用真正的模型，见「已知问题」第 1 条。
3. **搜索找到之前的会话**
   - 在左侧栏顶部的“搜索消息”里输入之前消息里的词（例如 `算一下`）。
   - 应该看到：右侧显示“找到了 N 个结果”，列出含这个词的消息，每条下面有所在会话的标题，点它回到那条会话。中文、英文关键词都试过。
   - 点“清除搜索”回到会话列表。
4. **新建一个预设并用它对话**
   - 点“创建新对话”，再点顶部的“预设”→“保存为预设”→ 填预设名（例如 `我的预设`）→“保存”。
   - 再点“预设”→ 这条预设右边的“编辑”→ 在“自定义指令”里写一句（例如 `回答时请称呼我为船长`）→“保存”→ 关闭对话框。
   - 点“预设”→ 点这条预设 → 写一条消息发送。
   - 应该看到：回复里有一句“本次对话带有系统提示（预设或自定义指令）：‘回答时请称呼我为船长’”，说明预设的内容随消息到了模型。

**数据在哪里：** 账号、会话、消息、预设在 MongoDB（库名 `LibreChat`）；搜索索引、上传文件、日志、应用自己的设置和密钥在应用数据目录 `~/.local/share/acde/apps/librechat/`。安装目录里不写任何东西。

## 新功能

原项目没有、这个 Dopame 版新加的：

1. **自带的离线演示模型（Demo）**
   - 用途：原项目装好后必须先有某家模型服务的密钥才能发出第一条消息。这里模型列表里多一个 **Demo** 端点（`demo-echo`、`demo-fast`），由应用自带的本地服务应答，不联网、不要密钥：会做两个数的加减乘除、报当前时间、复述收到的内容和本次对话带的系统提示，其余不会。用来在没有模型服务的机器上确认发消息、流式回复、会话保存、搜索、预设都正常。
   - 验证：不填任何密钥，按「核心功能怎么验」第 2 条发 `算一下 12 + 30` → 回复流式出现，含 `12 + 30 = 42`。演示服务只监听应用自己的 `127.0.0.1`，应答过程不访问外网（没有在断网状态下单独测过）。

## 总管

- 总管能操作：LibreChat 的界面本身带可读的名字和角色（登录/注册表单的各输入框、“模型选择”“预设”“消息输入”“发送消息”“搜索消息”等）；我们加的启动提示和“连不上 MongoDB”页面用原生的标题、输入框、按钮并带名字；鼠标悬停才出现的按钮改成了一直显示（见「改了什么」）。**还没有让总管实际按核心清单做过一遍**，所以这里不声称它能做完。
- 总管能调用：这一版**还没有声明功能**。

## AI 工具

使用了 AI 编程助手，辅助阅读原项目与平台文档、编写适配层代码和脚本、在虚拟机上逐条验证并排查问题，以及起草本文档。

## 已知问题

1. **真正的模型服务要自己填密钥。** 模型列表里的 OpenAI、Google 沿用原项目的做法：点旁边的“设置 API 密钥”填自己的密钥后使用。这一路我们**没有验证**（没有用真实密钥测过）。这一版没有在界面里添加“自定义 OpenAI 兼容服务地址”的入口。
2. **MongoDB 只监听 127.0.0.1 时连不上**（原因和办法见「服务」一节）。
3. **整页刷新会重启 LibreChat。** 在 Dopame 里页面整页刷新会重启应用后端。LibreChat 出错页上的“刷新页面”按钮、退出登录都会触发，表现为回到“正在启动 LibreChat…”约 10 秒，然后恢复，数据不丢。
4. **首次启动较慢。** 第一次启动要建数据库索引和搜索索引，我们的虚拟机上从开窗到出现登录页约 10–20 秒。
5. **没验证的功能：** 文件上传、图片生成、语音、智能体市场、MCP、代码解释器、联网搜索、多人协作、邮件相关流程（找回密码）。这些功能的代码都随包带着，但我们只验证了核心清单的四条。
6. **内存。** 应用整体（页面 + LibreChat + Meilisearch 等）在我们的虚拟机上空闲时约 600 MB，系统上限是 1 GiB。很长的会话或同时开多个窗口没有测过。
7. 语音输入、Service Worker（离线缓存）在 Dopame 页面里不可用，相应按钮点了没有效果或不出现。

## 重新构建 prebuilt/

`prebuilt/` 里的归档是这样来的（不是安装步骤）：`git submodule update --init` 后运行 `scripts/build-upstream.sh`。它导出 `upstream/`、打上 `patches/`、按原项目 Dockerfile 的方式 `npm ci` 和 `npm run frontend`、再只装服务端用到的生产依赖，由 `scripts/assemble.sh` 留下运行需要的文件并打包；Meilisearch 从官方发布页下载并校验。需要 Node.js（`upstream/.nvmrc` 的版本）、`zstd`。
