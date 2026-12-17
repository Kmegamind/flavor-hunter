# Flavor Hunter 重建总计划（2026-12-17，待批准）

## 1. 为什么重做
旧版本留下了一套很丰富的设计、一个单文件原型，以及 2,237 道 LLM 标注的菜。但有几个问题：
- 没有外部可信的数据源
- 数据和口味模型都没有经过真人验证
- 模型只有设计，没写成代码
- PRD 只是 v1 草稿

这次重做有两个目标，同时成立：
1. **产品**：一个能真正给朋友用的移动端 Web App（先用 Next.js 模拟 iOS 原生观感；所有测试通过后，再用 SwiftUI 做原生版）。
2. **作品集**：用同一个项目证明 **Data Engineer**（可重跑的 pipeline + dbt + 调度 + CI）和 **Data Scientist**（维度验证、标注一致性 α、模型对比基线、正式统计检验）的能力。

旧资料全部在 `../_backup_2026-12-17/`，只作参考，**不再当标准答案**。

## 2. 目标 / 非目标 / 反目标
- **目标**：
  - 以我们自己的菜品目录为主数据（master），外部数据源（WorldCuisines、Wikidata）作为参照层：挂外部 ID 和别名，做国家/类型一致性检查，提供扩充候选；我们的 schema 和人工校验叠加在上面
  - 口味模型写成代码，并用真人数据证明它比热门菜基线好（或者诚实地证明它不比基线好）
  - 设计简化，回到 iOS 原生风格
  - 一份总 PRD 加每个功能各一份 PRD
- **非目标**（这一轮不做）：SwiftUI 原生 App、餐厅/外卖对接、多语言、商业化
- **反目标**（做出来就算失败，即使能跑）：
  - 饮食禁忌被违反（目标违规率 0）
  - pipeline 只能手动跑一次
  - 统计结论没有置信区间
  - 为了凑简历关键词堆工具（不用 Kafka、Spark）
  - 公开仓库里出现访谈个人信息或密钥

## 3. 技术栈（我的决定，你可以推翻）
| 层 | 选择 | 理由 |
|---|---|---|
| App | Next.js（App Router）+ TypeScript，部署在 Vercel，移动端布局，iOS 观感 | 已定 |
| 后端 | Supabase：Auth（邮箱 + Google）、Postgres + pgvector、每张用户表都开 RLS | 已定 |
| LLM | 只在服务端 route handler 里调用 Anthropic API；密钥放在 Vercel 环境变量里 | 已定 |
| 数据 pipeline | Python 3.12 + uv，负责抓取、匹配、标注、校验 | DS/DE 通用 |
| 数据变换 | **dbt-core + dbt-postgres**，分 raw → staging → marts 三层，模型都带测试 | 打 DE 岗的核心 |
| 调度 | **Dagster**（与 dbt 有官方集成，资产血缘图本身就能展示）；用 GitHub Actions 每周定时跑一次 | 比 Airflow 轻，一个人也维护得动；面试时说"会 Dagster"同样被认可。想要 Airflow 关键词可以换 |
| CI | GitHub Actions：每个 PR 跑 lint、单测、`dbt build`（含测试） | |
| 分析 | Python notebooks（pandas、scipy/statsmodels、krippendorff），结果写进 `docs/research/` | 打 DS 岗 |
| 测试 | Vitest（引擎和逻辑）+ Playwright（关键用户流程）+ dbt tests + pytest | |
| 可视化 | Tableau Public（最后做，读 marts 的导出数据） | 低优先级 |

**仓库**：公开的 `Kmegamind/flavor-hunter`，用 monorepo 结构：
```
flavor-hunter/
  CLAUDE.md            项目记忆：技术栈、规则、文档优先级
  docs/
    PRD.md             总 PRD
    features/*.md      每个功能一份 PRD
    DESIGN.md          视觉和交互规范（简化版、iOS 风）
    decisions.md       决策日志
    plans/  research/  specs/
  apps/web/            Next.js
  pipeline/            Python 抓取和标注、dbt 项目、Dagster 定义
  analysis/            notebooks 和统计脚本
  supabase/migrations/ 所有数据库改动
  data/                小型种子数据；external/ 放外部原始数据
```

## 4. PRD 要不要继续改？要，而且最先改
现在只有 hw2 的 v1 草稿。存在的问题：
- 和 design.md 有冲突：平台写法不一致；决策时间目标一个是 1 分钟，一个是 45 秒；群体推荐功能在 design.md 里消失了
- Swipe、Passport、My Taste、Taste of home 这几个功能完全没有写进 PRD
- 没有数据和模型方面的需求：数据质量门槛、过敏违规率为 0、模型验证标准

CLAUDE.md、DESIGN.md、数据 schema 和功能开发都依赖 PRD 里的功能清单，所以 **PRD 是第一道门**。

**PRD 结构**：
- 总 PRD：问题、用户、访谈证据、目标和指标、范围、功能地图、非功能需求、数据和模型需求、风险
- 功能 PRD：一份一个文件，统一模板，包括用户故事、验收标准、数据依赖、埋点指标、待定问题。初步清单如下，在 PRD 会话里和你确认：
  1. Onboarding 与口味初始化
  2. Today 推荐（3 道在家做 + 3 道出去吃，含 Taste of home 保证）
  3. Swipe 发现（每 10 张一批更新画像）
  4. 反馈与学习（Loved / Fine / Not for me、反馈标签、"吃这个"）
  5. My Taste（画像、记录本、Passport 护照）
  6. 饮食规则与安全（严格排除，成分未知的默认隐藏）
  7. AI 菜品查询与菜谱（服务端调用，菜谱出来后再按饮食规则检查一遍）
  8. 账号与数据隐私
  9. 群体推荐（之前是 Should 级别：在 PRD 里决定留还是砍）
  10. **数据与模型**（内部功能：数据来源、标注门槛、验证标准）

## 5. 分阶段和会话拆分
每个会话都是一个独立对话。会话开始时先用 `superpowers:writing-plans` 写自己的小计划，再用 TDD 或 subagent 执行；结束前用 `superpowers:verification-before-completion` 核对。

### 第 0 波：正在进行
- **S0 · WorldCuisines 重合度核查** ✅ 已完成。报告：`docs/research/2026-12-17-worldcuisines-overlap.md`。
  - 结论：2,237 道菜里 623 道（27.8%）能对上，主菜只有 23%。名字完全一致的匹配人工抽查 100% 正确。
  - WorldCuisines 没有口味数据，验证不了 17 维；它的数据页面也没写明许可证。
  - 决定：**不把它当主数据源**，当作第一个外部参照源（约 620 道菜做国家、类型、别名的抽查）。附带发现 20 处国家归属不一致、约 4 组我们内部的重复菜，交给 S5 处理。

### 第 1 波：计划批准后立刻并行（互相不依赖）
- **S1 · PRD 重写**。技能：`superpowers:brainstorming`（需要和你对话做决定）。
  - 输入：备份里的 PRD 草稿、User Stories、访谈笔记（**只在本地读，不进公开仓库**）、design.md 第 17 节、研究文档。
  - 产出：`docs/PRD.md` 和 `docs/features/*.md`，冲突项的决定写进 `docs/decisions.md`。
  - **这个会话需要你参与最多。**
- **S2 · 17 维统计审计（DS）**。技能：`dataviz`。
  - 用现有的 2,237 条数据做分布、相关矩阵、因子分析/PCA、冗余维度、每个维度的区分度分析。
  - 再设计 LLM 自一致性实验（同一批菜标 3 次算 α）和小规模真人标注方案（40 道菜 × 3–5 人）。
  - 产出：`docs/research/17-dim-audit.md`，给出保留、合并或删掉哪些维度的建议，**最后由你决定**。
- **S3 · 设计规范**。技能：`design-from-prototype`。
  - 审计原型里的动画和组件，列出删减清单；按 iOS Human Interface Guidelines 简化（系统字体、标准导航栏和标签栏、标准 sheet、少用自定义动效）。
  - 产出：`docs/DESIGN.md`。功能清单先按旧 design.md 来，S1 定稿后再对齐一次。

### 第 2 波：S1 的功能清单定了之后
- **S4 · 仓库骨架 + 第一次上线**（原来的 Phase 1，在本会话或新会话做）。技能：`scaffolding-project-repo`。
  - 内容：monorepo 目录、`CLAUDE.md`（按新技术栈重写）、`.env.example`、GitHub Actions CI、issue 模板，以及把 PRD 和 DESIGN 放进仓库。
  - Next.js 的 Hello 页面部署到 Vercel（Vercel 授权这一步要你在浏览器里点）。
  - 每个功能 PRD 拆成 GitHub issues。
- **S5 · 数据 pipeline（DE）**。依赖 S0 的结论；S2 给出维度结论之前，维度先做成可配置的。
  - 流程：我们的菜品目录（master）加上 WorldCuisines 和 Wikidata（参照源）→ raw 层 → 实体匹配（把 S0 的 `analysis/worldcuisines_overlap/match.py` 正式化，挂外部 ID 和别名）→ 国家/类型一致性检查（S0 发现的 20 处冲突）→ LLM 标注 17 维和食材结构 → 校验（饮食冲突、CHECK 规则）→ 去重（near_duplicates）→ 重校准 → 装载到 Supabase。
  - dbt 分 staging 和 marts 两层，配 tests；Dagster 编排；GitHub Actions 定时跑加 CI。数据库改动全部走 `supabase/migrations`。
  - 产出：线上有完整菜品表和地区先验，`dbt build` 全绿，pipeline 一条命令就能从头重跑。

### 第 3 波
- **S6 · 口味模型 + 评估（DS）**。依赖 S2、S5。
  - 先定模型：原型里的启发式规则 vs 研究文档里的贝叶斯有序模型，用同一份数据比较后选。
  - 写成代码。我倾向**引擎只写一份 TypeScript**，供 App 使用，同时提供一个命令行工具输出排序结果，交给 Python 做评估，避免维护两份实现。如果最后选贝叶斯模型，再重新考虑用 Python。
  - 真人数据：做一个评分小工具，请 20–30 人每人给约 30 道菜打分；同时做 40 道菜的标注，算 Krippendorff α。
  - 对比：完整模型 vs 只用地区 vs 热门菜基线。用留出集上的 NDCG@k 或命中率，配 bootstrap 置信区间和配对检验，并且**提前写好判定规则**。
  - 产出：`docs/research/model-evaluation.md`。
- **S7 · App 功能开发**。依赖 S1、S3、S4、S5，S6 的引擎接口确定后接入。技能：`shipping-backlog-issues`，每个 issue 一个 PR。
  - 顺序：Auth 和用户数据表（RLS）→ Onboarding → Today → Swipe → 反馈 → My Taste → AI 服务端功能（限流、出错时的兜底）。
  - Playwright 跑通主流程：注册 → 初始化口味 → 滑 10 张 → 看到 Today。

### 第 4 波
- **S8 · 上线给朋友用**：PR 预览部署、埋点（对应 PRD 指标）、隐私说明、反馈按钮。
- **S9 · Tableau 看板**：数据质量、覆盖率、模型对比结果。
- 以后：SwiftUI 原生版（另开项目）。

### 依赖关系一览
```
S0 ─┐
S1 ─┼─► S4 ─► S7 ─► S8
S2 ─┼─► S5 ─► S6 ─┘     S9
S3 ─┘
```
文件不冲突的规则：同一时间每个会话只写自己负责的目录（S1 写 `docs/PRD.md` 和 `docs/features/`；S2 写 `analysis/` 和 `docs/research/`；S3 写 `docs/DESIGN.md`）。S4 之前还没有 git 仓库，所以第 1 波的会话**都不碰 git**，等 S4 统一提交。

## 6. 还没定、要你拍板的（在对应会话里决定）
1. 17 维是否保留或怎么调整（S2 给证据，你来定）
2. 用哪个口味模型（S6）
3. 群体推荐留还是砍；Swipe 和 Passport 是否进 MVP（S1）
4. 调度用 Dagster 还是 Airflow（默认 Dagster）
5. 真人评分去哪里招人、招多少（S6，默认 20–30 位朋友和受访者）
6. Wikidata（CC0）作为第二参照源：S0 的结论支持加入，在 S5 里做；要不要从 WorldCuisines 的约 600 道"像主菜"的新菜里扩充目录，也在 S5 里决定

## 7. 每个会话"完成"的统一标准
- 产出文件在约定位置，有真实数字，不写"应该可以"
- 有测试的就跑测试并贴出结果
- 决策写进 `docs/decisions.md`（日期、决定、原因）
- 用大白话总结给你听
