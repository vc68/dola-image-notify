# AGENTS.md — 给 AI 维护者的说明

本仓库是一个 **Chrome / Chromium Manifest V3 浏览器扩展**（生图完成提醒：Dola / 豆包 / ChatGPT / Qwen），无构建步骤，源码即产物。

## 目录

- `manifest.json`：扩展清单，**版本号在这里**；权限（notifications、storage 等）、content script 匹配站点也在
- `background.js`：Service Worker，负责弹系统通知与通知点击跳转
- `content.js`：注入目标站点，识别「生成中 → 完成 / 失败 / 停止」状态并上报
- `options.html/js`、`popup.html/js`、`ui.css`：设置页与弹窗
- `icons/`、`gen-icons.mjs`：图标与生成脚本（Node 运行）
- `README.md`：功能、识别原理、排查方法（改识别逻辑前先读）

## 本地加载 / 调试

1. 打开 `chrome://extensions`，开启「开发者模式」
2. 「加载已解压的扩展程序」选择仓库根目录
3. 改完在扩展页点「重新加载」并刷新目标站点；Service Worker 日志在扩展卡片上点「Service Worker」

## 发版流程（发布 zip 安装包）

下载链接固定为：

```
https://github.com/vc68/dola-image-notify/releases/latest/download/dola-image-notify.zip
```

1. 修改 `manifest.json` 的 `version`
2. 提交并 push 到 `main`
3. 打包 zip：**根目录即 `manifest.json`**（排除 `.git/`、`.gitignore`），**文件名必须是 `dola-image-notify.zip`**
4. 发布 Release：
   ```bash
   gh release create v<版本> dola-image-notify.zip --repo vc68/dola-image-notify --title "v<版本>" --notes "更新说明"
   ```
5. 验证 `https://github.com/vc68/dola-image-notify/releases/latest/download/dola-image-notify.zip` 可下载且解压后根目录有 `manifest.json`

## 约束与注意

- 不要改仓库名、zip 文件名、`latest/download` 链接格式
- 没有自动化测试：改动后需在 Dola / 豆包 / ChatGPT / Qwen 实际跑一次生成，确认「完成 / 失败 / 停止」三种通知各弹一条、前台不打扰、标题常驻标记正常
- 一次生成只弹一条通知的去重逻辑不要破坏
