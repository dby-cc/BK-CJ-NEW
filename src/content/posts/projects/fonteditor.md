---
title: "FontEditor 项目更新"
published: 2026-12-22
updated: 2026-12-22
draft: false
description: "FontEditor v1.10.2：一个纯本机的 Android 字体编辑工具：导入系统字体、按字号/粗细重新烘焙轮廓、换字形，然后导出 TTF。 全部在手机上完成，没有服务器、没有 WebView、不上传任何文件。"
cover: ""
category: "项目动态"
tags: ["FontEditor"]
lang: "zh-CN"
author: "dby-cc"
sourceLink: "https://github.com/dby-cc/FontEditor"
---
> 本文由项目更新自动同步生成，来源：[github.com/dby-cc/FontEditor](https://github.com/dby-cc/FontEditor)。

## FontEditor · 字体编辑器

一个纯本机的 Android 字体编辑工具：导入系统字体、按字号/粗细重新烘焙轮廓、换字形，然后导出 TTF。 全部在手机上完成，没有服务器、没有 WebView、不上传任何文件。

- 当前版本：v1.10.2
- 最近更新：2026-12-22
- 仓库地址：https://github.com/dby-cc/FontEditor

## 最近更新要点

- 发布 v1.10.2
- 支持 `.ttf / .otf / .ttc / .mtz / .hwt`（`.zip` 同样识别）
- TTC 自动拆子字体，MTZ/HWT 自动解包内部字体
- 粗细 100–900 可调，导出的字号/粗细会真正写进轮廓
- 权限：仅读写你手动选择的字体文件，不联网
- docs: README 正文本地化收尾（承接上条清理提交）
- docs: 移除 README 中与本项目无关的路见介绍及 AI 生成的假界面图
- feat: v1.13.1 加粗内核重写、导出体积修复、预览口径统一与可变字体支持
- fix(chars): 替换范围快捷按钮改为累加多选，不再覆盖已输入字符
- docs: polish project write-up
- docs: add project UI screenshot
- docs: sync project article and UI images
- 字体编辑器 1.10.2：纯本机 Android 字体烘焙 / 字形替换工具

**[前往 GitHub 查看 →](https://github.com/dby-cc/FontEditor)**
