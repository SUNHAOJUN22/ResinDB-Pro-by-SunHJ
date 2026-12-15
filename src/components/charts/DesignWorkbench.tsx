import { useEffect, useMemo, useState } from 'react';
import { Download, Play, Square } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { designExample } from '@/lib/designExample';
import { MAX_GP_ROWS } from '@/compute/designSpace';
import { useBayesWorker } from '@/hooks/workers/useBayesWorker';
import { useMooWorker } from '@/hooks/workers/useMooWorker';
import { designCohorts, overlapsResponse } from '@/lib/designCohort';
import { parseFiniteReal, resolveCorePropertyKey } from '@/lib/quantityRecord';
import type { FormulaConfig, Product } from '@/types';
import { BayesChart } from './BayesChart';
import { MooChart } from './MooChart';

interface Props {
  data: Product[];
  propertyNames: string[];
  formulas: FormulaConfig[];
  getVal: (product: Product, key: string) => number;
  theme: 'light' | 'dark';
  mode: 'bayes' | 'moo';
}
const field = 'min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm dark:border-slate-600 dark:bg-slate-900';
const card = 'rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900';
const fmt = (x: number) => Number(x.toPrecision(5)).toString();
const identity = (name: string) => resolveCorePropertyKey(name) ?? name;
function downloadReport(report: object) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'ResinDB-design.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function DesignWorkbench({ data, propertyNames, formulas, getVal, theme, mode }: Props) {
  const { language, tProp } = useLanguage();
  const zh = language === 'zh';
  const single = mode === 'bayes';
  const [example, setExample] = useState(false);
  const records = example ? designExample : data;
  const names = example ? Object.keys(designExample[0].properties) : propertyNames;
  const [features, setFeatures] = useState<string[]>([]);
  const [targets, setTargets] = useState(() => Array.from({ length: single ? 1 : 2 }, () => ({ name: '', maximize: true })));
  const [seed, setSeed] = useState('');
  const [iterations, setIterations] = useState(2000);
  const [selected, setSelected] = useState('');
  const [constrain, setConstrain] = useState(false);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const { clear: clearBayes, bayesResult, runBayesOpt, ...bayes } = useBayesWorker();
  const { clear: clearMoo, mooResult, runMooOpt, ...moo } = useMooWorker();
  const { isCalculating, progress, error } = single ? bayes : moo;
  const result = single ? bayesResult : mooResult;
  const label = (key: string) => {
    if (key === '冲击响应 / Impact response') return zh ? '冲击响应' : 'Impact response';
    return formulas.find(f => 'formula_' + f.id === key)?.name ?? tProp(key);
  };
  const sourceLabel = (s: string) => zh ? ({ DEMO: '演示数据', SYNTHETIC: '合成示例', MEASURED: '实测', IMPORTED: '导入数据', UNKNOWN: '来源未标明', REFERENCE: '参考数据' }[s] ?? s) : s;
  function switchDataset(enabled: boolean) {
    setExample(enabled);
    setSelected(''); setLimits({}); setConstrain(enabled);
    setFeatures(enabled ? ['PP', 'SEBS'] : []);
    setTargets((single ? ['冲击响应 / Impact response'] : ['冲击响应 / Impact response', '弯曲模量'])
      .map(name => ({ name: enabled ? name : '', maximize: true })));
  }
  const keys = useMemo(() => [...features, ...targets.map(t => t.name)], [features, targets]);
  const cohorts = useMemo(() => features.length ? designCohorts(records, keys, formulas, getVal) : [], [records, features, keys, formulas, getVal]);
  const group = cohorts.find(g => g.signature === selected) ?? cohorts[0];
  const complete = cohorts.reduce((n, g) => n + g.rows.length, 0);
  const count = group?.rows.length ?? 0;
  const distinct = group ? new Set(group.rows.map(row => JSON.stringify(features.map(k => row[k])))).size : 0;
  const bounds = Object.fromEntries(features.map(k => {
    const read = (side: 'min' | 'max') => {
      const input = limits[side + k];
      return input ? parseFiniteReal(input) ?? NaN : group?.ranges[k][side] ?? NaN;
    };
    return [k, { min: read('min'), max: read('max') }];
  }));
  const constant = group && keys.find(k => group.ranges[k].min === group.ranges[k].max);
  const invalid = group && features.some(k => {
    const { min, max } = bounds[k];
    return !(min >= group.ranges[k].min && max <= group.ranges[k].max && max > min);
  });
  const sum = (row: Record<string, number>) => features.reduce((s, k) => s + row[k], 0);
  const observedTotal = group && sum(group.rows[0]);
  const canConstrain = group && features.length > 1 && features.every(k => group.units[k] === group.units[features[0]] && group.ranges[k].min >= 0);
  const fixed = canConstrain && observedTotal !== undefined && observedTotal > 0 && Number.isFinite(observedTotal) && group.rows.every(r => Math.abs(sum(r) - observedTotal) <= 1e-9 * observedTotal);
  const total = constrain && fixed ? observedTotal : undefined;
  const feasible = total === undefined || (features.reduce((s, k) => s + bounds[k].min, 0) < total && features.reduce((s, k) => s + bounds[k].max, 0) > total);
  const issue = !features.length || keys.includes('') ? (zh ? '选择设计变量和目标后，可预览可用样本。' : 'Choose inputs and targets to inspect eligible records.')
    : overlapsResponse(features, targets.map(t => t.name), formulas) ? (zh ? '变量与目标使用了相同的原始属性，请更换字段。' : 'Inputs and targets share a measured property. Change the selection.')
    : count > MAX_GP_ROWS ? (zh ? '请用筛选器将同条件样本缩小至 512 条以内。' : 'Filter to 512 observations or fewer for the exact GP.')
    : distinct < 3 ? (zh ? '至少需要 3 个有单位、条件一致且输入不同的完整设计点。请检查单位或更换变量。' : 'Need 3 distinct complete designs with units and matching conditions. Check units or change variables.')
    : constant ? (zh ? '此字段没有变化，请更换 ' : 'Change the constant field ') + label(constant)
    : !feasible ? (zh ? '当前上下限无法满足总量约束，请扩大区间。' : 'Widen the bounds to admit the mixture total.')
    : invalid ? (zh ? '下限必须小于上限，两者均须在观测范围内。' : 'Use increasing bounds inside the observed range.') : '';
  useEffect(() => {
    clearBayes();
    clearMoo();
  }, [clearBayes, clearMoo, group, limits, seed, iterations, targets, features, total]);
  const resetGroup = () => { setSelected(''); setLimits({}); setConstrain(example); };
  function run() {
    if (!group || issue) return;
    if (single) runBayesOpt(group.rows, features, targets[0].name, targets[0].maximize, iterations, bounds, seed.trim() || undefined, total);
    else runMooOpt(group.rows, features, targets, iterations, bounds, seed.trim() || undefined, total);
  }
  const used = new Set(keys.filter(Boolean).map(identity));
  const available = names.filter(k => !used.has(identity(k)));
  const unitLabel = (k: string) => label(k) + (group?.units[k] ? ' (' + group.units[k] + ')' : '');
  // Results belong to one immutable cohort and configuration only.
  const [submitted, setSubmitted] = useState<object | null>(null);
  const request = useMemo(() => ({ group, features, targets, limits, seed, iterations, total }), [group, features, targets, limits, seed, iterations, total]);
  const current = submitted === request && result && group && !issue;
  const candidates = current ? bayesResult?.suggestions.map(s => ({
    params: s.params, values: [{ mean: s.mean, std: s.std }], ei: s.ei,
  })) ?? mooResult?.paretoFront.map(c => ({
    params: c.params, values: targets.map(t => ({ mean: c.means[t.name], std: c.stds[t.name] })), ei: undefined,
  })) ?? [] : [];
  const preview = candidates.length <= 10 ? candidates : Array.from({ length: 10 }, (_, i) => candidates[Math.round(i * (candidates.length - 1) / 9)]);
  return <section data-design-mode={mode} className="absolute inset-0 space-y-3 overflow-y-auto p-4 text-sm text-slate-800 dark:text-slate-100">
    <header>
      <h3 className="text-lg font-bold">{single ? (zh ? '下一组实验 · 贝叶斯优化' : 'Next experiment · Bayesian optimization') : (zh ? '双目标权衡 · Pareto 前沿' : 'Two objectives · Pareto frontier')}</h3>
      <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">{zh ? '本地高斯过程模型。选择可调变量，逐项设置搜索区间。性能指标作为输入时，结果仅描述属性组合。' : 'Local Gaussian process. Choose controllable inputs and set their bounds. Property inputs describe property combinations only.'}</p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <strong className={example ? 'text-amber-700 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300'}>{example
          ? (zh ? '合成教学数据 · 11 组配比 · 不写入数据库' : 'Synthetic demo · 11 blends · no database writes')
          : (zh ? '工作区 · ' : 'Workspace · ') + records.length}</strong>
        <button type="button" data-example-switch className="rounded-lg border border-blue-300 px-3 py-2 font-semibold text-blue-700 dark:text-blue-300" onClick={() => switchDataset(!example)}>
          {example ? (zh ? '返回工作区数据' : 'Use workspace records') : (zh ? '试用 PP / SEBS 合成示例' : 'Try the synthetic PP / SEBS example')}</button>
      </div>
    </header>
    <div className={card + ' space-y-3'}>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          <h4 className="font-semibold">{zh ? '设计变量' : 'Design inputs'}</h4>
          <select className={field + ' w-full'} aria-label={zh ? '添加变量' : 'Add input'} value="" onChange={e => {
            if (e.target.value) { setFeatures([...features, e.target.value]); resetGroup(); }
          }}><option value="">{zh ? '＋ 添加变量' : '+ Add input'}</option>
            {available.map(k => <option key={k} value={k}>{label(k)}</option>)}</select>
          {features.map(k => <div key={k} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800">
            <div className="flex justify-between gap-2"><span>{unitLabel(k)}</span><button type="button" className="text-blue-600 dark:text-blue-300" onClick={() => { setFeatures(features.filter(f => f !== k)); resetGroup(); }}>{zh ? '移除' : 'Remove'}</button></div>
            {group && <div className="mt-2 flex items-center gap-2">{(['min','max'] as const).map(side =>
              <label key={side} className="min-w-0 flex-1 text-xs">{side === 'min' ? (zh ? '下限' : 'Min') : (zh ? '上限' : 'Max')}
                <input type="text" inputMode="decimal" className={field + ' mt-1 w-full'} data-bound={side} placeholder={String(group.ranges[k][side])}
                  value={limits[side + k] ?? ''} onChange={e => setLimits({ ...limits, [side + k]: e.target.value })} />
              </label>)}</div>}
          </div>)}
        </div>
        <div className="space-y-2">
          <h4 className="font-semibold">{zh ? '优化目标' : 'Objectives'}</h4>
          {targets.map((target, i) => <div key={i} className="flex flex-wrap gap-2">
            <select className={field + ' flex-1'} aria-label={(zh ? '目标 ' : 'Target ') + (i + 1)} value={target.name} onChange={e => {
              setTargets(targets.map((item, j) => j === i ? { ...item, name: e.target.value } : item)); resetGroup();
            }}>
              <option value="">{zh ? '选择目标' : 'Choose target'}</option>
              {names.filter(k => k === target.name || !used.has(identity(k))).map(k => <option key={k} value={k}>{label(k)}</option>)}
            </select>
            <select className={field} aria-label={(zh ? '方向 ' : 'Direction ') + (i + 1)} value={target.maximize ? 'max' : 'min'}
              onChange={e => setTargets(targets.map((item, j) => j === i ? { ...item, maximize: e.target.value === 'max' } : item))}>
              <option value="max">{zh ? '最大化' : 'Maximize'}</option><option value="min">{zh ? '最小化' : 'Minimize'}</option>
            </select></div>)}
          <div className="flex gap-2 text-xs">
            <label className="flex-1">{zh ? '候选数' : 'Candidates'}<select className={field + ' mt-1 w-full'} value={iterations} onChange={e => setIterations(Number(e.target.value))}>
              {[500, 2000, 10000, 20000].map(n => <option key={n}>{n}</option>)}</select></label>
            <label className="min-w-0 flex-1">{zh ? '随机种子' : 'Seed'}<input className={field + ' mt-1 w-full'} maxLength={80} value={seed} placeholder={zh ? '自动生成' : 'Automatic'} onChange={e => setSeed(e.target.value)} /></label>
          </div>
        </div>
      </div>
      {group && <div className="space-y-2 text-xs">
        <label className="block">{zh ? '按来源、单位、方法和条件分组' : 'Grouped by source, units, methods and conditions'}
          <select className={field + ' mt-1 w-full'} value={group.signature} onChange={e => { setSelected(e.target.value); setLimits({}); setConstrain(false); }}>
            {cohorts.map((g, i) => <option key={g.signature} value={g.signature}>#{i + 1} · {sourceLabel(g.source)} · n={g.rows.length} · {g.summary}</option>)}
          </select>
        </label>
        {!!fixed && observedTotal !== undefined && <label className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-950 dark:text-amber-100">
          <input type="checkbox" checked={constrain} onChange={e => setConstrain(e.target.checked)} />
          {zh ? '固定组分总量（不勾选时各变量独立采样）' : 'Keep the observed total (unchecked inputs vary independently)'} · {fmt(observedTotal)} {group.units[features[0]]}
        </label>}
        <details className="leading-5"><summary className="cursor-pointer text-blue-700 dark:text-blue-300">{zh ? '查看字段与条件' : 'Field conditions'}</summary>
          {Object.entries(group.conditions).map(([key, text]) => <p key={key} className="break-words">{label(key)} · {text}</p>)}
        </details>
        <p data-design-count>{zh ? `筛选 ${records.length} 条，缺失或无效 ${records.length - complete} 条，其他组 ${complete - count} 条。本组 ${count} 条，${distinct} 个设计点。` : `${records.length} filtered · ${records.length - complete} missing/invalid · ${complete - count} in other groups · ${count} used · ${distinct} designs`}</p>
      </div>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" data-design-run disabled={!!issue && !isCalculating}
          onClick={() => { if (isCalculating) { clearBayes(); clearMoo(); } else { setSubmitted(request); run(); } }}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
          {isCalculating ? <><Square size={14}/>{zh ? '取消' : 'Cancel'} {Math.round((progress?.ratio ?? 0) * 100)}%</> : <><Play size={14}/>{zh ? '运行优化' : 'Run optimization'}</>}
        </button>
        {issue && <span role="status" className="flex-1 text-xs">{issue}</span>}
        {error && <span role="alert" className="text-rose-600">{error}</span>}
      </div>
    </div>
    {current && result && group && <div className={card + ' space-y-4'} data-design-results>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">{zh ? '模型预测 · 待实验验证' : 'Model predictions · verify experimentally'} · {sourceLabel(group.source)}</h4>
        <button type="button" className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold" onClick={() => downloadReport({
          schema: 'resindb-design/1', kind: 'PREDICTION', mode, features, targets, bounds, total, iterations, units: group.units,
          cohort: JSON.parse(group.signature), recordIds: group.ids, trainingRows: group.rows, result,
        })}><Download size={14}/>{zh ? '导出完整结果 JSON' : 'Export full JSON'}</button>
      </div>
      {result.checks.map(check => <div key={check.name} className="rounded-lg bg-slate-50 p-3 text-xs leading-5 dark:bg-slate-800">
        <strong>{unitLabel(check.name)}</strong> · {check.folds}{zh ? ' 折按设计点分组验证' : '-fold validation by design'} · MAE {fmt(check.mae)} · {zh ? '训练均值基线' : 'Training mean MAE'} {fmt(check.baselineMae)}
        {(check.mae >= check.baselineMae || distinct < 6) && <p className="font-semibold text-amber-700 dark:text-amber-300">{check.mae >= check.baselineMae ? (zh ? '模型未优于均值基线。优先补测，再判断优化方向。' : 'No gain over the mean. Collect more observations before selecting a direction.') : (zh ? '独立设计点较少，仅作探索。' : 'Few distinct designs. Exploratory only.')}</p>}
      </div>)}
      {bayesResult && <p className="text-xs">{bayesResult.acquisition === 'predicted-mean'
        ? (zh ? '当前范围内没有参照点或期望改进为零，按预测均值排序。' : 'No feasible reference or positive EI. Ranked by predicted mean.')
        : (zh ? '按期望改进排序，范围内历史最优值 ' : 'Ranked by EI against the best feasible observation ') + fmt(bayesResult.feasibleBest!) + ' ' + group.units[targets[0].name]}</p>}
      {mooResult && <p className="text-xs">{zh ? '前沿仅比较本次预测候选。表格按前沿顺序等距选取最多 10 组，完整前沿可导出。' : 'Non-dominance is relative to predicted candidates only. Up to 10 evenly spaced entries are shown. Export for the full front.'}</p>}
      <p className="text-xs text-slate-600 dark:text-slate-300 sm:hidden">{zh ? '左右滑动表格可查看全部预测列。' : 'Swipe the table to see all predictions.'}</p>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={zh ? '候选表，可水平滚动' : 'Candidates, scroll horizontally'}>
        <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
          <caption className="pb-2 text-left">{zh ? '候选参数与预测均值 ± 模型标准差' : 'Candidates and predicted means ± model SD'} · {preview.length}/{candidates.length}</caption>
          <thead><tr>{features.map(k => <th key={k} className="p-2">{unitLabel(k)}</th>)}{targets.map(t => <th key={t.name} className="p-2">{unitLabel(t.name)} {t.maximize ? '↑' : '↓'}</th>)}{bayesResult?.acquisition === 'expected-improvement' && <th className="p-2">EI ({group.units[targets[0].name]})</th>}</tr></thead>
          <tbody>{preview.map((row, i) => <tr key={i} className="border-t border-slate-200 dark:border-slate-700">
            {features.map(k => <td key={k} className="p-2">{fmt(row.params[k])}</td>)}
            {row.values.map((v, j) => <td key={j} className="p-2">{fmt(v.mean)} ± {fmt(v.std)}</td>)}
            {bayesResult?.acquisition === 'expected-improvement' && row.ei !== undefined && <td className="p-2">{fmt(row.ei)}</td>}
          </tr>)}</tbody>
        </table>
      </div>
      <p className="break-all text-xs text-slate-600 dark:text-slate-300">{result.reproducibility.modelVersion} · {result.performance.candidatesEvaluated} · {result.reproducibility.seed}</p>
      <div className="h-96">
        {bayesResult && <BayesChart {...bayesResult} targetName={unitLabel(bayesResult.targetName)} theme={theme} />}
        {mooResult && <MooChart {...mooResult} labels={Object.fromEntries(keys.map(k => [k, unitLabel(k)]))} theme={theme} />}
      </div>
    </div>}
  </section>;
}
