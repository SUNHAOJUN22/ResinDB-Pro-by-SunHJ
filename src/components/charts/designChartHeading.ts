import type { EChartsOption } from '@/lib/echarts';
import { scientificMutedColor, scientificTextColor } from './scientificFigurePolicy';

/** The same figure can be embedded in a wide analysis view or a narrow assistant. */
export function designChartHeading(theme: 'light' | 'dark', text: string, subtext: string, compact: string, detail: string): EChartsOption {
  const title = {
    text, subtext, left: 'center', top: 6,
    textStyle: { color: scientificTextColor(theme), fontSize: 14, fontWeight: 650 },
    subtextStyle: { color: scientificMutedColor(theme), fontSize: 10, width: 560, overflow: 'truncate' as const },
  };
  return {
    title,
    media: [
      { query: { maxWidth: 589 }, option: { title: {
        text: compact, subtext: detail, textStyle: { fontSize: 12 }, subtextStyle: { width: 198 },
      } } },
      { option: { title } },
    ],
  };
}
