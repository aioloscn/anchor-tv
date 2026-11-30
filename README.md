# Anchor TV

与 Tidewater 平级的独立桌面小电视组件。它不依赖 Tidewater 或 AI 后端启动：

- 55×55 桌面置顶 Mini logo，完整显示，点击后展开播放器。
- 视频列表按钮位于底部控制栏全屏按钮右侧；兼容游戏暂停设置位于电视右上角。
- 顶部 9% 区域可拖动窗口；左右边缘显示 `ew-resize` 手势并按 16:9 缩放播放器。
- 未展开的 logo 支持单击打开、按住拖动位置。
- 右上角设置按钮仅在鼠标移入电视时出现；视频列表在点击电视其他区域后自动关闭。
- 点击电视后可用 `Ctrl+H` 切换全屏、`Esc` 退出全屏；未点击电视时快捷键不生效。
- 本机快照接口默认监听 `127.0.0.1:5193`，AI 按需拉取。
- 全屏状态由独立适配器分发，可单独增删游戏联动。

## 运行

```powershell
npm install
npm run electron:dev
npm start
npm test
npm run smoke
npm run smoke:production
```

`npm start` 会构建生产资源、创建或更新桌面 `Anchor TV.lnk`，然后启动小电视。旧的 `O`、
`+`、`-` 快捷键已移除。顶部幕帘仍可按原方式单独调整高度，与 9% 窗口拖动区域无关。

开发页面使用 `127.0.0.1:5192`。B站登录态沿用
`persist:tidewater-bilibili` 分区，以便与现有播放器共用登录。

## 快照

```text
GET http://127.0.0.1:5193/api/tv/health
GET http://127.0.0.1:5193/api/tv/snapshot
GET http://127.0.0.1:5193/api/tv/events
```

独立进程未启动时，AI 应将整个来源视为不可用；进程运行但没有视频时返回
`video=null`。快照带 `sessionId/revision/observedAtMs/freshUntilMs`，后端不保留过期视频。

## 配置和适配器

- `config/bilibili-videos.json`：视频目录唯一来源，支持保存后热更新。
- `electron/anchor-tv-adapters/*.mjs`：按文件自动发现的全屏联动适配器。
- `electron/anchor-tv-adapters/tidewater.mjs`：读取同级 `../tidewater/data/anchor-tv-control.json`，
  以本机令牌通知 Tidewater 暂停；可用 `TIDEWATER_ROOT` 覆盖 Tidewater 目录。
- `project-zomboid.mjs`：通过 `%USERPROFILE%/Zomboid/Lua/` 下的独立文件桥暂停 PZ。

删除某个游戏适配器文件即可移除该联动。适配器超时、失败或游戏未启动只影响自身状态。

独占全屏游戏无法被桌面窗口覆盖；PZ 等游戏需要使用窗口化或无边框全屏。

## Tidewater 联动

Tidewater 不再自动启动 Anchor TV。两者独立启动；Tidewater Electron 正常运行时隐藏游戏内旧
小电视，避免与独立组件重复。Tidewater 只提供可选的本机暂停接收端口 `5194`。

## 验证

```powershell
npm test
npm run smoke
npm run smoke:production
```

smoke 会验证 Mini logo 完整尺寸、展开窗口、视频列表和设置按钮真实点击命中、退出清理和
快照 API，然后自动退出。
