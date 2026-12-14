import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import '@/modules/i18n';
import { PluginsProvider } from '@/modules/plugins/context/PluginsContext';
import PluginSettingsTab from '@/modules/plugins/PluginSettingsTab';
import type { Plugin } from '@/shared/types';

// naru (docs/specs/security-hardening.md A3 · B6): the recommended list, the one question
// before a typed address is installed, and the repository link of an installed plugin.

const plugin = (patch: Partial<Plugin>): Plugin => ({
  name: 'demo', displayName: 'Demo', version: '1.0.0', description: '', author: '', icon: '', type: 'module', slot: 'tab',
  entry: 'index.js', server: null, permissions: [], enabled: true, serverRunning: false, dirName: 'demo',
  repoUrl: 'https://git.example.test/acme/demo', ...patch,
});

function stub(plugins: Plugin[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = url === '/api/plugins' ? { plugins } : { success: true, plugin: plugins[0] ?? null };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return { calls, installs: () => calls.filter((call) => call.url === '/api/plugins/install') };
}

const renderTab = () => render(<PluginsProvider><PluginSettingsTab /></PluginsProvider>);
const confirmBox = () => document.querySelector('[data-naru="plugin-install-confirm"]');

describe('Settings > Plugins: recommendations and installing by address', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('recommends only the two official cloudcli-ai repositories', async () => {
    stub([]);
    renderTab();
    await screen.findByText('cloudcli-ai/cloudcli-plugin-starter');
    const repoLinks = Array.from(document.querySelectorAll('a[href^="https://github.com/"]')).map((a) => a.getAttribute('href'));
    expect(repoLinks.length).toBeGreaterThan(0);
    for (const href of repoLinks) expect(href).toMatch(/^https:\/\/github\.com\/cloudcli-ai\//);
    expect(screen.getByText('cloudcli-ai/cloudcli-plugin-terminal')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/grostim|jakeefr|strykereye2|NightmareAway|TadMSTR|szmidtpiotr|HandyS11|dongwook-chan|realjustinwu|notetook/);
  });

  it('installs an official recommendation straight away, with no question', async () => {
    const api = stub([]);
    renderTab();
    await screen.findByText('cloudcli-ai/cloudcli-plugin-terminal');
    const row = screen.getByText('cloudcli-ai/cloudcli-plugin-terminal').closest('.relative') as HTMLElement;
    fireEvent.click(row.querySelector('button') as HTMLElement);
    await waitFor(() => expect(api.installs().length).toBe(1));
    expect(api.installs()[0].body).toEqual({ url: 'https://github.com/cloudcli-ai/cloudcli-plugin-terminal' });
    expect(confirmBox()).toBeNull();
  });

  it('asks once before installing a typed address; Cancel installs nothing and keeps the address', async () => {
    const api = stub([]);
    renderTab();
    const input = await screen.findByLabelText('Plugin git repository URL') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://github.com/someone/their-plugin' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(confirmBox()).toBeTruthy());
    expect(confirmBox()?.textContent).toContain('someone else\'s program that naru has not checked');
    expect(confirmBox()?.textContent).toContain('https://github.com/someone/their-plugin');
    expect(api.installs().length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(confirmBox()).toBeNull());
    expect(api.installs().length).toBe(0);
    expect(input.value).toBe('https://github.com/someone/their-plugin');
  });

  it('installs the typed address after the one confirmation', async () => {
    const api = stub([]);
    renderTab();
    const input = await screen.findByLabelText('Plugin git repository URL');
    fireEvent.change(input, { target: { value: ' https://github.com/someone/their-plugin ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(confirmBox()).toBeTruthy());
    fireEvent.click(document.querySelector('[data-naru="plugin-install-confirm-ok"]') as HTMLElement);
    await waitFor(() => expect(api.installs().length).toBe(1));
    expect(api.installs()[0].body).toEqual({ url: 'https://github.com/someone/their-plugin' });
    await waitFor(() => expect(confirmBox()).toBeNull());
  });

  it('updates an installed plugin with no question, and links only a web repository address', async () => {
    const api = stub([
      plugin({}),
      plugin({ name: 'odd', displayName: 'Odd', dirName: 'odd', repoUrl: 'javascript:alert(1)' }),
      plugin({ name: 'ssh', displayName: 'Ssh', dirName: 'ssh', repoUrl: 'git@github.com:acme/ssh.git' }),
    ]);
    renderTab();
    await screen.findByText('Demo');
    expect(screen.getByText('Odd')).toBeTruthy();
    const hrefs = Array.from(document.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('https://git.example.test/acme/demo');
    expect(hrefs.some((href) => /^javascript:/i.test(href ?? ''))).toBe(false);
    // The address still shows as plain words, and the plugin can still be updated.
    expect(screen.getByText('git@github.com:acme/ssh.git')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Pull latest from git' })[0]);
    await waitFor(() => expect(api.calls.some((call) => call.url === '/api/plugins/demo/update')).toBe(true));
    expect(confirmBox()).toBeNull();
  });
});
