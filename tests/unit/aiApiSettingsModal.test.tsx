import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiApiSettingsModal } from '@/components/modals/AiApiSettingsModal';
import { LanguageProvider } from '@/contexts/LanguageContext';
import { getAiConfig, saveAiConfig } from '@/services/aiService';

function mount(language = 'en') {
  localStorage.setItem('resindb-language', language);
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const view = (open: boolean) => <LanguageProvider>
    <AiApiSettingsModal open={open} onClose={onClose} onSaved={onSaved} />
  </LanguageProvider>;
  const { unmount, rerender } = render(view(true));
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '  draft-model  ' } });
  return { input, onSaved, onClose, unmount, setOpen: (open: boolean) => rerender(view(open)) };
}

function testConnection() {
  fireEvent.click(screen.getByRole('button', { name: /Test connection|测试连接/ }));
}

describe('AI server model settings', () => {
  beforeEach(() => {
    localStorage.clear();
    saveAiConfig({ endpoint: '/api/ai/proxy', apiKey: '', model: 'existing-model' });
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('probes the draft only, translates live feedback and persists solely on Save', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ text: 'OK' }));
    const { onSaved } = mount('zh');
    const write = vi.spyOn(Storage.prototype, 'setItem');
    testConnection();
    expect(await screen.findByText(/连接成功/)).toBeVisible();
    const [target, request] = vi.mocked(fetch).mock.calls[0];
    expect(target).toBe('/api/ai/proxy');
    expect(request?.redirect).toBe('error');
    const body = JSON.parse(String(request?.body));
    expect(body).toMatchObject({ model: 'draft-model', purpose: 'connectivity' });
    expect(body.payload).toEqual({
      task: 'connectivity', instructions: 'Return exactly OK.', query: 'Connectivity check.', temperature: 0,
    });
    expect(write).not.toHaveBeenCalled();
    expect(getAiConfig().model).toBe('existing-model');
    expect(onSaved).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new CustomEvent('resindb-language-change', { detail: 'en' })); });
    expect(screen.getByRole('status')).toHaveTextContent('Connection confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(getAiConfig().model).toBe('draft-model');
    expect(onSaved).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear preference' }));
    expect(getAiConfig().model).toBe('');
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it.each([
    [403, 'access denied'], [404, '/api/ai/proxy'], [429, 'too many requests'], [200, 'expected OK'],
  ] as const)('reports a safe actionable failure for HTTP %s without changing the preference', async (status, hint) => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ text: 'private proxy diagnostic' }, { status }));
    const { onSaved } = mount();
    testConnection();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent?.toLowerCase()).toContain(hint.toLowerCase());
    expect(alert).not.toHaveTextContent('private proxy diagnostic');
    expect(getAiConfig().model).toBe('existing-model');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('cancels the in-flight request, ignores a late response and aborts again on close or unmount', async () => {
    let resolveLate!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }))
      .mockImplementation(() => new Promise(() => {}));
    const { setOpen, unmount, input } = mount();
    testConnection();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(input).toHaveAttribute('readonly');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel test' }));
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('cancelled');
    testConnection();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await act(async () => { resolveLate(Response.json({ text: 'OK' })); });
    expect(screen.getByRole('status')).toHaveTextContent('Testing');
    setOpen(false);
    expect(vi.mocked(fetch).mock.calls[1][1]?.signal?.aborted).toBe(true);
    setOpen(true);
    expect(screen.getByRole('textbox')).toHaveValue('existing-model');
    testConnection();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    unmount();
    expect(vi.mocked(fetch).mock.calls[2][1]?.signal?.aborted).toBe(true);
  });

  it('aborts a stalled request after 15 seconds and offers a retry', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation((_, options) => new Promise((_, reject) => {
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
    }));
    mount('zh');
    testConnection();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('连接超时');
    expect(screen.getByRole('button', { name: '测试连接' })).toBeEnabled();
    expect(getAiConfig().model).toBe('existing-model');
  });
});
