# NCurator Logo 资源包

[主标志](ncurator-logo.svg) 由左小右大的蓝色镜框和右上弯钩组成。底色、镜片均透明，使用时保留画布比例。作为伙伴的眼镜时才填白色镜片并加入表情。

| 用途 | 文件 |
| --- | --- |
| 常规展示 | [SVG](ncurator-logo.svg) 和 [1024px PNG](ncurator-logo-1024.png) |
| 16–24px 小图标 | [加粗镜框 SVG](ncurator-logo-small.svg) |
| 各档位 PNG | [16–1024px](png/) |
| Windows 任务栏、快捷方式与安装包 | [系统色母版](ncurator-logo-windows-1024.png) 和 [多尺寸 ICO](ncurator-logo.ico) |
| macOS 应用图标 | [保留安全留白的 ICNS](ncurator-logo.icns) |

主进程从 [resources/icon.png](../../resources/icon.png) 加载窗口图标。[打包配置](../../electron-builder.yml) 使用 [Windows ICO](../../build/icon.ico) 和 [macOS ICNS](../../build/icon.icns)。更新时同步启动页内嵌图形，并在浅色和深色背景核对小尺寸和未读角标。
