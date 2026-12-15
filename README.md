# ResinDB Pro by SunHJ

[中文](README.zh-CN.md) · [English](README.en.md) · [GitHub Actions](https://github.com/SUNHAOJUN22/ResinDB-Pro-by-SunHJ/actions)

![Version 3.2.0](https://img.shields.io/badge/version-3.2.0-indigo)

ResinDB Pro 把树脂牌号、实验测量和配方筛选放在一个浏览器工作区里。你可以导入一批聚丙烯试样，核对测试条件，比较刚度与冲击性能，再用已有数据选择下一组实验。原始数值、标准单位、模型预测和候选参数分别保留。

**本地使用**只需 Node.js 和浏览器。数据保存在当前站点的 IndexedDB，优化计算在浏览器的 Web Worker 中运行。服务器问答、远程数据库和组织认证需要另行部署。

## 启动工作区

使用 [.nvmrc](.nvmrc) 指定的 Node.js 22.23.3，在 Windows PowerShell 或 Linux 终端中运行下列命令。

```sh
git clone https://github.com/SUNHAOJUN22/ResinDB-Pro-by-SunHJ.git
cd ResinDB-Pro-by-SunHJ
npm ci
npm run dev -- --host 127.0.0.1
```

打开终端打印的本地地址，通常为 [http://127.0.0.1:3000](http://127.0.0.1:3000)。选择 **Demo Admin** 进入工作区。三个演示角色用于体验界面权限。首次使用可跳过引导，直接点击右下角 **AI**。

## 第一次实验设计

用内置的 PP / SEBS 合成示例熟悉筛选过程。示例包含 11 个设计点，SEBS 从 10 wt% 增至 40 wt%，PP 补足 100 wt%。所有响应由[教学函数](src/lib/designExample.ts)生成，示例与工作区数据相互独立。

1. 打开 **AI → 本地单目标 → 试用 PP / SEBS 合成示例**。确认“固定组分总量”已勾选，目标选“冲击响应”，方向选“最大化”。
2. 选择 2,000 个候选，输入随机种子 `pp-sebs-01`，点击 **运行优化**。先看按设计点分组的验证误差，再看候选表中的均值、标准差和期望改进。
3. 切换至 **本地双目标** 并载入同一示例。将冲击响应与弯曲模量都设为最大化，检查提高一项性能时需要牺牲多少另一项性能。前沿只比较本轮预测候选。
4. 点击 **导出完整结果 JSON**。文件包含筛选后的训练行、记录编号、条件、单位、上下限、总量、算法版本、随机种子和候选结果。使用相同顺序的训练数据与相同参数可复算。分享文件前检查数据权限。

[查看优化器使用指南](docs/LOCAL_OPTIMIZATION.md) · [查看高通量实验接入指南](docs/HIGH_THROUGHPUT_INGESTION.md)

## 处理自己的数据

| 任务 | 从哪里开始 | 核对结果 |
|---|---|---|
| 导入实验长表 | 工具栏“实验接入”，先试用[合成 CSV](examples/experiments/synthetic-polypropylene.csv) | 6 条输入中 4 条可分析，2 条因测试条件或属性合同缺失而隔离 |
| 查看不同牌号 | 数据中心筛选类别和牌号，选择候选记录 | 对照原始声明、单位、方法、温度和载荷 |
| 比较性能 | 科研可视化中搜索散点、TOPSIS、相关矩阵或 Mahalanobis | 读取实际入选样本数和排除原因，区分实测、规则代理和拟合值 |
| 自定义指标 | 指标公式中声明单位并测试 | 检查依赖关系和量纲，避免将目标及其派生量同时作为输入 |
| 提出下一组实验 | AI 本地优化，或在科研可视化中搜索 `bayes`、`moo` | 优先使用可控工艺参数或真实组分，核对范围、配比总量和现场可行性 |

单次实验接入最多 20 个文件、50,000 行，单文件 20 MiB，整批 40 MiB。精确高斯过程每次拟合同一条件组内至多 512 条完整记录。组内至少需要 3 个不同设计点。保留重复测量，验证时同一设计点的重复记录进入同一折。跨条件、跨单位或跨来源的记录需要分别检查。

## 本地计算与服务器问答

- **本地优化**无需密钥。修改目标、上下限、条件组或随机种子后旧结果会清空。候选用于安排下一轮实验。模型标准差描述代理模型的不确定性，无法替代真实测量误差或独立验证。
- **服务器问答**仅通过同源 `POST /api/ai/proxy`。界面可预览最多 10 条具有公开标记且通过数量校验的记录。问题文本会发送到服务器，请勿写入保密配方或客户资料。模型凭据应保存在服务端。参见[环境变量](.env.example)与[部署说明](SECURITY.md)。
- **备份**请先导出原始数据。清除站点数据、切换浏览器或更换端口会影响本地记录的可见性。优化报告仅保留当前建模所需的数据。

## 复验与构建

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run preview -- --host 127.0.0.1
```

原生浏览器验收需要 Chromium 与中英文字体。可通过 `CHROME_BIN` 指定浏览器。运行 `npm run validate:ci` 进行完整校验，另运行 `npm run test:experiments:ui` 验证实验接入，运行 `npm run audit:prod` 审计生产依赖。详细门槛见[验收说明](docs/VALIDATION.md)。查看 Actions 时请核对提交编号。

## 数据层与代码层分离

[版本化数据](data/resins/)与[数据清单](data/manifest.json)保留原始声明。[数量合同](src/lib/quantityRecord.ts)和[数据准入](src/lib/propertyAdmission.ts)控制计算输入。[计算模块目录](docs/compute-module-catalog.json)列出内核、Worker 和图表入口。[工作台说明](docs/WORKBENCH_OPTIMIZATION.md)记录加载与性能测试。

<details>
<summary>计算方法、公式与适用范围</summary>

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

</details>

<details>
<summary>数据流与系统架构图</summary>

下列图片为架构与愿景示意。实际按钮与数值见上面的操作示例。[历史界面归档](README.visual-archive.md)

![中文愿景与功能设计图](docs/assets/vision-zh.png)

![材料数据与计算路径](docs/localized-vision/resindb-vision-zh.svg)

![代码交付边界](docs/current-main/resindb-current-main-zh.svg)

![材料数据来源与计算资格四阶段概念图](docs/assets/atlas-v2/architecture-zh.svg)

</details>
