'use strict';
// Knob 1 turn = the deck's own brightness (docs/specs/deck.md §8). The Elgato plugin API has no
// brightness call, so this asks DeckBridge's local web API (GET /api/state, POST /api/brightness
// { level }) — 127.0.0.1 only, the patched DeckBridge on 39861, else the stock one on 3000.

const http = require('http');

const STEP = 5;
const SEND_MS = 80;
const PORTS = [Number(process.env.NARU_DECKBRIDGE_PORT) || 39861, 3000];

function call(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, method, path, timeout: 1500, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      let out = '';
      res.on('data', (d) => { out += d; });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(out || 'null') }); } catch { resolve({ status: res.statusCode, json: null }); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function createBrightness({ request = call, log = () => {} } = {}) {
  let port = null;
  let level = null;
  let shown = null;
  let shownAt = 0;
  let timer = null;

  async function find() {
    for (const p of PORTS) {
      try {
        const r = await request(p, 'GET', '/api/state');
        if (r.status === 200 && typeof r.json?.brightness === 'number') { port = p; level = r.json.brightness; return; }
      } catch { /* next */ }
    }
  }

  return {
    get level() { return level; },
    refresh: () => find().catch((error) => log('bright', String(error))),
    /** One knob turn; returns the level to show now (null until DeckBridge was found). */
    turn(ticks) {
      const from = Date.now() - shownAt < 1500 && shown !== null ? shown : level;
      if (from === null) { find(); return null; }
      shown = Math.max(5, Math.min(100, from + Math.sign(ticks) * Math.max(1, Math.abs(ticks)) * STEP));
      shownAt = Date.now();
      if (!timer) {
        timer = setTimeout(async () => {
          timer = null;
          const v = shown;
          try {
            if (port === null) await find();
            const r = await request(port, 'POST', '/api/brightness', { level: v });
            if (r.status === 200) level = v; else log('bright', r.status, JSON.stringify(r.json).slice(0, 120));
          } catch (error) { log('bright', String(error)); port = null; }
        }, SEND_MS);
      }
      return shown;
    },
  };
}

module.exports = { createBrightness, STEP, PORTS };
