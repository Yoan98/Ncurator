# CubeBun Logo 资源包

[主标志](ncurator-logo.svg) 由左小右大的蓝色镜框和右上弯钩组成。底色、镜片均透明，使用时保留画布比例。作为伙伴的眼镜时才填白色镜片并加入表情。

| 用途 | 文件 |
| --- | --- |
| 常规展示 | [SVG](ncurator-logo.svg) 和 [1024px PNG](ncurator-logo-1024.png) |
| 16–24px 小图标 | [加粗镜框 SVG](ncurator-logo-small.svg) |
| 各档位 PNG | [16–1024px](png/) |
| Windows 任务栏、快捷方式与安装包 | [系统色母版](ncurator-logo-windows-1024.png) 和 [多尺寸 ICO](ncurator-logo.ico) |
| macOS 应用图标 | [保留安全留白的 ICNS](ncurator-logo.icns) |

[打包配置](../../electron-builder.yml) 使用 [Windows ICO](../../build/icon.ico) 和 [macOS ICNS](../../build/icon.icns)，两者分别与本目录对应文件保持一致。更新时同步窗口图标 [resources/icon.png](../../resources/icon.png) 和启动页内嵌图形，并在浅色和深色背景核对小尺寸和未读角标。

macOS 的 16×16 和 32×32 单倍图使用独立的 RGB 数据与透明蒙版（`is32/s8mk`、`il32/l8mk`），保留各档双倍图。用 `NSWorkspace.icon(forFile:)` 读取应用包，核对单倍和双倍图的颜色与透明边缘。直接打开 ICNS 可能看不出系统加载小图时的杂色和白边。
