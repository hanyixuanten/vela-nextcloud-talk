# Vela Nextcloud Talk

小米 Vela（Xiaomi Watch / 手环）上的 Nextcloud Talk 客户端，纯 Vela JS 快应用。

手表直接连接你的 Nextcloud 实例，不需要手机中转或后端服务。支持两种模式：

- **账号模式**：服务器地址 + 用户名 + 应用密码
- **公开聊天室**：房间链接（有密码就填）+ 显示名称，无需 Nextcloud 账号

## 功能

- 会话列表：未读数、最近消息预览
- 收发消息，最新消息在最下方
- 历史消息：可设置每次加载 8 / 12 / 16 / 24 条，列表顶部加载更早消息
- 长消息：气泡显示 4 行预览，点「展开全文」查看完整内容
- 引用回复、表情面板（64 个表情）、表情回应（👍 / ❤️ / 😂）
- 已读 / 未读：自己发送的消息显示共同已读状态（需服务端支持）
- 中文拼音 / 英文 / 日语罗马字输入，支持 QWERTY 与 T9 布局
- 启动网络检查、系统返回、设置、关于
- 从手机 AstroBox 插件推送凭据（可选）

## 安装到手表

### 获取安装包

在 GitHub Releases 下载正式签名包：

| 设备 | 文件 |
| --- | --- |
| Xiaomi Watch S3 / S4 / S4 Sport（466 × 466 圆屏） | `com.hanyixuanten.nctalk.release.<版本>-circle.rpk` |
| REDMI Watch 5（432 × 514 矩形屏） | `com.hanyixuanten.nctalk.release.<版本>-rect.rpk` |
| 手机 AstroBox 插件（可选） | `nctalk-credential-<版本>.abp` |

两个 RPK 的包名都是 `com.hanyixuanten.nctalk`，同一块表只安装对应的一个。升级包必须与已安装的包同签名；换过证书需要先卸载再安装，卸载会清除手表上的配置。

需要自己构建或获取调试包，见 [开发文档](docs/development.md) 与 [CI 说明](docs/ci.md)。

### 安装步骤

1. 手机安装「小米运动健康」并与手表配对。
2. 手机端进入 `我的 → 关于 → 连点「关于」进入 Debug → 第三方应用`，包名填 `com.hanyixuanten.nctalk`，选择对应屏幕的 RPK 安装。
3. 也可以用社区工具（[minstall](https://github.com/HyperionD/minstall) 等）走蓝牙安装。

### 首次启动

应用启动时会先检查网络。手表没有可用网络接口时会停在「重试」页；网络恢复后点「重试」即可。

通过检查后：

- 尚未配置账号或聊天室：进入「从手机配置」页，可以等手机推送，或点「手动输入」。
- 已经配置：进入会话列表。

## 配置

### 准备应用密码

不要使用 Nextcloud 账号密码。在 Nextcloud 网页端：

`右上角头像 → 个人设置 → 安全 → 应用密码 → 输入设备名 → 生成`

得到形如 `xxxxx-xxxxx-xxxxx-xxxxx-xxxxx` 的密码，填到手表的「应用密码」。这样即使手表丢失，也只需要吊销这一条应用密码。

### 账号模式

1. 手表上进入登录页：首次启动点「手动输入」，或从 `设置 → 账号` 进入。
2. 在「账号」标签填写服务器地址（必须 `https://`）、用户名和应用密码。
3. 点「连接」。

### 公开聊天室（无需账号）

Talk 的「公开聊天室」是用链接分享的房间。访客需要：

| 需要 | 说明 |
| --- | --- |
| 房间链接 | 如 `https://cloud.example.com/call/abc123`；也接受 `/index.php/call/…`、`/apps/spreed/call/…` 和带路径前缀的地址。只填房间令牌也可以，但必须已有服务器地址（例如之前配置过账号） |
| 房间密码 | 房间设了密码就填；没设就留空。链接里的 `?password=` 会自动读取，手填的优先 |
| 显示名称 | 聊天室里其他人看到的名字 |

配置方式：

1. 手表登录页顶部切到「公开聊天室」，填好后点「进入聊天室」；
2. 或 `设置 → 模式` 切到公开聊天室，再进配置页填写；
3. 或使用手机 AstroBox 插件，切到公开聊天室后推送。

### 从手机配置（可选）

手表上输入服务器地址和一长串应用密码很不方便，可以安装 AstroBox 插件，在手机上填表后经蓝牙推送到手表；手表会自己校验并保存。

1. 手表停在「从手机配置」页（首次启动或 `设置 → 从手机配置`）。
2. 手机 AstroBox 里打开「Talk 凭据配置」，填好服务器、用户名、应用密码；或切到公开聊天室填房间链接、密码和显示名称。
3. 先点「检测设备」找到手表，再点「发送到手表」。

插件需要支持 API Level 4 的较新 AstroBox。把 Release 里的 `.abp` 拖进 AstroBox 即可安装；不装插件也可以完全手动配置。插件说明见 [astrobox-plugin/README.md](astrobox-plugin/README.md)，协议与排错见 [docs/interconnect.md](docs/interconnect.md)。

## 使用提示

- 输入法没有收起键：点键盘上方的会话名、草稿或字段区域即可收起。聊天页收起键盘不会丢失草稿或引用。
- 长按可回复或可回应的消息，可选择「回复」或「表情」；点消息上的回应行也可以打开表情选择。
- 浏览历史消息时暂停轮询新消息，点「返回最新消息」恢复；消息列表顶部可加载更早消息。
- 子页面会先响应系统返回（收起键盘 / 操作条），再返回上一页。

## 已知限制

- **没有图片 / 文件预览**：图片和文件消息只显示文件名及文字，不下载图片。
- **没有通知推送和后台同步**：只在聊天页前台可见时每 15 秒轮询一次；离开应用后不会更新。
- **没有通话功能**。
- **仅支持 HTTPS**：手动登录、手机推送和服务器请求都拒绝明文 HTTP；依赖系统 TLS 校验，不做证书固定。
- **密码明文存储**：Vela 没有 keystore API，应用密码和房间密码以明文存在应用沙箱的 `@system.storage` 里。丢失手表或清除本地数据后，请到 Nextcloud 吊销对应的应用密码（房间密码则重新设置）。
- **公开聊天室只有单个房间**：没有会话列表和未读数；换房间需要重新填写链接。访客不能管理房间、没有联系人，能做的操作受 Talk 对访客的权限限制。
- **访客会话可能失效**：服务器重启或 cookie 过期后会自动重新加入一次；仍失败时提示「访客会话已失效，请重试」，不会反复加入。
- **服务器不可达时仍可进入应用**：启动只检查手表是否有网络接口，服务器错误会显示在会话列表里。
- **消息长度和窗口**：单条消息最多保留前 2000 个字符，气泡显示 4 行；界面至少保留 16 条消息，最多随「每次加载」设置增大。
- **表情以文字名称显示**：手表系统字体没有 emoji，界面里用「赞」「笑哭」等文字显示，发送给服务器的仍是 emoji。
- **单账号**：同一时间只保存一个 Nextcloud 账号或一个公开聊天室。
- **插件不保存密码**：每次打开插件需要重新输入；发送成功后插件会清空密码，真正的保存只发生在手表上。

## 开发文档

- [本地开发](docs/development.md)：环境、构建、测试、目录结构、输入法集成
- [CI 与发布](docs/ci.md)
- [设计说明](docs/design.md)
- [接口清单](docs/api.md)
- [手机互联协议与排错](docs/interconnect.md)
- [AstroBox 插件](astrobox-plugin/README.md)
- [签名文件](sign/README.md)

## 参考

- [Vela JS 应用开发文档](https://iot.mi.com/vela/quickapp/zh/guide/)
- [Nextcloud Talk Conversation API](https://nextcloud-talk.readthedocs.io/en/latest/conversation/)
- [Nextcloud Talk Chat API](https://nextcloud-talk.readthedocs.io/en/latest/chat/)
- [NEORUAA/Vela_input_method](https://github.com/NEORUAA/Vela_input_method)
- [AstroBox 插件文档](https://abox.run/docs/plugin-development/v2/host-api/interconnect)

## 许可

本仓库代码 MIT。`src/components/InputMethod/` 沿用上游许可，见该目录下的 `LICENSE`。`astrobox-plugin/` 依赖的 `astrobox-ng-wit` 为 MIT。
