# 工作台内置离线翻译

Windows 完整安装包随附 M2M100 418M 量化模型、分词器、文本处理脚本和 ONNX Runtime Web 的 CPU WASM 后端，复用程序内置的 Node 24。用户无需安装模型服务。模型本身约 611 MiB，加载需要数 GiB 内存。运行时不下载模型、不启动 HTTP 服务，也不回退到在线服务。

在自研工作台已关联的助理私聊中开启翻译，选择「内置离线翻译」。来信自动识别，中文草稿翻译为指定语言。支持英语、西班牙语、葡萄牙语、法语、德语、意大利语、阿拉伯语、印地语、印尼语、越南语、泰语、俄语、日语和韩语。短句可能误判。每次授权最多 100 条，文字过长时提示分段，输出需要人工校对。锁定、停用及空闲后可释放进程。高级选项仍支持自备的本机 Ollama。

## 构建

从仓库根目录运行 `scripts/windows-package.ps1` 可自动准备全部资源。仅构建翻译部分时，在装好 Node.js 24.24 和 Python 3.9+ 的环境中执行以下命令。构建时需联网获取依赖、固定版本的模型和 ONNX 许可文件。只将构建脚本和清单提交到 Git，模型和依赖留在构建目录。

```sh
npm --prefix next/ui ci
npm --prefix next/Translation ci --ignore-scripts
node --test next/Translation/language.test.mjs
python -X utf8 next/Translation/fetch-model.py build/translation/model
node --use-env-proxy next/Translation/prepare.mjs build/translation
node next/Translation/smoke.mjs build/translation
```

模型来源及声明见 [MODEL-LICENSE.txt](MODEL-LICENSE.txt)。准备脚本对模型文件逐个核对大小及 SHA-256。给 fetch-model.py 增加 `--offline` 可只检查已缓存的模型。构建时在入口程序集里固定翻译清单和 Node 的摘要。启动进程前校验所有文件。完整 Windows 打包另会实际调用随包的 node.exe 运行双向翻译检查。

## 集成测试

在 Linux 上先完成 UI、Bridge 和 Checks 的 Release 构建，按仓库测试说明准备 Playwright。使用临时工作区和模拟设备，测试中不连接真实 WhatsApp 账号。

```sh
python -X utf8 next/tests/workbench_offline.py
export WS_TEST_TRANSLATION="$PWD/build/translation"
python -X utf8 next/tests/workbench_offline.py
python -X utf8 next/tests/workbench_bilingual.py --builtin
```
