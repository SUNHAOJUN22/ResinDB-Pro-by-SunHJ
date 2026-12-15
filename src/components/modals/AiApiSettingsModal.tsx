import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, PlugZap, Save, ShieldCheck, Trash2, X } from 'lucide-react';
import { useLanguage } from '@/contexts/LanguageContext';
import { GOVERNED_AI_PROXY_PATH } from '@/services/aiGovernance';
import { AiProxyError, clearAiConfig, getAiConfig, saveAiConfig, testAiConnection } from '@/services/aiService';

interface AiApiSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

const messages = {
  testing: ['正在测试连接，最多等待 15 秒。', 'Testing the connection. This can take up to 15 seconds.'],
  connected: ['连接成功。点击“保存”即可使用该模型。', 'Connection confirmed. Select Save to use this model.'],
  cancelled: ['已取消测试，设置未更改。', 'Test cancelled. Your settings are unchanged.'],
  saved: ['已在此浏览器保存模型。', 'Model saved in this browser.'],
  cleared: ['已清除浏览器偏好。如有服务器默认模型，将恢复默认值。', 'Browser preference cleared. The default model applies if configured.'],
  storage: ['浏览器阻止了本地存储。请允许此网站保存数据后重试。', 'Allow this site to store data in your browser and try again.'],
  route: ['未找到 AI 代理。请联系管理员部署 /api/ai/proxy，或使用本地优化。', 'Ask the administrator to enable /api/ai/proxy, or use local optimization.'],
  access: ['服务器拒绝访问。请检查登录状态和模型使用权限。', 'Access denied. Check your sign-in and permission to use this model.'],
  model: ['服务器拒绝了请求。请与管理员核对模型标识。', 'The server rejected the request. Check the model alias with your administrator.'],
  busy: ['请求过于频繁，请稍后重试。', 'Too many requests. Wait a moment and retry.'],
  network: ['无法连接 AI 代理。请检查网络和服务器状态后重试。', 'Cannot reach the AI proxy. Check your network and server, then retry.'],
  timeout: ['连接超时。请重试或确认代理服务是否可用。', 'The connection timed out. Retry or check that the proxy is running.'],
  response: ['代理未按预期返回 OK。请检查代理的测试响应。', 'The proxy did not return the expected OK. Check the connectivity response.'],
} as const;

type Status = keyof typeof messages;

export const AiApiSettingsModal: React.FC<AiApiSettingsModalProps> = ({ open, onClose, onSaved }) => {
  const { language } = useLanguage();
  const zh = language === 'zh';
  const [model, setModel] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const pending = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const testing = status === 'testing';
  const success = status === 'connected' || status === 'saved' || status === 'cleared';
  const failed = status && !success && !testing && status !== 'cancelled';

  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement;
    setModel(getAiConfig().model);
    setStatus(null);
    input.current?.focus();
    return () => {
      pending.current?.abort();
      pending.current = null;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [open]);

  if (!open) return null;

  const persist = (clear: boolean) => {
    try {
      if (clear) clearAiConfig();
      else saveAiConfig({ endpoint: GOVERNED_AI_PROXY_PATH, apiKey: '', model: model.trim() });
    } catch {
      setStatus('storage');
      return;
    }
    setModel(getAiConfig().model);
    setStatus(clear ? 'cleared' : 'saved');
    onSaved?.();
  };

  const handleTest = async () => {
    if (pending.current) {
      pending.current.abort();
      pending.current = null;
      setStatus('cancelled');
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setStatus('testing');
    try {
      await testAiConnection(model.trim(), controller.signal);
      if (!controller.signal.aborted) setStatus('connected');
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof AiProxyError ? error.reason : 'network');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };

  const handleKey = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
    if (event.key !== 'Tab') return;
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled');
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-sm"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="ai-api-settings-title" onKeyDown={handleKey}
        className="max-h-[94dvh] w-full max-w-xl overflow-y-auto rounded-3xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-white">
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h2 id="ai-api-settings-title" className="flex items-center gap-3 font-bold">
            <PlugZap size={20} className="text-blue-600 dark:text-blue-300" />
            {zh ? '服务器模型设置' : 'Server model settings'}
          </h2>
          <button type="button" onClick={onClose} aria-label={zh ? '关闭 AI 设置' : 'Close AI settings'}
            className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"><X size={18} /></button>
        </header>

        <div className="space-y-4 p-5">
          <div className="flex gap-3 rounded-2xl bg-blue-50 p-4 text-blue-950 dark:bg-blue-950/40 dark:text-blue-200">
            <ShieldCheck className="mt-0.5 shrink-0" size={18} />
            <p className="text-sm leading-relaxed">
              {zh ? '管理员需在同源代理上配置模型和密钥。请勿输入 API 密钥。' : 'Your administrator configures models and credentials on the same-origin proxy. Never enter an API key here.'}
              <code className="mt-1 block text-xs">{GOVERNED_AI_PROXY_PATH}</code>
            </p>
          </div>
          <label className="block space-y-2">
            <span className="text-sm font-semibold">{zh ? '服务器批准的模型标识' : 'Server-approved model identifier'}</span>
            <input ref={input} value={model} readOnly={testing} autoComplete="off" spellCheck={false} aria-describedby="ai-test-help"
              onChange={event => { setModel(event.target.value); setStatus(null); }}
              placeholder={zh ? '输入管理员提供的模型别名' : 'Enter the alias from your administrator'}
              className="w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500/30 dark:border-slate-600" />
          </label>
          <p id="ai-test-help" className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {zh ? '测试只发送模型标识和固定的连接检查请求，不发送材料记录，也不会保存设置。' :
              'Testing sends a fixed connectivity check for this alias. It sends no material records and leaves saved settings unchanged.'}
          </p>
          {status && (
            <div role={failed ? 'alert' : 'status'} className={'flex items-start gap-2 rounded-xl p-3 text-sm ' + (
              failed ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200' :
              success ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200' :
              'bg-slate-100 dark:bg-slate-800'
            )}>
              {failed ? <AlertCircle className="shrink-0" size={17} /> : success ? <CheckCircle2 className="shrink-0" size={17} /> : null}
              {messages[status][zh ? 0 : 1]}
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-slate-200 px-5 py-4 text-sm font-semibold dark:border-slate-800">
          <button type="button" onClick={() => persist(true)} disabled={testing}
            className="mr-auto inline-flex items-center gap-2 rounded-xl px-2 py-2 text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-300 dark:hover:bg-rose-950">
            <Trash2 size={15} />{zh ? '清除偏好' : 'Clear preference'}
          </button>
          <button type="button" onClick={handleTest} disabled={!model.trim()}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-3 py-2 disabled:opacity-50 dark:border-slate-600">
            {testing ? <Loader2 className="animate-spin" size={15} /> : <PlugZap size={15} />}
            {testing ? (zh ? '取消测试' : 'Cancel test') : (zh ? '测试连接' : 'Test connection')}
          </button>
          <button type="button" onClick={() => persist(false)} disabled={testing || !model.trim()}
            className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2 text-white hover:bg-blue-600 disabled:opacity-50">
            <Save size={15} />{zh ? '保存' : 'Save'}
          </button>
        </footer>
      </section>
    </div>
  );
};
