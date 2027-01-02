import assert from 'node:assert/strict';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, test } from 'vitest';

import { firstVisitLanguage } from '@/modules/i18n/config';
import { WelcomeTour, markWelcomeTourPending, OPEN_WELCOME_TOUR_EVENT } from '@/modules/welcome-tour';
import { AUTH_SESSION_EXPIRED_EVENT, expireAuthSession } from '@/shared/authToken';
import { readUserPreference, writeUserPreference } from '@/shared/userSettings';

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  localStorage.clear();
});

test('a first visit follows a browser language naru speaks, and defaults to English otherwise', () => {
  assert.equal(firstVisitLanguage(['ko-KR']), 'ko');
  assert.equal(firstVisitLanguage(['en-US', 'ko']), 'en');
  assert.equal(firstVisitLanguage(['zh-CN']), 'en');
  assert.equal(firstVisitLanguage(['sw-KE']), 'en');
  assert.equal(firstVisitLanguage([]), 'en');
});

test('a refused request with no stored sign-in does not report an expired session', () => {
  const seen: Array<boolean | undefined> = [];
  const listener = (event: Event) => seen.push((event as CustomEvent<{ hadToken?: boolean }>).detail?.hadToken);
  window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, listener);
  expireAuthSession();
  localStorage.setItem('auth-token', 'x.y.z');
  expireAuthSession();
  window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, listener);
  assert.deepEqual(seen, [false, true]);
  assert.equal(localStorage.getItem('auth-token'), null);
});

test('the tour stays away on an install that never finished the new first setup', () => {
  render(<WelcomeTour />);
  assert.equal(document.querySelector('[data-naru="welcome-tour"]'), null);
});

test('finishing the first setup shows the tour once; closing it marks it seen', () => {
  markWelcomeTourPending();
  render(<WelcomeTour />);
  assert.ok(document.querySelector('[data-naru="welcome-tour"][data-slide="welcome"]'));

  for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByText(/^(Next|다음)$/));
  assert.ok(document.querySelector('[data-slide="voiceAndTheme"]'));
  fireEvent.click(screen.getByText(/^(Next|다음)$/));
  // naru (2026-11-28): the slide before the last says naru stays on this computer until Tailscale is connected.
  assert.ok(document.querySelector('[data-slide="devices"]'));
  assert.match(document.querySelector('[data-naru="welcome-tour"]')?.textContent ?? '', /Tailscale/);
  fireEvent.click(screen.getByText(/^(Next|다음)$/));
  assert.ok(document.querySelector('[data-slide="firstStep"]'));
  fireEvent.click(screen.getByText(/^(Get started|시작하기)$/));

  assert.equal(document.querySelector('[data-naru="welcome-tour"]'), null);
  assert.equal(readUserPreference('welcomeTour', ''), 'seen');
});

test('Settings › About can open the tour again after it was seen', () => {
  writeUserPreference('welcomeTour', 'seen');
  render(<WelcomeTour />);
  assert.equal(document.querySelector('[data-naru="welcome-tour"]'), null);
  act(() => { window.dispatchEvent(new Event(OPEN_WELCOME_TOUR_EVENT)); });
  assert.ok(document.querySelector('[data-naru="welcome-tour"][data-slide="welcome"]'));
});

test('the last tour slide notes that the naru folder is already open when pre-seeded', () => {
  markWelcomeTourPending();
  render(<WelcomeTour hasInstallProject />);
  for (let i = 0; i < 6; i += 1) fireEvent.click(screen.getByText(/^(Next|다음)$/));
  const dialog = document.querySelector('[data-naru="welcome-tour"][data-slide="firstStep"]');
  assert.ok(dialog);
  assert.match(dialog.textContent ?? '', /naru/);
  assert.doesNotMatch(dialog.textContent ?? '', /\[Pick a folder to work in\]|\[일할 폴더 고르기\]/);
});
