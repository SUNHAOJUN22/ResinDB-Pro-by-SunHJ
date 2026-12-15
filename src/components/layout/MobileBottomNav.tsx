import { LayoutDashboard, PieChart, ShieldCheck, TableProperties, Network, ListFilter } from 'lucide-react';
import type { AppView } from '@/types/index';
import { useLanguage } from '@/contexts/LanguageContext';
import { useUI } from '@/contexts/UIContext';

interface Props {
  activeView: AppView;
  setActiveView: (view: AppView) => void;
  onOpenAdmin: () => void;
}

export function MobileBottomNav({ activeView, setActiveView, onOpenAdmin }: Props) {
  const { language } = useLanguage();
  const { showSidebar, setShowSidebar } = useUI();
  const zh = language === 'zh';
  const canFilter = activeView === 'dashboard' || activeView === 'analytics';
  const button = 'flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium focus-visible:ring-2';
  const active = 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200';
  const inactive = 'text-slate-600 dark:text-slate-300';
  const tabs = [
    ['dashboard', LayoutDashboard, zh ? '数据' : 'Data'],
    ['analytics', PieChart, zh ? '分析' : 'Charts'],
    ['pivot', TableProperties, zh ? '透视' : 'Pivot'],
    ['dependencies', Network, zh ? '关联' : 'Map'],
  ] as const;
  return (
    <nav aria-label={zh ? '工作区导航' : 'Workspace navigation'}
      className="md:hidden fixed bottom-0 inset-x-0 z-[90] bg-white dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 px-1 pb-[calc(env(safe-area-inset-bottom)+0.375rem)] pt-1.5 grid grid-flow-col auto-cols-fr">
      {tabs.map(([view, Icon, label]) => (
        <button type="button" key={view} aria-current={activeView === view ? 'page' : undefined}
          className={button + ' ' + (activeView === view ? active : inactive)}
          onClick={() => { setShowSidebar(false); setActiveView(view); }}>
          <Icon size={19} aria-hidden="true" />{label}
        </button>
      ))}
      {canFilter && <button type="button" aria-expanded={showSidebar} aria-controls="resin-categories" data-category-toggle
        className={button + ' ' + (showSidebar ? active : inactive)} onClick={() => setShowSidebar(previous => !previous)}>
        <ListFilter size={19} aria-hidden="true" />{zh ? '分类' : 'Filters'}
      </button>}
      <button type="button" className={button + ' ' + inactive} onClick={() => { setShowSidebar(false); onOpenAdmin(); }}>
        <ShieldCheck size={19} aria-hidden="true" />{zh ? '管理' : 'Admin'}
      </button>
    </nav>
  );
}
