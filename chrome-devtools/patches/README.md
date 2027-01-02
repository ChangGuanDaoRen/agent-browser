# Chrome DevTools MCP本地补丁说明

1. 上游：`https://github.com/ChromeDevTools/chrome-devtools-mcp`，固定版本`1.17.0`，npm包`vendor/chrome-devtools-mcp-1.17.0.tgz`，BSD-3-Clause；保留上游`LICENSE`在`node_modules/chrome-devtools-mcp/LICENSE`。
2. 安装：在`chrome-devtools/`执行`npm install --offline --ignore-scripts --no-audit --no-fund`。
3. 应用补丁：`node patches/apply-owner-patch.mjs`；校验：`node patches/apply-owner-patch.mjs --check`。
4. 补丁清单：`patches/patch-manifest.json`记录每个目标文件的原始SHA-256、补丁后SHA-256与标记`AGENT_BROWSER_OWNER_PATCH_V1`；launcher启动前核对补丁后哈希与标记，缺失即拒绝启动。
5. 原始文件SHA-256：

（1）`out/Default/gen/src/McpContext.js`：`45b4c381604bbea2a5492ffdd491e6cb2a3f34da537cd646239c8217f989cdba`

（2）`out/Default/gen/src/index.js`：`6098afc2349ace139ef9964bcd1f569722d5ef07d9f6e96d620816dae616ae92`

6. 补丁内容：

（1）`McpContext.js`：读取`BROWSER_OWNER_FILE`或`BROWSER_OWNER`+`BROWSER_OWNER_ENDPOINT`的owner状态；`#isPageTarget`只允许owner `targetId`；`newPage`拒绝已有存活页的owner并写入状态；`closePage`只关自己的页、拒绝关闭Chrome最后一个普通标签、成功后清状态；`createPagesSnapshot`前刷新owner状态。

（2）`index.js`：`oninitialized`在无`BROWSER_OWNER`时用`clientInfo.name`作为owner；设置默认`BROWSER_OWNER_ENDPOINT=http://127.0.0.1:9235`。

7. 不修改上游Chrome启动、URL校验、遥测开关逻辑；代理/配置/更新/遥测通过launcher与`config/mcp.json`控制。
8. 升级时：安装新tarball后重新核对原始哈希、重放补丁、运行`npm run check`与`tests/e2e-*.test.mjs`，再更新manifest；不要在新版本上自动套用旧补丁。
