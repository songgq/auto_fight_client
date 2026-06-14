# 自动策略对战客户端

客户端 MVP 使用 HTML + PixiJS + Vite。

## 技术判断

HTML + PixiJS 适合当前项目：战斗地图是 18×32 网格，后续需要回放播放、英雄移动、弹体、伤害数字和区域效果，PixiJS 在 2D 渲染、动画和性能上比纯 DOM 更合适。

暂不建议一开始上 Unity 或 Phaser。Unity 对当前 Web MVP 偏重，Phaser 更适合完整游戏循环；本项目核心是后端自动战斗 + 前端回放展示，PixiJS 更轻。

## 本地启动

```bash
npm install
npm run dev
```
