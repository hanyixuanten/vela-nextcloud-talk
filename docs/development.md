# 本地开发

面向修改源码的开发者；安装和使用见 [README](../README.md)。

## 环境

- Node ≥ 18（项目在 v22.22.2 + aiot-toolkit 2.0.5 上验证过）
- 修改手机插件时需要 Rust 1.93（含 `wasm32-wasip2` 目标）与 Python 3

```bash
npm ci
```

仓库自带的 `.npmrc` 指向官方 npm registry，网络慢时可按需切换镜像。

## 构建

```bash
npm run build:circle    # Xiaomi Watch S3 / S4 / S4 Sport（圆屏）
npm run build:rect      # REDMI Watch 5（矩形屏）
npm run release:circle  # 正式签名包，需要 sign/ 下的证书
npm run release:rect
```

- `scripts/build-watch.cjs` 先按屏幕做条件预处理，再调用 aiot 打包。**不要直接用 AIoT-IDE 的打包按钮构建原始源码**：它不会执行条件预处理，产物体积也明显更大。
- 每次构建会清空 `dist/`，两种形状要分别构建。
- 两种屏幕共用 `config.designWidth: 480`；布局差异用条件注释（如 `<!-- if true: process.env.SHAPE === 'CIRCLE' -->`）和输入法的 `screentype` 处理，不要手动改 `manifest.json`。
- 单个页面文件超过 1 MB 时构建直接失败（由 `tests/build-watch.test.cjs` 守护）。
- 证书配置与签名规则见 [sign/README.md](../sign/README.md)。

## 测试

```bash
npm test
```

不需要模拟器，桌面 Node ≥ 18 即可。`npm test` 依次运行 `tests/run.sh`、`tests/build-watch.test.cjs` 和 `tests/bump-manifest-version.test.cjs`。

`tests/run.sh` 覆盖：

- 单元与协议：`units` / `store` / `roomlink` / `protocol` / `emoji` / `tailrows` / `about`
- 接口与页面流程：`api` / `public-api` / `login-public` / `login-save` / `setup`
- 图片预览：`preview`（URL / 资格 / 格式 / 超时 / 并发 / 缓存 / 适配层） / `image`（聊天缩略图编排与大图页）
- 平台约束与布局：`layout` / `page-vm` / `navigation` / `nav-runtime` / `tap-recovery` / `keepalive`
- 聊天交互：`chat`
- 启动网络门：`network` / `launch-gate`

其中 `layout.test.mjs` 是纯静态布局断言（设计像素、`if` 显隐、键盘占位、`<scroll>` 必须有确定的像素高度）；`page-vm.test.mjs` 检查页面不能同时声明 `data` 与 `protected` / `public` / `private`；`keepalive.test.mjs` 防止后台同步机制被加回。相关规则见 [设计说明](design.md) 第 11、12 节。

手机插件的协议测试与 v4 契约测试需要单独运行（插件本体只能编到 wasm，测试编到 host）：

```bash
cd astrobox-plugin
PATH="$HOME/.cargo/bin:$PATH" cargo test --locked --target x86_64-unknown-linux-gnu
```

真机或虚拟机联调前，可以先用本机凭据验证服务器：把 `.env.example` 复制为 `.env.local`（已在 `.gitignore` 中，权限 600），填入 `NCTALK_BASE_URL` / `NCTALK_USER` / `NCTALK_APP_PASSWORD`，然后运行

```bash
npm run check:live      # 或 node scripts/check-credentials.mjs [--file other.env]
```

它只读：依次检查 `status.php`、`/ocs/v2.php/cloud/user` 和 Talk 会话列表，只打印结论，不打印密码，也不会发送消息。

## 目录结构

```
vela-nextcloud-talk/
├── package.json / package-lock.json
├── scripts/
│   ├── build-watch.cjs           # 屏幕条件预处理 + aiot 打包
│   ├── bump-manifest-version.cjs # 发版时更新 versionName / versionCode
│   ├── check-credentials.mjs     # 联调前的只读凭据检查
│   ├── gen-icon.py / gen-bg.py / pngutil.py
│   └── sync-input-method.sh      # 重新拉取并覆盖 InputMethod
├── src/
│   ├── manifest.json             # 包名、路由、features、designWidth
│   ├── app.ux                    # 启动时读取设置并配置 API client
│   ├── i18n/                     # defaults.json（中文兜底）、en.json
│   ├── common/
│   │   ├── images/               # icon.png、bg/ 页面辉光背景
│   │   ├── styles/theme.css      # 设计令牌
│   │   └── scripts/              # api / base64 / buildinfo / emoji / format / launch /
│   │                             # modes / nav / network / protocol / roomlink /
│   │                             # shared / state / store / textlayout / translator /
│   │                             # preview / preview-platform（图片预览编排与 Vela 适配）
│   ├── components/
│   │   ├── ui/AppPill.ux
│   │   └── InputMethod/          # 三方输入法（vendored，勿手改）
│   └── pages/                    # splash / index / chat / message / image / about /
│                                 # login / setup / offline / settings
├── astrobox-plugin/              # 手机侧凭据插件（Rust → wasm），见其 README
├── tests/                        # Node 回归测试与测试替身
├── docs/                         # 开发文档
├── sign/                         # 签名证书，见其 README
└── .github/workflows/            # ci.yml、release.yml
```

`src/` 是固定目录名，不能改；`build/`、`dist/` 由 aiot-toolkit 生成。

## 屏幕形状

- 圆屏（Xiaomi Watch S3 / S4 / S4 Sport，466 × 466）与矩形屏（REDMI Watch 5，432 × 514）分别构建，共用 `config.designWidth: 480`。
- 源码中的屏幕条件注释只支持 `CIRCLE` / `RECT` 两种条件，由 `scripts/build-watch.cjs` 在打包前处理。
- 圆屏布局受弦宽约束，固定元素的位置和宽度有具体像素预算；改布局前先读 [设计说明](design.md) 第 1、2、11 节，并运行 `tests/layout.test.mjs`。

## 输入法集成

组件来自 [NEORUAA/Vela_input_method](https://github.com/NEORUAA/Vela_input_method)，固定在 commit `b6afb11`（记录在 `src/components/InputMethod/UPSTREAM_VERSION`）。升级：

```bash
sh scripts/sync-input-method.sh            # 使用内置 pin
sh scripts/sync-input-method.sh <git-ref>  # 指定分支或 commit
```

注意：

1. 词库由 `file.readText` 按包内绝对路径读取，默认 `/components/InputMethod/assets/dictionary/`；组件必须放在 `src/components/InputMethod`，换位置要传 `dictionarypath`。
2. `manifest.json` 必须声明 `system.file`（读词库）和 `system.device`（组件判断屏幕）；少一个 `aiot build` 就会以 `missing feature` 失败。
3. 词库文件用 `.txt` 后缀（内容仍是 JSON），因为部分 Vela 运行时读取包内 `.json` 会返回 `202: invalid file type`。

用法示例：

```html
<input-method
  hide="{{!editing}}"
  keyboardtype="{{keyboardType}}"
  screentype="circle"
  maxlength="5"
  vibratemode="short"
  @complete="onKeyComplete"
  @delete="onKeyDelete"
></input-method>
```

`@delete` 只给事件不给内容，删除字符要自己处理，并注意代理对（emoji 占两个 code unit）。

## 手机插件

插件目录、构建、安装和协议见 [astrobox-plugin/README.md](../astrobox-plugin/README.md)；与手表端的时序、协议 v2 和排错见 [docs/interconnect.md](interconnect.md)。

## CI 与发布

见 [docs/ci.md](ci.md)。
