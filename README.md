# ResinDB Pro by SunHJ

[中文](README.zh-CN.md) · [English](README.en.md)

![Version 3.2.0](https://img.shields.io/badge/version-3.2.0-indigo)

ResinDB 是 React / TypeScript 材料数据与科研筛选工作区，提供本地 IndexedDB 数据管理、可配置 REST 客户端、公式依赖图、单位检查、统计筛选和多种科学图表。目标是让每个数字能够追溯到原始声明，让每次计算说明样本、单位、算法与限制。当前仓库交付浏览器应用及计算模块；远程鉴权、数据库服务器和真实材料测量需要独立部署或提供。

![中文愿景与功能设计图](docs/assets/vision-zh.png)

上图为 AI 设计的愿景示意；其文字与公式用于解释方向，不代表实验结果或验收截图。实际功能以以下代码说明和运行结果为准。

![材料数据与计算路径](docs/localized-vision/resindb-vision-zh.svg)

![代码交付边界](docs/current-main/resindb-current-main-zh.svg)

## 架构可视化：来源、计算与证据

![ResinDB-Pro-by-SunHJ 科学架构可编辑示意](docs/assets/atlas-v2/architecture-zh.svg)

可编辑概念图，不是外部求解器结果；实际资格必须依据源代码、条件与测试记录核验。

## 从数据到可解释决策

```mermaid
flowchart LR
  A["数据来源与原始记录"] --> B["单位、测试条件与有效性"]
  B --> C["公式依赖图与计算工作器"]
  C --> D["统计图、有效样本和筛选"]
  D --> E{"科学解释与适用域"}
  E -->|"拒绝缺失或外推"| B
  E -->|"通过复核"| F["有证据的决策"]
  classDef core fill:#0F766E,color:#fff,stroke:#5EEAD4;
  class B,C,D core;
```

这是**技术架构示意，不是实验测量图**。区分 DEMO/SYNTHETIC 与真实 MEASURED 数据，遇到 `UNKNOWN`/`INVALID` 不得猜测单位或把缺失值补成零。修改后应分别执行 `npm run validate:docs`、`npm run validate:compute`、`npm test`、`npm run build`，浏览器交互另以 UI 测试为准。

## 安装与运行

```bash
nvm install
nvm use
npm ci
npm run dev -- --host 127.0.0.1
```

使用 `.nvmrc` 指定的 Node 22.23.3（引擎范围 >=22.13.0 <23）。首次进入演示工作区显示 13 条演示记录，实际数量始终以界面为准。KaTeX 与字体随本地构建打包，不依赖外部公式 CDN。生产构建运行 `npm run build`，用 `npm run preview` 预览；部署设置参见 [.env.example](.env.example)。

## 高通量实验数据接入原型

主工具栏的“实验接入”支持 CSV 长表和 JSON v1 批量文件、逐文件字段映射、后台 Worker 校验、重复与冲突预览、原子保存及接入历史。每条测量保留批次、样品、运行、重复序号、原始值和单位、测试条件、仪器、源行号及 SHA-256 摘要。相同身份的不同内容会阻止整批提交；不完整数量保存在隔离区。

保存后可将合格记录送入现有科研分析。独立重复与不同条件分别组织，发布前读取权威数据并仅新增，避免覆盖已修改记录。一次接入最多 20 个文件、50,000 行，单文件 20 MiB、整批 40 MiB。当前接收仪器导出的文件；实时仪器控制和服务器采集接口属于后续适配层。

使用步骤、字段合同与合成示例见[高通量实验接入指南](docs/HIGH_THROUGHPUT_INGESTION.md)。执行 `npm run test:experiments` 验证接入模块；构建后执行 `npm run test:experiments:ui` 验证真实 Chromium / IndexedDB / Worker 链路。

## 使用策略

1. 先确认数据身份、来源、许可证与保密级别，区分 DEMO / SYNTHETIC / MEASURED / IMPORTED。
2. 导入后核对原始字段、单位、方法、温度和载荷；平面 CSV 的单位必须出现在源表头声明中，不从属性名猜测。
3. 编辑样本或批量修改后查看重建的 quantity 状态；UNKNOWN / INVALID 先解决原因再分析。
4. 新建公式声明输出单位；无量纲明确填 `1`。先用“测试”查看状态，再保存依赖图。
5. 选择实际有效的 X/Y 属性；查看散点的有效样本数，再运行聚类、Pareto、TOPSIS 或 Mahalanobis。
6. 记录条件、随机种子、归一化、输入集合和排除原因；导出后与原始记录复核。

## 数理程式与科学边界

### 严格数量与单位

$$
q_{\mathrm{can}}=s_u q_{\mathrm{raw}},\qquad q_{\mathrm{raw}},q_{\mathrm{can}}\in\mathbb{R}_{\mathrm{finite}}
$$

完整十进制/科学记数法解析拒绝 `12abc`、十六进制、空值、无穷和非零下溢。原始字符串、单位、测试方法、温度、载荷与溯源保存于数量记录；canonical 单位由属性注册表定义（例如密度为 g/cm³、应力为 MPa）；公式模块另行执行 SI 量纲缩放。只有 VALID 的有限 canonical 值进入计算。UNKNOWN/INVALID 不通过 raw 值重新获准。没有单位不猜测默认单位。核心数量与公式单位符号区分大小写；不支持的 mPa 不会被解释为 MPa。

### 量纲传播

$$
\begin{aligned}
\mathbf{d}(q)&=(a,b,c,d),\qquad [q]=M^aL^bT^c\Theta^d \\
\mathbf{d}(xy)&=\mathbf{d}(x)+\mathbf{d}(y),\qquad \mathbf{d}(x/y)=\mathbf{d}(x)-\mathbf{d}(y) \\
x+y&\text{ 要求 }\mathbf{d}(x)=\mathbf{d}(y)
\end{aligned}
$$

四维 SI 指数向量跟随依赖图传播；加减要求同维，乘除组合维度，指数与 log/exp/三角函数参数须无量纲。受限解析器不执行任意 JavaScript。兼容输入先换算，结果再换成声明的输出单位；25 MPa + 0.1 GPa 输出为 0.125 GPa。

### 比强度

$$
\sigma_s=\frac{\sigma_y}{\rho},\qquad [\sigma_s]=\mathrm{MPa\,cm^3/g}
$$

使用 `拉伸屈服应力 / 密度`，不把 tensile break 当作 tensile yield，不用 0 或 1 填补缺失。两项须对应可比较的材料及测试状态；比强度不是结构件安全许可。

### 比模量

$$
E_s=\frac{E_f}{\rho},\qquad [E_s]=\mathrm{MPa\,cm^3/g}
$$

使用弯曲模量与密度。单位注册表支持 Pa/kPa/MPa/GPa、g/cm³/kg/m³，以及这里的输出复合单位。未声明单位的旧记录可做 NUMERIC_ONLY 运算，但不得宣称 DIMENSION_CHECKED。混合有单位与无单位输入返回 UNKNOWN。

### 冲击与刚度描述性乘积

$$
I_{CE}=\frac{a_{\mathrm{Charpy}}E_f}{10000},\qquad [I_{CE}]=\mathrm{MPa\,kJ/m^2}
$$

默认历史指标保留 ÷10000 比例并改正输出单位。只迁移 ID、名称、旧公式、旧单位完全匹配的内置默认项，并保留历史；用户自定义公式不被覆盖。Charpy 与 Izod 为不同试验，不作别名互换，也不把此乘积称为认证韧性评分。

### TOPSIS 筛选

$$
r_{ij}=\frac{x_{ij}-\min_i x_{ij}}{\max_i x_{ij}-\min_i x_{ij}},\quad v_{ij}=w_jr_{ij},\quad C_i=\frac{D_i^-}{D_i^++D_i^-}
$$

成本型指标翻转方向。权重先按最大值缩放再归一化，数值先缩放后计算极差，距离采用稳定 hypot。缺失默认排除，显式插补须声明数值和溯源；没有指标时没有排名、没有前三名。全常数指标中合格候选得到中性 0.5，表示无法区分。

### 雷达轮廓

$$
z_j=20+80\frac{n_{<j}+\tfrac12n_{=j}}{n_j}
$$

科研雷达在当前候选的共同有限属性上显示组内 midrank；至少三个共同轴。20–100 映射为视觉展示约定。坐标值与多边形面积不代表质量、均衡分或全能等级。没有足够有效轴时显示不可用，不补零。

### 成对散点与主成分

$$
\mathcal{S}_{xy}=\{i:x_i,y_i\in\mathbb{R}_{\mathrm{finite}}\},\quad X_c=X-\bar X,\quad Z=X_cW_k
$$

默认坐标为真实字段“密度 / 熔体质量流动速率”。Canvas、K-Means 和 Pareto 复用同一成对有效样本；其他稀疏属性不使普通散点消失。更换坐标或样本会清除旧聚类/前沿并取消旧 Worker。PCA 使用完整案例，先做全矩阵最大绝对值缩放；这不等于逐特征标准化，跨单位解释前须人工设计特征。

相关报告按 Pearson r 的符号显示正负方向，以 |r| 描述当前样本的关联强度；R² 是决定系数，不是置信度。偏度只作为样本不对称性的描述，零偏度不能确认正态分布。p 值与斜率区间依赖抽样及模型假设；显著相关不确认因果、物理机理或配方反推能力，预测误差须用独立数据核验。

### 聚类与帕累托

$$
\min_{\mu,c}\sum_i\|x_i-\mu_{c_i}\|_2^2,\qquad x\prec y\iff(\forall j:x_j\le y_j)\land(\exists j:x_j<y_j)
$$

K-Means 的实际工作量来自当前有效样本与去重坐标，不来自属性并集，也不补齐缺失。前沿依照各目标方向判断非支配；相同 X/Y 不重复建立目标。本机运行基准测量 TS/WASM 执行路径，不是仪器或材料校准。随机种子、后端选择和实际样本数须随分析保存。

### Mahalanobis 筛查

$$
D_M^2=(x-\mu)^T\Sigma_\lambda^{-1}(x-\mu),\qquad n_{\mathrm{complete}}>p
$$

先排除缺失/无效属性，再检查有效记录数 n 是否严格大于特征数 p。核心采用正则化与分解求解，界面报告实际 n/p；未超阈值只表示没有被该统计规则标记，不证明材料物理有效。

### Carreau–Yasuda 流变代理

$$
\eta(\dot\gamma)=\eta_\infty+(\eta_0-\eta_\infty)\left[1+(\lambda\dot\gamma)^a\right]^{(n-1)/a}
$$

当前流变界面由 MFR 规则生成确定性代理点，再做有界拟合，未测量真实剪切曲线。必须有正有限 MFR；缺失时不默认为 5。代理点、拟合与原始观测分开标识；正值筛选、对数坐标及导出范围均有门禁。

### 温移与活化关系

$$
\log_{10}a_T=-\frac{C_1(T-T_r)}{C_2+T-T_r},\qquad \ln k=\ln A-\frac{E_a}{RT}
$$

WLF 与 Arrhenius 位于独立计算模块；温度基准、量纲与有效域由对应入口决定。不能将摄氏数直接当开尔文，不能把公式编辑器有限单位注册表当通用单位代数。拟合须保留输入和残差检查。本地 Carreau/WLF/Weibull 沙箱拒绝空值、非有限数、域外参数与无法表示的结果，不会静默夹取参数。

### 热分析动力学

$$
\ln\!\left(\frac{\beta}{T_p^2}\right)=\ln\!\left(\frac{AR}{E_a}\right)-\frac{E_a}{RT_p}
$$

Kissinger 分析依赖多个升温速率与对应绝对峰温。其线性关系有模型假设，不通过曲线拟合自动确认反应机理或实际工艺窗口。负数、重复退化条件和不足观测应按模块错误处理。

### Weibull 与 Prony

$$
F(x)=1-e^{-(x/\eta)^m},\quad x>0;\qquad E(t)=E_\infty+\sum_jE_je^{-t/\tau_j}
$$

Weibull 形状、尺度及 63.2% 分位有输入域含义，不是制造质量认证。Prony 模态参数描述指定数据及时间域；外推与寿命结论需要额外测量依据。

### 不确定性模拟

$$
\begin{aligned}
X_j^{(b)}&\sim\mathcal N(\mu_j,\sigma_j^2),\qquad \sigma_j=|\mu_j|p_j/100\\
Y^{(b)}&=f(X^{(b)}),\qquad I_{0.90}=[Q_{0.05}(Y),Q_{0.95}(Y)]
\end{aligned}
$$

Monte Carlo 按独立正态分布抽样，百分比控件表示相对于输入均值绝对值的标准差。输出是经验模拟分位区间，不是参数置信区间；应记录输入标准差、抽样次数和随机种子，本实现不推断输入相关性。模拟与确定性“测试”共享量纲公式执行器，包括派生公式依赖：密度 `0.958 g/cm³` 在零方差时，两条路径均输出 `958 kg/m³`。每次请求绑定单位与数量资格，并复用数值字典，避免旧 canonical 数值覆盖抽样，也不逐次深拷贝材料记录。统计量采用量级缩放与补偿归约；不可表示的统计量或 KDE 绘图区间明确报错。改变公式、输出单位、依赖、样本或输入标准差，会作废旧结果。模拟不替代真实试验。

### 核密度与高斯过程

$$
\hat f_h(x)=\frac1{nh}\sum_iK\!\left(\frac{x-x_i}{h}\right),\qquad \mu_*=k_*^T(K+\sigma_n^2I)^{-1}y
$$

KDE 平滑程度取决于带宽。Gaussian Process、贝叶斯优化、多目标代理及响应面输出都是模型预测；采集候选不是已验证配方。核矩阵正则化与有效样本检查只处理数值问题，不消除样本偏差。

### Copula 联合概率与显示网格

$$
\widehat F_X(t)=\frac1n\sum_{i=1}^n\mathbf1\{x_i\le t\},\qquad
P(X\le x,Y\le y)=C_\rho\!\left(\widehat F_X(x),\widehat F_Y(y)\right)
$$

Worker 先对并列观测采用平均秩，以 $(r_i-0.5)/n$ 构造伪观测并变换为正态得分，再估计相关系数；用于密度的相关系数限制在 $[-0.999,0.999]$。阈值概率采用包含等号的经验累积分布，包含并列值；上界之外返回完整边缘概率，独立比较基线使用同一 ECDF。

对于 $0<u,v<1$、$|\rho|<1$，令 $a=\Phi^{-1}(u)$、$b=\Phi^{-1}(v)$，代码计算

$$
C_\rho(u,v)=uv+\frac1{2\pi}\int_0^{\arcsin\rho}
\exp\!\left[-\frac{(a-b)^2}{4(1-\sin\theta)}-\frac{(a+b)^2}{4(1+\sin\theta)}\right]\,d\theta.
$$

`src/compute/gaussianCopula.ts` 对 [Plackett 相关导数公式](https://doi.org/10.1093/biomet/41.3-4.351) 作角变量代换，使用有界自适应 Simpson 积分；零相关、概率边界和完全相关极限单独处理。由此 $C(u,1)=u$、$C(1,v)=v$、$C(1,1)=1$、$C_0(u,v)=uv$，概率还受 Fréchet 界限约束。显示密度网格只用于绘图，不再用于固定步长概率累加；调节网格密度不能改变阈值概率。回归测试使用解析中位象限公式及独立的条件正态积分参考值。此结果是拟合相依模型下的估计，不是实测失效率或因果关系；尾部推断受样本量和边缘分布假设限制。

### 连续坐标响应面与图层

$$
\widehat y=\beta_0+\beta_1x_1+\beta_2x_2+\beta_{11}x_1^2+\beta_{22}x_2^2+\beta_{12}x_1x_2,\qquad
\begin{bmatrix}2\beta_{11}&\beta_{12}\\\beta_{12}&2\beta_{22}\end{bmatrix}x_*=-\begin{bmatrix}\beta_1\\\beta_2\end{bmatrix}.
$$

RSM 保留负响应和真实物理坐标。Copula 与 RSM 使用有界自定义色彩单元，在相邻网格中心的中点建立单元边界；连续 `value` 轴不再使用只支持类别轴的 ECharts `heatmap`。观测点和驻点分别显示，颜色映射仅作用于模型层，不改变观测标记。单一坐标不足以定义单元宽度时显示无可绘制数据。RSM 计算网格扩展至观测范围两端各 20%，外延区域仍是模型外推；驻点可能位于观测范围外，也可能是鞍点，界面不自动宣称最优配方。

### Jansen 方差敏感性

$$
\widehat S_{T,j}=\frac{\sum_{i=1}^{N}[f(A_i)-f(A_{B,i}^{(j)})]^2}{2N\widehat V},\qquad
\widehat S_{1,j}=1-\frac{\sum_{i=1}^{N}[f(B_i)-f(A_{B,i}^{(j)})]^2}{2N\widehat V}.
$$

$A_B^{(j)}$ 表示用 B 的第 j 列替换 A 的相应列。当前 Worker 使用独立伪随机正态 Saltelli A/B 样本，支持已实现的输入边界；没有实现 Sobol 低差异序列。数值零方差返回错误；显示值取非负并令一阶值不大于总效应。$S_T-S_1$ 是高阶贡献总量，不能读成某一对变量的交互指数，也不能读成因果影响。

### 相对灵敏度与可复核证据

$$
S_{yx}\approx\frac{f(x+\delta x)-f(x-\delta x)}{2\delta x}\frac{x}{f(x)}
$$

依赖热图对拷贝后的有效数量做有限差分扰动，保留原记录；公式输出与规则代理分别标记。x=0、输出为 0、无效数量或不可计算依赖显示不可用。代码测试与数据审计是软件验收证据，不是材料性能认证。

## 双语图形使用与验收

高级图的标题、副标题、图例、提示框、轴说明和无障碍描述随当前语言重新生成；内置 ECharts 本地化与“保存图片”也会随语言切换。用户提供的材料名称保持原文，已登记属性通过属性翻译映射显示。公式、单位和专有名称可以跨语言保留。Copula、RSM、Sobol、马氏距离、相似性网络、WLF、Pareto、Prony、SPC、岭回归、Arrhenius、Kissinger、贝叶斯模型和降解情景均有双语真实 ECharts SVG 回归。

验收先在科研可视化中选择 Copula 或 RSM，使用有效成对／三元观测计算，再切换中文和英文并悬停模型单元。真实 Chromium 套件检查非空原生 Canvas 像素、实际绘制文字、提示框和无障碍语言，并保存两种语言的截图。SVG SSR 测试在 Node 环境运行；它验证真实 ECharts 配置，不证明浏览器 Canvas 或已安装中文字体的效果。浏览器套件承担这些验证，未使用 Canvas 替身代替真实绘图。

## 数据层与代码层分离

`data/resins/` 保存版本化声明和分类树，`data/manifest.json` 与数据校验脚本维护数据契约；`src/lib/quantityRecord.ts` 定义数量边界。`src/lib/propertyAdmission.ts` 统一计算准入和编辑后重建；`src/lib/formula/` 与 `formulaParser.ts` 维护解析、量纲和依赖执行。`src/compute/`、`src/workers/`、`src/hooks/workers/` 分离核函数、消息与 React 生命周期。模块清单见 [docs/compute-module-catalog.json](docs/compute-module-catalog.json)。

### 导入、编辑与后端边界

JSON 导入/导出保留完整 Product；CSV 另含 `GovernanceJSON`、`PropertiesJSON`、`RecordJSON`，供原生结构往返；XML 进行转义并携带属性 Metadata 和 Governance，当前导入入口支持 JSON/CSV/TXT，不承诺 XML 自动导入。结构化输入损坏时拒绝，不能降级成丢失单位的平面记录。合并使用较严格保密级别，混合来源保留 UNKNOWN，并设置 NOT_FOR_RELEASE。编辑未改字段保留 method、load、sampleId、batchId、provenanceRefs；已改数量重新计算状态。

IndexedDB 是本地持久化后端；REST 适配器是客户端契约。远程读取回退必须显式启用，远程写入失败不会悄悄写到本地。AI 数据外发有独立治理检查；预置内容、规则代理和生成建议均需按其来源解读。

手动录入与文件导入都先进入预览，适配器确认保存后才显示完成。本地导入在一个 IndexedDB 事务中新增或更新记录，提交后更新缓存。远程导入沿用现有更新/新增接口，不假定后端提供跨请求事务；失败会明确显示并尝试重新读取已保存记录。

## 验收、测试与可交付判断

```bash
npm run validate:ci
npm audit --omit=dev --audit-level=high
npm ls --all
node --test scripts/tests/*.node.mjs
```

`validate:ci` 执行文档/Unicode/源代码/科学 UI/计算/数据契约、ESLint、TypeScript、Vitest、构建及 smoke、K-Means 基准 smoke、分类测试、覆盖率、三个 Chromium 界面套件与完整依赖安全审计。门槛定义留在原配置中，不通过降低覆盖率、隐藏失败或替换空测试制造通过。浏览器验收需要可执行 Chromium（可设置 `CHROME_BIN`）及可用中英文字体；只有 canvas 元素存在不足以证明图已画出，散点须验证真实像素与有效点数。

锁文件固定 DOMPurify 3.4.17，包含 [GHSA-cg2g-xh64-v4q7](https://github.com/advisories/GHSA-cg2g-xh64-v4q7) 与 [GHSA-mrv2-3pqr-j5jr](https://github.com/advisories/GHSA-mrv2-3pqr-j5jr) 的修复版本；依赖候选流程使用同一版本。每次交付仍须重新运行生产和完整依赖审计，版本固定不能替代最新漏洞检查。

报告和覆盖率写入本地 `artifacts/`、`coverage/`；每次结果对应具体代码和运行环境。最终交付应核对 GitHub main 的确切提交及该提交 Actions 结果，不能把旧提交结果充当新代码验收。六小时运行只能按真实起止时间与日志认定，README 不预先宣称完成时长。详见 [验收契约](docs/VALIDATION.md)。

## 已实现范围与后续愿景

当前聚焦可追溯材料筛选、数值边界、局部持久化和可复核科学展示。单位系统是有限注册表：未实现通用复合单位语法、摄氏仿射转换、化学计量 mol/eq 全维度或自动实验认证。安全材料选型、法规合规与寿命结论需要独立试验和领域审查。下一步愿景是用真实测量、明确接口和可版本化证据扩展计算闭环，而不是把愿景图当作功能证明。

[历史图像归档](README.visual-archive.md) 保留旧版界面截图与旧概念图；其标签明确说明并非本次运行证据。

## 工作台与数值性能优化

分析方法已分组并支持搜索，方法说明和公式随当前分析切换。重型工具首次使用时加载，关闭后保留草稿；首屏静态 JavaScript 预算覆盖完整依赖链。Mahalanobis 使用数值逆生存函数并严格区分缺失与真实零。详见[工作台优化与验证合同](docs/WORKBENCH_OPTIMIZATION.md)。这些是软件改动，不授予科学或工程认证。

共享的 CommonJS 与 `tslib` 辅助函数单独放入 `runtime-helpers`。构建同时检查首屏入口和 ECharts 厂商代码的静态依赖链，拒绝厂商代码反向导入应用入口或按需加载的应用模块，避免图表注册与共享辅助函数之间的循环初始化。原有构建体积预算保持不变。
