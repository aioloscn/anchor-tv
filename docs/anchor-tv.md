# Anchor TV 独立桌面组件

Anchor TV 是与 Tidewater 平级的独立 Electron 项目。它不依赖 Tidewater 或 AI 后端启动，
不随 Tidewater 窗口隐藏或关闭。已有实例由单实例锁复用。

## 运行

```powershell
npm run electron:dev
npm start
npm run smoke
```

`npm run electron:dev` 使用 `127.0.0.1:5192` 提供播放器页面，`5193` 提供只读快照 API。
生产预览必须先在项目根目录执行 `npm run build`，构建产物位于
`dist/anchor-tv/index.html`。Tidewater 不会自动启动小电视；两者由各自的桌面快捷方式
或开发命令独立启动。

`npm start` 会创建或更新桌面上的 `Anchor TV.lnk`，快捷方式直接以生产模式启动小电视，
使用 `electron/assets/anchor-tv.ico`，不依赖 PowerShell 窗口。

小电视启动后先显示 55×55 的桌面置顶 logo；图标按比例完整显示，不做向下位移。
点击 logo 会展开播放器，恢复到上次保存的集数和进度并保持暂停，不自动播放，也不自动打开视频列表；视频列表
按钮位于底部控制栏全屏按钮右侧，使用 Tidewater 歌曲列表相同的三横线图标。旧的 `O`、
`+`、`-` 快捷键已移除。

播放器上方的天线区域是独立的窗口拖动区域。幕布不再提供鼠标拖动调整，只读取当前视频配置。
电视左右两边提供 8px 缩放热区，鼠标变为左右调整手势，拖动时保持播放器 16:9。尺寸调整
结束时会与窗口坐标一起写入 `anchor-tv-window-state.json`，下次启动展开播放器时恢复上次大小；
旧版只有坐标的状态文件仍可读取，显示器工作区变小时会重新夹取到可用范围。
点击电视后可用 `Ctrl+H` 切换全屏、`Ctrl+Y` 打开或关闭当前配置的幕布，`Esc` 退出全屏；
未点击电视时这些快捷键不生效。没有配置 `curtain` 的视频不会显示默认黑幕。
按上下方向键调整音量时，播放器会临时显示音量滑块 900ms；连续调整会重置隐藏计时。
未展开的 logo 支持短按展开播放器并停留在暂停状态、按住拖动。拖动结束会把窗口坐标写入用户数据目录的
`anchor-tv-window-state.json`，下次启动恢复到该位置。播放器不再提供右上角设置按钮，
兼容游戏暂停适配器统一在托盘右键菜单的“兼容游戏暂停”子菜单中启停。
视频列表打开后，点击电视画面、幕帘或播放器其他区域都会关闭列表。
配置了 `items` 的来源会默认折叠成一个合集项，折叠箭头左侧显示子项数量：点击合集标题只展开/收起目录，点击其中子项才会播放；
外层标题为空时，折叠标题使用所有可见内部标题并以顿号分隔，最多 10 个字符。播放器左上角标题由来源标题和子项标题拼接，但上一集/下一集仍按未折叠的完整目录顺序切换。
目录根、来源或条目可设置 `volume`（0–100）作为内置音量衰减；该值只乘实际输出，不覆盖界面音量和已保存偏好。
双击 B站或本地视频画面会暂停播放，再次双击恢复；单击只聚焦播放器，不改变播放状态。

全局快捷键 `Ctrl+Alt+T` 切换鼠标穿透锁定，不要求小电视当前获得焦点。锁定后窗口仍保持
可见和置顶，但 Electron 不转发鼠标移动，也不接收点击；游戏获得完整的悬浮与点击输入。
渲染层同时关闭视频列表，并隐藏播放控制栏、进度边缘、标题、拖动手柄和缩放手柄，避免
锁定前残留的 `:hover` 状态继续显示。展开播放器后右键使用小电视自己的紧凑深黑菜单，只
提供“锁定鼠标穿透”，该菜单项只负责锁定；播放器外框和 B站 WebView 都走同一菜单，不显示
Windows 原生右键菜单。解锁只能再次按 `Ctrl+Alt+T`、单击托盘图标，或在托盘右键菜单点击
“解除鼠标穿透”；托盘左键在已锁定时直接解锁。窗口启动时默认不锁定。

任务栏/通知区域使用 B站小电视图标。右键菜单不再包含“显示小电视”，保留“收起为 logo”、
“兼容游戏暂停”、“锁定鼠标穿透”和“退出”。“退出”会关闭快照服务、渲染服务、托盘和主窗口
后结束整个独立进程，不留下后台 Electron 子进程。

正常 Electron 运行时 Tidewater 会隐藏原游戏内小电视和视频列表按钮，避免出现两个入口；
浏览器版本和 Electron smoke 测试不带 `anchorTvExternal=1`，继续使用内嵌实现做兼容回归。

独占全屏游戏无法被普通桌面窗口覆盖。需要跨游戏显示时，游戏应使用窗口化或无边框全屏。

## 本地快照

小电视只监听 `127.0.0.1`，不主动连接 AI 后端：

| 路径 | 用途 |
|---|---|
| `GET /api/tv/health` | 进程存活和是否存在当前视频 |
| `GET /api/tv/snapshot` | AI 按需拉取的最新快照 |
| `GET /api/tv/events` | 可选 SSE 快照变化订阅 |

快照字段：

```json
{
  "schemaVersion": 1,
  "sourceId": "anchor-tv",
  "sessionId": "进程级 UUID",
  "revision": 12,
  "observedAtMs": 0,
  "freshUntilMs": 0,
  "visible": true,
  "mini": false,
  "fullscreen": false,
  "video": {
    "title": "跟踪",
    "progressSeconds": 125,
    "durationSeconds": 9000,
    "playing": true
  }
}
```

没有播放视频时 `video=null`；进程未启动时整个请求不可用。这两种状态不能混为同一种。
AI 只拉取最新状态，不补发历史快照。播放器关闭或崩溃后由 `freshUntilMs` 自然失效。

## 通用全屏事件

播放器只广播自己的显示事实，不直接表达“暂停游戏”。主进程发现全屏状态切换后，
向 `electron/anchor-tv-adapters/*.mjs` 独立分发：

```js
{
  eventId: "唯一事件 ID",
  active: true,
  occurredAtMs: 0
}
```

每个适配器单独加载、单独超时、单独捕获异常。删除某个适配器文件即可删除相应游戏的
联动，不修改播放器核心，也不影响其他适配器。托盘右键菜单列出当前安装的适配器并保存启用状态。

### Tidewater

`electron/anchor-tv-adapters/tidewater.mjs` 读取同级 `../tidewater/data/anchor-tv-control.json` 中的随机令牌，
调用 Tidewater 主进程的 `POST http://127.0.0.1:5194/api/anchor-tv/fullscreen`。
Tidewater 收到进入全屏事件后调用现有 `GameSession.pause`。退出全屏不自动恢复。

### Project Zomboid

`electron/anchor-tv-adapters/project-zomboid.mjs` 写入
`%USERPROFILE%/Zomboid/Lua/PZAnchorTV_pause_cmd.txt`。PZ Lua 组件
`PZAnchorTVPauseClient.lua` 使用 `setGameSpeed(0)` 暂停游戏并写入回执。

这条文件桥不占用现有 `PZAnchorBridge_cmd.txt`。现有 `PAUSE` 命令只阻止主播互动，
不能当成实际游戏暂停。PZ 联动默认退出全屏后保持暂停，不覆盖玩家手动暂停状态。
多人模式或不支持暂停的场景必须实机确认失败关闭。

同时删除下面两个文件即可完全移除 PZ 联动：

- `anchor-tv/electron/anchor-tv-adapters/project-zomboid.mjs`
- `anchor-game-plugin-project-zomboid/pz-mod/42/media/lua/client/PZAnchorTVPauseClient.lua`

## 验证

```powershell
npm test
npm run smoke
npm run smoke:production
npm run build
```

`npm test` 不启动 GUI，验证本地快照、主动关闭清空、窗口坐标与尺寸持久化及旧格式兼容、
适配器隔离和文件删除。
`npm run smoke` 启动隐藏 Electron 实例，验证 Mini logo 尺寸与裁剪、列表点击命中、双击
暂停/恢复、右上角设置移除、托盘兼容暂停菜单、右键锁定菜单、`Ctrl+Alt+T` 全局注册、
鼠标穿透时的控件收起、退出清理、WebView 和 `5193` 健康接口。
