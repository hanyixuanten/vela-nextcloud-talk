# 设计说明

## 1. 屏幕与安全区

圆屏（Xiaomi Watch S3/S4/S4 Sport）和矩形屏（REDMI Watch 5）分别构建，共用 480 的设计宽度。下文的裁切推导针对圆屏；矩形屏不受圆形弦宽约束，使用更宽的内容区及矩形键盘。打包方式见 [CI 说明](ci.md)。

圆形表盘（480×480，半径 240）上，某一 y 高度处的可用宽度：

```
half_width(y) = sqrt(240² - (y - 240)²)
```

取几个关键值：

| y | 可用宽度 | 用途 |
| --- | --- | --- |
| 30 | ≈ 230 | 贴顶区域，几乎放不下东西 |
| 70 | ≈ 340 | 聊天页标题栏起点（栏宽 70% = 336） |
| 110 | ≈ 387 | 会话卡片第一行起点（卡片 82% = 394，边缘仅轻微入弧） |
| 240 | 480 | 屏中，最宽 |
| 380 | ≈ 402 | 输入条 / 底部按钮的可用起点 |
| 436 | ≈ 277 | 底部按钮实际所在高度（≤ 56% 宽才完整可见） |

界面按百分比布局（`common/styles/theme.css` 只给令牌，宽度由各页决定），所以每个贴边元素都必须先算弦宽再定宽度：

1. **顶部不放导航。** 聊天页标题栏 `margin-top: 70px`、宽 70%；会话页头部留出 112px 才让卡片进入 82% 宽度。
2. **底部要窄。** 会话页底部两个胶囊合计 52%，聊天输入条 50%，配置页按钮 56%——它们都在 y≈436 的 277px 弦内。
3. **中部可以宽。** 消息气泡与卡片 82% 位于 y ∈ [110, 380]，弦宽 ≥ 387，完整可见。

滚动列表允许在极上/极下被裁掉一点：那是可滚动内容的自然结果，不属于固定元素。

## 2. 输入法占用与双状态

输入法组件在 `screentype: "circle"` 下固定占 `480×321`：

```
+--------------------------------+  y=0
|  可用 159px                    |
+--------------------------------+  y=159
|  InputMethod 480×321           |
|                                |
+--------------------------------+  y=480
```

159px 塞不下「标题栏 + 消息列表 + 输入框」，所以聊天页做成两个互斥状态，靠 `editing` 切换：

```
        tap 输入条                    tap 取消 / 发送成功
  ┌──────────────┐  ────────────────>  ┌──────────────┐
  │ 消息列表态    │                     │ 输入态        │
  │ title + list │  <────────────────  │ 草稿 + 按钮   │
  └──────────────┘      tap 输入条      └──────────────┘
```

输入态高度预算（150px，贴近键盘顶部对齐）：

| 元素 | 高度 |
| --- | --- |
| 会话名 / 引用摘要 | 约 22 / 36 |
| 草稿预览（最多显示末尾 60 字） | ≤ 2 行 ≈ 56 |
| 取消 / 发送按钮 | 46 |
| 间距 | 12 + 6 |

### 键盘是绝对定位的

`@components/InputMethod` 的根节点是 `position: absolute; left: 0; bottom: 0`，**完全不参与布局**。因此任何要贴在键盘上方的页面都必须自己留出键盘高度：

- 登录页（`pages/login`）把两个状态分别包进 `if` 容器（`layout` / `edit-panel`），`edit-panel` 末尾放一个与键盘等高的 `.keyboard-gap` 占位（圆屏 321；矩形 283 = 255 键盘 + 28 候选行），「下一个 / 完成」就落在占位上方。
- 状态切换必须用 `if` 而不是 `show`：`show` 只是不可见，节点仍占布局高度。两个状态同时占位时，按钮会被推到键盘下面，整页也因此变成可滚动。
- `.app-page` 统一 `overflow: hidden`：整页不允许滚动，列表一律用自己的 `<scroll>`。
- 两个状态容器都是 `height: 100%` 的列布局，其中 `flex: 1` 的子块吸收剩余高度，所以两者之和恒等于 1 屏，不会溢出。

聊天页犯过同一条错误，而且症状更彻底：`main`（消息列表态）和 `editor`（输入态）都用 `show`，连同两条 `show` 切换的输入条（一条可见、一条隐藏）一起参与布局——

| 块 | 圆屏高度 |
| --- | --- |
| 标题栏（70 上边距 + 72 高 + 6 下边距） | 148 |
| 两条输入条（8 + 58 + 40，各一条） | 212 |
| 输入态（隐藏但仍占位） | 150 |
| 合计 | 510 > 480 |

`flex: 1` 的消息列表因此解析成 0 高，整块只剩一条横缝。改成 `if` 后列表拿到 480 − 148 − 106 = 226px。聊天页模板里已经没有 `show`，登录页的键盘占位与两态互斥同样由 `if` 保证，两者都由 `tests/layout.test.mjs` 守护。

草稿预览按实际像素宽度取**最后两条视觉行**（`tailRows()`，超过时只在第一行前加 `…`），避免长消息挤占输入区域并保证正在输入的内容可见（见 §16.4）。长按服务端标为可回复的消息后，页面仅保存目标 ID 和 48 个 UTF-16 代码单元以内的单行摘要（另加省略号），不额外获取原消息。发送失败保留草稿和引用；成功后清除。

## 3. 消息顺序与游标

列表按 **ID 升序**展示（最新消息在最下方），每次拉取条数由设置 `pageSize` 决定（默认 12，可选 8/12/16/24，见 §16.3），窗口至少保留 16 条且随 `pageSize` 增大。正文截到 2000 个 UTF-16 代码单元以内（另加省略号），作者名截到 48；不常驻原始 OCS 对象、附件数据或图片。这是常驻显示数据的限制，不是完整 JSON 响应和原生渲染的峰值内存保证。

- 列表底部点「加载更早消息」，使用历史方向的 `X-Chat-Last-Given`（缺失时取最小 ID）。短页不代表结束，`304` 或游标不再前进才隐藏入口。
- 浏览历史时暂停向前轮询，窗口满后移出较新的行，仍可继续翻页。点「返回最新消息」重新获取最近一页并恢复轮询。历史载入不写已读。
- 新消息轮询有独立游标，发送成功只在界面插入新行，不移动轮询游标，以免跳过尚未拉到的消息。合并时按 ID 去重。

## 4. 状态机

```
app.ux onCreate
   └─ store.load() → api.configure()

pages/splash（路由入口）onShow
   └─ store.load() → network.checkNetwork(settings)
        ├─ 离线 → replace('/offline')  ──重试──> 回到 pages/splash（重新探测）
        └─ 在线 → ├─ 未配置 → replace('/setup')
                   └─ 已配置 → replace('/')   （pages/index 会话列表）

pages/index onShow
   └─ 未配置 → replace('/setup')
      已配置 → refresh()：账号模式 listConversations()，公开模式 publicRoom()
        （**没有**「是否通过网络门」的检查：跨 bundle 读不到那个值，一读就弹回 splash）

pages/login  ──「账号」标签──> api.getCurrentUser()
             ├─ ok   → store.save → replace('/')
             └─ fail → 留在本页，显示错误
             ──「公开聊天室」标签──> api.joinPublicRoom()
             ├─ ok   → store.save（含 roomName/roomActorId/sessionCookies）→ replace('/')
             └─ fail → 留在本页，显示 join 自己的错误（密码错 / 房间不开放）

pages/login  ──submit──> api.getCurrentUser()
                          ├─ ok   → store.save → replace('/')
                          └─ fail → 留在本页，显示错误

pages/index  ──tap 会话──> state.activeRoom + shared.pendingRoom → nav.navigate(pages/chat, {token, name})
                          nav.navigate = 30ms 后只发一次 push(params)，不再重试

pages/chat   onInit  → 取 token：router params → shared.pendingRoom → state.activeRoom
             onShow  → 首次拉最近一页；之后恢复轮询（历史模式除外）
             onHide / onDestroy → 停止定时器
             tap 加载更早 → 向后翻页、暂停轮询
             tap 返回最新 → 重取最近一页、恢复轮询
             send ok → 清草稿、插入消息并尽快轮询
```

轮询用 `setTimeout` 递归而不是 `setInterval`：`setInterval` 在网络慢的时候会堆积请求，递归可以保证上一次请求回来后再排下一次。

## 5. 存储结构

`@system.storage` 只能存字符串，所以全部 JSON 序列化。聊天页不落盘消息或翻页游标；保留的旧版 `nctalk.markers` 存储辅助函数当前不在聊天流程中使用。

```jsonc
// nctalk.settings
{
  "mode": "account",          // account | public
  "baseUrl": "https://cloud.example.com",
  "user": "alice",            // 账号模式
  "appPassword": "xxxxx-xxxxx-xxxxx-xxxxx-xxxxx",
  "displayName": "Alice",
  "roomToken": "abc123",      // 公开模式
  "roomPassword": "",
  "roomDisplayName": "小明",
  "roomName": "公开群",        // 上次 join 到的房间标题，仅用于显示
  "roomActorId": "9f2c…",     // sha1(sessionId)，聊天页判断「我发的」
  "sessionCookies": "spreed-session=…; spreed-guest-id=…",
  "keyboardType": "QWERTY",   // QWERTY | T9
  "pageSize": 12              // 8 | 12 | 16 | 24（默认 12，非法值归一化为 12）
}

// nctalk.markers
{ "a1b2c3d4": 12345 }         // token -> 最后已读消息 id
```

`normalize()` 在读取和写入时都会 trim 并去掉 `baseUrl` 的尾斜杠，避免出现 `https://host//ocs/v2.php`。

`parseJson()` 对损坏数据回退到默认值而不是抛异常：storage 是用户数据，宁可重置也不能白屏。

写入失败的错误信息必须自带原因。Vela 文档写 `fail(data, code)`，但实际固件并不统一：有的传单个 `{ data, code }` 对象，有的只传一个字符串，有的什么都不传。早期实现只读第二个参数，于是所有非标准形状都会变成 `storage write failed, code=undefined`——既没有错误码也没有原因，等于没有信息。`storageFailure()` 现在兼容四种形状，缺失错误码时写 `code=unknown`（绝不输出 `undefined`），并把平台文案放进 message、附上 `key=` 和待写入字符数（配额/单键长度限制是最常见的失败原因）。`storageCode` / `storageDetail` 单独挂在 Error 上，调用方不必解析字符串。

## 6. 安全模型

| 项 | 现状 | 说明 |
| --- | --- | --- |
| 凭证类型 | 应用密码 | 不用账号密码；丢失设备只需吊销单条应用密码 |
| 传输 | 强制 HTTPS | 客户端拒绝 HTTP；请求里不做证书 pinning，仍依赖系统 TLS 校验 |
| 本地存储 | 明文 | **Vela 没有 keystore API**，`@system.storage` 是应用沙箱内的普通存储，root 或提权后可见；清除本地账号后应在 Nextcloud 吊销应用密码 |
| 密码回显 | 掩码为 `•` | 输入态也只显示掩码（房间密码同样处理） |
| 访客会话 | 会话 cookie 明文存盘 | 与账号同一个沙箱；cookie 只在有效期内有用，换房间时会被清掉，没有账号权限可用 |
| 房间密码 | 明文存盘 | 与账号密码同因：Vela 没有 keystore；它只保护「进这个房间」，泄露后应在 Talk 里改房间密码 |
| 日志 | 不打印凭证 | `api.js` 只在失败时打错误文案，不打 header |

明文存储是平台限制，不是实现选择。缓解手段只有：用应用密码而不是账号密码、定期轮换、丢失设备时立即吊销。

## 7. 为什么不用长轮询 / WebSocket

向前查询使用 `lookIntoFuture=1&timeout=0`，不让服务端等待下一条消息。Vela 在退后台后对长连接的处理未验证；短轮询也更容易与历史翻页串行。代价是连接开销和默认约 15 秒的更新间隔（另加请求耗时）。

## 8. 其他设计决策

- **表情反应**：消息上显示服务端 `reactions` 的全部键，按数量降序取前三个（超过 99 显示 `99+`，`•` 表示自己点过）；能添加或撤销的回应是 👍、❤️、😂。反应事件复用向前轮询，只更新窗口中的原消息，不插入事件行；发送反应时暂停轮询，服务端确认后才更新。历史浏览暂停轮询，返回最新后重新拉取。无需图片、字体包、反应人列表缓存或额外轮询。
- **图片消息**：1.7.0 起提供有界缩略图与较大预览，设计、资源上限、降级策略与真机待验证项见 §18。仍不下载原图，不提供文件下载管理或视频播放；只接受服务端返回的 PNG/JPEG 预览，其余格式或失败回退文本。
- **多实例**：目前只支持一个 Nextcloud 账号。多账号需要把 `nctalk.settings` 改成账号数组 + 当前索引，`markers` 也要按账号分区。

## 9. 启动网络门

网络不通时应用不进入主界面（会话列表 / 设置 / 聊天），停在 `pages/offline`，只提供「重试」。

做法照 [HyperBilibili](https://github.com/Searchstars/Hyperbilibili) 的 `pages/app/entry/splash`：**把网络检查放在路由入口页**。`src/manifest.json` 的 `router.entry` 是 `pages/splash`，点图标先落到这一页（图标 + 名称 +「正在检查网络…」），页面 `onShow` 探测完再 `replace` 到会话列表或 `pages/setup`，失败则 `replace` 到 `pages/offline`。主界面不是「先渲染再隐藏」，而是**根本没被创建**，所以不存在检查期间点到「设置」的窗口。

判定只看一件事（`common/scripts/network.js`）：`@system.network.getType` 的结果。**只有明确的 `none` 才算离线**——空字符串、`fail` 回调、或者干脆不回调，都记为「未知」并放行。

- `TYPE_TIMEOUT_MS`（4 s）是 `getType` 的硬上限：不回调就记 `unknown` 继续走，否则页面会永久停在「正在检查网络…」；
- 「未知」不等于「没网」，放行进应用，由第一条请求给出带 `code` 的真实错误；
- 启动页始终显示当前阶段（`stage`：「读取设置…」/「检查网络…」/「进入 /…」/「跳转重试…」），手表上没有日志控制台，卡住时必须能从表盘上读出来；
- `router.replace` 推迟一个 tick 再发（与 `onShow` 同 tick 的跳转可能被路由丢掉），1.2 s 后若页面仍可见则重试一次并改文案。

### 探针是证据，不是判决

放行只看接口类型。路由决定之后（`router.replace` 已在执行），`pages/splash` 再跑两个探针，结果只进 `state` 和日志，**不参与放行、也不阻塞启动页**：

| 探针 | 目标 | 回答的问题 |
| --- | --- | --- |
| 对照（control） | `https://www.bilibili.com/` | 这块表本身能不能上外网？ |
| 目标（server） | `<baseUrl>/status.php` | 能不能到达你自己的 Nextcloud？ |

对照通而目标不通 → 问题在域名解析 / 证书链 / 端口这一段；两个都不通 → 接口在但没有可用出口。结果分别写进 `state.controlProbe` / `state.serverProbe`（`{ ok, status, code, detail, timedOut, ms, url }`），无账号时 `serverProbe` 为 `null`。

探针**不能**当第二道门：`status.php` 超时就判离线，会让慢 DNS、慢 TLS、Wi-Fi 尚未完全关联、或证书链在手表上不被接受的情况停在一个没有 `code` 的死页上。所以只有「设备没有网络接口」阻挡入口，其余情况一律放行，由会话列表的第一条真实请求给出带平台错误码的文案；对照探针通时，会话页会在前面加「网络正常，但服务器不可达」，把「Wi-Fi 没网」和「这台服务器连不上」分开。

路由决策抽成纯函数 `common/scripts/launch.js` 的 `routeAfterGate(online, hasAccount)`：离线一律 `pages/offline`（账号状态不参与），在线且无账号才 `pages/setup`，其余进会话列表。`tests/launch-gate.test.mjs` 跑这个函数，并静态断言入口页是 `pages/splash`、`ROUTE` 都是页面 key、`probe()` 出现在 `router.replace` 之后；`tests/network.test.mjs` 钉住三种离线判定、`checkSignal()` 零往返，以及 control 通 / server 不通时仍然 online。

### 跨页状态只能放 app 实例

`aiot-toolkit` 把每个页面打成独立的 webpack entry，`src/common/scripts/state.js` 会被**内联进每个页面的 bundle**，模块级对象因此是「每页一份」。跨页数据必须走 `this.$app.$def`：

- `app.ux` 导出 `shared`（`backgroundSummary`、`controlProbe`、`serverProbe`）；
- `common/scripts/shared.js` 的 `sharedOf(vm, fallback)` 取不到 `$def` 时退回页面本地 `state`，测试与不支持 `$def` 的固件仍能跑；
- **不要跨页读判定**：曾经把 `gateOnline` 放在 `shared` 上并让会话页据此回跳网络门，结果 splash ⇄ 列表互相踢球。门只负责「跳到哪一页」，然后把结论忘掉。

`tests/launch-gate.test.mjs` 静态断言 `app.ux` 导出 `shared`、`shared` 上没有 `gateOnline`、任何页面都不出现 `launchAllowed` / `gateOnline` / `gateChecked`。

离线页不自己探测，重试只做 `replace` 回 `pages/splash`：判一次只需要一个结论，两次探测意味着死网络下要等两个超时。AstroBox 插件用 `thirdpartyapp::launch-qa` 拉起 `pages/index`、或从手机推凭据启动 `pages/setup` 时都不经过网络门——前者只会看到每条请求自己的错误，后者是配置页，自带校验与超时。

## 10. 校验期间不熄屏

配置页收到凭据后要经历「写 storage → 最长 20 秒网络校验 → （成功时补写显示名）→ 发回执」，手表默认亮屏时间通常短于此，屏幕会在校验途中熄灭，用户看不到结果，也看不到失败原因。

因此 `onMessage` 解析成功后立即 `@system.brightness.setKeepScreenOn({ keepScreenOn: true })`，在校验成功、失败以及页面 `onHide` / `onDestroy`（`detachLink`）时一律置回 `false`。设置接口按「尽力而为」处理：部分固件没有该方法，抛错或 fail 只写日志，不能影响凭据流程。

### 先落盘，再校验

凭据的顺序是**先写 storage，再用 `/ocs/v2.php/cloud/user` 校验**，校验结论只影响两件事：`displayname` 要不要补写、回执报成功还是失败。

理由是两个入口的输入都很贵，而校验只提供附加信息：

- 手机上敲的应用密码只传一次，手表网络的 20 秒超时、DNS/TLS 失败、甚至页面在校验途中被系统回收，都不该让这次输入凭空消失；
- 手表小键盘上敲长串应用密码更难，登录页失败后还要靠 `onInit` 从 storage 回填才能「接着改」，不保存等于每次从头再来。

代价是明确接受的：手机推来错误密码时，磁盘上留下的就是这份错误凭据，原来的可用账号被覆盖。因此失败路径必须**在回执和状态文字里说清楚「已保存」**（`setup.savedUnverified` / `login.savedUnverified`，文案形如「已保存；<失败原因>」），否则用户会以为没保存而重复输入。写盘本身失败则相反：此时什么都没留下，直接报 storage 的错误，并且不再发起校验——没有可保存的账号，校验通过也没有意义。

同一原则也决定了两处细节：`state.settings` / `api.configure()` 在写盘成功后立刻更新（而不是等校验通过），因为它们只是 storage 的缓存；换账号时旧的 `displayName` 会被清空，避免失败后显示上一个账号的名字。

## 11. 界面系统

视觉与组件规范移植自 [HyperBilibili](https://github.com/Searchstars/Hyperbilibili) 的 watch 模板：

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| 页面底色 | `#000000` + 一张彩色辉光 PNG | 层次感不依赖模糊特效 |
| 卡片面 | `#262626`（次级 `#1F1F1F`） | 列表行、气泡、输入条 |
| 主色 | `#FF7DA8` | 唯一的「可点 / 强调」信号：主按钮、未读、设置项数值 |
| 次色 | `#0D7AFF` | 只出现在离线页背景与蓝色页面背景 |
| 圆角 | 卡片 26–30，胶囊 90 | 全圆胶囊按钮高 56 / 76 |
| 字重 | 标题 600，正文 500 | 手表字体没有真正的 bold |

实现约定：

- `src/common/styles/theme.css` 只放令牌类（`.app-page` `.app-bg` `.t-*` `.card` `.pill` `.badge` …），各页 `@import` 后在编译期内联（已用产物验证：规则出现在 `pages/*/*.js` 里），因此不增加运行时开销，也不会出现两份拷贝。
- `src/components/ui/AppPill.ux` 是唯一的按钮组件。宽度通过 prop 传入而不是父级 `class`/`style`——Vela 只应用组件自身的样式块，父级样式不会透传。
- 页面背景是 `scripts/gen-bg.py` 生成的 256×256 径向辉光 PNG（纯 Python 写 PNG，零依赖、无矢量），盒子和位图都是正方形，所以 `object-fit: cover` 正好等于全屏填充、不裁切也不变形（Vela 的 `object-fit` 只接受 `contain` / `cover` / `none` / `scale-down`，CSS 规范里的 `fill` 不是合法值）。
- 圆屏的所有贴边尺寸仍按第 1 节的弦宽公式取值。

### 尺寸必须落在设计像素上

Vela 对百分比与显隐的解析有几处与 CSS 规范不同，这些写法会直接塌掉布局：

| 位置 | 不要写 | 为什么 | 正确写法 |
| --- | --- | --- | --- |
| `.app-page` | `position: relative` | 页面根不再把确定宽度传给子节点 | 静态定位，`100%` 宽的列布局 |
| `.app-bg` | `width/height: 100%` | 回退到位图固有尺寸，辉光只占左上角 256×256 | `480px` × `480px`，矩形屏在 RECT 块里加高 |
| `<scroll>` 内容根 `.list` | `width: 100%` | 滚动内容没有确定宽度，百分比解析不到基准，子卡片全部塌成零宽 | `480px`（设计宽度），子卡片用 394 / 413 / 374 这类设计像素 |
| **`<scroll>` 本身** | `flex: 1` | **这就是「被压扁而不是可滚动」的根因**：flex 解析出高度后，这块固件把内容压进视口而不是让它溢出——列表永远不滚，子节点在主轴上被压缩，文字量出来就是 0 高（`chat: row0 343x0`） | 固定设计像素高度 = 屏幕高 − 固定 chrome：chat 226 / index 268 / settings 408（矩形屏 466 / 478 / 568）。参照 HyperBilibili `src/less/global.less` 的 `.scroll { width/height: 100% }`——滚动区永远有一个确定的盒子，内容才可能比它高 |
| 会话气泡内的文字（`.msg-meta` / `.msg-body` / `.msg-row` / `.reaction-summary`） | 不写 `width` | 没有确定宽度时 `text` 按内容固有宽度排，长消息**不换行** | `362px`（= 394 − 16 × 2），矩形屏 `381px`（= 413 − 32），见 `chat.ux` |
| 会话气泡内的正文 | 多行 `text`；`for` 逐行；行加 `height`；把字号拆到第二个 class | 这些写法在滚动区还是 `flex: 1` 的时期实测全是 0 高（`343x0`）；真因见上面那行——内容被压进视口。改完滚动区后它们没再逐一回测，所以仍按已验证的形态保留 | 正文在 `common/scripts/textlayout.js` 的 `splitRows()` 里按宽度预估切行，模板里**四个手写索引槽位**（两个 `for` 共用 `$idx` 键，内层不产出节点），每行是气泡的直接子节点、单个自包含 class：`width` + 侧边距 + `font-size` + `font-weight` + `color` + `lines: 1`，不加 `height`、不加 `line-height`。第 5 行起不再进气泡，改由 `pages/message`（展开全文）承载，见 §13 |
| 会话列表卡片里的文字（`.room-name` / `.room-preview`） | `width: 100%` | 与上一条同源：在 flex 卡片里没有自己的确定宽度 | `200px`（矩形屏 `219px` = 卡片宽 − 头像 56 − 各段边距），`lines: 1` 与字号写在同一个块里 |
| 状态容器（`main` / `editor` / 输入条） | `show="{{...}}"` | 隐藏节点仍占高度：148 + 212 + 150 = 510 > 480，`flex: 1` 的列表解析成 0 | `if="{{...}}"`，模板内不出现 `show` |
| 会话列表的占位块与 `.badge` | `show="{{...}}"` | 占位块躲在列表末尾一起占高度；未读为 0 时徽标仍占 30px，把时间顶出行 | `if="{{...}}"` |
| `pages/message` 的正文 | 逐行 `text` | 一条消息最长 2000 字，按行切会变成 60–100 个节点，滚动区一次全部实例化 | 整段一个多行 `text`（`.body-*`：像素宽 + 字号 + 无 `lines`），卡片高度随文本增长。这是全应用唯一的多行正文，形状抄自 HyperBilibili `pages/tools/textdetail` 的 `.text`（`width: 95%` + `padding`，不写 `lines`） |

`tests/layout.test.mjs` 守住这些不变式：页面根静态定位、`.app-bg` 用像素值且 `object-fit` 合法、三个滚动页的 `.list` 与卡片在每种屏幕下都是像素宽、两态用 `if`、固定块之上留给消息列表的高度（圆屏 / 矩形屏都 ≥ 180px）、气泡内每个 `text` 都等于「气泡宽 − 左右边距」且都是 `lines: 1` 带固定高度（旧样式读不到这个宽度，测试直接报错），以及登录页键盘占位不低于真实键盘高度。百分比只在父节点有确定宽度时才用（例如 `.app-page` 的直接子节点）。

这段排查留下一条方法论：**手表没有检查器，所以症状要用数字换成结论**。会话页当时临时加过一次 `measureFirstBubble()`，把气泡、行槽位、页头标题的 `getBoundingClientRect` 打进日志，连续几轮给出的都是「宽度对、高度 0」：

```
bubble 372x18 / text 343x0 / row0 343x0 / title 311x36
```

`title` 能排版、宽度全对、字号/行数/class 结构怎么改都还是 0 —— 这个组合最终指向的不是文字属性，而是父级把主轴压掉了（`<scroll>` 的 `flex: 1`）。探针在 1.0.13 验证通过后已全部删除，模板里那几个 `id` 一并去掉；下次需要现场数据时按同样方式临时加回，别留在发布包里。

两条同批发现也记在这里：这块固件不认 `align-self`（日志 `Unknown style - alignSelf`，所以自己发的气泡一直不是靠右的），以及页面被销毁时 VM 已经不再提供页面方法（`onDestroy` 里调 `this.onHide()` 直接抛 `TypeError: not a function`），销毁钩子只能读写状态、不能调方法。

### 跳转：延后一次，不重试

这块固件上 `router.push` 可能静默不生效，而跳转成功也不一定触发 `onHide`。`common/scripts/nav.js` 只保留一次延后（30ms）的重定向，不再挂验证或重试定时器：

- `navigate()`：一次 `router.push({uri, params})`。同步抛错时 toast + `onFail`，**绝不降级 replace**；异步落空不再检测或重试。
- `leave()`：`getState().index > 0` 时一次 `back()`，否则一次 `replace(target, params)`（`params` 是重建目标页的兜底参数）。
- `reset()`：`router.clear()` 后一次 `replace()`。

早期的重试阶梯（`replace(params) → replace → push` 或 `push → back 验证 → replace 兜底`）会在用户已经从子页返回父页后继续执行旧定时器，把子页重新打开；这也是它被整体移除的原因。房间信息同时走 router params（`pages/chat` 的 `protected`）与 `$app.$def.shared.pendingRoom`，所以 `onInit` 读完立刻清空，避免串房。

会话列表头部保留一行状态（`正在加载…` / `已更新 N 个会话` / `✕ 失败原因` / 路由快照），因为滚动区末尾的失败文案常常看不到。

### 页面 VM 的硬规则

页面同时声明 `data` 与 `protected` / `public` / `private` 时，这块固件的页面 VM **根本建不出来**：路由发出跳转，目标页构造失败，调用页停在原地，表现就是「点会话没反应」。会话页因此把状态块叫 `private`，`protected` 只接路由参数。`tests/page-vm.test.mjs` 对每个页面做这条静态检查——规则只能静态断言，所以必须覆盖所有页面而不是点名 chat。

### 用户点了就必须有反应

不要用布尔状态位拦住后面的读取：一次既不回调也不报错的请求会让 `loading` / `receiving` 永远为真，按钮从此静默无响应。

1. **用户发起的读取永远优先**：`refresh()` 不因 `loading` 提前返回，而是用 `fetchToken` 让旧请求的答案失效（1.5s 内的重复点击才忽略）；
2. **超过请求超时的状态位视为失效**：`releaseStaleReceive()` 在 `receive` / `schedulePoll` / `onShow` 开头放掉 25s 以上的 `receiving`；
3. **回到页面时 `loading` 清零**：可见的页面不可能是「正在忙」；
4. **失败必须能点**：聊天页的错误占位块本身可点重试。

`tests/tap-recovery.test.mjs` 守护这四条。

### 改了看得见的布局就要抬版本号

`versionName` 不动时，同一个版本号既可能指修复前的包也可能指修复后的包，无法从版本号判断表上装的是哪一版。

## 12. 挂后台：表盘悬浮入口（纯声明，1.0.21）

需求不是后台消息同步，而是 HyperBilibili 那种「按下表冠回表盘 → 表盘出现悬浮图标 → 点它回到原状态」。1.0.14–1.0.19 走过三条路（布尔量前台标记 → keeper 微服务 → 进程内 15 秒下载 ticker），全部以「后台留存不可用」告终；对 HyperBilibili 仓库考古（commit `0ccb19b`，音频播放器出现之前）给出了答案：它的「挂后台」就是 manifest 里 `config.background.features: ["system.request", "system.audio"]` 的声明，表盘悬浮入口是音频播放时系统挂出的**媒体卡片**。

### 12.1 实现

- manifest：`features` 与 `config.background.features` 都声明 `system.audio`，仅此而已。
- **没有任何播放代码。** HyperBilibili 的全部历史证实纯声明即挂后台（`audio` 在 998dcf6 之前只出现在 manifest.json 一处）。1.0.20 的静音 WAV 循环（commit `3e48d2f` 里的 `keepAliveAudio.js` + `keepalive.wav`）在 1.0.21 移除；若真机发现悬浮图标不再出现，从该 commit 找回。

### 12.2 轮询只在foreground

1.0.20 起**没有后台轮询**：keeper 微服务（`services/`、`@system.serviceclient`）与进程内 15 秒下载 ticker（`bgSync.js`、`createKeeper`）整体拆除——用户明确不需要后台消息同步。轮询只在前台发生：

- 会话页 `onShow` 刷新列表（1.5 秒防双击下限不变）；
- 聊天页可见时按 `pollInterval` 短轮询消息。

`tests/keepalive.test.mjs` 钉住三件事：纯声明形态不被加回播放（无 `keepAliveAudio`、无音频资源）；被拆除的机制不复活（`services/` 目录、`keeperClient`、`bgKeeper` 等不得回到 `app.ux`，manifest 不得再有 `services` / `serviceclient`）；前台轮询健在。

### 12.3 真机待验证

| 项 | 现状 | 处理 |
| --- | --- | --- |
| 纯声明（无播放）能否保住进程与悬浮入口 | 未验证 | 进 app → 按表冠 → 看表盘是否出现悬浮图标、点回状态是否原样；不成立则从 commit `3e48d2f` 找回静音循环 |
| 悬浮图标点回后状态 | 未验证 | 应原样回到离开前的页面；被杀则说明音频没撑住进程 |
| 息屏数小时后的存活 | 未验证 | 若夜间被回收属平台行为，可接受（回表盘当时可用即可） |


## 13. 消息顺序、长消息与内存

### 13.1 最新的消息在最下面

1.0.14 把消息按 id 降序排，最新一条在列表顶部，而输入条在底部——读一条新消息要先往上翻。1.0.15 起全链路改为升序：

| 位置 | 变化 |
| --- | --- |
| `receive()` | `views.sort((a, b) => a.id - b.id)`；`newest` 取数组末尾 |
| `mergeViews()` | 窗口保留 `slice(-WINDOW_SIZE)`（`keepOldest` 时保留 `slice(0, WINDOW_SIZE)`，即正在往回翻的旧页） |
| `olderCursor` | 最旧一行变成 `messages[0]`（原来是最末一行） |
| 模板 | 「加载更早消息」与所有占位块移到列表**顶部**，消息循环在其下 |
| 滚动 | `scrollToLatest()` 在首次加载、翻回最新、发送成功、以及轮询到新消息时滚到底；`loadOlder()` 之后滚到顶（历史被插到上方，偏移不变会让画面错位） |

滚动用 `scrollTo({ top: 100000 })`，由平台 clamp 到内容高度，不需要事先量。**但一次不够。** 发送成功后 `editing` 从 true 变 false，而 `.main` / `.editor` 是互斥的 `if` 块——整棵消息列表（连同 `<scroll>` 节点）被销毁重建，新的滚动节点从偏移 0 开始。1.0.15 的版本在 `send()` 里同步调一次 `scrollToLatest()`：那一刻要么拿到的是已经作废的节点，要么 `$element` 直接返回空而函数提前返回，于是列表停在最上面——这就是「发送后滚到最老的而不是最新的」。

现在 `scrollToLatest()` 先打一发（节点若还在，立刻到位），再排 `SCROLL_ATTEMPTS = 3` 次延后重试（200 / 400 / 600ms），**每次都重新取 `$element('chat-scroll')`**，不缓存节点。同样的重建也发生在关闭输入态时（`stopEdit()`）和回到页面时（`onShow()` 收掉残留的 `editing`），所以这两处也补了滚到底。`tests/chat.test.mjs` 用一个「第一次取不到节点、之后才出现」的桩复现旧行为：旧实现不会有第二次滚动，断言直接失败。

### 13.2 长消息：四行预览 + 展开全文

HyperBilibili 的评论区就是「固定高度预览 → 点开是整段文本的独立页」（`src/components/Reply/Reply.ux` 的 `.replycontent` 200px 卡片 + `src/pages/tools/textdetail`）：手表屏幕放不下整段文本，但也不能让它消失。

本项目照同一分工实现：

- 气泡固定显示 `PREVIEW_ROWS = 4` 行（原为 6 行），末尾带 `…`；
- 超出的消息多一行 `.msg-more`（「展开全文 ›」），**它是气泡里唯一的点击目标**——气泡本身留给长按操作面板，两种手势不抢；
- 点它进入 `pages/message`：整段文本放在一张卡片里、页面可滚动，形状与 `textdetail` 一致（`.body-*` 像素宽 + 字号，无 `lines`）；
- 文本在 `toView()` 里最多保留 `MESSAGE_LIMIT = 2000` 字符，超出部分连详情页也不显示（见 13.3）。

路由参数走 `nav.navigate(ROUTE.message, { text, meta, scale })`，同时写一份 `shared.pendingDetail`，供 `nav.navigate` 梯子里那级「不带参数的 replace」兜底；页面 `onInit` 读完立刻清空。

### 13.3 内存：把上限写进代码

固件在销毁页面时记过一次 out-of-memory 警告，所以三条上限都落在常量里，而不是「应该不会太多」：

| 上限 | 值 | 为什么 |
| --- | --- | --- |
| `WINDOW_SIZE` | 16（原 24） | 圆屏两屏、方屏八屏；每个气泡 = 视图对象 + 4 个行字符串 + 5 个 `text` 节点 |
| `PREVIEW_ROWS` | 4（原 6） | 每个气泡少两个 `text` 节点；剩下的交给详情页 |
| `MESSAGE_LIMIT` | 2000 字符 | 一条 5 万字的粘贴不会变成上千个行字符串；详情页也只渲染这一段 |

另外三处：

1. **轮询不再重算已知消息**：`receive('forward')` 先用现有 id 建一张表，服务端回包里的老消息直接跳过 `toView()`（不重切行、不再分配字符串），只转换新 id；
2. **`onDestroy` 显式释放**：`messages = []`、`draft`、`replySummary` 一并清空，`scrollTimer` 清掉——页面 VM 在 destroy 之后仍会存活一段时间，那 16 个视图对象是它身上最大的一块；
3. **详情页 `onDestroy` 清掉正文**，它只服务一条消息。

`tests/chat.test.mjs` 钉住 13.1 与 13.2（顺序、窗口保留哪一端、四行预览、`more` 标志、`openDetail` 的参数），`tests/layout.test.mjs` 钉住详情页的像素预算。

## 14. 两种模式：账号与公开聊天室（1.2.0）

需求是「没有 Nextcloud 账号的人也能用」：Talk 的公开聊天室（分享链接）本来就允许访客加入，只要链接、房间密码（房间设了才要）和显示名称。这一版把它做成与账号并列的第二种模式，而不是砍掉账号——两套配置各自留在 storage 里，`mode` 只决定当前用哪一套。

### 14.1 一份 parser，两个入口

房间链接的解析只有一份实现：`src/common/scripts/roomlink.js`。登录页、设置页、`protocol.js`（手机推来的凭据）都走它，插件则**故意不解析**、原样把手里的链接发过来——两边各写一套才是这类功能最容易出的分歧（`/index.php/call/` 认不认、`?password=` 取不取、裸令牌算不算）。

解析结果固定是 `{baseUrl, token, password}` 或 `{ok:false, error}`，错误码 `empty/scheme/host/token/base` 各有各的文案，因为用户能修的动作完全不同：`scheme` 是把 `http` 改成 `https`，`base` 是先填服务器，`token` 是链接贴错了。

### 14.2 访客身份：会话 cookie，不是 token

```
POST /room/{token}/participants/active {password?, force:true}  → 200 + Set-Cookie
POST /guest/{token}/name {displayName}                          → 之后的请求都带 Cookie
```

Vela 的 `fetch` 没有 cookie jar（只接受 `url/data/header/method/responseType`），所以 `api.js` 自己接管：`absorbCookies()` 解析 `set-cookie`（数组和逗号拼接两种形态都见过），`jar` 存 `name=value`，`Cookie:` 头由客户端拼。会话连同 `actorId` 一起写进 storage，于是访客在三个页面 bundle（login/index/chat）之间是同一个人。

三个由此而来的规则：

1. **`force: true` 恒定**：访客没有「等待室」这条路，`force: false` 只会换来 409。
2. **会话死了只重放一次**：Talk 用会话解析 participant，解析不到就回 **404**（不是 401）。`request()` 捕获这个形状 → 重新 join → 重放原请求。重放也失败就报「访客会话已失效」并在 30 秒内不再 join：Talk 对 token 请求有防爆破限流，反复 join 还会往房间里刷「访客加入」系统消息。这条策略由 `tests/public-api.test.mjs` 的两个用例钉住（能恢复 / 不循环）。
3. **「我发的」靠 `actorId`**：访客的 `actorId` 是 `sha1(sessionId)`，join 响应里会给、聊天消息里也带。聊天页优先比 `actorId`；拿不到时退回到「访客 + 同显示名称」，并**只对 `actorType === 'guests'` 的消息**生效，免得同名冒充登录用户。

### 14.3 两个模式共用的东西

- **落盘顺序**：都是「先写再验证」。公开模式的验证只能是 join，join 失败（密码错、房间不许访客）也保留输入，页面上的错误直接用 join 的说法。
- **换房间清会话**：`roomToken` 变了就清掉 `roomName/roomActorId/sessionCookies`——访客 cookie 是按房间发的，带过去只会让新房间的第一条请求 404 再触发一次 join。
- **设置里的「模式」一行**：另一种模式没配置时点了不写 `mode`，而是带 `shared.pendingMode` 跳到登录页的对应标签——写进去只会让应用落到一个连不上的模式。
- **动作一致**：发送、已读、回应、引用、长消息、输入法、轮询全部沿用账号模式那套；公开模式没有的只是「会话列表」这件事（`pages/index` 显示单张卡片，`refresh()` 改读 `publicRoom()`）。

### 14.4 版本与形状

1.2.0 起 `versionName 1.2.0 / versionCode 40`，插件 `0.1.15`。协议升到 v2，但手表仍接受 v1（按「账号模式」处理），插件则要求手表至少能读 v2——不匹配时在手表的版本检查处明确失败，不会存半套配置。

## 15. 表情、引用回复与已读未读（1.3.0）

### 15.1 表情：键盘打不出来，所以另开一页

输入法是文字键盘（QWERTY / T9），没有任何 emoji 键——「发个表情」在 1.2.0 之前等于做不到。现在输入态的按钮排三格：**取消 | 表情 / 键盘 | 发送**，点「表情」把键盘换成同尺寸的表情面板。

面板复用键盘的盒子而不是挤进输入态那 150px：`position: absolute; left: 0; bottom: 0`，圆屏 `480×321`、矩形屏 `480×283`（255 键盘 + 28 候选行），与 `@components/InputMethod` 的根节点完全同一块区域，因此不需要动页面的高度预算。面板打开时键盘 `hide="{{!editing || emojiOpen}}"`，两者永远不同时出现。

面板是 **4 页 × 4 行 × 4 个手写键**（共 64 个表情，每页用 `emojiPage` 切换），不是 `for` 套 `for`：这块固件上两层 `for` 共用 `$idx`，内层不产出节点（见 §2）。插入走 `insertEmoji()` → `setDraft()`，和敲一个键是同一条路径，所以末尾 60 字预览、`DRAFT_VIEW_LIMIT` 截断和删除键的行为完全一致。

**度量按码点算。** 旧实现用 `charCodeAt(0)` 判宽，emoji 在 UTF-16 里是两个单元，高代理被当成 1 单位——一行 15 个 emoji 会被算成 30 单位里的 15，实际宽度翻倍，气泡溢出。`textlayout.js` 的 `glyphCost()` 现在按 `codePointAt(0)` 取值：emoji 与 dingbat/箭头区记 2 单位，ZWJ（U+200D）和变体选择符（U+FE0F，`❤️` 的第二个码点）记 0。`splitRows()` / `countRows()` 都用它，所以「表情显示」和「表情发送」共用一套分行。

**1.3.1：表情不画，改念名字。** 1.3.0 的面板在真机上是一屏空框——这块固件的系统字体没有 pictograph，任何 emoji 都画成方框（换字体不是一个 `.rpk` 负担得起的，彩色 emoji 字体尤其）。所以「显示」这一侧彻底绕开字体：`common/scripts/emoji.js` 把每个序列映射到一个 i18n key（`emoji.*`），界面上出现的是「赞」「微笑」，消息正文里出现的是 `[赞]`——中文 IM 的老约定，读起来不损失信息。**发出去的码点一个都没变**：面板按下的仍是 👍，草稿里存的仍是 👍，只有 `draftView`、气泡、引用、回应行和列表预览经过 `renderText()`。表里没有的序列（新手表用户从手机发来的、ZWJ 组合）统一念成 `[表情]`，因为「这里有个表情」比一个方框有用。由此 `clipDisplay()` 还会丢掉被切断的孤立 `[`。

**代价**：正文里 emoji 的宽度从 2 单位变成「名字长度」单位，所以分行必须在替换之后做——`renderMessage()` 先展开占位符再念名字，`toView()` 再切行。

### 15.2 引用回复：原文要看得见

发送侧 1.0.x 就有（`replyTo` 是消息 ID），缺的是**显示**：气泡里只有「回复」按钮，发出去之后看不出在回复谁。

Talk 在每条回复上带完整 `parent` 对象，原消息已删除时给 `{ id, deleted: true }`。`toView()` 把它压成两行——`quoteMeta`（「回复 作者」，24 字以内）与 `quoteText`（正文压成单行、40 字以内）。

**这两行是气泡的直接子节点，不是气泡里的盒子。** 1.3.0 把它们包在一个 `flex-direction: column`、高度由内容撑开的 `div` 里，真机上一行都看不见——同一个气泡里 `.msg-meta` 和四个行槽位都正常，差别只有「多套了一层」。于是 1.3.1 把引用摊平成两个 `text`，形状与 `.msg-meta` 完全一致（`width` 362 / 矩形 381、`margin-left/right: 16px`、字号与 `lines: 1` 写在同一块里），用颜色区分：作者行粉色，正文行浅灰（自己的气泡换深色字）。少一个节点，也少一种没被验证过的布局形态。

发送响应偶尔不带 `parent`。此时用窗口里那条被回复的行补一份（`quoteOfRow()`），保证「刚发出去的回复」也立刻有引用框，而不是等下一次轮询——轮询只重建未知 ID 的行，已有行不会被重新排版。

### 15.3 回应：显示所有表情，不限于这三个

能**发**的仍是 👍 ❤️ 😂（长按 → 表情，或直接点气泡里的回应行），但**显示**不再限定这三个：`describeReactions()` 读服务端 `reactions` 里的所有键，按数量降序取前三个，`•` 标出自己点过的，超过 99 记 `99+`。以前网页端点的 💤 在手表上等于不存在。

乐观更新也改成「自己回应过的表情数组」而不是位掩码：`reactionSelf` 是唯一事实，`reactionMask` 只是三个按钮的选中态，两者都由同一个数组派生。轮询回来的 `reaction` / `reaction_revoked` / `reaction_deleted` 事件照旧不占消息位，只按快照更新原行。

点回应行本身 = 选中这条消息并打开表情选择器，不必先长按。

### 15.4 已读未读：显示在头部，更新在标记被接受之后

会话卡片的未读数本来就是服务端 `unreadMessages`（`pages/index` 的角标）。这次补上聊天页这一侧：

- 进房时把卡片上的 `unread` 接到 `pages/chat`（`pages/index` 通过 `state.activeRoom` 传整张卡片，router params 只带 token/name），标题栏显示「N 未读」；
- 首次拉取最新一页与向前轮询到新消息时 `POST …/chat/{token}/read`，**服务端接受之后**才把头部计数和缓存列表里的这张卡片清零（`clearUnread()`）。顺序不能反：请求失败时把角标清掉，等于告诉用户「已读」而服务端并不知道；
- 回列表时 `pages/index` 的 `onShow` 仍会重拉一次，所以角标的最终值以服务端为准，本地清零只是避免「刚读完回去还显示 3」；
- 历史翻页不写已读（§3），这一点没变。

## 16. 1.4.0：导航栈、详情原位返回、已读、条数、预览与 About

### 16.1 打开子页面用 push-first，失败不销毁源页

1.0.4 之后 VM 构造问题已修，但 `nav.navigate` 仍把 `replace` 放在第一级；进入 `pages/message` 会销毁 `pages/chat`，`message.goBack()` 的 `nav.leave(ROUTE.chat)` 在栈底只能无参数 `replace(chat)`，聊天页拿不到 token，报 `Missing conversation token`。

现在 `nav.js` 每次导航只发一次延后（30ms）的重定向，不再有重试阶梯：

- `navigate()`：一次 `router.push({uri, params})`；同步抛错时 toast + `onFail`，**绝不降级 replace**。不再用 `router.getState()` 轮询到达，也不会在用户返回后继续推子页。
- `leave(target, params, onFail, failMessage)`：栈深 >0 时一次 `back()`，否则一次 `replace({uri: target, params})`；`params` 是重建目标页所需的房间令牌等兜底参数。不做验证式回退。
- `reset(target)`：`router.clear()` 后延后一次 `replace`。登录/配置成功、设置清数据走它，避免 settings/login/setup 留在首页栈后。

**返回后不会被旧阶梯重新打开。** 旧实现会在返回父页后继续执行挂着的推送/验证定时器，把子页再次推回（现象：从子页返回父页后又被重定向回子页）。既然每次导航只有一次 30ms 延后的调用，用户离开后就不存在任何还会改路由的定时器。`vm.navigating` 只在这一次调用期间阻止重复点击；`onFail` 仅在同步抛错时调用。

`pages/chat.openDetail` 在 push 前把窗口写入 `shared.chatSnapshot`（token、messages、older/forward 游标、browsingHistory、reply、draft、unread、scrollY），detail 路由参数同时带 `token/name`。push 成功时聊天页只是 `onHide`，返回 `onShow` 不重新拉取；聊天页被 replace 重建时从快照恢复行与滚动偏移，并跳过 `loadInitial()`。列表 `<scroll @scroll>` 记录 `lastScrollY`，`scrollToOffset()` 带 200ms 重试以等新节点完成排版。

### 16.2 原生返回与页面状态

Vela 页面实现 `onBackPress()`，返回 `true` 表示页面自己处理（必须同步函数）：

| 页面 | 行为 |
| --- | --- |
| `chat` | 发送中忽略；编辑态先收键盘（草稿保留）；有操作条先关；有引用先清；否则 `goBack()` |
| `message` | 回 chat（优先 `back()`，兜底带 token/name replace） |
| `settings` | 清除确认态先取消；否则回列表 |
| `login` | 编辑态先收键盘；否则回上一页/兜底列表 |
| `setup` | 已配置回列表，未配置去登录 |
| `about` | 回设置 |
| `splash/index/offline` | 不拦截，交给系统退出 |

### 16.3 每次加载条数

`store.DEFAULT_SETTINGS.pageSize = 12`，白名单 `PAGE_SIZE_OPTIONS = [8, 12, 16, 24]`，`normalizePageSize()` 把非法/篡改值收回到 12。设置页「每次加载」行循环切换并持久化；chat 的 `getMessages` 用 `limit: this.pageSize`，`mergeViews()` 的窗口为 `max(16, pageSize)`，避免选 24 条却只保留 16 条。返回聊天/重新进聊天时通过 `refreshSettings()` 生效。

### 16.4 输入态两行尾部预览

旧实现把末尾 60 字塞进一个 `text lines: 2`，节点从窗口开头显示并在末尾省略，输入超过两行后看到的是旧内容开头而不是最新输入。现在：

- `textlayout.tailRows(text, size, width, maxRows=2)` 扩展 `splitRows(..., width)`，按像素宽度从末尾取最多两行；有省略时把 `…` 加在第一行前并裁掉一行宽度，仍保证每行不超过预算。
- `chat.setDraft()` 按码点从尾部取 160 字（避免截断代理对），先 `renderText()` 命名 emoji 再分行；模板用两个直接子节点 `.editor-row`（298px 圆屏 / 413px 矩形，20px，`lines: 1`），空草稿显示占位行。
- `.editor` 高 156px（320px 键盘上方 y=159 前留 3px），按钮行 margin-top 改 6px，引用预览缩到 34px，给两行预览留出 92px 头部预算。

### 16.5 About 详情页与构建元数据

`pages/about` 显示版本（`versionName (versionCode)`）、本地格式化的编译时间、commit hash。`scripts/build-watch.cjs` 在 staging 的 `src/common/scripts/buildinfo.js` 写入 `git rev-parse HEAD`、短 hash（有未提交修改加 `-dirty`）与 ISO 时间戳；仓库源文件保留 `dev` 兜底。构建失败/无 git 时写 `unknown`，不阻断打包。设置「关于」行改为 push 到该页。

### 16.6 会话列表标题折叠（已回退）

1.4.0 的标题折叠在真机上把主页滚动改废了：`<scroll @scroll="onListScroll">` 动态切换 `.scroll-folded`，模板用 `if="{{!headFolded}}"` 移除 `.head`。现已整体改回原来的固定滚动区：`<scroll class="scroll" scroll-y="{{true}}">`，圆屏 268px / 矩形屏 478px，头部常显，不再监听 `@scroll`、不再保留 `headFolded` 状态。

### 16.7 已读情况（共同已读）

Talk 标准 API 没有逐人已读列表，只提供 `X-Chat-Last-Common-Read`（所有公开已读隐私者共同读到的最大消息 ID）。`api.getMessages` 接受 `lastCommonReadId` 参数并解析该响应头（缺失为 `null`，不能当 0）；聊天页首次请求显式传 0 以表明需要该头，之后传上次已知值。`applyCommonRead()` 单调推进 `commonReadId`；只在收到过合法响应头后（`commonReadKnown`）给自己消息加 `.msg-read` 行显示「已读/未读」，其他消息不显示；服务端无 `chat-read-status` 或本人读隐私为私有时保持隐藏，不误报未读。群聊中的含义是「全员共同已读」，不是逐人名单。

### 16.8 版本

本批可见改动对应 `versionName 1.4.0 / versionCode 44`（远端已发布 1.3.0 使用 43，安装器要求严格递增）；插件版本不变。

## 17. 撤回与编辑

长按自己的普通消息，操作条在「回复 / 表情」之外增加「编辑」和「撤回」。操作条沿用原来的 `.inputbar.reply-bar`，高度和宽度预算不变，按钮靠 flex 分配剩余宽度；撤回采用两段式确认：第一次点「撤回」只把按钮换成「确认撤回」，第二次才发 `DELETE`，避免手表小屏误触后直接删除。

### 17.1 编辑复用输入态，但保留原文

编辑不新开页面，而是把现有输入态当作编辑器复用（`editId > 0`）：

- 气泡里的 `text` 是渲染后的结果（emoji 变成 `[赞]`，`{file}` 占位符被展开），不能拿来回填，否则保存后会把显示名或文件名写回消息。视图因此额外保留 `editText`（只在可编辑的行上存在），内容来自服务端原始 `message`。
- 可编辑要求是「自己的普通消息 + 原始文本 1..2000 个 UTF-16 单元 + 没有 `messageParameters`」。带占位符的富对象/文件分享不提供编辑，避免把 `{file}` 当正文发回服务器；超过显示窗口的原文也不编辑，避免手表截断后覆盖掉长消息。
- 进入编辑前保存当前草稿和滚动位置（`draftBeforeEdit` / `scrollBeforeEdit`）。编辑态顶部显示「编辑消息」，保存按钮变成「保存」；`send()` 在 `editId > 0` 时改走 `PUT`，成功后用响应的 `parent` 原地更新原行。取消、系统返回、退后台再回来会恢复编辑前的草稿；保存成功或取消编辑都回到编辑前的滚动位置，而不是跳到底部（正在编辑的可能是一条历史消息）。保存失败保留编辑态和草稿，可直接重试。
- 轮询期间若其他端修改了同一条消息，`updatedView()` 会用新快照重建行，但保留快照里可能缺失的引用和回应字段；编辑不会改变这些字段。

### 17.2 撤回：原位置变成已删除占位

撤回成功后不删除行，而是用 `recalledView()` 把原行替换成「消息已删除」：清掉正文、引用、回应、已读行和所有可操作标记，保留原时间线位置。这样与历史重新加载时服务端返回的 `messageType: "comment_deleted"` 行保持同一种形态，回复引用也不会因行消失而错位。请求失败只 toast，原行保持不变。

### 17.3 事件同步

Talk 把编辑和撤回作为 `systemMessage: "message_edited"` / `"message_deleted"` 的系统消息推给客户端，`parent` 是变更后的原消息快照。它们和回应事件走同一套规则：

- 不进入 `views`，不占时间线行；
- 不参与 `newestSeen`，不会把已读标记推进到事件 ID；
- 只在 `forward` 轮询时应用到窗口中同 ID 的已有行（`message_deleted` 用 `recalledView`，`message_edited` 用 `markEdited(updatedView(...))`）；
- 仍推进 `forwardCursor`，否则下轮还会重复收到同一条事件。

历史/最新页重新加载时事件本身被跳过，原消息对象已经带新文本或 `comment_deleted`，由普通的 `toView()` 处理。`lastEditTimestamp > 0` 时 `meta` 行追加「已编辑」；撤回后的 `recalledView()` 清掉这个标记。

### 17.4 限制

- 是否允许编辑/撤回、时限和版主权限完全由服务端决定，客户端只提供自己普通消息的入口；服务端的 400/403/404/405 会映射成手表可读的提示。
- 文件分享/富对象消息可以撤回（与普通消息同一入口），但不在手表上编辑；版主编辑或撤回他人消息也不提供入口。
- 默认撤回时限 6 小时、编辑时限 24 小时；`delete-messages-unlimited` / note-to-self 等例外以服务器配置为准。

## 18. 图片缩略图预览（1.7.0）

图片文件消息在聊天气泡里显示服务端生成的缩略图，点缩略图进入 `pages/image` 查看较大尺寸预览；非图片文件保持纯文本文件名。加载中、失败、不支持格式、超时、超限和已撤回/删除都回退文字。不下载原图，不提供文件下载管理、进度/中断或视频播放。

### 18.1 上游接口与显示

Talk 的 Rich Object `messageParameters` 中 `type === "file"` 的对象带 `id`、`name`、`mimetype`、`size`、`path`、`link`、`etag`、`preview-available`、`width`、`height`。只有 `mimetype` 以 `image/` 开头且 `preview-available === "yes"` 的条目进入预览流程；字段缺失或为 `no` 直接走文字回退。

- **账号模式**：`{baseUrl}/index.php/core/preview?fileId={id}&x=-1&y={previewHeight}&a=true&etag={etag}`，Basic 认证使用当前账号的应用密码。`x=-1&y=...` 由服务端按高度生成预览，`a=true` 保持宽高比，`etag` 只用于缓存破坏。`baseUrl` 带子目录时保留前缀（如 `https://host/nextcloud/index.php/core/preview?...`）。
- **公开聊天室（访客）**：按 `generatePublicSharePreviewUrl` 规则从 `file.link` 的 `/s/{token}` 解析分享 token，请求 `{baseUrl}/index.php/apps/files_sharing/publicpreview/{token}?file={file}&x=-1&y={previewHeight}&a=true&etag={etag}`。`file` 仅在 `path` 以 `/` 开头时传编码后的 `path`，否则传空字符串（单文件分享忽略该参数）。该路由是 PublicPage；访客不使用 `/core/preview`，分享密码/权限限制失败时回退文字。联邦分享或其他主机、非 HTTPS 的 link 直接回退文字。
- **多文件与 caption**：一条消息可带多个 `file` 参数（Talk 25 合并文件分享），也可能带 caption；带 caption 时 Talk 把 `message` 设为 caption，正文里可能没有 `{file}` 占位符。气泡展示首张可预览图片的缩略图、首个文件名（多文件追加 `+N`，N = 其余文件数）和 caption。`format.renderMessage` / `format.renderCaption` 统一处理文件名摘要，修复带 caption 文件分享看不到文件名的问题；`{file}` 占位符被移除后不重复显示文件名。`preview.summarizeMessage` 只在视图中保存挑选过的文件元数据，不保存响应头或凭据。

### 18.2 Vela 平台适配与安全

平台能力集中在 `common/scripts/preview-platform.js`，编排在 `common/scripts/preview.js`；测试注入替身，不访问真实网络。

- 下载走官方 `@system.fetch` 的 `responseType: "file"`：成功回调 `{ code, data, headers }`，`data` 是临时文件 URI。Basic/Cookie 只放在 `header` 对象里，不写进 URL 或日志；所有预览 URL 必须是 `https://`，`fetch` 适配层也会拒绝非 HTTPS。
- 按 `@system.file` 文档把临时 URI 复制到应用缓存 `internal://cache/nctalk-preview/...`（目标不是 tmp 类型），随后显式删除缓存目标（淘汰、解码失败、撤回、页面销毁）；临时 URI 的删除是尽力而为，因为文档未说明其生命周期且 `file.delete` 不接受 tmp URI。
- `<image>` 只用于本地缓存 URI，带 `object-fit: contain`，并用 `complete` / `error` 事件驱动最终状态和回退。Vela 官方文档只列出 png/jpg；响应 Content-Type 只接受 `image/png`、`image/jpeg`（兼容拼写 `image/jpg`），webp/gif/其他类型、缺失类型或解码失败一律回退文字，不声称支持未列出的格式。
- 不依赖也不调用 `@system.downloadtask` 或 `@system.image`（`compressImage`）：它们不在 README 链接的 Vela 官方文档索引中，`src/manifest.json` 不新增对应 feature。官方 `fetch` 没有进度/中断参数，因此不实现「超过 1 MB 在进度回调里 abort」；改为等待超时（15 秒）并忽略迟到回调，迟到响应产生的临时 URI 尽力清理。
- 校验顺序：HTTP 200 → Content-Type 为受支持图片类型 → Content-Length（若存在）为合法正整数且不超过 1 MB → 能取到的临时文件/缓存文件大小也不能超限；没有 Content-Length 且取不到文件大小时按无法验证处理，丢弃并回退。响应异常、复制失败、无法验证或超限的缓存文件立即清理。

### 18.3 资源上限、缓存与清理

| 项 | 规则 |
| --- | --- |
| 自动加载数量 | 当前消息窗口最新的 4 张可预览图片（`MAX_AUTO_IMAGES = 4`）；更早的图片保持 `idle`，点击「点击加载图片」后才请求 |
| 并发 | 最多 2 个预览下载同时进行（`MAX_CONCURRENT_PREVIEWS = 2`），其余排队；同一缓存 key 的并发请求合并 |
| 预览高度 | 气泡缩略图请求 `y=160`，大图页请求 `y=320`（`THUMB_PREVIEW_HEIGHT` / `DETAIL_PREVIEW_HEIGHT`）；尺寸取整且非法值回退默认 |
| 缓存 key | `fileId:etag:previewHeight` 三段（`preview.previewCacheKey`）；文件 id、etag 或高度变化都会重新请求 |
| 缓存容量 | 每个页面管理器最多 8 个缓存条目（LRU），单文件上限 1 MB；淘汰/替换/销毁时删除缓存文件 |
| 视图数据 | 每个消息视图只保留文件元数据、状态（`idle/loading/ready/shown/failed/none`）、缓存 key 和本地 URI；不存二进制、base64、ArrayBuffer、响应头或凭据 |
| 撤回/删除 | `recalledView()` 清空文件名、缩略图字段；`syncThumbs()` 调用 `retain(keys)` 立即删除该行缓存并取消其排队/在途下载；`comment_deleted` 历史行同样没有缩略图 |
| 页面销毁 | 聊天页 `onDestroy()` 调用 `preview.dispose()`：取消排队任务、删除本页缓存文件并清理缓存目录；大图页 `onDestroy()` 同样释放自己的管理器；晚到的下载结果不会再更新已销毁页面 |
| 快照恢复 | 大图页返回聊天页走 push/back，聊天页保留消息与滚动；若只能 replace 重建聊天页，快照里的旧缓存 URI 已失效，初始化时把缩略图状态重置为 `idle` 后按新管理器重新加载 |

### 18.4 降级策略

| 情况 | 界面行为 |
| --- | --- |
| 非图片文件（PDF 等） | 纯文本文件名（多文件 `+N`），不请求预览 |
| `preview-available` 缺失或为 `no` | 纯文本文件名 |
| 不在当前最新 4 张且未点击 | 文件名 + 可点击的「点击加载图片」文字 |
| 正在加载 | 文件名 + 「图片加载中…」文字，不显示空图片框 |
| 网络失败、超时、非 200、复制失败、无临时文件 | 丢弃并回退文件名文字 |
| Content-Type 不支持（webp/gif 等） | 丢弃临时文件并回退文件名文字 |
| Content-Length/临时/缓存文件大小超限或无法验证 | 丢弃并清理缓存，回退文件名文字 |
| `<image>` 解码/加载失败 | 删除该缓存条目，状态变 `failed`，回退文件名文字 |
| 撤回、删除、`comment_deleted` | 只显示「消息已删除」占位，不显示缩略图；对应缓存清理 |
| 联邦分享、其他主机、非 HTTPS 或无法解析 `/s/{token}` 的 link | 不请求预览，回退文件名文字 |

### 18.5 布局与导航

- 气泡内顺序：`meta` → 引用行 → 固定尺寸缩略图外框（`div.msg-thumb-box`，仅 `ready/shown` 时存在）→ 文件名行（`text.msg-file`，`lines: 1`）→ 加载提示行 → 四行正文槽位 → 展开全文/回应/已读行。缩略图放在正文上方，长按仍由气泡根节点的 `@longpress` 承接；点击只放在外层 `div` 上，`<image>` 不包含子组件。
- 像素尺寸：圆屏缩略图槽位/图片宽 362px、高 150px；矩形屏宽 381px、高 150px；文件名行与提示行同宽（362/381）且 `lines: 1`。所有滚动区保持固定设计像素高度，不使用 `show`；`tests/layout.test.mjs` 断言这些尺寸和事件结构。
- `pages/image` 沿用 `pages/message` 的导航与返回方式：`ROUTE.image = "pages/image"`，`nav.navigate` push 并写入 `shared.pendingImage` 与 `shared.chatSnapshot`；返回调用 `nav.leave(ROUTE.chat, { token, name })`，并实现同步 `onBackPress()`，重复返回在 `leaving` 期间忽略。页面自身遵守固定 `bar`/`<scroll>` 像素预算（圆屏 316px、矩形屏 536px）和页面 VM 规则（`protected` + `private`，无 `data`）。
- 大图页预览槽位固定：圆屏/矩形屏卡片宽 394px/413px，内部预览框与 `<image>` 宽 362px/381px、高 240px、`object-fit: contain`；加载/失败时显示文件名（如有）与状态文字，失败不显示空框。

### 18.6 真机待验证项

当前环境没有手表或模拟器，以下按保守策略（失败即回退文字）实现，尚未在目标固件上验证：

| 待验证项 | 验收步骤 |
| --- | --- |
| 图片格式兼容 | 在账号模式分别发送 PNG、JPEG、WebP、GIF 图片：PNG/JPEG 应显示缩略图并可点开大图；WebP/GIF 若服务端预览返回非 PNG/JPEG，或 `<image>` 不能解码，应自动回退为文件名且不出现空白框/崩溃 |
| 临时 URI 生命周期与缓存复制 | 连续刷新聊天页/重新进入同一房间：观察同一 `fileId+etag+尺寸` 是否命中缓存（不重复下载）；退出聊天页后检查 `internal://cache/nctalk-preview/` 下缓存文件已删除；确认没有把临时 URI 当持久 URI 保存 |
| 公开聊天室 publicpreview | 以访客身份进入公开聊天室，发送/接收图片文件：气泡和点开的较大预览应能加载（`publicpreview/{token}`）；无密码、有密码、分享权限受限的房间分别测试，失败时回退为文件名而不是空白或崩溃；确认请求没有走 `/core/preview` |
| 账号模式与带子目录服务器 | 在 `https://host/nextcloud` 这类带前缀的服务器上测试账号模式 `/core/preview`；确认中文/空格/特殊字符文件名编码正确，Basic 认证无 401 |
| `<image>` complete/error | 断网、返回 403/404、返回损坏/伪装成 PNG 的内容、超过 1 MB 的响应：均应回退文件名；缩略图出现后应能点开大图页并返回原消息与滚动位置；长按仍打开操作条 |
| 屏幕与内存 | 在 Xiaomi Watch S3/S4/S4 Sport（466×466 圆屏）与 REDMI Watch 5（432×514 矩形屏）分别查看单图、带 caption、多文件 `+N`、长消息混合窗口；确认 4 张自动加载、并发不超过 2、更早图片点击后才加载，连续浏览/撤回后内存无持续增长 |
| 撤回/删除与缓存清理 | 图片加载中/已显示后撤回或从另一客户端删除：气泡应立即变为「消息已删除」且不显示旧缩略图，缓存文件被清理 |
