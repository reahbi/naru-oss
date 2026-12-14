import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  deleteManagedVoiceModel,
  getVoiceModelCatalog,
  selectVoiceModel,
} from '@/modules/voice/voice-models.js';

test('T2-2: Apple Silicon Mac exposes exactly 3 optimal models (Cohere, SenseVoice, Cloud)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-vm-mac-'));
  try {
    const env = {
      NARU_VOICE_MODEL_FILE: path.join(dir, 'voice-model.json'),
      NARU_VOICE_MODELS_DIR: path.join(dir, 'models'),
      HF_HUB_CACHE: path.join(dir, 'hf'),
    };
    const cat = getVoiceModelCatalog({ platform: 'darwin', appleSilicon: true, env });
    assert.equal(cat.osGroup, 'mac-apple-silicon');
    assert.equal(cat.models.length, 3);
    assert.deepEqual(cat.models.map((m) => m.id), ['cohere', 'sensevoice', 'cloud']);
    assert.equal(cat.activeId, 'cohere');

    const switched = selectVoiceModel('sensevoice', { platform: 'darwin', appleSilicon: true, env });
    assert.equal(switched.activeId, 'sensevoice');
    assert.throws(() => selectVoiceModel('whisper-turbo', { platform: 'darwin', appleSilicon: true, env }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T2-2: Windows exposes exactly 3 optimal models and deletes only naru-managed downloads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naru-vm-win-'));
  try {
    const modelsDir = path.join(dir, 'models');
    fs.mkdirSync(modelsDir, { recursive: true });
    const baseFile = path.join(modelsDir, 'ggml-base.bin');
    fs.writeFileSync(baseFile, 'fake-model');

    const env = {
      NARU_VOICE_MODEL_FILE: path.join(dir, 'voice-model.json'),
      NARU_VOICE_MODELS_DIR: modelsDir,
    };
    const cat = getVoiceModelCatalog({ platform: 'win32', appleSilicon: false, env });
    assert.equal(cat.osGroup, 'windows');
    assert.equal(cat.models.length, 3);
    assert.deepEqual(cat.models.map((m) => m.id), ['whisper-turbo', 'whisper-base', 'cloud']);
    const baseEntry = cat.models.find((m) => m.id === 'whisper-base')!;
    assert.equal(baseEntry.installed, true);
    assert.equal(baseEntry.deletable, true);

    const del = deleteManagedVoiceModel('whisper-base', { platform: 'win32', appleSilicon: false, env });
    assert.equal(del.deleted, true);
    assert.equal(fs.existsSync(baseFile), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
