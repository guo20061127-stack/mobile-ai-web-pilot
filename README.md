# Mobile AI Web Pilot（手机网页 AI 控制器）

一款**零依赖、单文件**的 Android 手机浏览器通用油猴脚本（Userscript）。它通过 **Shadow DOM** 在任意网页上叠加一个可拖拽吸附的 `AI` 悬浮球与底部抽屉面板，让你直接用自然语言读取网页、标记元素、填表、筛选、点击、滚动以及一键导出表格（兼容 Excel / 微信在线表格 / Markdown / CSV）。

> 兼容 **Trusted Types CSP**（如 Google、GitHub 等站点），脚本内部不使用任何外部 CDN 或危险 HTML 注入。

---

## 一、核心功能

- **通用网页感知**：自动扫描当前页面可见可交互元素（按钮、链接、输入框、下拉框、复选框、Tab 等）、标题、正文摘要与 HTML 表格，**自动将密码字段值脱敏为 `[REDACTED]`**。
- **拖拽吸附悬浮球 + 底部抽屉**：专为单手触屏优化（`48×48` 触摸热区），支持左右吸附、高度展开/收起、站点级「暂停/启用」与悬浮球位置记忆。
- **双执行模式与风险拦截**：
  - `安全确认`（默认）：每一步操作都会生成卡片，点击「高亮预览 / 执行 / 取消」。
  - `低风险自动`：可自动串联执行低风险步骤；但遇到**提交、确认、支付、付款、购买、下单、删除、清空、发送、发布、登录、退出、授权、密码输入**等高风险操作时，**强制暂停并等待你手动确认**。
- **表格提取与导出**：一键提取页面 `<table>`（或降级提取可点击链接列表），支持：
  - 复制表格 TSV（直接粘贴到 Excel / 腾讯文档 / 微信在线表格）
  - 复制 Markdown 表格
  - 下载带 UTF-8 BOM 的 CSV 文件（Excel 打开不乱码）
- **零门槛离线演示模式**：默认免 API Key 即可使用内置规则引擎体验完整交互。
- **多模型接入**：支持 **Google Gemini API** 及任意 **OpenAI 兼容接口**（内置 DeepSeek、OpenAI、Kimi / Moonshot、SiliconFlow 快捷预设与自定义地址）。

---

## 二、Android 手机安装方式

任选以下一种浏览器方案安装 [`ai-web-pilot.user.js`](./ai-web-pilot.user.js)：

### 方案 A：Firefox for Android（推荐）
1. 在手机上安装 **Firefox**（Google Play 或官网）。
2. 打开 Firefox 菜单 → **扩展（Extensions）** → 安装 **Tampermonkey（篡改猴）** 或 **Violentmonkey（暴力猴）**。
3. 打开脚本管理器 → 新建脚本，将 `ai-web-pilot.user.js` 的全部内容粘贴保存（或若推送到 GitHub 后，直接打开 `raw` 链接即可一键安装）。
4. 刷新任意网页，右下角会出现蓝色 **AI** 悬浮球。

### 方案 B：Edge / Lemur / Kiwi 浏览器 + Tampermonkey
1. 在 **Microsoft Edge（Android）**、**Lemur Browser（狐猴浏览器）** 或 **Kiwi Browser** 中安装 **Tampermonkey（篡改猴）** 扩展。
2. 新建脚本粘贴 `ai-web-pilot.user.js` 保存启用（Edge/Chromium 内核若提示需要开启“允许用户脚本 / 开发者模式”，请按扩展提示打开）。
3. 刷新网页即可使用。

### 方案 C：Via 浏览器（轻量）
1. 打开 Via → **设置** → **脚本** → **添加脚本**（或导入文件）。
2. 粘贴 `ai-web-pilot.user.js` 内容，名称填 `Mobile AI Web Pilot`，匹配规则填 `*`。
   > 提示：部分精简浏览器不完整支持 `GM_xmlhttpRequest`，此时若目标网页启用了严格 CORS/CSP，建议优先使用方案 A 或方案 B。

---

## 三、内置离线指令（免 API Key）

默认处于「离线演示 / 规则引擎」模式，你可以直接输入或点击快捷指令：

| 指令示例 | 效果 |
| --- | --- |
| `总结本页` | 汇总页面标题、栏目、元素数量与正文预览 |
| `提取表格` / `导出表格` | 提取页面 HTML 表格并生成 TSV / Markdown / CSV 卡片 |
| `标记元素` / `高亮` | 在当前页面为所有可交互元素叠加编号框 |
| `滚到底部` / `滚动到顶部` / `向上滚动` | 平滑滚动页面 |
| `点击 快速录单` | 匹配页面按钮/标签并弹出确认卡片 |
| `点击 提交订单` | 触发**高风险红色确认卡片**，防止误提交 |
| `搜索 王小明` | 自动定位搜索框输入关键词并触发回车/搜索按钮 |
| `在金额输入 880` | 匹配对应输入框/下拉框并填入目标值 |

---

## 四、接入 AI 模型（解锁自由自然语言与多步规划）

打开悬浮面板 → **设置** tab：

1. **Google Gemini API**：选择 `Google Gemini API`，填入 API Key（默认模型 `gemini-2.5-flash`）。
2. **OpenAI 兼容接口**：选择 `OpenAI 兼容接口`，可一键点击预设：
   - **DeepSeek**：`https://api.deepseek.com/v1` / `deepseek-chat`
   - **OpenAI**：`https://api.openai.com/v1` / `gpt-4o-mini`
   - **Kimi (Moonshot)**：`https://api.moonshot.cn/v1` / `moonshot-v1-8k`
   - **SiliconFlow**：`https://api.siliconflow.cn/v1` / `Qwen/Qwen2.5-7B-Instruct`
   - **自定义**：填写任意兼容 `/chat/completions` 的 Base URL 与模型名。

> 你的 API Key **仅保存在本机浏览器的脚本存储中**（`GM_setValue` / `localStorage`），由脚本直接请求你配置的模型接口，不经过任何第三方中转。

---

## 五、本地体验与自动化测试

```bash
# 语法检查
node --check ai-web-pilot.user.js

# 运行零依赖单元测试（Node.js 22+）
node --test tests/pilot.test.mjs
```

也可在浏览器中直接打开 `demo/playground.html`（“星云轻办公 · 移动网页版”模拟页面），无需装油猴即可体验完整悬浮球和抽屉交互（包括密码脱敏与高风险提交拦截测试）。

---

## 六、安全规则与浏览器限制

- **不绕过验证**：脚本不会尝试绕过 CAPTCHA、滑块人机验证、登录墙或非授权访问；遇到登录或验证时需由你本人手动完成。
- **高风险强制确认**：即使切到「低风险自动」模式，涉及提交、付款、删除、发送、登录等动作也会停下来等你点「确认高风险执行」。
- **跨域 iframe / 原生 App 限制**：由于手机系统与浏览器安全沙盒限制，脚本仅作用于当前浏览器标签页的主文档（`@noframes`），无法操作其他原生 App（如个人微信）或跨域封闭 iframe。
- **单页应用兼容性**：输入操作采用原生 `HTMLInputElement` / `HTMLTextAreaElement` 的 `value` setter 并派发冒泡的 `input` 与 `change` 事件，兼容主流 React / Vue / Angular 网页表单。
