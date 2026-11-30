# ChatGPT → Obsidian

在 Mac 上打开 Safari 里的 ChatGPT 对话，点击工具栏扩展，选择本地 Obsidian Vault 里的目录，再点击「保存」。每次保存会在所选位置创建独立文件夹，保留原对话链接和消息顺序。可以提取的图片、SVG 和画布会作为本地附件插入笔记，Mermaid 保留为 Obsidian 可以渲染的代码块。

## 选择保存目录

弹窗显示当前目录。点击子目录进入，点左箭头返回上一级，也可以直接保存到 Vault 根目录。首次默认使用 `ChatGPT`，下次打开弹窗会预选上次确认的保存位置。

只保存一段内容时，点击弹窗左下角的「选取」。在对话里移动鼠标预览高亮，点击需要的段落、代码块、列表或图表，再选目录并保存。按 Esc 可退出页面选取。

## 安装

需要 macOS、Safari、Obsidian 和 Python 3.9 或更新版本。安装前先在 Obsidian 中打开或创建一个 Vault，并用 `python3 --version` 检查 Python 版本。

1. 从 GitHub Releases 下载并解压 `chatgpt-to-obsidian-v*.zip`。在终端进入解压目录，运行下列命令。首次安装会让你选择含有 `.obsidian` 的 Vault 根目录，并启动本机桥接程序。保留终端窗口，以便第 3 步复制连接密钥。[下载最新发行包](https://github.com/Hazen223/chatgpt-to-obsidian/releases/latest)

   ```bash
   python3 bridge.py install
   ```

2. 在 Safari「设置 → 高级」启用网页开发者功能，然后到「设置 → 开发者 → Add Temporary Extension」。在文件夹选择器按 `⌘⇧G`，粘贴下面的安装目录并选中它。

   ```text
   ~/Library/Application Support/ChatGPT to Obsidian/extension
   ```

3. 到 Safari「设置 → 扩展」，选中 ChatGPT to Obsidian 并打开扩展设置。粘贴连接密钥，点击「保存并测试连接」。按 Safari 提示授权 `chatgpt.com` 和本机地址 `127.0.0.1`。
4. 打开或刷新一条 ChatGPT 对话。点击工具栏的归档盒图标，选目录并保存，看到「已存入 Obsidian」即可。

Safari 完全退出或满 24 小时后会移除临时扩展。再次试用时载入同一个安装目录。也可用下文的 Xcode 方法生成包含扩展的 macOS 应用。[Apple 的 Safari 临时扩展说明](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)

### 更新和故障排查

- 更新时从新版发行包再次运行 `python3 bridge.py install`。安装器会复用已有 Vault 和密钥，更新固定目录的扩展文件。到 Safari「设置 → 扩展」点「重新载入」，再刷新对话。若旧版是从解压目录载入的，从第 2 步改用固定安装目录。
- 若连接失败，在解压目录运行 `python3 bridge.py status`。它会检查扩展文件、本地桥接连接和 Vault 访问情况，输出不含密钥。若检查通过，在 Safari 扩展设置中重新测试连接，并确认已授权扩展访问 `127.0.0.1`。

## 保存范围

扩展从当前页面已经加载的用户消息和助手回复重建 Markdown，包括标题、强调、列表、链接、表格、公式及代码块。Obsidian 可以在阅读视图中把 Mermaid 源码渲染成图。在页面里已有可读取的渲染图时，笔记可以直接嵌入抓取的 SVG 或 PNG。原图如果因为跨域限制、未加载或大小限制而无法读取，会在对应位置显示「未提取」，浏览器也会显示未提取数量。画布或网页工件如果由隔离的嵌入页面渲染，可能只能保留提示，内容源仍可通过笔记顶部的原对话链接查看。[Obsidian 的 Mermaid 语法](https://obsidian.md/help/advanced-syntax#Diagram)

目前只读取打开的对话分支中已经加载到页面的消息。长对话可以先向上滚动加载更早的内容，正在生成的回复可以等它结束后再保存。重复点击保存会建立新的笔记文件夹，既有归档可以保留多个时间点的版本。单张附件上限 10 MiB，单篇笔记的附件总量上限 24 MiB。

## 用 Xcode 生成 macOS 应用

如果你已安装 Xcode，可在解压目录运行下面的命令，让 Apple 的打包工具生成包含 Safari 扩展的项目。打开生成的项目并运行 macOS 容器应用，以便 Safari 注册该扩展。根据你的签名设置，开发构建可能仍需在 Safari 中允许载入未签名扩展。此方式继续使用同一个本地桥接程序，扩展设置里填写安装脚本生成的密钥。[Apple 的扩展打包说明](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)

```bash
xcrun safari-web-extension-packager "$PWD/extension" \
  --macos-only --swift --copy-resources \
  --app-name "ChatGPT to Obsidian" \
  --bundle-identifier local.chatgpt-to-obsidian.app
```

如果当前 Xcode 只提供 `safari-web-extension-converter`，把命令中的工具名换成它。

## 更换 Vault 或移除

运行 `python3 bridge.py install --choose-vault` 可更换 Vault，也可把新 Vault 的路径作为 `install` 的参数。Safari 扩展可在「设置 → 扩展」中移除。下面的命令停止桥接服务并移除其配置，已导出的笔记保存在 Vault 里。

```bash
python3 bridge.py uninstall
```

## 数据与许可

导出只在点击保存后发生。对话正文、附件和来源链接经 `127.0.0.1:17361` 交给本机桥接程序，再写入所选 Vault。导出笔记包含对话内容和链接，分享笔记前请自行检查。Vault 的同步由你的 Obsidian 或系统设置管理。连接密钥由安装器在本机生成，保存在当前用户的应用支持目录与 Safari 扩展设置中。

图标基于 Lucide 的 `archive`，许可随扩展打包。[Lucide 图标来源](https://lucide.dev/icons/archive) · [图标许可](extension/icons/LICENSE.lucide.txt)
