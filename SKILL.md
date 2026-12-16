---
name: browser
description: 用受控 Chrome（agent 专用 profile，CDP 9235）打开网页、抓登录态页面、点击填表、下载文件。当需要登录后的内容、批量下载，或问「调试浏览器怎么开 / 为什么打不开」时用。纯读取的网页优先 web-search。
---

# browser（实现已搬到 C:\tools\agent-browser）

本体不在 skills 目录里；2026-12-02 迁到 `C:\tools\agent-browser\`（独立工具，多 agent 共用）。
任何支持 stdio MCP 的 agent 都能接它，服务名建议叫 **`browser`**，工具名形如 `mcp__browser__<action>`（前缀由客户端决定）。

动手前先看一眼：`C:\tools\agent-browser\README.md`（布局、owner 规则、卸载办法都在那）。

## 用哪些工具

| 工具 | 干什么 |
|---|---|
| `mcp__browser__doctor` | 探活：CDP 在不在、代理 17890、Google 是直连还是走代理。只读，先跑这个 |
| `mcp__browser__launch` | 起浏览器（**有副作用**：弹窗口，先问用户） |
| `mcp__browser__tabs` | 列页，带 owner 归属 |
| `mcp__browser__nav` | 导航到自己的页（默认复用，`new:true` 才新开） |
| `mcp__browser__eval` | 页面内跑 JS：读 DOM、点按钮、填表。JS 抛异常返回 `javascript_exception`，别当成功 |
| `mcp__browser__fetch` | 页面上下文 fetch（同源带 cookie），只收 PDF |
| `mcp__browser__harvest` | 真导航 + 原生下载：暂存→校验→原子交付 |
| `mcp__browser__check` | 校验落盘 PDF（头/EOF/md5） |
| `mcp__browser__close` | 关自己的页 |

别再直接 `python .../browser_cdp.py`——那是同一个实现的 CLI，只在 MCP 挂掉时救急用（`C:\tools\bin\agent-browser.cmd`）。

## 纪律

- **一个 owner 一页**：默认只用自己名下的页，不带 `new` 不会顶掉别的 agent 的页；`--tab <id>` 显式指定才接管。
- owner 默认取环境变量 `BROWSER_OWNER`，没有再取客户端名；同一程序开多个实例时要靠这个变量区分。
- 同一件事（打开→读→点→取）只占一个标签；冒烟测试用 `new:true` + `close_after:true`，不碰用户正在看的页。
- `doctor` 报 `cdp: down` 才是浏览器没起；`degraded: true`（代理没起）只是降级，外网站点会走直连失败，别重启浏览器。
- 出网判定用 `doctor`，不要用 curl（本机没有 IPv6 出口，会先空转 20 秒）。
- 下载一律走 `harvest`（体积闸 64 MB，MCP 层是硬上限），交付目录里不会出现半成品；导航失败会返回 `nav_failed`，别接着当下载成功。
- 纯文本抓取（文档、搜索结果）用 `web-search`，不要为读一段正文去起浏览器。

## 启动与排障

双击 `C:\可执行\chrome.lnk` 或 `Chrome调试.lnk`（同一个入口：`C:\tools\agent-browser\启动调试浏览器-Chrome.vbs`，CDP 9235），或让 MCP 调 `launch`。任务栏/快速启动里的 Google Chrome 快捷方式也指向这个入口：手动启动 Chrome 默认就是 agent-browser（CDP 9235 + `profiles/chrome`）。
启动日志在 `C:\tools\agent-browser\start.log`，降级（PAC 不可用 → 直连）那里会有 WARNING。
登录态在 `C:\tools\agent-browser\profiles\chrome`；用户和所有 agent 共用这一份（Chrome 默认 profile 已保留原样但不再使用）。Win+R 输入 `chrome` 也一样（HKCU App Paths 已指到 `bin\chrome.exe` 转发到本启动器）。Chrome 158 的 App-Bound Encryption 不能靠复制 profile 迁移 Cookie（复制后 Chrome 会丢弃解不开的 Cookie），登录要在 `profiles/chrome` 里重新做一次。**所有 agent 只能使用 Chrome，不得使用 Edge 或其它浏览器。**
