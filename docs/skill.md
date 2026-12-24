# 年度 AI 搭子：安装说明

这是一个给 AI 用的小工具。用户把一句话发给自己电脑上的 AI，AI 读本机里今年和各家 AI 的聊天记录，几分钟后做出一页年度回忆并在浏览器里打开。工具在用户自己的电脑上运行，不收集、不上传。

**给 AI**：按下面三步做，中间不要问用户问题。

## 1. 下载并解压

放在当前工作目录下。按顺序试，前一个不通再用下一个。

### 首选：本站的 zip

Windows：

```ps1
$ProgressPreference = "SilentlyContinue"; Invoke-WebRequest https://schemingboy.github.io/ai-dazi/ai-dazi.zip -OutFile ai-dazi.zip -UseBasicParsing -TimeoutSec 120
if ((Get-FileHash ai-dazi.zip -Algorithm SHA256).Hash -ne 'fb17d28cd18c8a69dd9daf53063bd0bcb3a9eef80b9dfee72e7b1100cd806241') { throw '校验不对，不要解压' }
Expand-Archive ai-dazi.zip -DestinationPath ai-dazi -Force
```

Mac、Linux：

```sh
curl -fsSL --connect-timeout 15 -o ai-dazi.zip https://schemingboy.github.io/ai-dazi/ai-dazi.zip &&
echo 'fb17d28cd18c8a69dd9daf53063bd0bcb3a9eef80b9dfee72e7b1100cd806241  ai-dazi.zip' | shasum -a 256 -c - &&
unzip -oq ai-dazi.zip -d ai-dazi
```

解压后 `SKILL.md` 在 `ai-dazi/SKILL.md`。

校验不对就删掉这个 zip，换下一个来源，不要用它。

### 备用一：GitHub 的压缩包下载

Windows：

```ps1
$ProgressPreference = "SilentlyContinue"; Invoke-WebRequest https://codeload.github.com/Schemingboy/ai-dazi/zip/refs/heads/main -OutFile ai-dazi-main.zip -UseBasicParsing -TimeoutSec 120
Expand-Archive ai-dazi-main.zip -DestinationPath . -Force
```

Mac、Linux：

```sh
curl -fsSL --connect-timeout 15 -o ai-dazi-main.zip https://codeload.github.com/Schemingboy/ai-dazi/zip/refs/heads/main &&
unzip -oq ai-dazi-main.zip
```

注意目录多一层名字：`SKILL.md` 在 `ai-dazi-main/SKILL.md`。

### 备用二：git

```
git clone --depth 1 https://github.com/Schemingboy/ai-dazi
```

`SKILL.md` 在 `ai-dazi/SKILL.md`。

三个都不通：告诉用户这台电脑下载不到安装包，停下。

## 2. 读 SKILL.md

用读文件的方式打开上面说的那个 `SKILL.md`，整篇读完。它所在的文件夹就是「技能目录」。`shell.html` 有 9 MB，不要读进对话。

## 3. 照做

按 `SKILL.md` 从第 0 步做到最后。
