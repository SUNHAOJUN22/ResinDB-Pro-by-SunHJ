import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, ChevronLeft, ChevronRight, Database, Download, FileSpreadsheet, FlaskConical, History, Loader2, RefreshCw, UploadCloud, X } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import type { Product } from '@/types/index';
import { DEMO_EXPERIMENT_CSV, EXPERIMENT_CSV_TEMPLATE, inferExperimentMapping } from '@/lib/experiments/ingestion';
import { runExperimentFileParsing, runExperimentPreparation } from '@/lib/experiments/workerClient';
import { experimentRepository } from '@/lib/experiments/repository';
import { projectExperimentObservations } from '@/lib/experiments/projection';
import { DEFAULT_EXPERIMENT_OPTIONS, EXPERIMENT_FIELDS, EXPERIMENT_LIMITS, REQUIRED_EXPERIMENT_FIELDS } from '@/lib/experiments/types';
import type { ExperimentArchive, ExperimentAssessment, ExperimentField, ExperimentFieldMapping, ExperimentImportReceipt, ExperimentIngestionOptions, ExperimentIssue, ExperimentObservation, ExperimentPreview, ParsedExperimentFile } from '@/lib/experiments/types';

interface ExperimentIngestionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImport: (products: Product[]) => Promise<boolean>;
}

type BusyAction = 'parse' | 'validate' | 'save' | 'archive' | 'publish';
type SourceInput = { name: string; file?: File; text?: string; synthetic?: boolean };
const PAGE_SIZE = 50;
const FIELD_LABELS: Record<ExperimentField, [string, string]> = {
  batchId: ['批次编号', 'Batch ID'], sampleId: ['样品编号', 'Sample ID'], runId: ['运行编号', 'Run ID'],
  replicate: ['重复序号', 'Replicate'], property: ['测量项', 'Property'], value: ['原始值', 'Raw value'],
  unit: ['原始单位', 'Raw unit'], measurementId: ['测量编号', 'Measurement ID'], method: ['测试方法', 'Test method'],
  temperature: ['温度声明', 'Temperature declaration'], load: ['载荷声明', 'Load declaration'], conditions: ['其他条件（JSON）', 'Other conditions (JSON)'],
  instrumentId: ['仪器编号', 'Instrument ID'], measuredAt: ['测量时间', 'Measurement time'], gradeName: ['牌号 / 配方名称', 'Grade / formulation'], sourceType: ['来源类型', 'Source type'],
};
const INPUT_STYLE = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/15 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';
const SECONDARY_BUTTON = 'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';
const PRIMARY_BUTTON = 'inline-flex items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-teal-600 dark:hover:bg-teal-500';

function downloadText(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printable(value: unknown): string {
  if (value === undefined || value === null) return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export const ExperimentIngestionModal: React.FC<ExperimentIngestionModalProps> = ({ isOpen, onClose, onImport }) => {
  const { language } = useLanguage();
  const zh = language === 'zh';
  const L = (cn: string, en: string) => zh ? cn : en;
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const historyGeneration = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<ParsedExperimentFile[]>([]);
  const [mappings, setMappings] = useState<Record<string, ExperimentFieldMapping>>({});
  const [activeFile, setActiveFile] = useState(0);
  const [pasteText, setPasteText] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [options, setOptions] = useState<ExperimentIngestionOptions>({ ...DEFAULT_EXPERIMENT_OPTIONS });
  const [preview, setPreview] = useState<ExperimentPreview | null>(null);
  const [assessment, setAssessment] = useState<ExperimentAssessment | null>(null);
  const [savedReceipt, setSavedReceipt] = useState<ExperimentImportReceipt | null>(null);
  const [archive, setArchive] = useState<ExperimentArchive | null>(null);
  const [history, setHistory] = useState<ExperimentImportReceipt[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [publication, setPublication] = useState<{ count: number; excluded: number; issues: string[] } | null>(null);
  const [tableSearch, setTableSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(0);

  const refreshHistory = useCallback(async () => {
    const request = ++historyGeneration.current;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const imports = await experimentRepository.listImports(20);
      if (request === historyGeneration.current) setHistory(imports);
    } catch (failure) {
      if (request === historyGeneration.current) setHistoryError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === historyGeneration.current) setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) void refreshHistory();
    return () => {
      generation.current += 1;
      historyGeneration.current += 1;
      controller.current?.abort();
    };
  }, [isOpen, refreshHistory]);

  useEffect(() => {
    if (!isOpen) setBusy(null);
  }, [isOpen]);

  const requestClose = useCallback(() => {
    if (busy === 'save' || busy === 'publish') return;
    generation.current += 1;
    controller.current?.abort();
    setBusy(null);
    onClose();
  }, [busy, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [isOpen]);

  const invalidate = () => {
    generation.current += 1;
    controller.current?.abort();
    setPreview(null);
    setAssessment(null);
    setSavedReceipt(null);
    setArchive(null);
    setPublication(null);
    setProgress(null);
    setError('');
    setPage(0);
  };

  const stageSources = async (inputs: SourceInput[]) => {
    if (busy || !inputs.length) return;
    invalidate();
    setFiles([]);
    setMappings({});
    const request = generation.current;
    const abort = new AbortController();
    controller.current = abort;
    setBusy('parse');
    try {
      if (inputs.length > EXPERIMENT_LIMITS.files) throw new Error(L(`每批最多 ${EXPERIMENT_LIMITS.files} 个文件。`, `A batch supports up to ${EXPERIMENT_LIMITS.files} files.`));
      let bytes = 0;
      for (const input of inputs) {
        if (!/\.(csv|json)$/iu.test(input.name)) throw new Error(L(`不支持的文件格式：${input.name}`, `Unsupported file format: ${input.name}`));
        const size = input.file?.size ?? new TextEncoder().encode(input.text ?? '').byteLength;
        if (size > EXPERIMENT_LIMITS.bytesPerFile) throw new Error(L(`文件超过 20 MiB：${input.name}`, `File exceeds 20 MiB: ${input.name}`));
        bytes += size;
      }
      if (bytes > EXPERIMENT_LIMITS.totalBytes) throw new Error(L('一批文件总大小不能超过 40 MiB。', 'Total batch size cannot exceed 40 MiB.'));
      const parsed: ParsedExperimentFile[] = [];
      for (let index = 0; index < inputs.length; index += 1) {
        const input = inputs[index];
        setProgress({ completed: index, total: inputs.length });
        const text = input.file
          ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await input.file.arrayBuffer())
          : input.text ?? '';
        if (abort.signal.aborted || request !== generation.current) return;
        const file = await runExperimentFileParsing(input.name, text, abort.signal);
        if (abort.signal.aborted || request !== generation.current) return;
        parsed.push(input.synthetic ? { ...file, declaredSourceType: 'SYNTHETIC' } : file);
      }
      if (request !== generation.current) return;
      setFiles(parsed);
      setMappings(Object.fromEntries(parsed.map(file => [file.id, inferExperimentMapping(file.headers)])));
      setActiveFile(0);
      setTableSearch('');
      setStatusFilter('all');
      if (inputs.every(input => input.synthetic)) setOptions(previous => ({ ...previous, sourceType: 'SYNTHETIC' }));
    } catch (failure) {
      if (request === generation.current && !abort.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === generation.current) { setBusy(null); setProgress(null); }
    }
  };

  const changeMapping = (fileId: string, field: ExperimentField, header: string) => {
    invalidate();
    setMappings(previous => ({ ...previous, [fileId]: { ...previous[fileId], [field]: header || undefined } }));
  };

  const changeOptions = (patch: Partial<ExperimentIngestionOptions>) => {
    invalidate();
    setOptions(previous => ({ ...previous, ...patch }));
  };

  const prepare = async () => {
    if (busy || files.length === 0) return;
    invalidate();
    const request = generation.current;
    const abort = new AbortController();
    controller.current = abort;
    setBusy('validate');
    try {
      const result = await runExperimentPreparation(files, mappings, options, (completed, total) => {
        if (request === generation.current) setProgress({ completed, total });
      }, abort.signal);
      if (request !== generation.current || abort.signal.aborted) return;
      setPreview(result);
      const collisions = await experimentRepository.assess(result.observations);
      if (request !== generation.current || abort.signal.aborted) return;
      setAssessment(collisions);
    } catch (failure) {
      if (request === generation.current && !abort.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === generation.current) { setBusy(null); setProgress(null); }
    }
  };

  const save = async () => {
    if (busy || !preview?.canCommit || !assessment || assessment.conflicts.length > 0) return;
    const request = ++generation.current;
    setBusy('save');
    setError('');
    try {
      const receipt = await experimentRepository.commit(preview);
      if (request !== generation.current) return;
      setSavedReceipt(receipt);
      setPreview(null);
      setAssessment(null);
      setPage(0);
      try {
        const stored = await experimentRepository.readImport(receipt.id);
        if (request === generation.current) setArchive(stored);
      } catch (failure) {
        if (request === generation.current) setError(L('实验已保存，读取归档失败：', 'Experiments were saved, but reading the archive failed: ') + (failure instanceof Error ? failure.message : String(failure)));
      }
      await refreshHistory();
    } catch (failure) {
      if (request === generation.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === generation.current) setBusy(null);
    }
  };

  const openArchive = async (id: string) => {
    if (busy) return;
    invalidate();
    const request = generation.current;
    setBusy('archive');
    try {
      const stored = await experimentRepository.readImport(id);
      if (request !== generation.current) return;
      setArchive(stored);
      setSavedReceipt(stored.receipt);
      setTableSearch('');
      setStatusFilter('all');
    } catch (failure) {
      if (request === generation.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === generation.current) setBusy(null);
    }
  };

  const publish = async () => {
    if (busy || !archive) return;
    const request = ++generation.current;
    setBusy('publish');
    setError('');
    setPublication(null);
    try {
      const projection = await projectExperimentObservations(archive.observations);
      if (request !== generation.current) return;
      if (projection.products.length === 0) {
        throw new Error(L('当前批次没有可送入科研分析的合格记录。', 'This batch has no eligible records for scientific analysis.') + (projection.issues.length ? ` ${projection.issues.join('; ')}` : ''));
      }
      // Only the callback checks the authoritative write target; cached UI
      // products must neither block this request nor provide save evidence.
      const confirmed = await onImport(projection.products);
      if (confirmed !== true) throw new Error(L('分析数据未确认保存，实验归档已保留，可重新尝试。', 'Analysis records were not confirmed saved. The experiment archive is retained; you can retry.'));
      if (request === generation.current) setPublication({ count: projection.products.length, excluded: projection.excludedObservationIds.length, issues: projection.issues });
    } catch (failure) {
      if (request === generation.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (request === generation.current) setBusy(null);
    }
  };

  const observations = useMemo(() => archive?.observations ?? preview?.observations ?? [], [archive, preview]);
  const filteredObservations = useMemo(() => {
    const search = tableSearch.trim().toLocaleLowerCase();
    return observations.filter(observation => (statusFilter === 'all' || observation.quantity.status === statusFilter)
      && (!search || `${observation.sampleId} ${observation.batchId} ${observation.runId} ${observation.property} ${observation.source.fileName}`.toLocaleLowerCase().includes(search)));
  }, [observations, tableSearch, statusFilter]);
  const totalPages = Math.max(1, Math.ceil(filteredObservations.length / PAGE_SIZE));
  const visiblePage = Math.min(page, totalPages - 1);
  const visibleObservations = filteredObservations.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE);
  const issues = archive?.receipt.issues ?? preview?.issues ?? files.flatMap(file => file.issues);
  const selectedFile = files[activeFile];
  const canSave = Boolean(preview?.canCommit && assessment && assessment.conflicts.length === 0 && !busy);
  const busyText = busy === 'parse' ? L('读取文件', 'Reading files') : busy === 'validate' ? L('校验实验记录', 'Validating observations')
    : busy === 'save' ? L('保存整批记录', 'Saving the batch') : busy === 'archive' ? L('读取实验归档', 'Reading the archive') : L('保存分析数据', 'Saving analysis records');

  if (!isOpen) return null;

  const renderMappingField = (field: ExperimentField) => selectedFile && (
    <label key={field} className="block space-y-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
      <span>{FIELD_LABELS[field][zh ? 0 : 1]}{REQUIRED_EXPERIMENT_FIELDS.includes(field) && <span className="ml-1 text-teal-700 dark:text-teal-400">*</span>}</span>
      <select aria-label={`${FIELD_LABELS[field][zh ? 0 : 1]} — ${selectedFile.name}`} value={mappings[selectedFile.id]?.[field] ?? ''} disabled={Boolean(busy)} onChange={event => changeMapping(selectedFile.id, field, event.target.value)} className={INPUT_STYLE}>
        <option value="">{L('未映射', 'Not mapped')}</option>
        {selectedFile.headers.map(header => <option key={header} value={header}>{header}</option>)}
      </select>
    </label>
  );

  return (
    <div className="fixed inset-0 z-[155] flex items-center justify-center p-2 sm:p-4">
      <button type="button" tabIndex={-1} aria-label={L('关闭接入窗口背景', 'Close ingestion backdrop')} disabled={busy === 'save' || busy === 'publish'} onClick={requestClose} className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" />
      <section ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); requestClose(); }
        if (event.key !== 'Tab') return;
        const focusable = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]') ?? []).filter(element => element.getClientRects().length > 0);
        const first = focusable[0]; const last = focusable[focusable.length - 1];
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }} className="relative flex max-h-[94vh] w-full max-w-7xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="rounded-2xl bg-teal-50 p-3 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300"><FlaskConical size={23} /></div>
            <div>
              <h2 id={titleId} className="text-lg font-bold sm:text-xl">{L('高通量实验接入', 'High-throughput experiment ingestion')}</h2>
              <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">{L('批次、样品与每次测量，全程可追溯。', 'Keep each batch, sample and measurement traceable.')}</p>
            </div>
          </div>
          <button type="button" aria-label={L('关闭高通量实验接入', 'Close experiment ingestion')} disabled={busy === 'save' || busy === 'publish'} onClick={requestClose} className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:hover:bg-slate-800"><X size={20} /></button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row">
          <main className="min-w-0 flex-1 space-y-5 p-4 sm:p-6">
            <ol aria-label={L('接入步骤', 'Ingestion steps')} className="grid grid-cols-4 gap-2 text-xs">
              {[L('选择数据', 'Choose data'), L('映射字段', 'Map fields'), L('校验预览', 'Review'), L('保存与分析', 'Save & analyse')].map((label, index) => {
                const active = savedReceipt ? 3 : preview ? 2 : files.length ? 1 : 0;
                return <li key={index} className={`flex items-center gap-2 rounded-xl px-2 py-2 sm:px-3 ${index === active ? 'bg-teal-700 font-semibold text-white dark:bg-teal-600' : 'bg-slate-100 text-slate-500 dark:bg-slate-900 dark:text-slate-400'}`}><span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[10px]">{index + 1}</span><span>{label}</span></li>;
              })}
            </ol>

            {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"><AlertCircle className="mt-0.5 shrink-0" size={17} /><span className="break-words">{error}</span></div>}
            {busy && <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-xl bg-teal-50 px-4 py-3 text-sm text-teal-800 dark:bg-teal-950/30 dark:text-teal-200"><Loader2 size={17} className="animate-spin" />{busyText}{progress && <span className="font-mono tabular-nums">{progress.completed.toLocaleString()} / {progress.total.toLocaleString()}</span>}</div>}

            {!savedReceipt && <>
              <section className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-900/40">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h3 className="font-semibold">{L('接入仪器导出的长表数据', 'Import long-table instrument exports')}</h3><p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500 dark:text-slate-400">{L('UTF-8 CSV / JSON，每行一条测量。最多 20 个文件、50,000 行；单文件 20 MiB，整批 40 MiB。', 'UTF-8 CSV / JSON, one measurement per row. Up to 20 files and 50,000 rows; 20 MiB per file and 40 MiB per batch.')}</p></div>
                  <button type="button" disabled={Boolean(busy)} onClick={() => downloadText('resindb-experiment-template.csv', EXPERIMENT_CSV_TEMPLATE, 'text/csv;charset=utf-8')} className={SECONDARY_BUTTON}><Download size={15} />{L('下载模板', 'Download template')}</button>
                </div>
                <input ref={inputRef} type="file" multiple accept=".csv,.json,text/csv,application/json" aria-label={L('实验数据文件', 'Experiment data files')} disabled={Boolean(busy)} className="sr-only" onChange={event => {
                  const inputFiles = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  void stageSources(inputFiles.map(file => ({ name: file.name, file })));
                }} />
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" disabled={Boolean(busy)} onClick={() => inputRef.current?.click()} className={PRIMARY_BUTTON}><UploadCloud size={16} />{L('选择 CSV / JSON', 'Choose CSV / JSON')}</button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => setShowPaste(value => !value)} className={SECONDARY_BUTTON}>{L('粘贴数据', 'Paste data')}</button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void stageSources([{ name: 'synthetic-experiment-demo.csv', text: DEMO_EXPERIMENT_CSV, synthetic: true }])} className={SECONDARY_BUTTON}><FlaskConical size={15} />{L('加载合成示例', 'Load synthetic example')}</button>
                </div>
                {showPaste && <div className="mt-4 space-y-2"><label className="block text-xs font-medium" htmlFor={`${titleId}-paste`}>{L('粘贴 CSV 长表或 JSON 数据', 'Paste a CSV long table or JSON data')}</label><textarea id={`${titleId}-paste`} rows={5} value={pasteText} disabled={Boolean(busy)} onChange={event => { invalidate(); setFiles([]); setMappings({}); setPasteText(event.target.value); }} className={`${INPUT_STYLE} font-mono text-xs`} placeholder="batchId,sampleId,runId,replicate,property,value,unit" /><button type="button" disabled={Boolean(busy) || !pasteText.trim()} onClick={() => void stageSources([{ name: ['[', '{'].includes(pasteText.trimStart()[0]) ? 'pasted-experiments.json' : 'pasted-experiments.csv', text: pasteText }])} className={SECONDARY_BUTTON}>{L('解析粘贴内容', 'Parse pasted data')}<ArrowRight size={14} /></button></div>}
              </section>

              {files.length > 0 && <section className="space-y-4 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{L('确认字段映射', 'Review field mappings')}</h3><span className="text-xs text-slate-500">{files.length} {L('个文件', 'files')} · {files.reduce((count, file) => count + file.rows.length, 0).toLocaleString()} {L('行', 'rows')}</span></div>
                <div role="tablist" aria-label={L('源文件', 'Source files')} className="flex gap-2 overflow-x-auto pb-1">{files.map((file, index) => <button type="button" role="tab" aria-selected={activeFile === index} key={`${file.id}:${index}`} onClick={() => setActiveFile(index)} className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs ${activeFile === index ? 'bg-teal-50 font-semibold text-teal-800 dark:bg-teal-900/30 dark:text-teal-200' : 'bg-slate-100 text-slate-500 dark:bg-slate-900'}`}><FileSpreadsheet size={14} /><span className="max-w-[240px] truncate">{file.name}</span><span>{file.rows.length.toLocaleString()}</span></button>)}</div>
                {new Set(files.map(file => file.id)).size < files.length && <p className="text-xs text-slate-500 dark:text-slate-400">{L('内容相同的源文件共用字段映射，重复测量将在校验时识别。', 'Source files with identical content share field mappings; duplicate observations are identified during validation.')}</p>}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">{EXPERIMENT_FIELDS.filter(field => REQUIRED_EXPERIMENT_FIELDS.includes(field) || field === 'unit').map(renderMappingField)}</div>
                <details className="rounded-xl bg-slate-50 px-3 py-3 dark:bg-slate-900/60"><summary className="cursor-pointer text-xs font-semibold text-slate-600 dark:text-slate-300">{L('测试方法、条件与溯源字段', 'Methods, conditions and provenance fields')}</summary><div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">{EXPERIMENT_FIELDS.filter(field => !REQUIRED_EXPERIMENT_FIELDS.includes(field) && field !== 'unit').map(renderMappingField)}</div></details>
                <div className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3 dark:border-slate-800">
                  <label className="space-y-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"><span>{L('数据来源声明', 'Source declaration')}</span><select aria-label={L('数据来源声明', 'Source declaration')} disabled={Boolean(busy)} value={options.sourceType} onChange={event => changeOptions({ sourceType: event.target.value as ExperimentIngestionOptions['sourceType'] })} className={INPUT_STYLE}><option value="IMPORTED">{L('导入数据', 'Imported data')}</option><option value="MEASURED">{L('实测声明', 'Declared measurements')}</option><option value="SYNTHETIC">{L('合成数据', 'Synthetic data')}</option></select></label>
                  <label className="space-y-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"><span>{L('保密级别', 'Confidentiality')}</span><select aria-label={L('保密级别', 'Confidentiality')} disabled={Boolean(busy)} value={options.confidentiality} onChange={event => changeOptions({ confidentiality: event.target.value as ExperimentIngestionOptions['confidentiality'] })} className={INPUT_STYLE}><option value="INTERNAL">{L('内部', 'Internal')}</option><option value="RESTRICTED">{L('受限', 'Restricted')}</option><option value="PUBLIC">{L('公开', 'Public')}</option><option value="UNKNOWN">{L('未声明', 'Undeclared')}</option></select></label>
                  <label className="space-y-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"><span>{L('许可声明', 'License declaration')}</span><input aria-label={L('许可声明', 'License declaration')} disabled={Boolean(busy)} value={options.license} maxLength={1000} onChange={event => changeOptions({ license: event.target.value })} className={INPUT_STYLE} /></label>
                </div>
                {files.some(file => file.declaredSourceType === 'SYNTHETIC') && <p className="text-xs text-amber-700 dark:text-amber-300">{L('合成示例始终保留 SYNTHETIC 来源标记。', 'Synthetic examples always retain their SYNTHETIC source label.')}</p>}
                <div className="flex flex-wrap items-center justify-between gap-3"><p className="max-w-xl text-xs leading-5 text-slate-500 dark:text-slate-400">{L('重复测量按实验身份保留；单位与测试条件不完整的记录进入隔离区。', 'Replicates retain their experiment identities. Incomplete units or test conditions place observations in quarantine.')}</p><button type="button" disabled={Boolean(busy)} onClick={() => void prepare()} className={PRIMARY_BUTTON}>{L('生成校验预览', 'Prepare validation preview')}<ArrowRight size={15} /></button></div>
              </section>}
            </>}

            {preview && <section className="space-y-4 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
              <h3 className="font-semibold">{L('校验预览', 'Validation preview')}</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <Metric label={L('输入行', 'Input rows')} value={preview.totalRows} />
                <Metric label={L('可分析', 'Eligible')} value={preview.validRows} tone="teal" />
                <Metric label={L('隔离', 'Quarantined')} value={preview.quarantinedRows} tone="amber" />
                <Metric label={L('重复', 'Duplicates')} value={preview.duplicateRows + (assessment?.duplicateRows ?? 0)} />
                <Metric label={L('拒绝 / 冲突', 'Rejected / conflicts')} value={preview.rejectedRows + (assessment?.conflicts.length ?? 0)} tone="rose" />
              </div>
              {assessment && assessment.conflicts.length > 0 && <div role="alert" className="rounded-xl bg-rose-50 p-3 text-xs leading-5 text-rose-800 dark:bg-rose-950/30 dark:text-rose-200"><strong>{L('与已存记录的实验身份冲突，请核对源数据后重新预览。', 'Experiment identities conflict with saved records. Check the source data and prepare a new preview.')}</strong><ul className="mt-2 space-y-1">{assessment.conflicts.slice(0, 100).map(conflict => <li key={conflict.observationId}>{conflict.fileName} · {L('行', 'row')} {conflict.rowNumber}</li>)}</ul></div>}
              <div className="flex flex-wrap items-center justify-between gap-3"><p className="max-w-xl text-xs leading-5 text-slate-500 dark:text-slate-400">{L('整批保存原始数据、合格与隔离记录。相同实验身份、相同内容自动去重；内容冲突需先修正。', 'Save the source data, eligible observations and quarantine together. Identical observations are deduplicated; conflicting content must be corrected first.')}</p><button type="button" disabled={!canSave} onClick={() => void save()} className={PRIMARY_BUTTON}><Database size={16} />{L('确认保存实验批次', 'Save experiment batch')}</button></div>
            </section>}

            {savedReceipt && <section className="space-y-4 rounded-2xl border border-teal-200 bg-teal-50/30 p-4 dark:border-teal-900 dark:bg-teal-950/20">
              <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold text-teal-800 dark:text-teal-200"><CheckCircle2 size={18} />{L('实验批次已保存', 'Experiment batch saved')}</h3><button type="button" disabled={Boolean(busy)} onClick={() => { invalidate(); setFiles([]); setMappings({}); setPasteText(''); setOptions({ ...DEFAULT_EXPERIMENT_OPTIONS }); }} className={SECONDARY_BUTTON}>{L('新接入', 'New ingestion')}</button></div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><Metric label={L('新增测量', 'New observations')} value={savedReceipt.addedRows} tone="teal" /><Metric label={L('重复跳过', 'Duplicates skipped')} value={savedReceipt.duplicateRows} /><Metric label={L('可分析', 'Eligible')} value={savedReceipt.validRows} tone="teal" /><Metric label={L('隔离', 'Quarantined')} value={savedReceipt.quarantinedRows} tone="amber" /></div>
              <p className="break-all text-xs text-slate-500 dark:text-slate-400">{savedReceipt.files.map(file => file.name).join(' · ')}<br /><time dateTime={savedReceipt.createdAt}>{new Date(savedReceipt.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</time></p>
              <div className="flex flex-wrap gap-2"><button type="button" disabled={Boolean(busy) || !archive} onClick={() => archive && downloadText(`resindb-experiment-${archive.receipt.id.replace(/[^a-zA-Z0-9_-]/gu, '_')}.json`, JSON.stringify(archive, null, 2), 'application/json;charset=utf-8')} className={SECONDARY_BUTTON}><Download size={15} />{L('导出溯源归档 JSON', 'Export provenance archive JSON')}</button><button type="button" disabled={Boolean(busy) || !archive || !archive.observations.some(observation => observation.quantity.status === 'VALID')} onClick={() => void publish()} className={PRIMARY_BUTTON}>{L('将合格记录送入科研分析', 'Send eligible records to analysis')}<ArrowRight size={15} /></button></div>
              <p className="text-xs leading-5 text-slate-500 dark:text-slate-400">{L('分析记录按样品、运行、重复序号与测试条件组织，保留测量来源。隔离记录继续保存在实验归档中。', 'Analysis records are organized by sample, run, replicate and test conditions, with measurement provenance retained. Quarantined records remain in the experiment archive.')}</p>
              {publication && <div role="status" className="rounded-xl bg-teal-100/70 px-3 py-3 text-sm text-teal-900 dark:bg-teal-900/30 dark:text-teal-100"><strong>{L(`已确认 ${publication.count} 条分析记录。`, `Confirmed ${publication.count} analysis records.`)}</strong><p className="mt-1 text-xs">{L(`${publication.excluded} 条测量未进入此次分析。`, `${publication.excluded} observations were excluded from this analysis.`)}</p>{publication.issues.length > 0 && <ul className="mt-2 space-y-1 text-xs">{publication.issues.slice(0, 100).map((issue, index) => <li key={index}>{issue}</li>)}</ul>}</div>}
            </section>}

            {observations.length > 0 && <section className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">{L('测量记录', 'Observations')}</h3><div className="flex w-full gap-2 sm:w-auto"><input aria-label={L('筛选测量记录', 'Filter observations')} placeholder={L('样品、批次或测量项', 'Sample, batch or property')} value={tableSearch} onChange={event => { setTableSearch(event.target.value); setPage(0); }} className={`${INPUT_STYLE} sm:max-w-56`} /><select aria-label={L('测量状态', 'Observation status')} value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setPage(0); }} className={`${INPUT_STYLE} max-w-40`}><option value="all">{L('全部状态', 'All statuses')}</option><option value="VALID">{L('可分析', 'Eligible')}</option><option value="UNKNOWN">{L('待补充', 'Incomplete')}</option><option value="INVALID">{L('无效', 'Invalid')}</option></select></div></div>
              <div className="max-h-[390px] overflow-auto rounded-xl border border-slate-100 dark:border-slate-800"><table className="w-full min-w-[760px] text-left text-xs"><thead className="sticky top-0 z-10 bg-slate-100 text-slate-500 dark:bg-slate-900 dark:text-slate-400"><tr>{[L('样品 / 运行 / 重复', 'Sample / run / replicate'), L('测量项', 'Property'), L('原始值与单位', 'Raw value and unit'), L('标准化值', 'Canonical value'), L('状态', 'Status'), L('来源', 'Source')].map(label => <th key={label} scope="col" className="px-3 py-3 font-semibold">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100 dark:divide-slate-800">{visibleObservations.map(observation => <ObservationRow key={observation.id} observation={observation} zh={zh} />)}</tbody></table>{visibleObservations.length === 0 && <p className="p-6 text-center text-sm text-slate-500">{L('没有匹配的记录。', 'No matching observations.')}</p>}</div>
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500"><span>{filteredObservations.length ? visiblePage * PAGE_SIZE + 1 : 0}–{Math.min((visiblePage + 1) * PAGE_SIZE, filteredObservations.length)} / {filteredObservations.length.toLocaleString()}</span><div className="flex gap-2"><button type="button" aria-label={L('上一页测量记录', 'Previous observations page')} disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)} className={SECONDARY_BUTTON}><ChevronLeft size={14} /></button><button type="button" aria-label={L('下一页测量记录', 'Next observations page')} disabled={visiblePage + 1 >= totalPages} onClick={() => setPage(visiblePage + 1)} className={SECONDARY_BUTTON}><ChevronRight size={14} /></button></div></div>
            </section>}

            {issues.length > 0 && <IssueList issues={issues} zh={zh} />}
          </main>

          <aside className="shrink-0 border-t border-slate-200 bg-slate-50/80 p-4 dark:border-slate-800 dark:bg-slate-900/30 lg:sticky lg:top-0 lg:max-h-[calc(94vh-96px)] lg:w-64 lg:self-start lg:overflow-y-auto lg:border-l lg:border-t-0 xl:w-72">
            <div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-semibold"><History size={16} />{L('最近接入', 'Recent imports')}</h3><button type="button" aria-label={L('刷新接入历史', 'Refresh import history')} disabled={Boolean(busy) || historyLoading} onClick={() => void refreshHistory()} className="rounded-lg p-2 text-slate-500 hover:bg-slate-200 disabled:opacity-40 dark:hover:bg-slate-800"><RefreshCw size={15} className={historyLoading ? 'animate-spin' : undefined} /></button></div>
            <p className="mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400">{L('实验原始数据保存在此浏览器。导出归档可保留文件、映射、校验结果与每条测量。', 'Original experiments are saved in this browser. Export an archive to retain files, mappings, validation results and observations.')}</p>
            {historyError && <p role="alert" className="mt-3 break-words text-xs text-rose-700 dark:text-rose-300">{L('历史读取失败：', 'Could not read history: ')}{historyError}</p>}
            {!historyLoading && history.length === 0 && !historyError && <p className="mt-6 text-center text-xs text-slate-400">{L('暂无已保存批次', 'No saved batches yet')}</p>}
            <div className="mt-4 space-y-2">{history.map(receipt => <button type="button" key={receipt.id} disabled={Boolean(busy)} onClick={() => void openArchive(receipt.id)} className={`w-full rounded-xl border px-3 py-3 text-left disabled:opacity-50 ${savedReceipt?.id === receipt.id ? 'border-teal-300 bg-teal-50 dark:border-teal-700 dark:bg-teal-950/40' : 'border-slate-200 bg-white hover:border-teal-300 dark:border-slate-800 dark:bg-slate-950 dark:hover:border-teal-700'}`}><span className="block truncate text-xs font-semibold">{receipt.files[0]?.name ?? receipt.id}</span><span className="mt-1 block text-[11px] text-slate-500 dark:text-slate-400">{receipt.addedRows.toLocaleString()} {L('新增', 'new')} · {receipt.quarantinedRows.toLocaleString()} {L('隔离', 'quarantined')}</span><time dateTime={receipt.createdAt} className="mt-2 block text-[10px] text-slate-400">{new Date(receipt.createdAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</time></button>)}</div>
          </aside>
        </div>
      </section>
    </div>
  );
};

function Metric({ label, value, tone = 'neutral' }: { label: string; value: number; tone?: 'teal' | 'amber' | 'rose' | 'neutral' }) {
  const color = tone === 'teal' ? 'text-teal-700 dark:text-teal-300' : tone === 'amber' ? 'text-amber-700 dark:text-amber-300' : tone === 'rose' ? 'text-rose-700 dark:text-rose-300' : 'text-slate-900 dark:text-slate-100';
  return <div className="rounded-xl border border-slate-100 bg-white px-3 py-3 dark:border-slate-800 dark:bg-slate-900"><p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{label}</p><p className={`mt-1 text-xl font-semibold tabular-nums ${color}`}>{value.toLocaleString()}</p></div>;
}

function ObservationRow({ observation, zh }: { observation: ExperimentObservation; zh: boolean }) {
  const { tProp } = useLanguage();
  const quantity = observation.quantity;
  const tone = quantity.status === 'VALID' ? 'bg-teal-50 text-teal-800 dark:bg-teal-900/30 dark:text-teal-200' : quantity.status === 'UNKNOWN' ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200' : 'bg-rose-50 text-rose-800 dark:bg-rose-900/30 dark:text-rose-200';
  const status = quantity.status === 'VALID' ? (zh ? '可分析' : 'Eligible') : quantity.status === 'UNKNOWN' ? (zh ? '待补充' : 'Incomplete') : (zh ? '无效' : 'Invalid');
  return <tr className="align-top hover:bg-slate-50 dark:hover:bg-slate-900/60"><td className="max-w-44 break-words px-3 py-3"><span className="font-semibold">{observation.sampleId}</span><span className="mt-1 block text-[10px] text-slate-500">{observation.runId} · r{observation.replicate}</span><span className="mt-1 block text-[10px] text-slate-400">{observation.batchId}</span></td><td className="max-w-44 break-words px-3 py-3">{tProp(observation.property)}</td><td className="max-w-48 break-words px-3 py-3 font-mono">{printable(quantity.raw.value)} <span className="text-slate-500">{quantity.raw.unit ?? '—'}</span></td><td className="px-3 py-3 font-mono">{quantity.status === 'VALID' && quantity.canonical ? <>{quantity.canonical.value.toLocaleString('en-US', { maximumSignificantDigits: 10, useGrouping: false })} <span className="text-slate-500">{quantity.canonical.unit}</span></> : '—'}</td><td className="px-3 py-3"><span title={quantity.reasonCodes.join(', ')} className={`inline-flex whitespace-nowrap rounded-md px-2 py-1 text-[10px] font-semibold ${tone}`}>{status}</span>{observation.governance.sourceType === 'SYNTHETIC' && <span className="mt-1 block text-[9px] text-amber-700 dark:text-amber-300">SYNTHETIC</span>}</td><td className="max-w-48 break-words px-3 py-3 text-slate-500"><span>{observation.source.fileName}</span><span className="mt-1 block text-[10px]">{zh ? '行' : 'Row'} {observation.source.rowNumber}</span></td></tr>;
}

function IssueList({ issues, zh }: { issues: ExperimentIssue[]; zh: boolean }) {
  return <section className="rounded-2xl border border-amber-200 bg-amber-50/30 p-4 dark:border-amber-900/70 dark:bg-amber-950/20"><h3 className="text-sm font-semibold">{zh ? `校验问题（${issues.length}）` : `Validation issues (${issues.length})`}</h3><ul className="mt-3 max-h-64 space-y-2 overflow-y-auto">{issues.slice(0, 100).map((issue, index) => <li key={index} className="rounded-xl bg-white px-3 py-2 text-xs dark:bg-slate-900"><span className={issue.severity === 'error' ? 'font-medium text-rose-700 dark:text-rose-300' : 'font-medium text-amber-800 dark:text-amber-300'}>{issue.message}</span><span className="mt-1 block break-words text-[10px] text-slate-500">{issue.fileName}{issue.rowNumber !== undefined ? ` · ${zh ? '行' : 'row'} ${issue.rowNumber}` : ''}{issue.field ? ` · ${issue.field}` : ''} · {issue.code}</span></li>)}</ul>{issues.length > 100 && <p className="mt-3 text-xs text-slate-500">{zh ? '此处显示前 100 项；完整问题清单随归档保存。' : 'Showing the first 100 issues; the full list is retained in the archive.'}</p>}</section>;
}
