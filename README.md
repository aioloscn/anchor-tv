# Anchor TV

与 Tidewater 平级的独立桌面小电视组件。它不依赖 Tidewater 或 AI 后端启动：

- 55×55 桌面置顶 Mini logo，完整显示；左键展开到上次保存的进度并保持暂停，不自动播放，也不自动打开视频列表。
- 视频列表按钮位于底部控制栏全屏按钮右侧；兼容游戏暂停开关位于托盘右键菜单。
- 播放器上方天线区域可拖动窗口；左右边缘按 16:9 缩放播放器。
- Mini logo 的坐标、展开尺寸、当前来源/分集和播放进度都会持久化。
- 视频列表在点击电视其他区域后自动关闭；播放器内部不再显示右上角设置按钮。
- 双击 B站或本地视频画面可暂停，再次双击恢复播放。
- 点击电视后可用 `Ctrl+H` 切换全屏、`Esc` 退出全屏；未点击电视时快捷键不生效。
- 点击电视后可用 `Ctrl+Y` 打开或关闭当前配置的 `curtain`；没有配置幕布的视频不会出现默认黑幕。
- 点击电视后可用上下方向键调整音量；调音时音量滑块会显示 900ms，连续按键会重新计时。
- 展开播放器后右键显示紧凑的深黑“锁定鼠标穿透”菜单；锁定时游戏接收鼠标输入，悬浮控件保持隐藏。
- 解锁可再次按全局 `Ctrl+Alt+T`，或单击托盘图标；托盘右键菜单也可取消锁定。
- 本机快照接口默认监听 `127.0.0.1:5193`，AI 按需拉取。
- 全屏状态由独立适配器分发，可单独增删游戏联动。

## 运行

```powershell
npm install
npm run electron:dev
npm start
npm test
npm run smoke
npm run smoke:local
npm run smoke:production
```

`npm start` 会构建生产资源、创建或更新桌面 `Anchor TV.lnk`，然后启动小电视。旧的 `O`、
`+`、`-` 快捷键已移除。幕布只读取配置文件，不再提供鼠标拖动调整。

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
当前视频的 `keywords` 会随快照一起提供给 AI。

Anchor TV 还会把本机控制地址和每次进程启动随机生成的令牌写入
`%TEMP%/anchor-tv/control.json`。AI 后端只可通过该地址发送固定动作：
`PAUSE`、`RESUME`、`NEXT`、`PREVIOUS`、`SET_VOLUME`、`ADJUST_VOLUME` 和
`PLAY_TITLE`。位置或候选片名无法确定时不会猜测执行。可用
`ANCHOR_TV_CONTROL_DISCOVERY_FILE` 覆盖发现文件位置。

## 配置和适配器

- `config/bilibili-videos.json`：视频目录唯一来源，支持保存后热更新。
- 来源可通过 `"platform": "bilibili" | "local"` 指定平台；未填写时兼容现有配置并默认使用 B 站。
- 本地视频使用 `"platform": "local"`，并在来源或 `items` 条目中填写 `"path"`。播放器只通过 Range 接口读取配置中声明的 `.mp4` / `.webm` 文件，本地分集仍参与完整的上一集/下一集序列。
- 固定 `items` 中可逐集配置 `page`、`path`、`title`、`start`、`end` 和 `sort`。
- 可在目录根、来源或条目上配置 `volume` 百分比（0–100），优先级为分集、来源、目录根、默认 100。它只缩放实际输出，不改变界面和持久化的用户音量；界面 90% 配合来源 80% 时实际输出 72%。
- 含 `items` 的来源在视频列表中默认折叠，外层使用来源 `title`；外层标题为空时，使用所有可见内部标题以顿号拼接，最多 10 个字符并用省略号收尾。折叠箭头左侧显示子项数量，点击子项才触发播放；播放器标题使用“来源标题 + 子项标题”，上一集/下一集仍按完整扁平目录跨来源连续切换。
- 来源或条目可配置 `keywords` 数组，供 AI 区分同名作品；集合级关键词由子项继承，子项会整体覆盖。
- 来源或条目可配置 `curtain`，支持 `top`、`bottom` 和四个角上的 `width`/`height` 百分比。集合级幕布由子项继承，子项会整体覆盖；未配置时没有默认幕布，`Ctrl+Y` 只切换已配置的形状。
- 来源或条目设置 `"display": false` 后不进入视频列表和上一集/下一集序列；该标记只控制目录展示，不代表链接已经通过在线可用性检查。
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

smoke 会验证 Mini logo 完整尺寸、展开窗口尺寸持久化、视频列表点击命中、双击暂停/恢复、
右上角设置移除、托盘兼容暂停菜单、右键锁定菜单、全局穿透快捷键、锁定后控件隐藏和快照 API，
然后自动退出。
