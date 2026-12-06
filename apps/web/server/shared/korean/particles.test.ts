import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { attachDetachedParticles, eulReul, eunNeun, euro, ieyo, iga, lastSound, rago } from './particles.js';

describe('server/shared/korean/particles', () => {
  it('classifies final sounds and chooses matching particles', () => {
    assert.equal(lastSound('나루'), 'none');
    assert.equal(lastSound('서울'), 'rieul');
    assert.equal(lastSound('강남역'), 'final');
    assert.equal(iga('강남역'), '이');
    assert.equal(iga('나루'), '가');
    assert.equal(eulReul('문서'), '를');
    assert.equal(eulReul('파일'), '을');
    assert.equal(euro('강남역'), '으로');
    assert.equal(euro('서울'), '로');
    assert.equal(euro('학교'), '로');
    assert.equal(rago('리모컨'), '이라고');
    assert.equal(rago('나루'), '라고');
    assert.equal(ieyo('하늘'), '이에요');
    assert.equal(ieyo('나루'), '예요');
    assert.equal(eunNeun('리모컨'), '은');
    assert.equal(eunNeun('나루'), '는');
  });

  it('reattaches detached particles with harmonized batchim', () => {
    assert.equal(attachDetachedParticles('문서 파일 를 고침'), '문서 파일을 고침');
    assert.equal(attachDetachedParticles('카드 을 닫음'), '카드를 닫음');
  });
});
