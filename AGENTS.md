# Anchor TV 开发约束

- Anchor TV 与 Tidewater、AI 后端均为独立进程；不得在启动时强制拉起其他项目。
- 视频快照由 AI 主动拉取。Anchor TV 未运行时是可选能力不可用，不是错误。
- 本机播放控制只接受发现文件令牌和固定动作；不得让模型直接提供 URL、方法名或任意脚本。
- 小电视只广播通用全屏状态；具体游戏暂停必须在独立适配器中实现。
- 删除某个适配器不得影响播放器、其他适配器或快照接口。
- B站 WebView 必须保持 sandbox、context isolation 和关闭 Node 集成。
- 修改渲染、播放协议或窗口生命周期后，运行 `npm test`、`npm run smoke` 和构建。
