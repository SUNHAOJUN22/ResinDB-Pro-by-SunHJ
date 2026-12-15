import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Brain, Loader2, Send, Settings, Sparkles, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Product, ProductUpdates } from '@/types';
import { useLanguage } from '@/contexts/LanguageContext';
import { useTheme } from '@/contexts/ThemeContext';
import { AiApiSettingsModal } from '@/components/modals/AiApiSettingsModal';
import { getAiInsights, isAiConfigured, summarizeProducts } from '@/services/aiService';
import { measurement } from '@/lib/designCohort';

const DesignWorkbench = lazy(() => import('@/components/charts/DesignWorkbench'));
const noFormulas: [] = [];
const readMeasurement = (p: Product, key: string) => measurement(p, key)?.value ?? NaN;
export interface AiCopilotProps {
  initialOpen?: boolean;
  data: Product[];
  activeChart?: string;
  actions: {
    handleDelete: (ids: string[]) => void;
    handleUpdate: (product: Product) => void;
    handleBatchUpdate: (ids: string[], updates: ProductUpdates) => void;
    handleImportData: (data: Product[]) => void;
  };
}

function ServerReview({ data }: { data: Product[] }) {
  const { language } = useLanguage();
  const zh = language === 'zh';
  const [settings, setSettings] = useState(false);
  const [configured, setConfigured] = useState(isAiConfigured);
  const [query, setQuery] = useState('');
  const [deep, setDeep] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState<{ question: string; text: string; data: Product[] }>();
  const pending = useRef<AbortController | null>(null);
  const records = useMemo(() => summarizeProducts(data, 10), [data]);
  useEffect(() => {
    setLoading(false);
    setAnswer(undefined);
    setError('');
    return () => { pending.current?.abort(); pending.current = null; };
  }, [data]);
  async function submit() {
    const question = query.trim();
    if (pending.current || !question) return;
    if (!isAiConfigured()) { setSettings(true); return; }
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setAnswer(undefined);
    setLoading(true);
    try {
      const text = await getAiInsights(data, { query: question, isDeepThinking: deep, signal: controller.signal });
      if (!controller.signal.aborted) setAnswer({ question, text, data });
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (pending.current === controller) { pending.current = null; setLoading(false); }
    }
  }
  const examples = zh ? ['比较同条件数据，列出支持判断的记录编号。', '建议下一轮验证实验，并指出缺失的测量。'] :
    ['Compare like conditions and cite record aliases.', 'Suggest follow-up experiments and list missing measurements.'];
  return <div className="space-y-4 overflow-y-auto p-5 text-sm">
    <button type="button" onClick={() => setSettings(true)} className="flex items-center gap-2 font-semibold text-blue-600 dark:text-blue-300"><Settings size={16}/>{configured ? (zh ? '更换服务器模型' : 'Change server model') : (zh ? '设置服务器模型' : 'Select a server model')}</button>
    <p>{zh ? '需部署同源代理。发送时仅附带下方公开测量，问题原文也会发送，请勿填写保密信息。' : 'Requires a same-origin proxy. The question and public measurements below will be sent. Omit confidential information.'}</p>
    <details className="rounded-lg border p-3"><summary className="cursor-pointer">{zh ? '预览待发送记录' : 'Preview records'} · {records.length}/{data.length} · {zh ? '最多 10 条' : 'up to 10'}</summary>
      <pre className="max-h-60 overflow-auto text-xs">{JSON.stringify(records, null, 2)}</pre>
    </details>
    {!records.length && <p className="text-amber-700 dark:text-amber-300">{zh ? '当前无可发送的公开测量。可提一般问题，或切换到本地优化分析数据。' : 'No eligible public measurements. Ask a general question or use local optimization.'}</p>}
    <div className="flex flex-wrap gap-2">{examples.map(text => <button type="button" key={text} disabled={loading} onClick={() => setQuery(text)} className="rounded-xl bg-slate-100 p-2 text-left text-xs dark:bg-slate-800">{text}</button>)}</div>
    <textarea aria-label={zh ? '问题' : 'Question'} value={query} disabled={loading} rows={4} maxLength={4000} onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}
      placeholder={zh ? '输入问题，Shift+Enter 换行' : 'Ask a question. Shift+Enter for a new line.'}
      className="w-full rounded-xl border bg-transparent p-3" />
    <div className="flex items-center justify-between">
      <label><input type="checkbox" checked={deep} onChange={e => setDeep(e.target.checked)} /> {zh ? '降低采样温度' : 'Lower sampling temperature'}</label>
      <button type="button" disabled={!loading && !query.trim()} onClick={() => { if (loading) pending.current?.abort(); else void submit(); }}
        className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-white disabled:opacity-40"><Send size={14}/>{loading ? (zh ? '取消' : 'Cancel') : (zh ? '发送' : 'Send')}</button>
    </div>
    {error && <p role="alert" className="text-rose-600">{error}</p>}
    {answer?.data === data && <article className="prose dark:prose-invert break-words">
      <strong>{answer.question}</strong>
      <Markdown remarkPlugins={[remarkGfm]} disallowedElements={['img', 'a']} unwrapDisallowed>{answer.text}</Markdown>
      <button type="button" onClick={() => { setQuery(''); setAnswer(undefined); }}>{zh ? '清除问答' : 'Clear answer'}</button>
    </article>}
    <AiApiSettingsModal open={settings} onClose={() => setSettings(false)} onSaved={() => setConfigured(isAiConfigured())} />
  </div>;
}

export const AiCopilot = React.memo(function AiCopilot({ data, initialOpen = false }: AiCopilotProps) {
  const { language } = useLanguage();
  const { theme } = useTheme();
  const zh = language === 'zh';
  const [open, setOpen] = useState(initialOpen);
  const [mode, setMode] = useState<'bayes' | 'moo' | 'server'>('bayes');
  const names = useMemo(() => {
    const properties = new Set<string>();
    if (open) for (const product of data) for (const key of Object.keys(product.properties)) {
      if (!properties.has(key) && measurement(product, key)) properties.add(key);
    }
    return Array.from(properties).sort();
  }, [open, data]);
  return open ? (
    <aside className="fixed inset-y-0 right-0 z-[100] flex w-full max-w-3xl flex-col border-l border-slate-200 bg-slate-50 text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
      onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }} aria-label={zh ? 'AI 材料分析助手' : 'AI materials assistant'}>
      <header className="space-y-3 border-b border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center gap-3"><Brain size={20} className="text-blue-600"/><h2 className="font-bold">{zh ? 'AI 材料分析助手' : 'AI materials assistant'}</h2>
          <span className="text-xs text-slate-500">{data.length} {zh ? '条记录' : 'records'}</span>
          <button type="button" onClick={() => setOpen(false)} aria-label={zh ? '关闭助手' : 'Close assistant'} className="ml-auto p-2"><X size={18}/></button>
        </div>
        <div className="grid grid-cols-3 gap-1">{(['bayes', 'moo', 'server'] as const).map((key, i) => <button key={key} data-ai-mode={key} type="button" aria-pressed={mode === key}
          className={'rounded-lg px-1 py-2 text-xs sm:px-3 sm:text-sm font-semibold ' + (mode === key ? 'bg-blue-700 text-white' : 'text-slate-600 dark:text-slate-300')} onClick={() => setMode(key)}>
          {(zh ? ['本地单目标', '本地双目标', '服务器问答'] : ['Local · single', 'Local · two targets', 'Server Q&A'])[i]}</button>)}</div>
      </header>
      {mode === 'server' ? <ServerReview data={data} /> :
        <div className="relative min-h-0 flex-1"><Suspense fallback={<Loader2 className="m-5 animate-spin" />}>
          <DesignWorkbench key={mode} mode={mode} data={data} getVal={readMeasurement} theme={theme} propertyNames={names} formulas={noFormulas} />
        </Suspense></div>}
    </aside>
  ) : <button type="button" onClick={() => setOpen(true)} aria-label={zh ? '打开 AI 助手' : 'Open AI assistant'}
    className="fixed bottom-20 right-5 z-40 inline-flex h-12 items-center gap-2 rounded-2xl bg-slate-900 px-4 text-sm font-bold text-white shadow-xl dark:bg-white dark:text-slate-900 md:bottom-6">
    <Sparkles size={17} />AI</button>;
});
