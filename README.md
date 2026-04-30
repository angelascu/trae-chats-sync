# Trae Chats Sync

一个 VS Code / Trae CN 扩展，自动将 Trae CN 的聊天记录（包含 AI 回复、工具调用、工具结果）同步到当前工作区的 Markdown 文件中。

## 功能

- ✅ 自动同步 Trae CN 聊天记录到本地 Markdown 文件
- ✅ 包含完整的对话内容：用户输入、AI 回复、工具调用、工具结果
- ✅ 每个会话窗口生成一个独立文件
- ✅ 按当前工作区过滤，只同步相关对话
- ✅ 实时监听日志变化，自动增量更新
- ✅ 支持手动触发同步

## 安装

### 方式一：从 VSIX 安装

1. 下载最新的 `trae-chats-sync-0.1.0.vsix` 文件
2. 在 Trae CN 中打开扩展面板（`Ctrl+Shift+X`）
3. 点击右上角 `...` → **从 VSIX 安装...**
4. 选择下载的 `.vsix` 文件
5. 重新加载窗口（`Ctrl+Shift+P` → `Reload Window`）

### 方式二：命令行安装

```bash
trae-cn --install-extension trae-chats-sync-0.1.0.vsix
```

## 使用方法

安装后扩展会自动开始工作，在状态栏右侧可以看到同步状态图标。

### 命令

通过 `Ctrl+Shift+P` 打开命令面板，输入以下命令：

| 命令 | 说明 |
|------|------|
| `Sync Trae Chats Now` | 立即同步所有聊天记录 |
| `Toggle Auto Sync` | 开启/关闭自动同步 |
| `Open Sync Folder` | 打开同步文件夹 |

### 配置项

在 `settings.json` 中配置，或通过 `Ctrl+,` 打开设置搜索 `traechat`：

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `traechat-sync.syncFolderName` | `.trae-chats` | 同步文件夹名称 |
| `traechat-sync.autoSync` | `true` | 是否自动同步 |
| `traechat-sync.pollInterval` | `30000` | 轮询间隔（毫秒） |
| `traechat-sync.includeMetadata` | `true` | 是否包含会话元数据 |

### 状态栏图标

| 图标 | 状态 |
|------|------|
| 👁 Trae Sync | 正在监听 |
| 🔄 Syncing... | 同步中 |
| ✅ Trae Sync | 已同步 |
| ❌ Trae Sync | 出错 |
| 🚫 Trae Sync | 自动同步已关闭 |

## 输出格式

同步后会在工作区根目录下生成 `.trae-chats/` 文件夹，每个会话一个 Markdown 文件：

```
.trae-chats/
├── 2026-04-30_帮我重构这个模块.md
├── 2026-04-30_修复登录页面的Bug.md
└── 2026-04-30_优化数据库查询性能.md
```

### 文件内容示例

```markdown
# 帮我重构这个模块

## 会话信息

| 属性 | 值 |
|------|----|
| **会话ID** | 69f31ef55bae |
| **Agent** | Builder |
| **Agent类型** | builder_v3 |
| **开始时间** | 2026/4/30 17:22:21 |
| **总Token** | 68617 |
| **工作区** | d:\MyProject |

---

## 👤 用户 (1)

帮我重构这个模块

### 🤖 Builder 回复

好的，让我先看看当前的代码结构。

[Tool: Read]

#### 🔧 工具调用

- **Read**
  - `filePath`: src/main.ts

#### 📋 工具结果

```
// 文件内容...
```

### 🤖 Builder 回复

我看到代码有以下问题，建议这样重构...
```

## 工作原理

本扩展通过解析 Trae CN AI Agent 进程的日志文件来获取完整对话内容：

1. 监听 `Trae CN/logs/` 目录下的 Agent 日志文件
2. 解析 `HistoryEvent` 数据，提取完整的对话信息
3. 按 `conversation_id` 分组为独立会话
4. 按当前工作区过滤相关对话
5. 格式化为 Markdown 并写入文件
6. 通过文件监听实现增量更新

## 系统要求

- **操作系统**：Windows（目前仅测试了 Windows）
- **编辑器**：Trae CN 或 VS Code
- **Trae CN**：需要 AI Agent 日志功能（默认开启）

## 常见问题

### 同步后没有文件生成？

- 确认在 Trae CN 中进行过对话
- 检查日志目录是否存在：`%APPDATA%\Trae CN\logs\`
- 尝试手动执行 `Sync Trae Chats Now` 命令
- 查看 Output 面板中的 `Trae Chats Sync` 通道日志

### 只同步当前工作区的对话？

是的，默认只同步与当前打开的工作区相关的对话。如果需要同步所有对话，可以手动执行 `Sync Trae Chats Now` 命令。

### 如何排除同步文件夹？

在 `.gitignore` 中添加：

```
.trae-chats/
```

## 开发

```bash
# 安装依赖
npm install

# 编译
npm run compile

# 打包 VSIX
npx vsce package --allow-missing-repository
```

## 许可证

MIT
