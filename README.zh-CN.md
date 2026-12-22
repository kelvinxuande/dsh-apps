<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/readme-header@2x.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/readme-header-light@2x.png">
    <img src="docs/brand/readme-header@2x.png" width="100%" alt="dsh-apps：不是所有事，每次都该交给 AI。">
  </picture>
</p>

# dsh-apps

**不是所有事，每次都该交给 AI。**

Apps Agent 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）的一个构建模式。它复用已经验证过的部分，只编写缺少的部分。然后它在沙箱里试运行每个新部分，只安装通过的部分。构建某个部分的智能体从不决定它是否安装：由宿主代码决定，而且要在试运行通过之后。

它是个人软件的信任层：工具由构建者之外的一方检验，以你自己拥有的代码保存，不需要模型的地方就不用模型运行。它运行在你自己的 dsh 上，你的应用库是你自己拥有的 git 仓库，它可以使用任何兼容 OpenAI 接口的模型服务，包括你自己托管的。

[English](README.md) · 中文

<p align="center">
  <a href="docs/brand/components-white-animated.svg"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/components-ink-animated.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/components-white-animated.svg">
    <img src="docs/brand/components-white@2x.png" width="100%" alt="组件图：dsh、dsh-apps 和 dsh-apps-library，以及一次构建从请求到复用的过程">
  </picture></a>
</p>

<p align="center">
  <img src="docs/brand/demo.gif" width="100%" alt="Apps Agent 构建 Carpark Finder，盲测在安装前发现一个 bug，然后 SG Weather Now 扩展并复用同一个 data.gov.sg 连接器（加速）">
</p>

**dsh**（DeepSeek Harness）是宿主：桌面应用、智能体运行时和你的配置。**dsh-apps** 是它的一个插件，加入构建模式 Apps Agent。**dsh-apps-library** 是一个 git 仓库，存放 Apps Agent 构建过的组件包，每个都附有一份条目，记录它通过的试运行。

## 为什么

生成代码很便宜，信任它却不然。

- **智能体每次运行都要把活重做一遍；软件不会。** 每次重新生成都是一次新的赌博：每次请求都可能带来新的 bug，而代码在真正运行之前看起来就已经完成了。
- **你要的大部分东西，以前都构建过。** 一个服务的连接器在下一个应用里也一样工作。它应该被复用，而不是重写。
- **不可能失败的测试什么也证明不了。** 所以一个部分只有在它的坏孪生在同样的试运行中失败之后，才能无需重新试运行就被复用。
- **构建者从不批准自己的成果。** 你提交到应用库，才算批准；Apps Agent 从不提交。

所以 Apps Agent 只把 AI 用在新东西上，其余的都用经过验证的代码。

## 它如何工作

1. **先复用。** 你的*应用库*是一个归你所有的 git 仓库，存放连接器、应用和插件；*playbook* 存放以往构建留下的指南和经验。Apps Agent 依次考虑：原样复用、为所有人修改、复制后修改、全新构建。
2. **用示例确认计划，而不是读代码。** Apps Agent 提出要构建的部分，以及 3 到 5 个示例输入和你期望的结果。无论是不是开发者，都能判断这些示例。
3. **每个新部分都要试运行。** 另一个智能体在临时的 dsh 环境中执行任务，无头浏览器按每个示例点击应用界面。
4. **对试运行做孪生校验。** 同样的试运行在坏孪生（一个故意弄坏的副本）上必须失败。
5. **安装关卡。** 如果 Apps Agent 无法让它通过，它会直接告诉你。你之后报告的问题会成为新的示例。

Apps Agent 运行在 dsh 自己的智能体循环上，并为每一次工具调用加一道钩子，防护规则和安装关卡都在其中。它还加入自己的 `apps_*` 工具、只有它能读取的 playbook，以及每个会话的运行记录。细节见[架构文档](plugins/apps/docs/architecture.md)（英文）。

## 规则

试运行通过之前，什么都不安装。只有同样的试运行在坏孪生上也失败了，组件包才算 `proven`，之后无需重新试运行即可复用。应用库中的每个组件包都带有一个状态：

| 状态 | 含义 |
|---|---|
| `proven` | 试运行通过，坏孪生失败 |
| `proposed` | 试运行时没有坏孪生、试运行之后有改动，或者只是计划 |
| `stale` | 验证时的 dsh 版本不在当前运行的版本范围内 |
| `retired` | 有误或已被取代；条目中说明由什么取代 |

指纹取自确切的文件夹；代码一改，验证即失效。

## 从个人开发者到团队

应用库是一个 git 仓库，所以团队可以像共享代码一样共享一个应用库。Apps Agent 的设计目标是在本地服务器或你的 VPC 中运行。

## 本仓库包含什么

两个 dsh 插件，以及加载它们的设置。它们建立在标准的 dsh 安装之上，本仓库没有分叉 dsh。

| 插件 | 内容 |
|---|---|
| [`plugins/apps/`](plugins/apps/README.md) | **dsh-apps**：Apps Agent 模式（位于 Creator 之后），以及展示其构建成果的 **Apps** 页面 |
| [`plugins/whitelabel/`](plugins/whitelabel/README.md) | **dsh-whitelabel**：在 dsh 的侧边栏和新对话页面显示你的品牌，并构建改名后的桌面应用 |

## 安装

- **使用 Apps Agent：** [安装脚本](installer/README.md) 会从发布版本中把两个插件装进应用，不需要任何开发工具（[分发说明](docs/distribution.md)，英文）。需要一台 Apple 芯片的 Mac，并在 设置 → 模型 中填入模型密钥；不支持 Windows。然后打开应用：**Apps Agent** 模式位于 Creator 之后，侧边栏会出现 **Apps**。
- **参与开发：** 克隆本仓库并运行 `./scripts/bootstrap.sh`，它会在缺少时安装 Node 和应用，构建并测试插件，再把它们加载进应用（[开发指南](docs/development.md#setup)，英文）。

其余文档只有英文版，见 [README](README.md#documentation)。

## 参与贡献

参与的方式是提交 issue：bug、想法，或者你希望 Apps Agent 构建的应用。不接受外部的 pull request（见 [CONTRIBUTING.md](CONTRIBUTING.md)，英文）。[行为准则](CODE_OF_CONDUCT.md) 适用于所有场合。安全漏洞请按 [SECURITY.md](SECURITY.md) 报告，不要提交 issue。

## 许可

[Apache License 2.0](LICENSE)。来自其他项目的材料及其许可列在 [`NOTICE`](NOTICE) 中。

本项目与 DeepSeek 无关联，也未获其认可。DeepSeek Harness 是 DeepSeek 自己的项目，“DeepSeek”和“DeepSeek Harness”是 DeepSeek 的商标。这里提到的模型服务商和服务（包括 BytePlus ModelArk）只是示例配置和安装脚本试用过的对象，其名称归各自所有者。
