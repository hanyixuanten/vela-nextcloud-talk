# Nextcloud Talk 接口清单

所有请求由 `src/common/scripts/api.js` 发出，统一走 OCS JSON API。客户端有两种模式，同一套端点由不同的认证方式进入：

| 模式 | 认证 | 进入条件 |
| --- | --- | --- |
| `account` | 每请求 `Authorization: Basic …` | 服务器 + 用户名 + 应用密码 |
| `public` | 先 join 拿到会话 cookie，之后每请求 `Cookie: spreed-session=…` | 房间链接（或令牌）+ 房间密码（房间有就要）+ 显示名称 |

## 公共请求头

| 头 | 值 | 为什么必须 |
| --- | --- | --- |
| `Authorization` | `Basic base64(user:appPassword)` | **仅账号模式**：应用密码认证，不用账号密码 |
| `Cookie` | `spreed-session=…` | **仅公开模式**：Talk 用 PHP 会话认访客，见下节 |
| `OCS-APIRequest` | `true` | 缺了会返回登录页 HTML，解析报错难以定位 |
| `Accept` | `application/json` | Talk 的 `reactions` 结构会让 XML 响应非法 |

POST 额外带 `Content-Type: application/json`，body 为 JSON 字符串。

## 响应信封

OCS 把真实数据包在 `ocs` 里：

```json
{
  "ocs": {
    "meta": { "status": "ok", "statuscode": 200, "message": "OK" },
    "data": [ ... ]
  }
}
```

`api.js` 判定成功的条件是：HTTP 2xx **且**（`meta.statuscode` 为 `100`、`200` 或与 HTTP 状态码一致，或没有 `meta` 但 body 可解析）。OCS v2 可能在 `meta.statuscode` 里返回 HTTP 状态码，例如发送成功时的 `201`。

## 公开聊天室（访客）端点

### 加入房间

```
POST /ocs/v2.php/apps/spreed/api/v4/room/{token}/participants/active
{ "password": "房间密码", "force": true }
```

`password` 只在房间有密码时才带——Talk 把「没有 password 字段」理解为「这个房间不需要密码」。`force: true` 跳过 409（等待室／需批准）那条分支，访客没有别的选择。成功时 `ocs.data` 是房间对象，并**同时下发会话 cookie**：

```
Set-Cookie: spreed-session=…; path=/; HttpOnly
Set-Cookie: spreed-guest-id=…; path=/; HttpOnly
```

失败：`403 {error:"password"}` 密码错、`403 {error:"ban"}` 被踢、`404` 房间不存在或没开「允许访客」。Vela 的 `fetch` 没有 cookie jar，所以 `api.js` 自己解析 `Set-Cookie`（数组或逗号拼接两种形态都处理），存进 `@system.storage` 的 `sessionCookies`，之后手动拼 `Cookie:` 头。

`ocs.data.sessionId` 与 `ocs.data.actorId` 要留下：访客的 `actorId` 是 `sha1(sessionId)`，聊天消息里的 `actorId` 就是它，聊天页靠这个判断「我发的」。

### 设置访客显示名

```
POST /ocs/v2.php/apps/spreed/api/v1/guest/{token}/name
{ "displayName": "小明" }
```

必须带上一步的会话 cookie；没有会话时 `404`（找不到 participant），不是 `401`。这是官方网页客户端的做法（`participantsService.joinConversation` → `guestName.setGuestUserName`）。发送消息时另外在 body 里带 `actorDisplayName`，两者一致即可。

### 会话失效与重新加入

访客会话一死（服务器重启、cookie 过期、房间被关、应用数据被清），后续任何请求都会拿到 **404**（Talk 通过会话解析 participant，解析不到就是「会话不存在」），而不是 401。此时 `api.js` 会重新 join 一次并**重放那条请求**：

- 重放成功 → 会话恢复，访客可能是同一个（cookie 还在时）或一个新的 actorId；
- 重放还是 404 → 报「访客会话已失效，请重试」，并在 30 秒内不再重新 join。Talk 对 token 请求有防爆破限流（`talkRoomToken`），反复 join 还会往房间里刷「访客加入」系统消息，所以宁可停下来让用户看见。

公开模式下没有会话列表可用（`GET /room` 是账号视图）；`publicRoom()` 用 `GET /ocs/v2.php/apps/spreed/api/v4/room/{token}` 读这一个房间的标题与最后消息。

## 端点

### 校验账号

```
GET /ocs/v2.php/cloud/user
```

`data` 里取 `id`、`displayname`。登录页点「连接」时调用，但**不决定凭据是否落盘**：调用前已经写过一次 storage，这里只负责取 `displayname` 与判断成功与否。

### 会话列表

```
GET /ocs/v2.php/apps/spreed/api/v4/room?includeStatus=0
```

返回数组，客户端按 `lastActivity` 降序排。用到的字段：

| 字段 | 用途 |
| --- | --- |
| `token` | 后续所有请求的路径参数，也是本地头像取色的种子 |
| `displayName` / `name` | 标题 |
| `lastActivity` | 排序 + 右侧时间 |
| `lastMessage` | 消息预览（Rich Object String） |
| `unreadMessages` | 未读角标 |

这个端点只在前台调用：会话页 `onShow` 刷新一次。1.0.20 起后台的 keeper 微服务与进程内 ticker 已整体拆除（用户明确不需要后台消息同步，后台留存只靠 manifest 声明），所以服务端不会看到来自手表的定时轮询。`tests/keepalive.test.mjs` 钉住这条形态。

### 拉取消息

```
GET /ocs/v2.php/apps/spreed/api/v1/chat/{token}?lookIntoFuture=0&limit=12&setReadMarker=0&markNotificationsAsRead=0[&lastKnownMessageId=N][&lastCommonReadId=N]
GET /ocs/v2.php/apps/spreed/api/v1/chat/{token}?lookIntoFuture=1&timeout=0&limit=12&setReadMarker=0&markNotificationsAsRead=0[&lastKnownMessageId=N][&lastCommonReadId=N]
```

- 历史方向（`0`）：无游标取最近一页；带游标只取更早的消息。
- 向前方向（`1`）：查询游标后的消息，客户端短轮询不设置 `timeout`，避免请求长期挂起。
- `X-Chat-Last-Given` 是当前方向的下一页游标，可能指向被过滤、未出现在响应列表中的记录；无此头时用消息 ID 的最小值（历史）或最大值（向前）。客户端按 ID 升序展示（最新消息在最下方），不依赖服务器排序。
- `304` 表示没有该方向的更多消息，不是请求错误。拉取不自动写已读；支持 `chat-keep-notifications` 时也禁止 GET 自动清除提醒。
- `limit` 默认 12，可由设置 `pageSize` 改为 8/12/16/24（`chat.ux`）。
- `lastCommonReadId`：客户端传入上次已知的共同已读 ID（首次显式传 0 表示需要该头）。响应头 `X-Chat-Last-Common-Read` 是所有读隐私为 public 的用户共同读到的最大消息 ID；需要服务端具备 `chat-read-status`，且本人读隐私不是 private，否则没有该头。`api.getMessages()` 把它解析成整数，缺失返回 `null`。聊天页据此给自己消息标「已读/未读」；标准 API 没有逐人已读名单。
- 回应变化可能随向前轮询返回为 `messageType: "system"`、`systemMessage: "reaction"` / `"reaction_revoked"` / `"reaction_deleted"` 的记录。这些记录本身不作为普通消息展示；若带有原消息的 `parent` 快照，可据其 `id` 更新已加载消息的回应字段。推进游标仍以 `X-Chat-Last-Given` 为准，无需开启 `includeLastKnown`。
- 编辑和撤回的变化同样以系统事件返回：`systemMessage: "message_edited"` / `"message_deleted"`，`parent` 是修改后或删除后的原消息快照。它们和回应事件一样不占时间线行、不用于推进已读标记，只更新窗口中已有的原消息；历史重新加载时原消息本身已带新内容或 `messageType: "comment_deleted"`。

### 发送消息

```
POST /ocs/v2.php/apps/spreed/api/v1/chat/{token}
{ "message": "你好" }
```

回复使用同一个端点，例如 `{ "message": "收到", "replyTo": 12345 }`。`replyTo` 是同一会话中可回复的消息 ID（JSON 整数），不是引用文本，也不是线程 ID。目标无效（如不存在、属于其他会话，或是不可回复的系统／命令消息）时，服务器返回 `400`。调用 `sendMessage(token, text, replyTo)` 时，省略第三个参数或传 `undefined` 会保持普通发送，JSON 不带 `replyTo`。

成功返回 `201`，`ocs.data` 是新建消息对象（含 `id`、`timestamp`），可以直接上屏，不必重新拉列表。回复的发送结果和后续拉取都可以带 `parent`：正常情况下是被回复的完整消息对象，但不再嵌套 `parent`；拉取时如果原消息已删除，可以收到 `{ "id": 12345, "deleted": true }`。普通消息没有 `parent`。

兼容性：上游从 Talk 8.0 开始提供 [`chat-replies`](https://nextcloud-talk.readthedocs.io/en/stable/capabilities/#80) capability，消息上的 `isReplyable` 标明是否可回复。本应用已使用 Talk 12.0 引入的 `conversation-v4`，无需更换聊天端点；普通发送不依赖回复能力。参见上游[发送消息](https://nextcloud-talk.readthedocs.io/en/stable/chat/#sending-a-new-chat-message)和[父消息结构](https://nextcloud-talk.readthedocs.io/en/stable/chat/#parent-data)。

### 编辑消息

```
PUT /ocs/v2.php/apps/spreed/api/v1/chat/{token}/{messageId}
{ "message": "修改后的内容" }
```

需要服务端提供 `edit-messages` capability（Talk 19+）。默认只能编辑自己的消息，且在发送后 24 小时内（note-to-self 会话可无限编辑，版主编辑他人消息由服务端配置决定）；只支持普通消息和文件分享的说明文字。成功返回 `200` / `202`，`ocs.data` 是一条 `systemMessage: "message_edited"` 的系统消息，其 `parent` 是修改后的完整消息。客户端用 `parent` 原地更新原行，不把系统消息插入列表；消息上的 `lastEditTimestamp` 用来显示「已编辑」。失败：`400` 超过编辑时限或参数错误、`403` 无权限或会话只读、`404` 消息不存在、`405` 不是可编辑的消息。

### 撤回（删除）消息

```
DELETE /ocs/v2.php/apps/spreed/api/v1/chat/{token}/{messageId}
```

需要 `delete-messages` capability（Talk 11.1+）。默认自己的消息可在 6 小时内撤回（服务端启用 `delete-messages-unlimited` 则不限时），版主可撤回他人消息的规则由服务端决定。成功返回 `200` / `202`，`ocs.data` 是一条 `systemMessage: "message_deleted"` 的系统消息，`parent` 是 `messageType: "comment_deleted"` 的已删除消息；客户端用它在原位置显示「消息已删除」占位，而不是新增事件行。失败：`400` 超过撤回时限、`403` 无权限、`404` 消息不存在、`405` 不是普通消息。

### 添加 / 撤销消息回应

```
POST /ocs/v2.php/apps/spreed/api/v1/reaction/{token}/{messageId}
{ "reaction": "👍" }

DELETE /ocs/v2.php/apps/spreed/api/v1/reaction/{token}/{messageId}?reaction=%F0%9F%91%8D
```

`setReaction(token, messageId, reaction, active)` 在 `active` 为 `true` 时发送 POST，`false` 时发送 DELETE。与 Talk 网页客户端一致：添加用 JSON body，撤销用 URL 编码的查询参数，不发送 body。新添加返回 `201`，已添加同一表情返回 `200`，撤销成功返回 `200`；找不到消息或要撤销的回应时可能返回 `404`。

成功时，`ocs.data` 是该消息完整的「表情 → 回应者列表」（没有回应时为 `{}`，Nextcloud 24 可能为 `[]`），不等于聊天消息中的计数。客户端将列表长度转换为「表情 → 总数」，如果响应没有可用映射则返回 `null`，与有效的空映射 `{}` 区分。当前用户已点选的表情由聊天消息的 `reactionsSelf` 提供；本次操作成功后可按 `active` 更新当前表情的选中状态。

上游从 Talk 14 / Nextcloud 24 开始提供 `reactions` capability。消息中缺少回应字段不代表服务器不支持回应。服务器只允许对符合条件的消息操作，并检查会话只读状态和参与者权限。参见上游[回应管理](https://nextcloud-talk.readthedocs.io/en/stable/reaction/)和[消息字段](https://nextcloud-talk.readthedocs.io/en/stable/chat/#receive-chat-messages-of-a-conversation)。

### 已读标记

```
POST /ocs/v2.php/apps/spreed/api/v1/chat/{token}/read
{ "lastReadMessage": 12345 }
```

首次加载最新消息或轮询收到新消息时，使用该批实际显示的最大 ID；历史分页不调用。失败不影响读消息。

## 图片文件富对象与预览端点

图片缩略图不经过 Talk OCS API，而是由 `messageParameters` 里的 `file` 富对象直接向 Nextcloud 预览路由请求。客户端只读取以下字段（`fileEntries` / `summarizeMessage`）：

| 字段 | 说明 |
| --- | --- |
| `id` | Nextcloud 文件 id，账号模式预览的 `fileId`；也是缓存 key 的一部分 |
| `name` | 显示的文件名；多文件分享取首个文件名并追加 `+N`（N = 其余文件数） |
| `mimetype` | 仅 `image/*` 进入图片预览候选；非图片文件保持纯文本文件名 |
| `size` | 原文件大小，仅作元数据保留；预览响应大小另由 Header/临时文件检查 |
| `path` | 文件路径；公开模式仅当以 `/` 开头时作为 `file` 查询参数（编码后），否则传空字符串 |
| `link` | 分享链接；公开模式从其中的 `/s/{token}` 解析 token；联邦/其他主机或非 HTTPS 链接直接回退文字 |
| `etag` | 预览缓存破坏参数，也进入缓存 key（修改后重新请求） |
| `preview-available` | 严格等于 `"yes"` 才请求预览；缺失或为 `"no"` 回退文件名文字 |
| `width` / `height` | 可选元数据，客户端不依赖它们布局（槽位固定尺寸，预览按高度请求） |

多个 `type: "file"` 参数（Talk 25 合并文件分享）按 `messageParameters` 的键顺序收集。只有当条目满足 `mimetype` 以 `image/` 开头且 `preview-available === "yes"` 时才请求缩略图；首个符合条件的图片作为缩略图。带 caption 时 Talk 会把 `message` 设为 caption 且可能没有 `{file}` 占位符：客户端仍显示文件名行（及缩略图）再显示 caption，并修复了此前带 caption 文件分享看不到文件名的问题。

### 账号模式预览

```
GET {baseUrl}/index.php/core/preview?fileId={id}&x=-1&y={previewHeight}&a=true&etag={etag}
Authorization: Basic base64(user:appPassword)
```

- `{baseUrl}` 可带子目录前缀（如 `https://cloud.example.com/nextcloud`），必须为 `https://`。
- `x=-1&y={previewHeight}` 让服务端按高度生成预览，`a=true` 保持宽高比；缩略图 `previewHeight=160`，大图页 `previewHeight=320`。
- `etag` 只用于缓存破坏；客户端缓存 key 为 `fileId:etag:previewHeight`。
- Basic 认证使用当前账号的应用密码，仅在请求头中发送，不写进 URL 或日志。

### 公开聊天室（访客）预览

```
GET {baseUrl}/index.php/apps/files_sharing/publicpreview/{token}?file={file}&x=-1&y={previewHeight}&a=true&etag={etag}
Cookie: spreed-session=...   （存在访客会话 cookie 时）
```

- 按 Talk `generatePublicSharePreviewUrl` 规则从 `file.link` 的 `/s/{token}` 解析分享 token；没有 token、非 HTTPS、其他主机（联邦分享）或无法解析时回退文字。
- `file` 仅当 `path` 以 `/` 开头时传编码后的 `path`，否则传空字符串（单文件分享忽略该参数）。查询串始终包含 `file=`。
- 路由是 Nextcloud `PublicPage`（`files_sharing.publicpreview`）；访客不使用要求登录用户的 `/index.php/core/preview`。分享密码、权限限制、404/403 等导致失败时回退文字。
- 访客请求不发送 `Authorization`；若有已保存的访客会话 cookie 则放在 `Cookie` 头，不放进 URL/日志。

### 响应校验与平台约束

客户端使用 Vela `@system.fetch` 的 `responseType: "file"` 获取临时文件 URI，再按 `@system.file` 文档复制到应用缓存 `internal://cache/nctalk-preview/...`（目标 URI 不能是 tmp 类型）并显式清理缓存目标；临时 URI 的删除只是尽力而为（`file.delete` 文档不接受 tmp URI，且临时 URI 生命周期未在文档中说明）。响应在显示前检查：

| 检查 | 处理 |
| --- | --- |
| HTTPS | 仅 `https://`；非 HTTPS 不发起请求 |
| `code` | 必须为 `200`，否则丢弃并回退文字 |
| `Content-Type` | 只接受 `image/png`、`image/jpeg`（兼容 `image/jpg`）；webp/gif/其他/缺失均回退文字。Vela 官方 `<image>` 文档只列出 png/jpg，客户端不声称支持未列出的格式，也不依赖未文档化的转码 API |
| `Content-Length` | 若存在必须为合法正整数且不超过 1 MB；若缺失则用能取到的临时/缓存文件大小验证，无法得到任何大小信息时按无法验证丢弃 |
| 文件大小 | 临时文件和复制后的缓存文件（能取到 `length` 时）均不得超过 1 MB，且必须大于 0 |
| 等待超时 | 15 秒内未返回视为超时并回退；迟到的回调被忽略，其临时 URI 尽力清理 |
| 缓存与清理 | 每个页面管理器最多 8 个缓存文件（LRU），单文件上限 1 MB；缓存命中复用本地 URI；撤回/删除、解码失败、淘汰或页面销毁时删除对应缓存文件及目录 |

官方 `fetch` 没有进度/中断参数；`downloadtask` 与 `compressImage`（`@system.image`）不在 README 链接的 Vela 文档索引中，客户端不依赖也不调用它们，`manifest.json` 不声明对应 feature。`tests/preview.test.mjs` 用注入的适配替身验证下载编排，不访问真实网络。

## 错误映射

`describeStatus()` 把 HTTP 状态翻译成人话，直接显示在界面上。请求另有 20 秒客户端超时，避免网络调用永久悬挂。

| HTTP | 界面文案 | 常见原因 |
| --- | --- | --- |
| 400 | 请求被拒绝（参数错误） | 消息为空、`replyTo` 非法 |
| 401 | 账号或应用密码错误 | 用了账号密码，或应用密码已被吊销 |
| 403 | 没有权限执行该操作 | 会议只读 |
| 404 | 会话不存在或已被删除 | token 过期、被移出会话 |
| 412 | 会话尚未开放（等待室） | 等待室开启且非主持人 |
| 413 | 消息过长 | 超过 `chat.max-length`（默认 32000） |
| 429 | 操作过于频繁，请稍后再试 | 访客提及频率限制 |
| 405 | 这条消息不支持该操作 | 编辑/撤回作用在系统消息或其他非普通消息上 |
| 5xx | 服务器错误（状态码） | 反向代理 / PHP 超时 |
| — | 网络请求失败：… | `fetch` 的 `fail` 回调，DNS、证书、代理 |

服务端 `meta.message` 比默认文案更具体时会优先显示服务端文案。

## 消息对象用到的字段

| 字段 | 说明 |
| --- | --- |
| `id` | 消息 id，同时用作本地排序游标 |
| `actorId` / `actorDisplayName` | 判断「是不是我发的」、显示作者 |
| `message` | Rich Object String，含 `{占位符}` |
| `messageParameters` | 占位符到 `{name, id, type}` 的映射；`type: "file"` 的富对象字段与图片预览端点见上文「图片文件富对象与预览端点」 |
| `timestamp` | 秒级 unix 时间 |
| `systemMessage` | 非空表示系统消息（加入/退出/改名） |
| `messageType` | `comment` / `comment_deleted` / `system` / `command` |
| `isReplyable` | 服务器标记此消息是否可回复 |
| `parent` | 可选的被回复消息对象，或已删除标记 `{ id, deleted: true }` |
| `lastEditTimestamp` | 可选；最近一次编辑的 unix 时间，只有实际编辑过且服务端支持 `edit-messages` 时才有 |
| `lastEditActorId` / `lastEditActorDisplayName` | 可选；最近一次编辑者，用于服务端审计，手表只显示「已编辑」 |
| `reactions` | 可选的「表情 → 总回应数」映射 |
| `reactionsSelf` | 可选的当前用户已回应的表情数组；未回应时可能不返回 |

Rich Object String 的展开在 `format.js` 的 `renderMessage()`：把 `{file}` 这类占位符替换成 `messageParameters.file.name`，未知占位符原样保留，避免信息丢失。
