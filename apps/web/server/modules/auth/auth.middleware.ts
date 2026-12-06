// @ts-nocheck -- JWT request augmentation is narrowed by Auth route contracts.
import jwt from 'jsonwebtoken';

import { IS_PLATFORM } from '@/shared/utils.js';

import { userDb, appConfigDb } from '../database/index.js';
// sec-devices: 기기 토큰(JWT `dev` 칸) — 폐기된 기기 · 목록에 없는 기기는 받지 않는다. `dev` 없는 옛 토큰은 그대로(NARU_REQUIRE_DEVICE=1일 때만 막는다)
import { devices, requireDevice } from '../devices/index.js';

const forwardedAddr = (req) => {
  const v = req.headers?.['x-forwarded-for'];
  const first = (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  return first || null;
};

// Use env var if set, otherwise auto-generate a unique secret per installation
const JWT_SECRET = process.env.JWT_SECRET || appConfigDb.getOrCreateJwtSecret();

// Optional API key middleware
const validateApiKey = (req, res, next) => {
  // Skip API key validation if not configured
  if (!process.env.API_KEY) {
    return next();
  }
  
  const apiKey = req.headers['x-api-key'];
  if (apiKey !== process.env.API_KEY) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
};

// JWT authentication middleware
const authenticateToken = async (req, res, next) => {
  // Platform mode:  use single database user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (!user) {
        return res.status(500).json({ error: 'Platform mode: No user found in database' });
      }
      req.user = user;
      return next();
    } catch (error) {
      console.error('Platform mode error:', error);
      return res.status(500).json({ error: 'Platform mode: Failed to fetch user' });
    }
  }

  // Normal OSS JWT validation
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  // Also check query param for SSE endpoints (EventSource can't set headers)
  if (!token && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Access denied. No token provided.',
      code: 'AUTH_TOKEN_INVALID',
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);

    // Verify user still exists and is active
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      res.setHeader('X-Auth-Error', 'invalid-token');
      return res.status(401).json({
        error: 'Invalid token. User not found.',
        code: 'AUTH_TOKEN_INVALID',
      });
    }

    // naru sec-devices: 기기 토큰이면 그 기기가 목록에 있고 폐기되지 않았는지
    const gate = devices.gate(decoded.dev, { requireDevice: requireDevice() });
    if (!gate.ok) {
      res.setHeader('X-Auth-Error', gate.code === 'AUTH_DEVICE_REVOKED' ? 'device-revoked' : 'device-required');
      return res.status(401).json({
        error: gate.code === 'AUTH_DEVICE_REVOKED' ? 'This device was removed on the hub.' : 'A device token is required.',
        code: gate.code,
      });
    }
    if (gate.deviceId) {
      req.deviceId = gate.deviceId;
      devices.touch(gate.deviceId, forwardedAddr(req));
    }

    // Auto-refresh: if token is past halfway through its lifetime, issue a new one
    if (decoded.exp && decoded.iat) {
      const now = Math.floor(Date.now() / 1000);
      const halfLife = (decoded.exp - decoded.iat) / 2;
      if (now > decoded.iat + halfLife) {
        // 기기 토큰은 다시 내줘도 그 기기다
        const newToken = generateToken(user, { deviceId: gate.deviceId });
        res.setHeader('X-Refreshed-Token', newToken);
      }
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.setHeader('X-Auth-Error', 'session-expired');
      return res.status(401).json({
        error: 'Session expired. Please log in again.',
        code: 'AUTH_TOKEN_EXPIRED',
      });
    }

    console.warn(
      'Token verification failed:',
      error instanceof Error ? error.message : String(error),
    );
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Invalid token',
      code: 'AUTH_TOKEN_INVALID',
    });
  }
};

// Generate JWT token. naru sec-devices: `deviceId`를 주면 기기 토큰(`dev` 칸) — 허브에서 그 기기를 폐기하면 안 먹는다.
const generateToken = (user, { deviceId = null }: { deviceId?: string | null } = {}) => {
  return jwt.sign(
    {
      userId: user.id,
      username: user.username,
      ...(deviceId ? { dev: deviceId } : {}),
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
};

// WebSocket authentication function
const authenticateWebSocket = (token) => {
  // Platform mode: bypass token validation, return first user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (user) {
        return { id: user.id, userId: user.id, username: user.username };
      }
      return null;
    } catch (error) {
      console.error('Platform mode WebSocket error:', error);
      return null;
    }
  }

  // Normal OSS JWT validation
  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Verify user actually exists in database (matches REST authenticateToken behavior)
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      return null;
    }
    // naru sec-devices: 폐기된 기기의 소켓은 열지 않는다
    const gate = devices.gate(decoded.dev, { requireDevice: requireDevice() });
    if (!gate.ok) {
      console.warn('WebSocket refused:', gate.code);
      return null;
    }
    if (gate.deviceId) devices.touch(gate.deviceId);
    return { userId: user.id, username: user.username, ...(gate.deviceId ? { deviceId: gate.deviceId } : {}) };
  } catch (error) {
    if (!(error instanceof jwt.TokenExpiredError)) {
      console.warn(
        'WebSocket token verification failed:',
        error instanceof Error ? error.message : String(error),
      );
    }
    return null;
  }
};

export {
  validateApiKey,
  authenticateToken,
  generateToken,
  authenticateWebSocket,
  JWT_SECRET
};
