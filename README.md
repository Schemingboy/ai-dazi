# 年度 AI 搭子

把一句话发给你电脑上的 AI，几分钟后浏览器弹出你的 2026 年度回忆：这一年陪你的几位 AI 进群聊你、猜你是哪一型人、翻完日历，再在台灯下给你写一封信。每一段都能存图分享。

![年度 AI 搭子：台灯下写信](docs/preview-letter.jpg)

也可以打开[落地页](https://schemingboy.github.io/ai-dazi/)一键复制提示词。

## 怎么用

把这段话发给你电脑上的 AI：

> 帮我做一份「年度 AI 搭子」。说明在 https://schemingboy.github.io/ai-dazi/skill.md ，照着做，做成一个 HTML，做完自动打开。

需要能在你电脑上读文件、跑命令的 AI（如豆包电脑版、WorkBuddy、Claude Code、Codex、Cursor 等），纯聊天的网页版不行。没有 Python 或 Node 也能直接运行，成品是一个单文件 HTML，双击就能看，断网可用。

## 装成技能（可选）

不想每次贴链接，也可以直接装成技能：

- **豆包电脑版**：下载 [ai-dazi.zip](docs/ai-dazi.zip) 解压，在「插件·技能·伙伴」→「技能」→「+ 添加」→「上传技能」中选中解压后的文件夹；使用时在「工作任务」里选「本地电脑」。
- **WorkBuddy**：在「专家·技能·连接器」→「技能」→「添加技能」→「上传技能」中直接选择 [ai-dazi.zip](docs/ai-dazi.zip)。

## 支持读取的记录

- **支持**：Claude Code、Codex、Cursor、Gemini CLI、Antigravity、OpenCode、GitHub Copilot CLI、Cline / Roo / Kilo、WorkBuddy、CodeBuddy、Qwen Code 等常见本机 AI 工具的聊天记录。
- **暂不支持**：各家网页版、手机 App，以及豆包自身聊天记录（可以用豆包电脑版运行本技能，读取电脑上其他 AI 工具的记录）。

## 隐私与安全

- **纯本地运行**：在你的电脑本地执行，工具本身不收集、不上传任何数据，也不修改或删除原有文件。
- **自动脱敏**：采集时会先自动遮盖常见密钥、密码、邮箱、手机号与本机路径，再交给你当前使用的 AI 生成内容；分享图片前建议自行检查一遍。
- **用完可清空**：生成文件统一放在当前目录的 `年度AI搭子-2026` 文件夹里，删除文件夹即可清理。

## 许可

代码采用 [MIT](LICENSE) 许可。角色图、音乐与字体按各自许可使用，详见 [CREDITS.md](CREDITS.md)（其中豆包角色仅限非商业使用）。非官方作品，与各公司无关。
