import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  applyDictationPipeline,
  readDictationSettings,
  removeMinimalFillers,
  writeDictationSettings,
  type DictationSettings,
} from '../dictation-pipeline.js';

describe('dictation-pipeline', () => {
  it('removes leading and inline standalone hesitation fillers while preserving content words, quotes, exclamations and standalone answers', () => {
    // Leading fillers (with and without punctuation / ellipsis / repetition)
    assert.equal(removeMinimalFillers('음 워커 트리에서 설정 바꿔 줘'), '워커 트리에서 설정 바꿔 줘');
    assert.equal(removeMinimalFillers('음, 어 테스트 돌려 줘'), '테스트 돌려 줘');
    assert.equal(removeMinimalFillers('어... 테스트 돌려 줘'), '테스트 돌려 줘');
    assert.equal(removeMinimalFillers('어… 테스트 돌려 줘'), '테스트 돌려 줘');
    assert.equal(removeMinimalFillers('어. 테스트 돌려 줘'), '테스트 돌려 줘');
    assert.equal(removeMinimalFillers('어어, 음... 이거 확인해 줘'), '이거 확인해 줘');
    assert.equal(removeMinimalFillers('  어 이거 확인해 줘'), '이거 확인해 줘');
    assert.equal(removeMinimalFillers('첫 번째 끝났어. 어... 두 번째도 해 줘'), '첫 번째 끝났어. 두 번째도 해 줘');
    assert.equal(removeMinimalFillers('um, please run tests'), 'please run tests');

    // Inline standalone fillers inside a sentence
    assert.equal(removeMinimalFillers('한글 입력할 때 어 계속 들어가고 있어'), '한글 입력할 때 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('한글 입력할 때 어, 계속 들어가고 있어'), '한글 입력할 때 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('한글 입력할 때, 어, 계속 들어가고 있어'), '한글 입력할 때, 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('한글 입력할 때,어, 계속 들어가고 있어'), '한글 입력할 때, 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('한글 입력할 때 어... 계속 들어가고 있어'), '한글 입력할 때 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('한글 입력할 때 어… 계속 들어가고 있어'), '한글 입력할 때 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('한글 입력할 때 어. 계속 들어가고 있어'), '한글 입력할 때 계속 들어가고 있어');
    assert.equal(removeMinimalFillers('이거 어 어 음, 확인해 줘'), '이거 확인해 줘');
    assert.equal(removeMinimalFillers('React 어 컴포넌트 수정해 줘'), 'React 컴포넌트 수정해 줘');

    // Content words, quoted mentions, exclamations, whitespace without fillers & standalone answers must never be stripped.
    assert.equal(removeMinimalFillers('그 파일 지워 줘'), '그 파일 지워 줘');
    assert.equal(removeMinimalFillers('저기 버튼 키워 줘'), '저기 버튼 키워 줘');
    assert.equal(removeMinimalFillers('음악 켜고 어제 기록 보여 줘'), '음악 켜고 어제 기록 보여 줘');
    assert.equal(removeMinimalFillers('한글 입력할 때 어라는 말이 계속 들어가'), '한글 입력할 때 어라는 말이 계속 들어가');
    assert.equal(removeMinimalFillers("지금 '어'라는 말이 계속 들어가"), "지금 '어'라는 말이 계속 들어가");
    assert.equal(removeMinimalFillers('이거 어? 왜 안 되지?'), '이거 어? 왜 안 되지?');
    assert.equal(removeMinimalFillers('이거 어! 됐다'), '이거 어! 됐다');
    assert.equal(removeMinimalFillers('어'), '어');
    assert.equal(removeMinimalFillers('어.'), '어.');
    assert.equal(removeMinimalFillers('어...'), '어...');
    assert.equal(removeMinimalFillers('음'), '음');
    assert.equal(removeMinimalFillers('어, 음'), '어, 음');
    assert.equal(removeMinimalFillers(' 지금 서버 다시 켜줘.\n'), ' 지금 서버 다시 켜줘.\n');
  });

  it('applies filler removal before custom terms and prioritizes project terms over global ones', () => {
    const settings: DictationSettings = {
      removeFillerWords: true,
      useProjectNameHint: true,
      terms: [
        { term: '워크트리', heardAs: '워커 트리' },
        { term: '나루', heardAs: '마루' },
        { term: 'pnpm', heardAs: '피엔피엠' },
        { term: 'naru-global', heardAs: '나루앱' },
        { term: 'naru-android', heardAs: '나루앱', projectId: 'proj-android' },
      ],
    };

    assert.equal(
      applyDictationPipeline('음 어 워커 트리에서 마루 설정과 피엔피엠 확인해 줘', {
        source: 'composer',
        settings,
      }),
      '워크트리에서 나루 설정과 pnpm 확인해 줘',
    );

    // Project-specific term overrides global term.
    assert.equal(
      applyDictationPipeline('나루앱 빌드해 줘', {
        source: 'composer',
        projectId: 'proj-android',
        settings,
      }),
      'naru-android 빌드해 줘',
    );

    // Multi-word project name spacing hint joins syllables without recasing single words.
    assert.equal(
      applyDictationPipeline('main bridge 테스트 돌려 줘', {
        source: 'composer',
        projectName: 'mainbridge',
        settings,
      }),
      'main bridge 테스트 돌려 줘',
    );
    assert.equal(
      applyDictationPipeline('naru android 빌드해 줘', {
        source: 'composer',
        projectName: 'naru-android',
        settings,
      }),
      'naru-android 빌드해 줘',
    );
  });

  it('applies filler removal to desktop and phone dictation, skipping only secretary', () => {
    const settings: DictationSettings = {
      removeFillerWords: true,
      useProjectNameHint: false,
      terms: [{ term: '워크트리', heardAs: '워커 트리' }],
    };
    assert.equal(
      applyDictationPipeline('음 워커 트리 어 확인해 줘', { source: 'phone', settings }),
      '워크트리 확인해 줘',
    );
    assert.equal(
      applyDictationPipeline('어, 워커 트리 어 확인해 줘', { settings }),
      '워크트리 확인해 줘',
    );
    assert.equal(
      applyDictationPipeline('음 워커 트리 확인해 줘', { source: 'secretary', settings }),
      '음 워크트리 확인해 줘',
    );
  });

  it('persists and reads dictation settings cleanly from disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-dictation-'));
    const file = path.join(dir, 'dictation-settings.json');
    try {
      const saved = writeDictationSettings(
        {
          removeFillerWords: false,
          useProjectNameHint: true,
          terms: [
            { term: '워크트리', heardAs: '워커 트리' },
            { term: '워크트리', heardAs: '워커 트리' }, // deduped
            { term: '   ' }, // dropped
          ],
        },
        file,
      );
      assert.equal(saved.removeFillerWords, false);
      assert.equal(saved.terms.length, 1);
      assert.deepEqual(readDictationSettings(file), saved);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
