# NCurator Logo 资源包

这个目录是 NCurator 的 logo 成品包，可以直接复制到其他项目或设计资料里使用。

## 主要文件

- [ncurator-logo.svg](ncurator-logo.svg) 主源文件，后续想继续调整 logo 时用它。
- [ncurator-logo-small.svg](ncurator-logo-small.svg) 小尺寸专用源文件，适合生成 16-64px 小图标。
- [ncurator-logo-1024.png](ncurator-logo-1024.png) 主 PNG 图标，适合应用内展示和高清场景。
- [ncurator-logo-windows-1024.png](ncurator-logo-windows-1024.png) Windows 专用母版，有效图形占画布约 96%。
- [ncurator-logo.icns](ncurator-logo.icns) macOS 应用图标。
- [ncurator-logo.ico](ncurator-logo.ico) Windows 多尺寸应用图标，包含 16、20、24、32、40、48、64、128 和 256px 帧；16–48px 使用简化后的实色几何图形，保持蓝灰圆角底、黑色圆底、米色礼帽与笑脸及棕色点缀，避免缩成糊团。64px 及以上从 `ncurator-logo-windows-1024.png` 保留细颗粒细节。

[通用 PNG](png/) 提供 16–1024px 的界面和品牌素材。16–64px 从小尺寸 SVG 导出，macOS 和 Windows 分别维护自己的打包图标。

## 当前项目使用位置

主进程从 [resources/icon.png](../../resources/icon.png) 加载窗口图标。[打包配置](../../electron-builder.yml)为 Windows 指定 [ICO](../../build/icon.ico)，为 macOS 指定 [ICNS](../../build/icon.icns)。更新两端图标时保留各自的安全留白，Windows 小尺寸使用上面的简化帧。

## 设计说明

这版 logo 的核心是“憨厚可靠的工作伙伴”。

黑色圆形是稳定底座，代表工具的可靠性。帽檐和思考点轻微跳出圆形，表达产品里“让俺想想”的气质：不是冷冰冰地正在处理，而是像一个会帮用户琢磨办法的伙伴。
