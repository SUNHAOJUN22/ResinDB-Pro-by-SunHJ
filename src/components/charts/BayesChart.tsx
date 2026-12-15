import React, { useMemo } from 'react';
import type { EChartsOption } from '@/lib/echarts';
import { useLanguage } from '@/contexts/LanguageContext';
import { designChartHeading } from './designChartHeading';
import { ScientificEChart } from './ScientificEChart';
import { SCIENTIFIC_PALETTE, escapeScientificHtml, formatScientificNumber } from './scientificFigurePolicy';

interface BayesChartProps {
  historical: { index: number; y: number; y_pred: number; y_std: number }[];
  suggestions: { params: Record<string, number>; mean: number; std: number; ei: number }[];
  targetName: string;
  acquisition?: 'predicted-mean' | 'expected-improvement';
  maximize: boolean;
  theme: 'light' | 'dark';
}

export const BayesChart: React.FC<BayesChartProps> = React.memo(({ historical, suggestions, acquisition, targetName, maximize, theme }) => {
  const { t, language } = useLanguage();
  const option = useMemo<EChartsOption | null>(() => {
    const best = suggestions[0];
    if (!best) return null;
    const suggestionIndex = historical.length;
    const lower = historical.map((entry) => entry.y_pred - 2 * entry.y_std);
    const upperWidth = historical.map((entry, index) => 4 * entry.y_std || Math.max(0, entry.y_pred + 2 * entry.y_std - lower[index]));
    return {
      ...designChartHeading(theme, t('bayesChartTitle'), language === 'en'
        ? `Historical inputs and model uncertainty · ${maximize ? 'maximize' : 'minimize'} ${targetName}`
        : `历史输入与模型不确定性 · ${maximize ? '最大化' : '最小化'} ${targetName}`,
        language === 'zh' ? '高斯过程预测' : 'GP predictions',
        language === 'zh' ? '历史输入与候选点' : 'History and first candidate'),
      legend: { type: 'scroll', bottom: 4, data: ['bayesChartGroundTruth', 'bayesChartMean', 'bayesChartConfidenceInterval', 'bayesChartNextBest'].map(key => t(key)) },
      grid: { top: 76, bottom: 70, left: 46, right: 14, containLabel: true },
      tooltip: {
        trigger: 'axis',
        formatter: (params: unknown) => {
          const entries = Array.isArray(params) ? params as Array<{ dataIndex: number; seriesId?: string }> : [];
          const dataIndex = entries[0]?.dataIndex ?? -1;
          if (entries.some(entry => entry.seriesId === 'bayes-candidate')) {
            return `${t('bayesChartTooltipBest')}<br/>${t('bayesChartTooltipMean')}: ${formatScientificNumber(best.mean)}<br/>${t('bayesChartTooltipStd')}: ${formatScientificNumber(best.std)}${acquisition === 'predicted-mean' ? '' : '<br/>EI: ' + formatScientificNumber(best.ei)}`;
          }
          const row = historical[dataIndex];
          return row
            ? `${t('bayesChartTooltipFeedback')}<br/>${t('bayesChartTooltipActual')} ${escapeScientificHtml(targetName)}: ${formatScientificNumber(row.y)}<br/>${t('bayesChartTooltipGpMean')}: ${formatScientificNumber(row.y_pred)}<br/>${t('bayesChartTooltipGpStd')}: ${formatScientificNumber(row.y_std)}`
            : '';
        },
      },
      xAxis: {
        type: 'category',
        data: [...historical.map((_, index) => String(index + 1)), t('bayesChartNextBest')],
        name: t('bayesChartXAxis'),
        nameLocation: 'middle',
        nameGap: 34,
        axisLabel: { show: false },
        axisTick: { show: false },
      },
      yAxis: { type: 'value', name: targetName, nameLocation: 'middle', nameGap: 40, scale: true },
      series: [
        {
          id: 'bayes-observed',
          name: t('bayesChartGroundTruth'),
          type: 'scatter',
          data: historical.map((entry, index) => [index, entry.y]),
          symbolSize: 6,
          itemStyle: { color: SCIENTIFIC_PALETTE[7], opacity: 0.75 },
        },
        {
          id: 'bayes-mean',
          name: t('bayesChartMean'),
          type: 'line',
          data: historical.map((entry) => entry.y_pred),
          symbol: 'none',
          lineStyle: { color: SCIENTIFIC_PALETTE[0], width: 1.6 },
        },
        {
          id: 'bayes-lower',
          name: t('bayesChartLowerConfidence'),
          type: 'line',
          data: lower,
          stack: 'gp-band',
          stackStrategy: 'all',
          symbol: 'none',
          lineStyle: { opacity: 0 },
          silent: true,
        },
        {
          id: 'bayes-band',
          name: t('bayesChartConfidenceInterval'),
          type: 'line',
          data: upperWidth,
          stack: 'gp-band',
          stackStrategy: 'all',
          symbol: 'none',
          lineStyle: { opacity: 0 },
          areaStyle: { color: 'rgba(0,114,178,0.16)' },
          silent: true,
        },
        {
          id: 'bayes-candidate',
          name: t('bayesChartNextBest'),
          type: 'scatter',
          data: [[suggestionIndex, best.mean]],
          symbol: 'diamond',
          symbolSize: 13,
          itemStyle: { color: SCIENTIFIC_PALETTE[4], borderColor: '#ffffff', borderWidth: 1 },
          z: 5,
        },
      ],
    };
  }, [acquisition, historical, language, maximize, suggestions, t, targetName, theme]);

  return <ScientificEChart option={option} theme={theme} ariaLabel={language === 'zh' ? '高斯过程逆向设计模型' : 'Gaussian-process inverse-design model'} description={language === 'zh' ? '历史观测、高斯过程均值、模型不确定性带和候选点分别显示。' : 'Historical observations, Gaussian-process mean, model uncertainty band, and the first candidate are separate layers.'} exportName="gaussian-process-inverse-design" dataCount={historical.length * 4 + 1} empty={!option} />;
});
