const { chat } = require('../Clients/provider');
const { appendToHistory, getSessionHistoryByChars, HISTORY_CHAR_BUDGET } = require('./historyStore');
const { buildSystemInstruction, buildTurnContextNote } = require('./contextBuilder');
const { sleep } = require('./sleep');
const { checkAndRenewSession, getContextKey, getSessionId, getIdleContextKeys, isInactive, startSession } = require('./sessionManager');
const { availableTools, toolDeclarations } = require('../Tools');
const { getConfig } = require('./config');
const { formatProviderError, CATEGORIES } = require('./errorMessages');
const { log, error: logError } = require('./logger');

const _cfg = getConfig() ?? {};
const _agentCfg = _cfg.agent ?? {};
const _retryCfg = _agentCfg.retry ?? {};

const MAX_ITERATIONS = _agentCfg.maxIterations || 10;
const RETRY_ENABLED = _retryCfg.enabled ?? true;
const RETRY_MAX = _retryCfg.maxRetries ?? 1;
const RETRY_DELAY_MS = _retryCfg.delayMs ?? 5000;

const PROVIDER_DISPLAY_NAMES = { gemini: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama', claudecode: 'Claude Code' };
const getProviderName = () => PROVIDER_DISPLAY_NAMES[getConfig()?.AI_PROVIDER] || 'Provider';

// Categories where automatic retry makes sense (transient, not a permanent failure).
// Edit this set to control which errors trigger a retry.
const RETRYABLE_CATEGORIES = new Set([
    CATEGORIES.RATE_LIMIT,
    CATEGORIES.UPSTREAM,
    CATEGORIES.NETWORK,
    CATEGORIES.UNKNOWN,
]);

const chatWithRetry = async (system, tools, context, turnOptions) => {
    let response = await chat(system, tools, context, turnOptions);
    for (let i = 0; i < RETRY_MAX && RETRY_ENABLED && response.error && response.error.retryable !== false && RETRYABLE_CATEGORIES.has(response.error.category); i++) {
        log('Provider', `Retryable error (${response.error.category}), retry ${i + 1}/${RETRY_MAX} in ${RETRY_DELAY_MS}ms…`);
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
        response = await chat(system, tools, context, turnOptions);
    }
    return response;
};
const DISCORD_MESSAGE_LIMIT = 2000;
const MIN_SPLIT_LOOKBACK = 1000;

// Only the main argument is shown — never contents like newText, since channels can be public.
// file_path / pattern are Claude Code's own tool argument names.
const TOOL_ARG_KEYS = ['filePath', 'file_path', 'command', 'url', 'query', 'pattern', 'skillName', 'schedule', 'id'];

const describeToolCall = (toolCall) => {
    let args = toolCall.function.arguments;
    if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = {}; }
    }
    const key = TOOL_ARG_KEYS.find(k => typeof args?.[k] === 'string' && args[k].trim());
    const value = key ? args[key].replace(/\s+/g, ' ').replace(/`/g, "'").trim() : '';
    const short = value.length > 60 ? `${value.slice(0, 57)}…` : value;
    return `-# 🔧 ${toolCall.function.name}${short ? ` \`${short}\`` : ''}`;
};

const applyProviderError = (response) => {
    if (!response.error) return;
    const message = formatProviderError({ ...response.error, providerName: getProviderName() });
    logError('Provider', `[${response.error.category}] ${response.error.detail || ''}`);

    if (response.error.category === CATEGORIES.TRUNCATED && response.content?.trim()) {
        response.content = `${response.content}\n\n_${message}_`;
    } else {
        response.content = message;
        response.tool_calls = [];
    }
};

const chunkReply = (answer) => {
    const chunks = [];
    let remaining = answer;
    while (remaining.length > 0) {
        if (remaining.length <= DISCORD_MESSAGE_LIMIT) {
            chunks.push(remaining);
            break;
        }
        let splitAt = remaining.lastIndexOf('\n', DISCORD_MESSAGE_LIMIT);
        if (splitAt < MIN_SPLIT_LOOKBACK) splitAt = remaining.lastIndexOf(' ', DISCORD_MESSAGE_LIMIT);
        if (splitAt < MIN_SPLIT_LOOKBACK) splitAt = DISCORD_MESSAGE_LIMIT;
        chunks.push(remaining.substring(0, splitAt));
        remaining = remaining.substring(splitAt).trimStart();
    }
    return chunks;
};

const runTurnNow = async ({
    channel,
    client,
    prompt,
    images = [],
    actor = null,
    trigger = 'message',
    typing = true,
    historyBudget = null,
    modelOverride = null,
}) => {
    let typingInterval;
    try {
        if (typing && channel?.sendTyping) {
            await channel.sendTyping().catch(() => { });
            typingInterval = setInterval(() => {
                channel.sendTyping().catch(() => { });
            }, 8000);
        }

        const contextKey = getContextKey(channel, actor);
        const { renewed } = await checkAndRenewSession(contextKey, sleep);
        if (renewed) {
            log('Session', `Implicitly renewed session for ${contextKey} due to inactivity.`);
        }

        const systemInstruction = buildSystemInstruction({ channel, client, actor, trigger, contextKey });
        const history = getSessionHistoryByChars(historyBudget ?? HISTORY_CHAR_BUDGET, contextKey);

        const turnContextNote = buildTurnContextNote({ channel, client, actor, trigger, contextKey, modelOverride });
        const currentMessage = { role: 'user', content: turnContextNote ? `${turnContextNote}\n\n${prompt}` : prompt };
        if (images.length > 0) currentMessage.images = images;

        const sourceLabel = trigger === 'cron' ? 'Cron' : (actor ? `User ${actor.username}` : 'User');
        log(sourceLabel, prompt + (images.length > 0 ? ` [+${images.length} image(s)]` : ''));

        // Live feedback: a step's text + which tools it calls, sent as the tools run.
        // Skipped for crons so scheduled output stays just the result.
        const sendLiveStep = async (stepText, toolCalls) => {
            if (trigger === 'cron') return;
            const toolLines = toolCalls.map(describeToolCall).join('\n');
            try {
                for (const chunk of chunkReply(stepText ? `${stepText}\n${toolLines}` : toolLines)) await channel.send(chunk);
                if (typingInterval) channel.sendTyping().catch(() => { });
            } catch (e) {
                logError('Reply', `Failed to send step message: ${e.message}`);
            }
        };
        // Providers that run tools themselves (claudecode) report them mid-call; chained so they post in order
        // and before the final reply.
        let pendingLiveSteps = Promise.resolve();

        const context = [...history, currentMessage];
        const turnOptions = {
            sessionId: getSessionId(contextKey),
            resumeSession: historyBudget !== 0,
            modelOverride,
            onToolCalls: (toolCalls) => { pendingLiveSteps = pendingLiveSteps.then(() => sendLiveStep('', toolCalls)); },
        };
        let response = await chatWithRetry(systemInstruction, toolDeclarations, context, turnOptions);
        applyProviderError(response);
        // trigger tells sleep apart who was talking: a person or a cron.
        appendToHistory({ role: 'user', content: prompt, trigger }, contextKey);

        const pendingAttachments = [];
        let iterations = 0;

        while (response.tool_calls?.length > 0 && iterations < MAX_ITERATIONS) {
            iterations++;

            appendToHistory(response, contextKey);
            context.push(response);

            await sendLiveStep(response.content?.trim(), response.tool_calls);

            for (const toolCall of response.tool_calls) {
                const toolHandler = availableTools[toolCall.function.name];
                if (toolHandler) {
                    // Bad JSON args or a throwing handler become an error result the model can see and retry,
                    // instead of killing the whole turn.
                    let rawResult;
                    try {
                        let parsedArgs = toolCall.function.arguments;
                        if (typeof parsedArgs === 'string') parsedArgs = parsedArgs.trim() ? JSON.parse(parsedArgs) : {};
                        const argsStr = Object.keys(parsedArgs).length > 0 ? JSON.stringify(parsedArgs) : '';
                        log('Tool', `${toolCall.function.name}(${argsStr}) ...`);
                        rawResult = await toolHandler(parsedArgs, { contextKey });
                    } catch (e) {
                        logError('Tool', `${toolCall.function.name} failed: ${e.message}`);
                        rawResult = `Error: tool "${toolCall.function.name}" failed: ${e.message}`;
                    }

                    let resultText = rawResult;
                    let pendingImage = null;
                    if (rawResult && typeof rawResult === 'object') {
                        if (rawResult._image) {
                            pendingImage = rawResult._image;
                            resultText = rawResult.text || 'Image loaded.';
                        } else if (rawResult._attachment) {
                            pendingAttachments.push(rawResult._attachment);
                            resultText = rawResult.text || 'Attachment queued.';
                        }
                    }
                    if (typeof resultText !== 'string') resultText = JSON.stringify(resultText);
                    log('Tool', `${toolCall.function.name} → ${resultText.slice(0, 500)}`);

                    const toolMsg = { role: 'tool', tool_call_id: toolCall.id, content: resultText, name: toolCall.function.name };
                    appendToHistory(toolMsg, contextKey);
                    context.push(toolMsg);

                    if (pendingImage) {
                        context.push({ role: 'assistant', content: resultText });
                        context.push({ role: 'user', content: 'Here is the image:', images: [pendingImage] });
                    }
                } else {
                    logError('Tool', `Not found: ${toolCall.function.name}`);
                    const toolMsg = { role: 'tool', tool_call_id: toolCall.id, content: 'Tool not found', name: toolCall.function.name };
                    appendToHistory(toolMsg, contextKey);
                    context.push(toolMsg);
                }
            }

            if (iterations === MAX_ITERATIONS) {
                context.push({ role: 'user', content: 'You have reached the maximum number of tool attempts. Please provide a final text response summarizing what you have done so far.' });
            }

            response = await chatWithRetry(systemInstruction, iterations === MAX_ITERATIONS ? [] : toolDeclarations, context, turnOptions);
            applyProviderError(response);
        }

        if (!response.content?.trim() && iterations > 0 && !response.error) {
            log('Reply', 'Response empty after tool use. Retrying without tools.');
            response = await chatWithRetry(systemInstruction, [], context, turnOptions);
            applyProviderError(response);
        }

        if (!response.content?.trim()) {
            logError('Reply', 'Final response empty. Using fallback.');
            response = { role: 'assistant', content: '[System] Empty response from AI provider.' };
        }

        const answer = response.content;
        log('Reply', answer);
        const isHardError = response.error && response.error.category !== CATEGORIES.TRUNCATED;
        if (!isHardError) {
            appendToHistory({ role: 'assistant', content: answer }, contextKey);
        }

        await pendingLiveSteps;
        if (typingInterval) clearInterval(typingInterval);

        const chunks = chunkReply(answer);
        const firstMessage = pendingAttachments.length > 0
            ? { content: chunks[0], files: pendingAttachments.map(a => ({ attachment: a.filePath, name: a.name })) }
            : chunks[0];
        await channel.send(firstMessage);
        for (let i = 1; i < chunks.length; i++) {
            await channel.send(chunks[i]);
        }

        return answer;
    } catch (error) {
        if (typingInterval) clearInterval(typingInterval);
        logError('Agent', `Failed to process turn: ${error.message}`);
        try {
            await channel.send('Sorry, I encountered an error.');
        } catch { /* channel gone or send failed */ }
        throw error;
    }
};

// One turn at a time per session: concurrent turns (e.g. cron + chat) would interleave their
// tool sequences in the same JSONL, and groupMessages would silently drop them on replay.
// ponytail: a hung turn blocks its session until provider fetch times out (undici ~300s); add an explicit per-turn timeout if that bites.
const sessionQueues = new Map();

const enqueue = (key, job) => {
    const run = (sessionQueues.get(key) || Promise.resolve()).then(job);
    const settled = run.catch(() => { });
    sessionQueues.set(key, settled);
    settled.then(() => { if (sessionQueues.get(key) === settled) sessionQueues.delete(key); });
    return run;
};

const runAgentTurn = (opts) => enqueue(getContextKey(opts.channel, opts.actor ?? null), () => runTurnNow(opts));

// Sleep on a timer instead of on the next message, so the user's "hi" doesn't wait for it.
// Queued like a turn: a message that arrives mid-sleep is answered right after.
const SLEEP_CHECK_MS = 5 * 60 * 1000;
const SLEEP_RETRY_MS = 60 * 60 * 1000; // e.g. usage limit or expired login: keep the session and try again
const sleepRetryAt = new Map();

const sleepIdleSessions = () => Promise.all(getIdleContextKeys().map((key) => {
    if ((sleepRetryAt.get(key) || 0) > Date.now()) return null;
    sleepRetryAt.set(key, Date.now() + SLEEP_RETRY_MS);
    return enqueue(key, async () => {
        if (!isInactive(key)) return; // a message got in first
        if (await sleep(getSessionId(key)) === 'failed') return;
        sleepRetryAt.delete(key);
        startSession(key);
    });
}));

const startSleepTimer = () => {
    const check = () => sleepIdleSessions().catch(e => logError('Sleep', `Check failed: ${e.message}`));
    check();
    setInterval(check, SLEEP_CHECK_MS);
};

module.exports = { runAgentTurn, sleepIdleSessions, startSleepTimer };
