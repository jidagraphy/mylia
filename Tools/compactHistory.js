const { getSessionId, checkAndRenewSession } = require('../Utility/sessionManager');
const { sleep } = require('../Utility/sleep');

const handler = async (_args, { contextKey } = {}) => {
    if (!contextKey) return 'No context key available — cannot determine which session to compact.';
    if (!getSessionId(contextKey)) return 'No active session to compact.';

    const { previousSessionId, sleepResult } = await checkAndRenewSession(contextKey, sleep, { force: true });
    return sleepResult === 'failed'
        ? 'A new session was started, but the diary could not be written.'
        : `Session saved to Memory/${previousSessionId}.md. A new session has started.`;
};

const declaration = {
    type: "function",
    function: {
        name: "compact_history",
        description: "Ends the current session: writes its diary (Memory/YYYY-MM-DD_NNN.md), sorts memory.md, and starts a fresh session. Only call when the user has agreed to wrap up — either in response to a CONTEXT PRESSURE advisory, or when they directly ask to compact/save the chat.",
        parameters: {
            type: "object",
            properties: {},
            required: []
        }
    }
};

module.exports = { handler, declaration };
