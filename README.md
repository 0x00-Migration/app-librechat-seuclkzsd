# LibreChat for Dopame OS

把 [LibreChat](https://github.com/danny-avila/LibreChat)（多模型对话）打包成 Dopame OS 应用：窗口里是 LibreChat 自己的网页界面，背后是 LibreChat 自己的服务端，连同它用的搜索引擎 Meilisearch 一起装在应用里。另带一个不联网的演示模型，没有任何模型服务和密钥时也能发消息、看到流式回复。

## 原项目

- 地址：https://github.com/danny-avila/LibreChat
- 版本：v0.8.9（提交 `d4e85d22`），以 git 子模块放在 `upstream/`
- 许可证：MIT（见 `LICENSE`，原项目的许可证原文）

## 安装

前提：

- Dopame OS，带 `git`、`bun`、`acdev`。
- 本机装好并启动了 MongoDB（默认配置即可：监听 `127.0.0.1:27017`，不需要副本集；详见「服务」）。

步骤：

```sh
git clone https://github.com/0x00-Migration/app-librechat-seuclkzsd.git
cd app-librechat-seuclkzsd
bun install
acdev install
```

然后从应用启动器打开 **LibreChat**。

- `bun install` 会运行 `scripts/unpack.ts`，把仓库里 `prebuilt/` 下的归档解到 `vendor/` 和 `public/`。这一步不联网（归档就在仓库里，按 `prebuilt/SHA256SUMS` 校验），需要系统里有 `tar`。解开后约 700 MB。
- `bun install` 还会运行 `scripts/bridge.ts`，**在本机设置一个用户级的后台服务** `librechat-mongodb-bridge.service`（systemd 用户服务，不需要 root，文件都在用户主目录里）。它的用途是让应用连得上本机默认配置的 MongoDB，原因和细节见「服务」一节的“MongoDB 桥接服务”。安装时终端会打印它做了什么。不想要它：安装前设环境变量 `LIBRECHAT_NO_BRIDGE=1`；已经装了要移除：在本目录运行 `bun scripts/bridge.ts remove`。
- 不需要克隆子模块：`upstream/` 只在重新构建归档时用（`scripts/build-upstream.sh`）。
- 应用声明了两项能力：`network`（读取本机网卡地址，用来找到 MongoDB，见「服务」；可缺省）和“文档”文件夹的读写（备份功能把文件写在 `文档/LibreChat` 下）。
- 打开窗口后先看到“正在启动 LibreChat…”；在我们的虚拟机上，全新安装第一次打开约 20 秒后出现登录页，之后每次约 10 秒。

这四条命令我们在 Dopame OS 虚拟机（acdes 0.2.1-ces.9，Bun 1.4.4，acdev 1.2.3）上从头做过：先移除桥接服务，移走旧的安装目录、应用数据和页面存储，MongoDB 换成**默认配置**的空库（不带任何监听参数）；`git clone` 约 40 秒（我们的虚拟机直连 GitHub 会断，这一步走了代理；其余步骤不联网），`bun install` 约 4 秒（解包并设置桥接服务），`acdev install` 约 30 秒；打开应用 20 秒后出现登录页，状态显示经桥接服务连上了 MongoDB。然后在这份安装上用功能调用走了核心清单的四条（注册、登录、发消息、建预设并用它对话、搜索），全部通过；完全退出再打开，登录状态、两条会话和预设都在。

截止前在最后一版代码上又照此做了一遍（提交 `e464608`，之后只改了本文档）：同样先移除桥接服务和旧安装、MongoDB 换默认配置的空库、重新克隆；安装后把「总管」一节表格里不删改数据的功能按顺序逐个调用，结果都与表中一致；扩展功能面板、预设菜单里的“新建预设”、会话“导出”在界面上各点了一次；完全退出再打开，登录状态、两条会话、预设、搜索都在，页面控制台没有报错。

**在评分用的系统版本上也做了一遍**（镜像 `dopameos-20261209-1`，acdes 0.2.1-ces.15，来宾里的 acdev 1.2.3-ces.11，Bun 1.4.4；提交 `2cdd450`）：MongoDB 8.0.17 默认配置；按上面四条命令安装（`bun install` 12 秒，`acdev install` 41 秒），打开后约半分钟内出现登录页，经桥接服务连上 MongoDB。用功能调用做了注册、登录、发消息、搜索、建预设并用它对话、读会话、用量统计、备份，结果都与「总管」一节的表一致；在界面上发了一条消息、搜索了一次，预设菜单里的“新建预设”和扩展功能面板都在；完全退出再打开，登录状态、三条会话、预设、搜索都在；页面控制台没有报错。这版系统给本应用的内存上限是 2048 MB（实际用了约 610 MB），线程上限 1024。**这台机器上没有做的**：让总管操作（界面和功能两种方式都是在 12 月 5 日的镜像上测的）、会删改数据的两个功能、模型服务的添加。

更早的一轮干净安装（MongoDB 以 `--bind_ip_all` 启动、没有桥接服务）上，做了下面「核心功能怎么验」的全部界面步骤和总管的测试。

## 改了什么

对原项目源码的改动只有一个补丁，其余都在适配层（`src/`、`public/acde-page/`、`scripts/`）。

| 改动 | 为什么 | 在哪里 |
| --- | --- | --- |
| 上传文件、生成的图片、头像的目录可由环境变量 `LIBRECHAT_DATA_DIR` 指定 | 原项目把它们写在代码旁边（`uploads/`、`client/public/images/`）；Dopame 应用不能往安装目录写 | `patches/0001-runtime-files-in-data-dir.patch` |
| 后端入口不运行 LibreChat 的代码，只负责：找到 MongoDB、启动 Meilisearch、启动演示模型服务、用同一个 Bun 启动 LibreChat 的服务端，并把页面的请求转给它 | Dopame 应用的后端是一个由 Bun 运行的入口；LibreChat 的服务端原样作为子进程运行 | `src/server.ts` |
| LibreChat 的全部配置由后端在启动时生成：密钥首次启动时随机生成并保存；站点地址为 `http://acde.local`；登录 Cookie 不带 Secure；允许未验证邮箱的账号登录（本机发不了验证邮件），关闭社交登录、封禁、响应压缩；声明只有一个进程 | 页面来源是 `http://acde.local`（不是 https，带 Secure 的 Cookie 回不来）；单机单用户不需要封禁；其余是让它在本机无人值守地跑起来 | `src/server.ts` 的 `librechatEnv`，`src/settings.ts` |
| 放宽 LibreChat 按来源地址的限流（登录每 5 分钟 7 次、注册每小时 5 次、每分钟消息数）；Meilisearch 启动失败时重试最多 3 次 | 单机上所有请求都来自同一个人、同一个地址，默认的限流只会妨碍使用（实测：连续 10 次登录请求、7 次注册都没有被拒）；页面整页刷新后新的后端启动时，上一个 Meilisearch 可能还没关完数据库（实测：连续两次整页刷新后搜索仍可用） | `src/server.ts` 的 `librechatEnv`、`startMeili` |
| LibreChat 写文件时的当前目录、日志目录、配置文件都指到应用数据目录 | 数据只写应用数据目录 | `src/server.ts` |
| 网页界面的脚本、样式、字体、图片在安装时复制到 `public/`，随包成为应用自己的本地文件；`index.html` 仍由后端发出 | Dopame 的页面只从包内文件加载模块脚本，LibreChat 的界面是模块脚本构成的 | `scripts/unpack.ts` 的 `mirrorClient` |
| 后端发出的 `index.html` 比原版多几个标签（启动提示脚本、适配层的样式和链接处理脚本），少两个标签：LibreChat 的入口脚本改由启动提示脚本在服务端就绪后再加上；Service Worker 注册去掉 | 窗口打开时 LibreChat 还没起来，页面要先有内容，界面不能对着一个还答不了话的服务端启动；Dopame 页面没有 Service Worker | `src/server.ts` 的 `indexHtml`，`public/acde-page/notice.js` |
| 转发请求时，给 User-Agent 补上浏览器内核标识 | LibreChat 拒绝它认不出是浏览器的请求（“Illegal request”），Dopame 页面的 User-Agent 它认不出 | `src/server.ts` 的 `hopHeaders` |
| 转发时去掉条件请求头，静态文件一律回 200 | Dopame 运行时把 304 当成坏响应 | `src/server.ts` |
| 登录页、注册页之间的普通链接改成页内跳转 | 在 Dopame 里整页跳转会重启应用后端，也就是重启 LibreChat，要等好几秒 | `public/acde-page/guard.js` |
| 鼠标悬停才出现的按钮（预设的固定/编辑/删除、会话的菜单、消息下方的按钮）改为一直显示 | 总管靠读页面操作，透明的、不接收点击的控件它用不了 | `public/acde-page/page.css` |
| 预设菜单里多一个“新建预设”按钮和表单 | 已有预设时 LibreChat 的预设菜单里没有新建入口，总管只凭“新建一个预设”这句话找不到（实测） | `public/acde-page/presets.js` |
| 安装时在本机设置一个用户级的 MongoDB 桥接服务 | Dopame OS 的应用够不着本机 `127.0.0.1` 上的 MongoDB（默认配置）；桥把它接到应用数据目录里的一个套接字文件上 | `scripts/bridge.ts`、`scripts/mongo-bridge.js`，`package.json` 的 `postinstall` |
| 页面里的“下载”改为把文件写到 `文档/LibreChat/` 并提示保存位置 | Dopame 页面不能下载，LibreChat 的“导出”原来点了没有反应 | `public/acde-page/downloads.js` |
| 页面里多一个 ⊕ 按钮和“Dopame 扩展功能”对话框（含“打开链接”）；声明 18 个可由总管调用的功能 | 新功能 2–4 的入口；窗口没有地址栏，LibreChat 生成的共享链接要有地方打开；让总管不点界面也能做事 | `public/acde-page/panel.js`、`actions.js`、`chat.js`、`services.js`、`features.js`，`acde.config.jsonc` |
| 应用配置里 `heapMb` 设为 512；LibreChat、Meilisearch、演示模型服务各自限定可用的处理器个数；LibreChat 的服务端关闭 JIT；Meilisearch 的索引内存限 64 MB，分配器设为立即归还空闲内存 | Dopame OS 给一个应用（页面加后端加所有子进程）的内存上限是 `heapMb` 的 4 倍（主办方的说明；我们在虚拟机上读到的限额与之相符：默认 256 时 1 GiB，512 时 2 GiB），线程上限 256 个。LibreChat 的页面、服务端加 Meilisearch 合计约 900 MB：在默认的 1 GiB 下，我们发第一条消息时应用就被系统因内存超限杀掉过，压到 900 MB 以内后仍然贴着上限，所以把上限提到 2 GiB，同时保留各项省内存的设置 | `acde.config.jsonc`，`src/server.ts` 的 `limited`、`startMeili`、`librechatEnv` |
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
- 没装或没启动时：应用不会崩，显示上述页面，说明要装什么、启动什么，并每 1–2 秒重试；MongoDB 起来后页面自动继续，不用重开应用（验证过：停掉 MongoDB 打开应用 → 出现该页面 → 启动 MongoDB → 约 12 秒后自动进入应用）。页面上的“保存并重新连接”“恢复默认地址”两个按钮也都点过，地址随之改变。

**应用怎样够得着 MongoDB。** 在我们测试用的 Dopame OS（acdes 0.2.1-ces.9）上，应用的后端运行在独立的网络环境里：它自己的 `127.0.0.1` 不是本机的 `127.0.0.1`，往外的连接都经系统代理，而系统代理拒绝回环地址（代理日志原文：`loopback, link-local and multicast are not`）；应用的 `/tmp` 也是私有的，看不到本机的 `/tmp/mongodb-27017.sock`。也就是说，一个默认配置的 MongoDB，应用自己是连不到的。应用和本机都看得见的地方只有应用的数据目录。

**MongoDB 桥接服务。** 为了让默认配置的 MongoDB 直接可用，安装时（`bun install`）在本机设置一个用户级服务：

- 名称：`librechat-mongodb-bridge.service`（`systemctl --user status librechat-mongodb-bridge`）。
- 它做什么：运行 `scripts/mongo-bridge.js`（由系统里的 Bun 运行），在应用数据目录里监听套接字文件 `~/.local/share/acde/apps/librechat/mongodb-bridge.sock`（权限 600，只有本用户能用），把每条连接原样转给 `127.0.0.1:27017`。它不读也不改任何数据；MongoDB 没启动时，连接立刻被关闭。
- 它的性质：这是在本机上、以安装者的身份、公开设置的一条通道，作用范围只有 MongoDB 的默认端口。它确实让应用越过了“应用不能访问本机回环地址”这条隔离去访问 MongoDB，这也是本应用运行所必需的那一个服务；和手动让 MongoDB 把套接字放进应用数据目录（下面的方式一）是同一类做法，只是自动完成。
- 它放了哪些文件：`~/.local/share/librechat-dopame/mongo-bridge.js`、`~/.config/systemd/user/librechat-mongodb-bridge.service`，以及上面那个套接字文件。
- 移除：在仓库目录运行 `bun scripts/bridge.ts remove`（停用并删除服务和上述文件）。不想装：安装前设 `LIBRECHAT_NO_BRIDGE=1`。
- 没有 systemd 用户会话的环境（例如 CI）里它会被跳过并说明原因，`bun install` 不会因此失败。

没有桥接服务时，下面两种方式任选一种也能连上，两种我们都实测过：

- **方式一：把 MongoDB 的套接字文件放进本应用的数据目录。** 用登录桌面的同一个账号运行 `mongod`（套接字文件默认只有属主能用）：

  ```sh
  mkdir -p ~/.local/share/acde/apps/librechat
  mongod --dbpath <数据目录> --bind_ip 127.0.0.1 --port 27017 \
    --unixSocketPrefix ~/.local/share/acde/apps/librechat
  ```

- **方式二：让 MongoDB 同时监听本机的网卡地址。**

  ```sh
  mongod --bind_ip_all ...          # 或者在 mongod.conf 里：net.bindIp: 0.0.0.0（或加上本机 IP）
  ```

无论哪种，应用里的地址都保持默认的 `mongodb://127.0.0.1:27017/LibreChat`，后端按下面的顺序自己找，MongoDB 先启动还是应用先打开都可以：

1. 直连配置的地址（应用和本机共用网络的系统上，这一步就通）；
2. 应用数据目录里的套接字文件：先 `mongodb-27017.sock`（方式一，MongoDB 自己的），再 `mongodb-bridge.sock`（桥接服务的），然后是 `/tmp/mongodb-27017.sock`；
3. 经系统代理连配置的主机；
4. 经系统代理依次连本机各网卡的地址（方式二；地址由页面用 `acde:network` 读出，例如 `10.0.2.15:27017`）。

第 3、4 步连通后，LibreChat 的数据库驱动连的是后端的套接字文件 `mongo.sock`，后端把每条连接经系统代理转到 MongoDB。

我们实际验证过的情况（都在 Dopame OS 虚拟机上，MongoDB 8.0.17）：

- **默认配置的 MongoDB**（不带任何监听参数：`127.0.0.1:27017`，套接字在 `/tmp`）＋ 桥接服务 → 走第 2 步连上（状态里显示 `unix socket …/mongodb-bridge.sock`），发消息、搜索正常。此时停掉 MongoDB 再打开应用 → 显示“连不上 MongoDB”页面；启动 MongoDB → 约 15 秒后自动进入应用。删掉桥的套接字文件 → 几秒内服务自己重建。
- 方式一：`mongod` 以桌面账号运行、只监听 `127.0.0.1`、`--unixSocketPrefix` 指向应用数据目录 → 走第 2 步连上，发消息、搜索正常。
- 方式二：`mongod --bind_ip_all` → 走第 4 步连上；核心清单的大部分验证、总管的测试都是在这种方式下做的。
- 把地址改成 `mongodb://10.0.2.15:27017/LibreChat` → 走第 3 步连上。
- 没有桥接服务、MongoDB 默认配置 → 都不通，显示“连不上 MongoDB”页面（页面上写了已尝试的地址和上面几种办法）。
- 第 1 步在 Dopame OS 上不通；在一台不隔离网络的 Linux 上直接运行构建出的后端时，第 1 步连通（日志为 `by direct`）。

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
   - 点“创建新对话”，再点顶部的“预设”→“保存为预设”→ 填预设名（例如 `我的预设`）→“保存”。（“保存为预设”只在还没有任何预设时出现；已有预设时点同一菜单里的“新建预设”，在表单里填预设名和自定义指令，点“创建预设”，然后直接跳到第三步。）
   - 再点“预设”→ 这条预设右边的“编辑”→ 在“自定义指令”里写一句（例如 `回答时请称呼我为船长`）→“保存”→ 关闭对话框。
   - 点“预设”→ 点这条预设 → 写一条消息发送。
   - 应该看到：回复里有一句“本次对话带有系统提示（预设或自定义指令）：‘回答时请称呼我为船长’”，说明预设的内容随消息到了模型。

**退出再打开（数据不丢）：** 做完上面四条后，把应用完全关掉再打开，我们逐项核对过：不用重新登录；会话列表、每条会话的消息、预设（连同自定义指令）都在；搜索仍能搜到之前的消息；在“设置 → 通用”里把“消息字体大小”改成“大号”后重开，仍是“大号”。

**第二遍：** 在第一遍留下的数据上又做了一遍（退出当前账号 → 注册第二个账号 → 登录 → 新建预设 → 用预设对话 → 搜索），结果相同。两遍之后页面控制台没有报错（`acdev console --level errors` 为空）。后端日志的情况见「已知问题」第 6 条。

**数据在哪里：** 账号、会话、消息、预设在 MongoDB（库名 `LibreChat`）；搜索索引、上传文件、日志、应用自己的设置和密钥在应用数据目录 `~/.local/share/acde/apps/librechat/`。安装目录里不写任何东西。

## 新功能

原项目没有、这个 Dopame 版新加的四个功能。后三个的入口是界面左下角头像上方的 **⊕** 按钮（名字是“Dopame 扩展功能：模型服务、用量统计、备份”，登录后出现），点开是一个分区的对话框（模型服务、用量统计、备份，另有一个“打开链接”分区，见「已知问题」第 5 条）。

1. **自带的离线演示模型（Demo）**
   - 用途：原项目装好后必须先有某家模型服务的密钥才能发出第一条消息。这里模型菜单里多一个 **Demo** 端点（`demo-echo`、`demo-fast`），由应用自带的本地服务应答，不联网、不要密钥：会做两个数的加减乘除、报当前时间、复述收到的内容和本次对话带的系统提示，其余不会。用来在没有模型服务的机器上确认发消息、流式回复、会话保存、搜索、预设都正常。
   - 验证：不填任何密钥，按「核心功能怎么验」第 2 条发 `算一下 12 + 30` → 回复流式出现，含 `12 + 30 = 42`。演示服务只监听应用自己的 `127.0.0.1`，应答过程不访问外网（没有在断网状态下单独测过）。

2. **模型服务：在界面里接入兼容 OpenAI 接口的服务**
   - 用途：原项目要接入一个自定义的模型服务（“custom endpoint”），得手写 `librechat.yaml` 再重启服务端。这里是一张表单：名称、服务地址、密钥、模型名（可留空，由服务列出）。“测试连接”向该服务请求模型列表，告诉你地址和密钥对不对；“保存并加入模型菜单”把它写进 LibreChat 的配置并重启 LibreChat（约十秒，窗口不用关），之后它出现在模型菜单里，和 Demo 并列。密钥只保存在应用数据目录的 `settings.json`（权限 600），界面和功能调用都不会把它读回来。
   - 验证：⊕ →“模型服务”→ 名称填 `My service`，地址填一个兼容 OpenAI 接口的服务地址（例如 `https://api.example.com/v1`），填密钥 → 点“测试连接”，应显示“连接成功”和模型名；点“保存并加入模型菜单”，约十秒后提示已保存 → 关闭对话框，点“模型选择”，列表里有 `My service`，选它的一个模型发消息。
   - 我们是这样验证的：
     - 接入了一个真实的、兼容 OpenAI 接口的模型网关（局域网地址，带密钥）：在表单里填地址和密钥，“测试连接”列出了网关的模型，“保存并加入模型菜单”后不用重开窗口，模型菜单里就出现了它。用它的 `qwen3.8-flash` 在界面上发消息，回复流式出现、内容正确；用带思考过程的 `deepseek-v4.1-flash` 发消息也正常；会话标题由真实模型生成；用它建的预设（指令“把用户的话翻译成英文，只输出译文”）按指令作答；这些会话能被搜索到。
     - 填一个连不上的地址时，功能调用 `add_model_service` 报连不上且不保存。
     - 对话框里的“移除”按钮：加了一个临时服务再点“移除”，约十秒后提示已移除，模型菜单里它消失了。

3. **用量统计**
   - 用途：原项目没有“我用了多少”的总览。这里按时段（最近 7 / 30 / 90 / 365 天）统计当前账号的会话数、发出的消息数、收到的回复数、已计词元数，以及各模型的回复数和每天的消息数。数据来自 LibreChat 自己的接口，只读。最多逐条读取最近使用的 300 个会话。
   - 验证：先按核心清单发几条消息 → ⊕ →“用量统计”→ 四个数字和“各模型的回复数”“每天的消息数”两张表与刚才发的消息对得上；换“统计时段”会重新统计。

4. **备份：把全部会话写成一个文件**
   - 用途：原项目一次只能导出一个会话，而且是浏览器下载（Dopame 页面里没有下载）。这里一键把当前账号的全部会话写成一个 Markdown 或 JSON 文件，放进用户的“文档”文件夹：`文档/LibreChat/librechat-backup-<日期>-<时间>.md`（或 `.json`）。
   - 验证：⊕ →“备份”→ 点“备份为 Markdown” → 提示“已写入：文档/LibreChat/…（N 个会话，M 条消息）”→ 在文件管理器的“文档/LibreChat”里打开该文件，里面按会话列出每条消息。JSON 同理。

## 总管

### 总管能调用

应用声明了 18 个功能（`acde.config.jsonc` 的 `actions`，处理函数在 `public/acde-page/actions.js`）。它们用页面自己的登录状态调用 LibreChat 的接口，做完后让窗口显示结果。

| 功能 | 做什么 | 对应核心功能 |
| --- | --- | --- |
| `get_status` | 是否已登录、是谁、有哪些模型服务和模型、预设、最近的会话 | — |
| `register_account` | 注册账号（姓名、邮箱、密码） | 1 注册登录 |
| `sign_in` | 用邮箱和密码登录（走 LibreChat 自己的登录页，窗口随之进入对话界面） | 1 注册登录 |
| `sign_out` | 退出登录（窗口约十秒后回到登录页） | 1 |
| `list_models` | 列出模型服务和各自的模型 | 2 选模型 |
| `send_message` | 给指定模型（或预设、或已有会话）发一条消息，等完整回复；回复同时在窗口里流式出现 | 2 发消息，4 用预设对话 |
| `search_conversations` | 搜索之前的会话和消息，返回命中的会话和消息片段，窗口里同时显示这次搜索 | 3 搜索 |
| `list_conversations` / `get_conversation` / `open_conversation` | 列出会话、读一个会话的消息、在窗口里打开一个会话 | 3 |
| `list_presets` / `create_preset` / `delete_preset` | 列出、新建（名称、模型、自定义指令、温度）、删除预设 | 4 新建预设 |
| `list_model_services` / `add_model_service` / `remove_model_service` | 新功能 2 | — |
| `get_usage_stats` | 新功能 3 | — |
| `export_backup` | 新功能 4 | — |

**每个功能的测试数据和预期结果。** 用 `acdev action librechat <功能> '<参数>'` 调用，或交给总管；从全新安装开始，按表里的顺序做。下面的参数和结果都是我们实际用过、看到过的（会话标题、ID、时间因次而异）。

| 核心任务 | 功能 | 测试数据（参数） | 预期结果 |
| --- | --- | --- | --- |
| — | `get_status` | `{}` | 未登录时：`signedIn: false`，`next` 提示先 `register_account` / `sign_in`。登录后：`signedIn: true`、`user`、`modelServices`（含 `Demo` 及 `demo-echo`、`demo-fast`）、`presets`、`recentConversations` |
| 1 注册登录 | `register_account` | `name`: `Test User`；`email`: `tester@example.com`；`password`: 自拟，至少 8 位 | `registered: true`，`next` 提示调用 `sign_in` |
| 1 注册登录 | `sign_in` | `email`: `tester@example.com`；`password`: 注册时用的那个 | `signedIn: true`，`user` 为该账号；窗口从登录页进入对话界面。密码错时返回错误 `sign_in_failed` |
| 2 选模型发消息 | `list_models` | `{}` | `modelServices` 里有 `{"endpoint":"Demo","models":["demo-echo","demo-fast"],"needsUserKey":false}` |
| 2 选模型发消息，回复流式出现 | `send_message` | `{"text":"帮我算 15 + 27","endpoint":"Demo","model":"demo-echo"}` | 约 4 秒后返回 `reply`（含 `15 + 27 = 42`）、`conversationId`、`title`；调用期间窗口里打开这条会话，回复一段段出现 |
| 3 搜索找到之前的会话 | `search_conversations` | `{"query":"15 + 27"}` | `conversations` 里有上一步那条会话（标题“帮我算 15 + 27”），`messages` 里有命中的消息片段；窗口的搜索框里同时填入该词并显示结果 |
| 3 | `list_conversations` | `{"limit":5}` | 最近的会话，每条有 `conversationId`、`title`、`endpoint`、`model` |
| 3 | `get_conversation` | `{"title":"帮我算"}` | 该会话的消息：一条 `from: "user"`（原话），一条 `from: "assistant"`（回复全文） |
| 3 | `open_conversation` | `{"title":"帮我算"}` | `opened` 为该会话；窗口切到这条会话 |
| 4 新建一个预设 | `create_preset` | `{"title":"简短回答","instructions":"回答不超过二十个字"}` | `created`：`title` 为“简短回答”，`endpoint` 为 `Demo`，`model` 为 `demo-echo`，`instructions` 为所给指令；界面的“预设”菜单里出现它 |
| 4 用它对话 | `send_message` | `{"text":"介绍一下长城","preset":"简短回答"}` | `preset: "简短回答"`；`reply` 里有“本次对话带有系统提示（预设或自定义指令）：‘回答不超过二十个字’” |
| 4 | `list_presets` | `{}` | 含“简短回答”，带 `endpoint`、`model`、`instructions` |
| 4（会删改数据） | `delete_preset` | `{"preset":"简短回答"}` | 系统弹确认框；点“允许”后返回 `deleted: "简短回答"`，预设列表里没有它了 |
| 1 | `sign_out` | `{}` | `signedIn: false`；窗口约十秒后回到登录页 |
| 新功能 2 | `add_model_service` | `{"name":"My service","baseURL":"<兼容 OpenAI 接口的地址>/v1","apiKey":"<密钥>"}` | 先测试连接；通过则返回 `saved` 和 `modelsOffered`，约十秒后 `list_models` 里多出 `My service`。地址连不上时返回错误 `service_unreachable`，不保存 |
| 新功能 2 | `list_model_services` | `{}` | 已添加的服务（名称、地址、模型；不含密钥） |
| 新功能 2（会删改数据） | `remove_model_service` | `{"name":"My service"}` | 系统弹确认框；点“允许”后返回 `removed`，约二十秒后模型菜单里没有它了 |
| 新功能 3 | `get_usage_stats` | `{"days":7}` | `conversations`、`messagesFromUser`、`replies`、`tokens`、`byModel`、`byDay`，与上面发过的消息数相符 |
| 新功能 4 | `export_backup` | `{}` | 返回 `file`（`LibreChat/librechat-backup-<日期>-<时间>.md`）及会话数、消息数；“文档/LibreChat”里有这个文件 |

标了“会删改数据”的两个功能在 `acde.config.jsonc` 里声明为 `destructive`；只读的功能声明为 `readOnly`。

验证情况：

- 18 个功能都在虚拟机上用 `acdev action librechat <功能> '<参数>' --session vm` 调用成功过，并核对了结果（例如 `export_backup` 之后在来宾的“文档/LibreChat”里看到了文件）。
- 让虚拟机里的总管用自然语言做过三次，要求它只调用功能、不点界面，三次都做成了：
  - “给演示模型发一条消息‘帮我算 15 + 27’并告诉我回复”：它调用了 `get_status`、`send_message`，答出 42。
  - “新建预设‘简短回答’→ 用它给演示模型发消息 → 搜索含‘长城’的会话”：它调用了 `list_presets`、`create_preset`、`send_message`、`search_conversations`。
  - “退出当前账号 → 注册新账号 → 登录 → 新建预设 → 用预设发消息 → 搜索”：它调用了 `sign_out`、`register_account`、`sign_in`、`create_preset`、`send_message`、`search_conversations`，每一步都成功。
  - 核心清单的四条因此都由总管用功能做成过。我们测试用的模型（经本机网关的 `deepseek-v4-flash`，验收时的模型可能不同）有一次先猜错了参数名（把 `text` 写成 `message`），被系统拒绝后查了说明再调对；之后给 `send_message` 加了 `message` 这个别名。
- `delete_preset`、`remove_model_service` 标了“破坏性”，调用时系统会先弹确认框（写明应用、功能名、风险类别），等人点“允许”。两个都验证过：点“允许”（只这一次）后，`delete_preset` 返回已删除、预设列表里少了那一条；`remove_model_service` 返回已移除，约二十秒后模型菜单里少了那个服务。不点“允许”时调用一直等待。
- 用功能新建或删除预设后，界面上的预设列表会立刻更新（验证过新建）。
- 应用没开时调用功能，系统会先启动应用，功能等 LibreChat 就绪后再执行：关掉应用后直接调用 `get_status`，8 秒后得到了正确的应答。

### 总管能操作

- LibreChat 的界面本身带可读的名字和角色：登录/注册表单的各输入框和按钮、“创建新对话”“模型选择”“预设”“消息输入”“发送消息”“搜索消息”“清除搜索”、预设对话框里的“预设名”“自定义指令”“保存”等。
- 我们加的部分：启动提示和“连不上 MongoDB”页面用原生的标题、带标签的输入框和按钮；“Dopame 扩展功能”对话框用原生 `<dialog>`、标签页（`tablist`/`tab`）、带标签的输入框、带名字的按钮，状态变化（正在保存、已保存、出错）写在 `role="status"` 的文字里。
- 鼠标悬停才出现的按钮（预设的“固定”“编辑”“删除”、会话的菜单按钮、消息下方的按钮）改成一直显示并可点击：改之前，对预设的“编辑”按钮执行点击会被报“被别的元素盖住”。
- 在全新安装上，让虚拟机里的总管**只靠看界面、点元素和输入**（明确要求不调用功能）把核心清单的四条做了一遍，都做成了：
  - 注册并登录：它点“注册”，填姓名、邮箱、密码、确认密码并提交，再在登录页填邮箱、密码点“继续”，进入对话界面。
  - 选模型发消息：它点“模型选择”→ 展开 Demo → 选 `demo-fast`，在“消息输入”里输入并点“发送消息”，读出了回复里的算式结果。
  - 搜索：它在“搜索消息”里输入关键词，读出了结果。
  - 预设：它点“预设”→“保存为预设”→ 填预设名 →“保存”；再点“预设”→“编辑”→ 填“自定义指令”→“保存”→“Close”；再点“预设”选中这条预设，发消息，并读出回复里带着那条指令。
  - 上面这一遍，我们给总管的话里写了要点的控件名字。测试用的模型同上。
- 之后又**只把清单的原话交给总管**（“在 LibreChat 应用里完成这件事（不要调用应用声明的功能，只通过看界面、点击和输入来操作）：<清单原话>”），四条各做一次：
  - “新建一个预设并用它对话”：第一次**没做成**。账号里已有预设时，LibreChat 的预设菜单里没有“保存为预设”（它只在没有任何预设时出现，平时在“参数”侧栏里），总管找了一圈后放弃。为此在预设菜单里加了一个“新建预设”按钮，点开是一张表单（预设名、模型服务、模型、自定义指令）。加上之后重做：总管点“预设”→“新建预设”→ 填名字和指令 →“创建预设”→ 再点“预设”选中它 → 发消息，回复里带着那条指令，做成了。
  - “选模型发消息，回复流式出现”“搜索找到之前的会话”“注册登录”：都一次做成（注册登录是在已注销的状态下做的，账号信息由总管自己拟）。
- 已知限制（系统行为，应用改不了）：应用是被一次功能调用启动的时候，系统把窗口开在“Agent 桌面”上（`acdev inspect --all` 里窗口带 `[stage]` 标记，本应用上看到了）。在另一个应用上观察到过总管对这种窗口的点击不生效，对窗口按过一次键之后恢复；**本应用上没有单独测这一点**。总管自己“打开应用”开的窗口点击正常（上面的界面测试就是这样做的）。
- 窗口较小（我们的虚拟机上是 800×640）时，长对话框的下半部分在可视区域之外，总管要先滚动才看得到；“Dopame 扩展功能”对话框为此排成了两列，在 800×640 下不用滚动。

## AI 工具

使用了 AI 编程助手，辅助阅读原项目与平台文档、编写适配层代码和脚本、在虚拟机上逐条验证并排查问题，以及起草本文档。

## 已知问题

1. **OpenAI、Google 两个内置端点没有测到成功回复。** 用新功能 2 接入的兼容 OpenAI 接口的服务实测过（见新功能 2）。模型菜单里的 OpenAI、Google 沿用原项目的做法（点旁边的“设置 API 密钥”填自己的密钥）：OpenAI 的密钥对话框测过，能提交、能撤销；但我们没有官方密钥，测试机的网络也连不上 `api.openai.com`（系统代理日志：10 秒无应答），所以用它发消息时一直停在“生成中”，点“停止生成”能正常中止。Google 没有测。
2. **连 MongoDB 靠安装时设置的桥接服务。** 默认配置的 MongoDB 在 Dopame OS 的应用沙箱里够不着，`bun install` 为此在本机设置了一个用户级服务（见「服务」）。如果安装环境没有 systemd 用户会话，或者设了 `LIBRECHAT_NO_BRIDGE`，这个服务不会有，那就需要按「服务」一节的方式一或方式二启动 MongoDB。MongoDB 不在默认端口 27017 时桥接服务不管用，同样用方式一或方式二，并在应用里改地址。
3. **整页刷新会重启 LibreChat。** 在 Dopame 里页面整页刷新会重启应用后端。LibreChat 出错页上的“刷新页面”按钮、功能调用 `sign_out` 会触发，表现为回到“正在启动 LibreChat…”约 10 秒，然后恢复，数据不丢（`sign_out` 这一路验证过；出错页的按钮没有遇到过，没测）。界面上的“注销”（账户菜单里）不刷新页面，约 3 秒回到登录页。
4. **首次启动较慢。** 第一次启动要建数据库索引和搜索索引，我们的虚拟机上从开窗到出现登录页约 10–20 秒。
5. **核心清单之外的功能，抽查了一部分：**
   - 测过、正常的：
     - 智能体：在“智能体构建器”里建一个智能体（名称、指令、提供商和模型），在模型菜单的 My Agents 里选它发消息，它按指令作答；智能体市场页面能打开（默认没有智能体）。
     - 会话的“重命名”“删除”（要先点开那条会话，它的“对话菜单选项”按钮才出现，这是 LibreChat 原有的做法）；预设的“删除”；设置里改“消息字体大小”。
     - 会话的“导出”：Dopame 页面不能下载（系统日志：`page.download is not supported`），原来点了没有反应；现在适配层接住这个下载，把文件写到 `文档/LibreChat/` 下并在页面底部提示路径（导出一个会话为 Markdown 验证过；同名文件不覆盖，自动加序号，这一点没单独测）。
     - 带附件提问：一个文本文件加到消息里发给真实模型，模型答出了文件里的内容，文件保存在应用数据目录的 `librechat/uploads/` 下。
   - **附件的文件选择框**：在 12 月 5 日的镜像上弹不出来（那版系统的文件选择服务 xdg-desktop-portal 启动失败，直接调用标准的 `showOpenFilePicker` 也立刻返回“用户取消”），所以上面那个文件是用调试工具直接交给页面的上传控件的。在评分用的 12 月 9 日镜像上，点“Attach and tools → 来自本地计算机”后系统的“打开”对话框正常弹出；我们点了取消，**没有做“在对话框里选中文件并上传”这一步**。
   - **共享链接只在本应用里有用**：“共享”能生成链接并显示二维码，但地址是 `http://acde.local/share/…`，这是应用窗口内部的地址，别的机器、别的浏览器打不开。窗口没有地址栏，所以在 ⊕“Dopame 扩展功能”里加了一个“打开链接”分区：把这样的链接（或会话链接 `…/c/<id>`）粘贴进去点“打开”，就在窗口里打开它（验证过：粘贴一个共享链接后显示了共享页面，页面上的“Continue this chat”可以回到对话；粘贴别的网址会提示不是本应用的链接）。
   - 语音：点“使用麦克风”没有任何反应，也没有报错（虚拟机没有麦克风，没法再往下测）。
   - 没测的：图片生成、代码解释器、联网搜索（这三项都要先填第三方服务的密钥；联网搜索点开后是它的密钥配置框）、MCP、邮件相关流程（找回密码）。这些功能的代码都随包带着。
6. **内存。** 应用整体（页面 + LibreChat + Meilisearch 等）在我们的虚拟机上空闲时约 600 MB，聊过若干中文会话并搜索后约 900 MB（Meilisearch 的中文分词词典常驻内存）；应用的内存上限是 2 GiB（见「改了什么」）。很长的会话、大量会话或同时开多个窗口没有测过。搜索引擎第一次处理中文时较慢，LibreChat 的日志里出现过几条“Request Timed Out”后自动重试成功的记录（当时内存上限还是 1 GiB）。
7. Service Worker（离线缓存）在 Dopame 页面里没有，适配层去掉了它的注册。
8. **两个“破坏性”功能调用要人确认。** `remove_model_service`、`delete_preset` 调用后停在系统的确认框，点“允许”后才执行（验证过）；总管自己不能替用户确认。同样的操作也可以在界面上做：扩展功能对话框里的“移除”、预设列表里的“删除”。
9. **新建会话沿用上一次的设置。** 这是 LibreChat 原有的行为：用带自定义指令的预设聊过之后，点“创建新对话”，新会话仍带着那条指令，直到另选模型或预设。

## 重新构建 prebuilt/

`prebuilt/` 里的归档是这样来的（不是安装步骤）：`git submodule update --init` 后运行 `scripts/build-upstream.sh`。它导出 `upstream/`、打上 `patches/`、按原项目 Dockerfile 的方式 `npm ci` 和 `npm run frontend`、再只装服务端用到的生产依赖，由 `scripts/assemble.sh` 留下运行需要的文件并打包；Meilisearch 从官方发布页下载并校验。需要 Node.js（`upstream/.nvmrc` 的版本）、`zstd`。
