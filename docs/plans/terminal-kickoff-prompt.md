# 终端 Claude Code 启动 prompt（复制下面整段粘贴进去）

---

你好，这是 Flavor Hunter 的重建项目。我是产品负责人，**没有全栈经验**：每一步都用大白话解释给我听，小步前进，任何不可逆的操作之前停下来问我（推送到 GitHub、改线上数据库、删除东西、轮换密钥）。

**先读这些，读完前不要写任何代码：**
1. `docs/plans/2026-12-17-master-plan.md`：总计划，包括技术栈、目标和非目标、会话拆分、待定决策。它是这次重建的最高依据。
2. `docs/research/2026-12-17-worldcuisines-overlap.md`：外部数据核查的结论（我们自己的目录作主数据，WorldCuisines 和 Wikidata 作参照源）。
3. 旧资料在 `../_backup_2026-12-17/`，先读 `README_备份说明.md`。旧的 `pkg/CLAUDE.md`、`design.md`、`hw2/PRD_Draft.md`、`hw2/User_Stories_MoSCoW.md`、`hw2/Interview_Notes.md`、研究文档、schema 和数据都在里面。**它们只是参考，不是标准答案。**

**开发标准：按下面的顺序走，每一步做完都停下来，让我确认之后再进入下一步。**

**Step 1 · 初版 CLAUDE.md + 仓库骨架**
- 用 `scaffolding-project-repo` 技能。
- 按总计划第 3 节的 monorepo 结构建目录，写初版 `CLAUDE.md`：技术栈、文档优先级、硬规则、工作流。
- `.gitignore` 必须包含 `.env*`、`.venv/`、`node_modules/`、`data/external/**` 里的大文件。另外写 `.env.example`（只写变量名，不写值）。
- 这一步先在本地 `git init`，**不要推送**。

**Step 2 · 总 PRD + 功能 PRD**
- 用 `superpowers:brainstorming` 和我对话。
- 写 `docs/PRD.md` 和 `docs/features/*.md`，功能清单从总计划第 4 节开始，和我逐个确认。
- 每个功能 PRD 的模板：用户故事、验收标准、数据依赖、埋点指标、待定问题。
- 和 design.md 冲突的地方（平台写法、决策时间目标、群体推荐、Swipe 和 Passport 是否进 MVP）要逐条问我，决定记进 `docs/decisions.md`。
- 访谈内容可以引用结论和匿名化的原话，**不要把逐字稿和录音复制进仓库**（仓库是公开的）。

**Step 3 · 迭代 CLAUDE.md**
- 按定稿的 PRD 更新 CLAUDE.md：功能范围、硬产品规则（饮食禁忌永远不能被违反、成分未知的菜默认隐藏、只推荐主菜等），以及每个功能 PRD 的路径。

**Step 4 · DESIGN.md**
- 用 `design-from-prototype` 技能。
- 原型在 `../_backup_2026-12-17/pkg/prototype/flavor-hunter-prototype.html`，旧规范在 `../_backup_2026-12-17/design.md`。
- 要求简化：删掉多余的动画，回到 iOS 原生风格（系统字体、标准导航栏和标签栏、标准 sheet、少用自定义动效）。Next.js 做移动端布局，以后会做 SwiftUI 版。
- 先给我一份"保留 / 删除 / 简化"清单让我确认，再写 `docs/DESIGN.md`。

**Step 5 · GitHub**
- 推送前先给我看要上传的文件清单，并确认里面没有密钥、没有访谈个人信息。
- 我同意后，用 `gh repo create Kmegamind/flavor-hunter --public --source . --push` 推送。
- 配好 GitHub Actions CI（lint、测试，dbt 接上之后加 `dbt build`）。

**Step 6 · GitHub Issues + Sprint 规划**
- 把每个功能 PRD 拆成 issues，每个 issue 都带验收标准、依赖关系、标签（`area:data` / `area:model` / `area:web` / `area:docs`）。
- 用 milestones 分成几个 sprint，建议这样分（可以调整）：
  - Sprint 1：Next.js Hello 页面上线到 Vercel、Supabase 项目和 migrations、数据 pipeline 的 raw 层和 staging 层（Python + dbt）
  - Sprint 2：pipeline 完整跑通（匹配、校验、去重、重校准、装载）+ dbt tests + Dagster 调度；17 维统计审计
  - Sprint 3：口味模型写成代码 + 评估工具（对比热门菜基线、bootstrap 置信区间）；Auth 和用户数据（RLS）
  - Sprint 4：Onboarding / Today / Swipe / My Taste 的 UI，AI 服务端功能，Playwright 主流程
  - Sprint 5：上线给朋友用、埋点、Tableau 看板
- 把 sprint 计划写进 `docs/sprints/`，给我确认。

**Step 7 起 · 冲刺开发**
- 用 `shipping-backlog-issues` 技能，一次做一个 issue，每个 issue 一个分支、一个 PR。
- 先写测试（`superpowers:test-driven-development`），声称完成前先跑验证（`superpowers:verification-before-completion`）。
- 数据库改动只能走 `supabase/migrations`。
- 每个 sprint 结束时写一份简短的复盘，放进 `docs/sprints/`。

现在请从读文档开始，读完用大白话告诉我：你理解的目标是什么、Step 1 你打算怎么做。说完等我确认。
