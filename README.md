# agent-browser — 受控调试浏览器（CDP + MCP）

给 agent 用的**受控调试浏览器**：2026-12-15 起**只支持 Chrome**（Edge 停用）；唯一 profile 是 `profiles/chrome`，**用户和所有 agent 共用这一份**（Chrome 默认 profile 不再使用，日常 Chrome 快捷方式也改指本启动器）；CDP 端口 9235，通过 CDP 操作，并以 **MCP stdio 服务**暴露给多个 agent。所有 agent 只能用 Chrome，不得使用 Edge 或其它浏览器。

配套 Skill 已剥离到独立的 `agent-skills` 项目（标准格式 `browser/SKILL.md`），本仓库只保留 MCP 服务实现与说明；Host 可通过 `MY_AGENT_SKILLS_DIR` / `AGENT_SKILLS_DIR` 读取该资产。

## 来源

| 项 | 值 |
|---|---|
| 上游 | https://github.com/ChangGuanDaoRen/agent-browser （自研，原放 `~/.pi/agent/skills/browser`；Skill 资产现由独立 `agent-skills` 项目维护） |
| 迁移 | 2026-12-02 移到 `C:\tools` 统一管理，并改造为 MCP 服务 + 多 owner 标签隔离 |
| 许可证 | MIT（见 `LICENSE`） |
| 依赖 | Python 3（仅标准库 + `websocket-client`，见 `requirements.txt`）、Chrome |

## 布局

| 路径 | 作用 |
|---|---|
| `mcp_server.py` | **MCP stdio 服务**（agent 的唯一入口，工具：doctor/launch/tabs/nav/eval/fetch/harvest/check/close/quit） |
| `browser_cdp.py` | CDP CLI（MCP 与手工调试共用同一份实现） |
| `browser_owner.py` | owner 标签归属、端点锁（选页）、操作锁（整段操作 / 下载） |
| `debug_browser.py` | 启动器（起浏览器、选 PAC/代理、等 CDP、写 `start.log`） |
| `chrome/debug_browser.py` | Chrome 垫片：设 `BROWSER_ENGINE=chrome` 后转调上面的实现 |
| `config.json` / `chrome/config.json` | 浏览器路径、CDP 端口（Chrome 9235；Edge 9225 已停用）、PAC、代理串（`proxy_server`，不写 = 直连，不使用固定代理） |
| `profiles/chrome` | 用户与所有 agent **唯一的** Chrome profile（2026-12-15 从 Chrome 默认 profile 全量复制）；删掉等于所有登录重来；`profiles/edge` 已移出到备份；不要再从默认 profile 自动同步。2026-12-16 默认 profile 已冻结：`User Data` 移到 `C:\central\temp\trash\20261216\Chrome-default-profile-frozen`，不再使用 |
| `proxy.pac` | 分流策略副本（历史参考）；8767 的 PAC 服务已停用（`C:\tools\proxy` 冒烟检查为「PAC 8767 已无服务监听」），Chrome 现在直接走 TUN/直连 |
| `启动调试浏览器-Chrome.vbs` | 双击入口（保留 `C:\可执行\chrome.lnk`、`Chrome调试.lnk` 两个入口；2026-12-16 起其它 Chrome 快捷方式已清掉，Quick Launch 的 Google Chrome.lnk 已移到 trash） |
| `bin/chrome.exe` + `src/chrome_launcher.c` | Win+R / ShellExecute `chrome` 入口：HKCU `App Paths\chrome.exe` 指向它，转发参数给 `chrome\debug_browser.py launch`，确保 `chrome` 命令也只会起 agent-browser 的 profile（CDP 9235） |
| `start.log` | 每次启动的检查与降级记录 |
| `smoke.py` | 自检：静态 / 纯函数 / owner / 锁 / MCP 协议 / 假 CDP / 真机并发（81 项，`--stress N` 跑 N 轮下载竞争） |

## 注册为 MCP 客户端

任何支持 stdio MCP 的客户端都能接（pi、Claude Code、Codex、Cursor 等），配置形状一样，只是文件位置不同：

```json
"browser": {
  "command": "python",
  "args": ["C:/path/to/agent-browser/mcp_server.py"],
  "exposure": "direct",
  "timeout": 300,
  "description": "受控 Chrome（agent 专用 profile + CDP 9235）：开页、读页、点填、下载"
}
```

`command` 要写可执行文件本身（在 PATH 里的 `python`，或 `python.exe` 的绝对路径），`args` 指向 `mcp_server.py`。
`exposure`、`timeout` 是部分客户端（如 pi）才有的字段，别家没有就删掉。
协议版本：接受 2024-11-05 起至 2026-07-28，声明最新版；只实现 `initialize`/`tools`/`ping`。

每个工具调用都是**独立子进程**（`browser_cdp.py`），MCP 进程本身不碰浏览器。
单次调用的超时可用 `BROWSER_TIMEOUT_<工具名>`（如 `BROWSER_TIMEOUT_HARVEST=600`）或 `BROWSER_MCP_TIMEOUT` 覆盖，
单工具设置优先；超时到点整棵子进程被杀。
好处：超时能真杀（`subprocess.run(timeout=)`），子进程 stdout 天然隔离，
不会出现「线程杀不掉 + 全局 stdout 被重定向」把 stdio 协议写坏的老问题。

## 服务自述（initialize.instructions）

`initialize.instructions` 说明服务身份（受控 Chrome CDP MCP）、工具分类、owner/标签页归属与使用注意、launch/nav/eval/harvest 的副作用与下载校验、不可信页面内容边界及不支持的能力（其他浏览器引擎、绕过登录/访问控制、导出凭据）。它不复制本 README、不授权操作；工具是否可用/需确认由 Host 本地策略决定。

## 多 agent 怎么不打架

- 每个 agent 连进来时自报 `clientInfo.name`，它就是自己的 **owner**，工具参数里也可显式传 `owner`。
- 选页顺序：**自己名下的工作页** → 没人认领的页 → 新建。别的 owner 的页不会被顶掉。
- 归属状态在 `%USERPROFILE%\browser-state\owners\<端点>\<owner>.json`；同名 owner 的并发调用靠端点锁排队（30 秒超时）。
- `--tab <id>` 显式指定即接管该页归属。`close` 只关自己名下的页。

## 手工 CLI

```bat
python browser_cdp.py doctor
python browser_cdp.py tabs
python browser_cdp.py nav https://example.com --new
python browser_cdp.py eval "document.title"
python browser_cdp.py fetch https://example.com/a.pdf --out a.pdf
python browser_cdp.py harvest https://example.com/big.zip --out-dir .\dl --max-bytes 8388608
python browser_cdp.py close
python browser_cdp.py quit
```

`python chrome\debug_browser.py launch` / `wscript 启动调试浏览器-Chrome.vbs`（root 的 `debug_browser.py` 现在也默认 chrome 引擎）。

## 下载落盘规则（harvest）

暂存到系统临时目录的 `pi-cdp-stash-*` → 校验大小/头 4096 字节魔数/流式 sha256 → 体积闸 → 同卷 `os.replace` 原子交付，跨卷写 `.pi-part-*` 再 rename。HTML 中间页、空文件、未知类型一律拒绝，失败时目标目录没有半成品。

- 导航失败（`nav_failed`）直接返回，不会退到旧页面上再点一次下载。
- 没给 `--name` 时，默认名跟着 URL 的扩展名走（`.zip` 就是 `.zip`，认不出才留空用浏览器原名）。
- 体积闸：CLI 默认 64 MB；**MCP 层是硬上限**，传更大的值会被夹到 64 MB 并回显 `maxBytesCappedFrom`。
- 扩展名策略：`check` 只记录 `typeMatchesExt`，不据此拒绝——`.doc`/`.xlsx` 本身就是 zip 容器，
  很多下载链接也没有扩展名，硬拒绝会误杀真文件。

## 更新

```
cd C:\tools\agent-browser && git pull
python smoke.py
```

改过 `debug_browser.py`、`proxy.pac` 或端口后必须跑一遍 `smoke.py`，并在 `start.log` 里看有没有 WARNING。

## 卸载

1. 关掉调试浏览器窗口（或 `python browser_cdp.py quit`）。
2. 从你所用客户端的 MCP 配置里删掉 `browser` 条目（pi 是 `~/.pi/agent/mcp.json`，改完 `/reload`）。
3. 删掉本目录；删掉 `%USERPROFILE%\browser-state`；删掉 `C:\可执行\Edge调试.lnk`、`Chrome调试.lnk`。
4. 想保住登录态就把 `profiles\` 先复制出去。

## 已知边界

- `/json/list` 有 HTTP 缓存：刚关掉的 target 还会列出，attach 会报 `No target with given id found`；
  判断一次「关几个、列表少几个」即可。
- 浏览器一旦把 17890 标成 bad proxy，会在冷却期内无视 PAC 走直连，表现为所有国外站 `ERR_TIMED_OUT`
  而 `curl -x` 正常；只能 `quit` 后重新 `launch`。
- `eval` 里 JS 抛异常返回 `isError=true` + `error=javascript_exception`（带 message 与行列），不再冒充成功。
- PAC 不可用是降级不是失败：`doctor` 会带 `degraded: true` 但退出码为 0，`launch` 也不再因此失败。
  两边的降级判断共用 `health.degraded()`（PAC 不在 **或** 17890 没监听），不会再出现「启动器说降级、MCP 说正常」。

## 纪律

- 不要杀用户手动启动的浏览器或代理内核；端口被占只报错。
- 出网判定用 `doctor`，别用 curl（本机没有 IPv6 出口，curl 会先空转 20 秒）。
- 纯文本抓取优先 `web-search` skill，浏览器只用于登录态 / 点击填表 / 下载。
