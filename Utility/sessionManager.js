const fs = require('fs');
const path = require('path');

const { getWorkspacePath, getMyliaHome } = require('./workspaceSetup');
const { getConfig } = require('./config');
const { log } = require('./logger');

const chatHistoryDir = path.join(getMyliaHome(), 'Sessions');
const INACTIVE_TIMEOUT = (getConfig()?.agent?.inactiveTimeoutHours || 8) * 60 * 60 * 1000; // after this much quiet the agent sleeps (Utility/sleep.js)
const FORGOTTEN_AFTER = 7 * 24 * 60 * 60 * 1000; // don't wake old, abandoned channels just to sleep on them

// Map<contextKey, { sessionId, lastActivityTime }>
const sessions = new Map();

const ensureDir = () => {
    if (!fs.existsSync(chatHistoryDir)) {
        fs.mkdirSync(chatHistoryDir, { recursive: true });
    }
};

const getContextKey = (channel, actor) => {
    if (channel?.guild) return channel.id;
    if (actor) return actor.id;
    return channel?.id || 'default';
};

const getTodayDate = () => new Date().toISOString().split('T')[0];

const getNextSessionNumber = (date, contextKey) => {
    ensureDir();
    const prefix = `${date}_`;
    const suffix = `_${contextKey}.jsonl`;
    const nums = fs.readdirSync(chatHistoryDir)
        .filter(f => f.startsWith(prefix) && f.endsWith(suffix))
        .map(f => parseInt(f.slice(prefix.length, prefix.length + 3), 10))
        .filter(n => Number.isFinite(n));
    return (nums.length ? Math.max(...nums) : 0) + 1;
};

const generateSessionId = (contextKey) => {
    const date = getTodayDate();
    const num = getNextSessionNumber(date, contextKey);
    return `${date}_${String(num).padStart(3, '0')}_${contextKey}`;
};

const findLatestSession = (contextKey) => {
    ensureDir();
    const suffix = `_${contextKey}.jsonl`;
    const files = fs.readdirSync(chatHistoryDir).filter(f => f.endsWith(suffix));
    if (files.length === 0) return null;

    // Newest by name (YYYY-MM-DD_NNN_…), not mtime: editing or copying an old log must not make it "current".
    files.sort((a, b) => b.localeCompare(a));

    const latestFile = files[0];
    const mtimeMs = fs.statSync(path.join(chatHistoryDir, latestFile)).mtimeMs;
    return {
        id: latestFile.replace('.jsonl', ''),
        mtimeMs
    };
};

const initSession = (contextKey) => {
    const latest = findLatestSession(contextKey);
    if (latest) {
        sessions.set(contextKey, { sessionId: latest.id, lastActivityTime: latest.mtimeMs });
        log('Session', `Resumed session for ${contextKey}: ${latest.id}`);
    }
};

const ensureSession = (contextKey) => {
    if (!sessions.has(contextKey)) {
        initSession(contextKey);
    }
};

const startSession = (contextKey) => {
    const sessionId = generateSessionId(contextKey);
    sessions.set(contextKey, { sessionId, lastActivityTime: Date.now() });
    log('Session', `New session started for ${contextKey}: ${sessionId}`);
    return sessionId;
};

const getSessionId = (contextKey) => {
    ensureSession(contextKey);
    return sessions.get(contextKey)?.sessionId || null;
};

const getSessionFilename = (contextKey) => {
    const id = getSessionId(contextKey);
    return id ? `${id}.jsonl` : null;
};

const touch = (contextKey) => {
    const entry = sessions.get(contextKey);
    if (entry) entry.lastActivityTime = Date.now();
};

const isInactive = (contextKey) => {
    const entry = sessions.get(contextKey);
    if (!entry?.lastActivityTime) return true;
    return (Date.now() - entry.lastActivityTime) > INACTIVE_TIMEOUT;
};

// Channels whose session has gone quiet and still has an unsaved log. Read from disk, so a restart doesn't miss any.
const getIdleContextKeys = () => {
    ensureDir();
    const contextKeys = new Set(fs.readdirSync(chatHistoryDir)
        .map(f => f.match(/^\d{4}-\d{2}-\d{2}_\d{3}_(.+)\.jsonl$/)?.[1])
        .filter(Boolean));
    return [...contextKeys].filter((contextKey) => {
        ensureSession(contextKey);
        const entry = sessions.get(contextKey);
        return entry
            && isInactive(contextKey)
            && Date.now() - entry.lastActivityTime < FORGOTTEN_AFTER
            && fs.existsSync(path.join(chatHistoryDir, `${entry.sessionId}.jsonl`))
            && !fs.existsSync(path.join(getWorkspacePath(), 'Memory', `${entry.sessionId}.md`));
    });
};

const checkAndRenewSession = async (contextKey, onEndSession, { force = false } = {}) => {
    ensureSession(contextKey);
    const currentId = sessions.get(contextKey)?.sessionId || null;

    if (!currentId || isInactive(contextKey) || force) {
        const sleepResult = currentId && onEndSession ? await onEndSession(currentId) : 'skipped';
        startSession(contextKey);
        return { renewed: true, previousSessionId: currentId, sleepResult };
    }
    touch(contextKey);
    return { renewed: false, previousSessionId: null };
};

module.exports = {
    getContextKey,
    startSession,
    checkAndRenewSession,
    getIdleContextKeys,
    isInactive,
    getSessionId,
    getSessionFilename,
    touch,
    getTodayDate,
};
