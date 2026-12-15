# 从历史记录选择下一组实验

打开工作区右下角的 **AI**。本地单目标与本地双目标使用浏览器中的高斯过程模型。服务器问答是独立入口，切换到本地工具后无需配置服务器。

## 先用已知结果检查操作

点击“试用 PP / SEBS 合成示例”。合成数据仅用于复核软件行为。设 SEBS 的质量百分数为 $s$，取 $10,13,16,\ldots,40$，PP 的质量百分数为 $100-s$。示例的冲击响应和弯曲模量分别按下式生成。

$$
I(s)=35-0.04(s-31)^2,\qquad E(s)=1200-18s
$$

这两条曲线没有使用真实材料参数。原始表中 $s=31$ 时冲击响应达到 35 kJ/m²，弯曲模量为 642 MPa。勾选固定总量后，即使缩窄单一组分的区间，导出候选中两项的和仍应为 100 wt%。取消勾选将允许独立采样。

单目标实验可先最大化冲击响应，再把 SEBS 上限改为 25 wt%。此时历史参照改用可行范围内的最高值，模型仍利用全部入选样本拟合。双目标实验将两项都最大化，检查原始记录与预测前沿之间的差异。

## 选择训练集

1. 用工作区筛选器选定配方体系或工艺路线。只有实验中能独立控制的量才适合当作设计变量。使用性能属性作输入只能探索属性组合。
2. 缺失、已拒绝或无单位的值会排除整行。已注册属性先按合同换算单位。其他数值按显式单位分组。来源、方法、标准、温度、载荷及声明条件均参与分组。未声明的条件需要核对原始记录。
3. 选择一个可比组，核对样本数和不同设计点数。重复设计点按输入数值完全相同判定，保留所有重复观测。科研可视化还可使用公式。公式会继承原始输入条件，并检查输入与目标是否共享原始属性。
4. 指定各变量上下限。留空时使用该组的实测范围。选中至少两个同单位、非负、观测总和恒定的变量时，可以锁定总量。请只把组成这一总量的组分作为输入。算法按输入顺序逐项缩小可行区间，并给后续组分留足余量，末项取差额。这个采样方式不保证在单纯形上均匀分布。

## 读懂结果

| 读数 | 含义 | 如何使用 |
|---|---|---|
| 分组验证 MAE | 按设计点首次出现顺序轮流分到最多 5 折。同一设计的重复记录一起留出，每折仅用训练数据确定缩放参数 | 与用该折训练均值预测的 MAE 比较，越小越好。外部验证仍需独立批次 |
| 预测均值与标准差 | 输入按训练区间归一化，输出按训练均值和总体标准差标准化。RBF 核长度尺度为 $0.5\sqrt{p}$，对角正则项为 $10^{-4}$ | 标准差描述模型在该点的不确定性，图中阴影为均值上下两倍标准差 |
| 期望改进 EI | 以范围内最佳历史观测为参照，按优化方向计算正向改善量的期望，并还原到目标单位 | 仅保留最多 5 个候选。所有维度都小于各自搜索区间 3% 的邻近候选择优保留。缺少可行观测或所有 EI 为零时，按预测均值排序 |
| 双目标前沿 | 两个响应共享核矩阵，按各自方向比较预测均值，保留非支配候选 | 表格最多展示 10 个代表点。完整前沿保存在 JSON 中。另需与可行历史记录比较，核对实际收益 |

每次精确拟合支持 3 个以上不同设计点（含 3 个），最多 512 行。各变量和目标都要有变化。界面可选 500、2,000、10,000 或 20,000 个候选。矩形范围以内仍可能存在历史样本稀疏区。材料兼容性、工艺禁区和多组分联立约束需要单独核对。

## 保存和复验

导出的 JSON 标记为 `PREDICTION`。其中 `trainingRows` 为标准化前的工作单位数据，`recordIds` 保持相同行序，`cohort` 给出条件组。用相同变量顺序、方向、上下限、总量、候选数和 `result.reproducibility.seed` 重跑。新测量请经“实验接入”保存，避免把预测值写入实测列。导出文件保留本地记录标识，请按数据权限管理。

```sh
npx vitest run tests/science/designSpace.test.ts tests/science/constrainedOptimizer.test.ts tests/unit/aiService.test.ts --maxWorkers=1
```

## Server Q&A

The optional server at `POST /api/ai/proxy` accepts the [governed JSON envelope](../src/services/aiGovernance.ts). The server authenticates the user, authorizes the model alias, verifies the request scope and expiry, enforces quotas and supplies its own credentials. The browser rejects redirects and responses above 100,000 bytes. Return JSON with a nonempty `text` or `outputText` string, or an OpenAI-compatible response. The connection test should return `{"text":"OK"}`. A successful connection test does not validate model quality.

The assistant previews up to ten public records. Registered numeric measurements use canonical units and local condition-group numbers. Do not include sensitive data in the question. The assistant does not upload images or send the local optimization report automatically.
