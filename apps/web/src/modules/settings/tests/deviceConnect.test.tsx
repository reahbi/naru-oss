import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import ConnectionsSettingsTab from '@/modules/settings/tabs/naru/ConnectionsSettingsTab';
import DeviceConnectSection, { TAILSCALE_DOWNLOAD_URL, type DeviceConnectStatus } from '@/modules/settings/tabs/naru/DeviceConnectSection';

const DNS = 'studio.tail1234.ts.net';

function status(overrides: Partial<DeviceConnectStatus> = {}): DeviceConnectStatus {
  return {
    nextStep: 'open-this-computer',
    tailscale: { installed: true, backendState: 'Running', detail: null },
    dnsName: DNS,
    loginName: 'owner@example.com',
    httpsEnabled: true,
    serving: false,
    serveRootElsewhere: null,
    funnel: false,
    envFile: { tsHost: null, ownerLogins: [] },
    hasAccount: true,
    canRestart: true,
    address: null,
    problems: [],
    ...overrides,
  };
}

type Route = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
const calls: Array<{ url: string; method: string }> = [];

function serve(route: Route) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    return (await route(url, init)) ?? Response.json({});
  });
}

beforeEach(async () => {
  calls.length = 0;
  await i18n.changeLanguage('ko');
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('다른 기기 연결: each step is one sentence and one button', async () => {
  const steps: Array<[Partial<DeviceConnectStatus>, string, string | null]> = [
    [{ nextStep: 'install-tailscale', tailscale: { installed: false, backendState: null, detail: null } }, '이 컴퓨터에 Tailscale이 없어요.', 'Tailscale 설치하기'],
    [{ nextStep: 'login-tailscale', tailscale: { installed: true, backendState: null, detail: null } }, 'Tailscale 앱이 꺼져 있어요. Tailscale 앱을 열고 로그인해 주세요.', '다시 확인'],
    [{ nextStep: 'login-tailscale', tailscale: { installed: true, backendState: 'NeedsLogin', detail: null } }, 'Tailscale 앱에서 로그인해 주세요.', '다시 확인'],
    [{ nextStep: 'funnel-on', funnel: true }, 'Tailscale Funnel이 켜져 있어요. 이 컴퓨터가 인터넷 전체에 열려 있을 수 있어요.', '다시 확인'],
    [{ nextStep: 'open-this-computer' }, '이 컴퓨터는 아직 다른 기기에서 열 수 없어요.', '이 컴퓨터를 내 기기에 열기'],
    [{ nextStep: 'restart-needed', serving: true }, '거의 다 됐어요. 나루를 한 번 다시 켜면 다른 기기에서 열 수 있어요.', '나루 다시 켜기'],
    [{ nextStep: 'restart-needed', serving: true, canRestart: false }, '거의 다 됐어요. 나루를 한 번 다시 켜면 다른 기기에서 열 수 있어요.', '다시 확인'],
    [{ nextStep: 'ready', serving: true, address: `https://${DNS}` }, '다른 기기에서 쓸 준비가 됐어요.', '복사'],
  ];
  for (const [overrides, sentence, button] of steps) {
    vi.restoreAllMocks();
    serve((url) => (url.endsWith('/api/device-connect/status') ? Response.json(status(overrides)) : undefined));
    const view = render(<DeviceConnectSection />);
    await screen.findByText(sentence);
    if (button) assert.ok(screen.getByText(button), `${overrides.nextStep}: ${button}`);
    view.unmount();
  }
});

test('다른 기기 연결: install links to Tailscale; open says only my devices; ready shows the address', async () => {
  serve(() => Response.json(status({ nextStep: 'install-tailscale', tailscale: { installed: false, backendState: null, detail: null } })));
  let view = render(<DeviceConnectSection />);
  assert.equal((await screen.findByText('Tailscale 설치하기')).closest('a')?.getAttribute('href'), TAILSCALE_DOWNLOAD_URL);
  view.unmount();

  vi.restoreAllMocks();
  serve(() => Response.json(status()));
  view = render(<DeviceConnectSection />);
  assert.ok(await screen.findByText(/내 Tailscale 계정\(owner@example\.com\)으로 로그인한 기기만 들어올 수 있어요/));
  view.unmount();

  vi.restoreAllMocks();
  serve(() => Response.json(status({ nextStep: 'ready', serving: true, address: `https://${DNS}` })));
  render(<DeviceConnectSection />);
  assert.equal((await screen.findByText(`https://${DNS}`)).getAttribute('data-naru'), 'device-connect-address');
});

test('다른 기기 연결: a problem the button cannot fix is said and the button waits', async () => {
  serve(() => Response.json(status({ problems: ['serve-root-taken'], serveRootElsewhere: 'http://127.0.0.1:3001' })));
  render(<DeviceConnectSection />);
  assert.ok(await screen.findByText(/이미 다른 프로그램\(http:\/\/127\.0\.0\.1:3001\)을 내 기기에 열어 두었어요/));
  assert.equal((screen.getByText('이 컴퓨터를 내 기기에 열기').closest('button') as HTMLButtonElement).disabled, true);
});

test('다른 기기 연결: the button opens, waits for the restart, then shows ready', async () => {
  // after the button: the old server still answers once, then is down twice, then the new one answers
  let afterPress: number | null = null;
  serve((url, init) => {
    if (url.endsWith('/open-this-computer') && init?.method === 'POST') {
      afterPress = 0;
      return Response.json({ state: 'restarting', wroteEnv: true, served: true });
    }
    if (url.endsWith('/status')) {
      if (afterPress === null) return Response.json(status());
      afterPress += 1;
      if (afterPress === 1) return Response.json(status({ nextStep: 'restart-needed', serving: true }));
      if (afterPress <= 3) throw new TypeError('Failed to fetch');
      return Response.json(status({ nextStep: 'ready', serving: true, address: `https://${DNS}` }));
    }
    return undefined;
  });
  render(<DeviceConnectSection restartPollMs={5} />);
  fireEvent.click(await screen.findByText('이 컴퓨터를 내 기기에 열기'));
  await screen.findByText('나루를 다시 켜는 중이에요…');
  await screen.findByText('다른 기기에서 쓸 준비가 됐어요.');
  assert.equal(screen.queryByText('나루 다시 켜기'), null, 'the old server\'s last answer was not shown');
  assert.ok(calls.some((call) => call.url.endsWith('/api/device-connect/open-this-computer') && call.method === 'POST'));
});

test('다른 기기 연결: HTTPS approval link, and a refusal in plain Korean', async () => {
  const url = 'https://login.tailscale.com/f/serve?node=abc';
  serve((target, init) => (target.endsWith('/open-this-computer') && init?.method === 'POST' ? Response.json({ state: 'approve', approveUrl: url, wroteEnv: true, served: false }) : Response.json(status({ httpsEnabled: false }))));
  let view = render(<DeviceConnectSection />);
  assert.ok(await screen.findByText(/HTTPS 사용을 허용해 달라고 할 수 있어요/));
  fireEvent.click(screen.getByText('이 컴퓨터를 내 기기에 열기'));
  assert.equal((await screen.findByText('Tailscale에서 허용하기')).closest('a')?.getAttribute('href'), url);
  view.unmount();

  vi.restoreAllMocks();
  serve((target, init) => (target.endsWith('/open-this-computer') && init?.method === 'POST'
    ? Response.json({ state: 'failed', code: 'serve-failed', detail: 'Access denied: serve config denied' }, { status: 502 })
    : Response.json(status())));
  view = render(<DeviceConnectSection />);
  fireEvent.click(await screen.findByText('이 컴퓨터를 내 기기에 열기'));
  assert.ok(await screen.findByText('Tailscale이 이 컴퓨터를 열지 못했어요.'));
  assert.ok(screen.getByText('Access denied: serve config denied'));
  view.unmount();
});

test('컴퓨터 추가: find naru on my tailnet, add one, and show why adding failed in Korean', async () => {
  let added = false;
  serve((url, init) => {
    if (url.endsWith('/api/device-connect/status')) return Response.json(status({ nextStep: 'ready', serving: true, address: `https://${DNS}` }));
    if (url.endsWith('/api/device-connect/discover')) {
      return Response.json({
        unavailable: null,
        checked: 3,
        computers: [
          { id: 'win-1', name: '집 데스크톱', origin: 'https://desktop-1.tail1234.ts.net', hostName: 'DESKTOP-1', platform: 'win32', added: false },
          { id: 'mac-2', name: 'MacBook', origin: 'https://laptop.tail1234.ts.net', hostName: 'laptop', platform: 'darwin', added: true },
        ],
        unfinished: [{ origin: 'https://half.tail1234.ts.net', hostName: 'half' }],
      });
    }
    if (url.endsWith('/api/hub/computers') && init?.method === 'POST') {
      const { address } = JSON.parse(String(init.body)) as { address: string };
      if (address === 'https://desktop-1.tail1234.ts.net') {
        added = true;
        return Response.json({ computer: { id: 'win-1', name: '집 데스크톱', origin: address } }, { status: 201 });
      }
      return Response.json({ error: '서버 문구', code: 'identity-refused', detail: 'identity exchange with X failed (403 TAILSCALE_IDENTITY_REFUSED: no owner logins configured (NARU_OWNER_LOGINS))' }, { status: 502 });
    }
    if (url.endsWith('/api/hub/computers')) return Response.json({ computers: added ? [{ id: 'win-1', name: '집 데스크톱', origin: 'https://desktop-1.tail1234.ts.net' }] : [] });
    return undefined;
  });
  render(<ConnectionsSettingsTab />);
  // the device-connect section sits above the connected computers
  const connect = await screen.findByText('다른 기기 연결');
  const connected = screen.getByText('연결된 컴퓨터');
  assert.ok(connect.compareDocumentPosition(connected) & Node.DOCUMENT_POSITION_FOLLOWING);

  fireEvent.click(screen.getByText('내 tailnet에서 나루 찾기'));
  await screen.findByText('기기 3대를 확인했어요');
  assert.ok(screen.getByText('추가됨'));
  assert.ok(screen.getByText("나루가 있지만 아직 '이 컴퓨터를 내 기기에 열기'를 마치지 않았어요."));

  const row = screen.getByText('https://desktop-1.tail1234.ts.net').closest('[data-naru="hub-discovered"]') as HTMLElement;
  fireEvent.click(row.querySelector('button') as HTMLButtonElement);
  await waitFor(() => assert.equal(screen.getAllByText('추가됨').length, 2));
  assert.ok(screen.getAllByText('집 데스크톱').length >= 2, 'listed under connected computers too');

  // the manual field is the fallback; its failure is the plain cause, the technical text under it
  fireEvent.change(screen.getByLabelText('직접 입력'), { target: { value: 'other.tail1234.ts.net' } });
  fireEvent.submit(screen.getByLabelText('직접 입력').closest('form') as HTMLFormElement);
  const error = await screen.findByRole('alert');
  assert.match(error.textContent ?? '', /^그 컴퓨터의 나루가 이 컴퓨터를 아직 모릅니다\./);
  assert.match(error.textContent ?? '', /NARU_OWNER_LOGINS/);
  assert.doesNotMatch(error.textContent ?? '', /서버 문구/);
});
