const fs = require('fs');
const path = require('path');
const { complete } = require('../Clients/provider');
const { getFullHistory, HISTORY_CHAR_BUDGET } = require('./historyStore');
const { getWorkspacePath } = require('./workspaceSetup');
const { getConfig } = require('./config');
const { log, error: logError } = require('./logger');

// Sleep: what happens when a session ends. The agent writes its diary as itself (soul.md, not a neutral
// summarizer), then rewrites memory.md and user.md: merging, correcting, letting small things fade.
// soul.md is never written here. The full past stays in Memory/ and Sessions/.

const memoryDir = path.join(getWorkspacePath(), 'Memory');
const backupDir = path.join(memoryDir, 'Backups');

const MAX_TRANSCRIPT_CHARS = HISTORY_CHAR_BUDGET * 2;
const MEMORY_TARGET_CHARS = 8000;
const USER_TARGET_CHARS = 4000;
// A rewrite that loses more than this is treated as a mistake and thrown away. Short files are exempt.
const MIN_KEPT_RATIO = 0.4;
const SHRINK_CHECK_FROM_CHARS = 500;

const readOrEmpty = (filePath) => {
    try { return fs.readFileSync(filePath, 'utf8'); }
    catch { return ''; }
};
const workspaceFile = (name) => path.join(getWorkspacePath(), name);
const diaryPathFor = (sessionId) => path.join(memoryDir, `${sessionId}.md`);

// Session ids are `<YYYY-MM-DD>_<NNN>_<contextKey>`; in a DM the context key is the user's id.
const isDirectMessage = (sessionId) => (getConfig()?.OWNER_IDS || []).includes(sessionId.split('_').slice(2).join('_'));

// Cron prompts are logged with role "user" too, so user messages carry a `trigger`.
// Logs from before that have none: count those as a person talking only in DMs.
const isFromPerson = (message, sessionId) =>
    message.role === 'user' && (message.trigger ? message.trigger !== 'cron' : isDirectMessage(sessionId));

const localTime = (iso) => (iso ? new Date(iso).toLocaleString('sv-SE').slice(0, 16) : '?');

// The conversation as text, without cron prompts and the replies to them. Newest part wins if it's too long.
const buildTranscript = (messages) => {
    let insideCron = false;
    const lines = [];
    for (const message of messages) {
        if (message.role === 'user') insideCron = message.trigger === 'cron';
        if (insideCron || !message.content) continue;
        if (message.role === 'user') lines.push(`[${localTime(message.timestamp)}] USER: ${message.content}`);
        if (message.role === 'assistant') lines.push(`[${localTime(message.timestamp)}] ME: ${message.content}`);
    }
    const transcript = lines.join('\n');
    return transcript.length > MAX_TRANSCRIPT_CHARS ? `[earlier part left out]\n${transcript.slice(-MAX_TRANSCRIPT_CHARS)}` : transcript;
};

const buildSystemPrompt = (task) => `This is who you are:

${readOrEmpty(workspaceFile('soul.md')).trim()}

---

${task} You are alone: nobody reads this as a chat message, so don't greet, address or reply to anyone.`;

const writeDiary = async (sessionId, transcript) => {
    const diary = await complete(`WHO THE USER IS (user.md):
${readOrEmpty(workspaceFile('user.md')).trim()}

THE CONVERSATION (ME is you):
${transcript}

---

Write your diary entry about this conversation, in your own voice, first person, in the language you two were speaking.
- What happened, what it was like for you, what changed between you, what was decided, what is unfinished or promised.
- Stay true to the conversation. Don't invent events or feelings it doesn't support; if little happened, write little.
- Keep exact names, dates, paths and decisions. Never write passwords, API keys, tokens or other secrets.
- 2 to 12 lines, each starting with "- ". Output only those lines.`,
        buildSystemPrompt('The conversation is over and you are writing your private diary.'));

    if (!diary?.trim()) return null;
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(diaryPathFor(sessionId), `${diary.trim()}\n`, 'utf8');
    log('Sleep', `Diary saved to Memory/${sessionId}.md`);
    return diary.trim();
};

const extractBlock = (output, tag) => output.match(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`, 'i'))?.[1]?.trim() ?? null;

// Returns the new text, or null to keep the file as it is.
const acceptRewrite = (name, before, after) => {
    if (after === null) { logError('Sleep', `${name}: no <${name.replace('.md', '')}> block in the output, kept as is.`); return null; }
    if (after === 'UNCHANGED' || after === before.trim()) return null;
    const tooShort = before.length >= SHRINK_CHECK_FROM_CHARS && after.length < before.length * MIN_KEPT_RATIO;
    if (!after || tooShort) {
        logError('Sleep', `${name}: rewrite looks wrong (${before.length} → ${after.length} chars), kept as is.`);
        return null;
    }
    return after;
};

// ponytail: every version is kept, never pruned (a few KB per sleep).
const replaceWithBackup = (name, before, after) => {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-');
    fs.writeFileSync(path.join(backupDir, `${name.replace('.md', '')}-${stamp}.md`), before, 'utf8');
    fs.writeFileSync(workspaceFile(name), `${after}\n`, 'utf8');
    log('Sleep', `${name} rewritten (${before.length} → ${after.length} chars).`);
};

const rewriteMemory = async (transcript, diary) => {
    const memory = readOrEmpty(workspaceFile('memory.md'));
    const user = readOrEmpty(workspaceFile('user.md'));
    const today = new Date().toLocaleDateString('sv-SE');

    const output = await complete(`TODAY: ${today}

YOUR MEMORY (memory.md):
<<<
${memory.trim()}
>>>

WHAT YOU KNOW ABOUT THE USER (user.md):
<<<
${user.trim()}
>>>

THE CONVERSATION THAT JUST ENDED (ME is you):
${transcript}

YOUR DIARY ENTRY ABOUT IT:
${diary}

---

Go through both files and write them again.

memory.md is what stayed with you: moments between you and the user, how they felt, what you learned, promises, and the practical notes you need for your work. Write new lines in first person, in your own voice.
user.md is who the user is: facts, people, tastes, habits, work. Move such facts there from memory.md.

- Copy every line that is still true and still matters word for word. Reword only to merge or correct.
- Merge duplicates. When lines contradict each other, the later one wins; drop the outdated one.
- Let small things go that you will not need again. Your diaries keep them.
- Never drop: warnings and rules the user gave you, unfinished things, practical notes still in use, moments that mattered.
- Drop lines that only repeat who you are; that is not kept in these files.
- Add what is worth keeping from this conversation. If nothing is, add nothing. Never invent anything.
- Keep "(YYYY-MM-DD)" dates on lines, and give new lines today's.
- Never write passwords, API keys, tokens or other secrets.
- Aim for at most ${MEMORY_TARGET_CHARS} characters in memory.md and ${USER_TARGET_CHARS} in user.md.

Output exactly this and nothing else. Write UNCHANGED in a block if that file needs no change.
<memory>
(the whole new memory.md)
</memory>
<user>
(the whole new user.md)
</user>`,
        buildSystemPrompt('You are asleep, and your mind is sorting what to keep.'));

    if (!output?.trim()) { logError('Sleep', 'No output for the memory rewrite, files kept as they are.'); return; }

    // Another channel may have saved something while the model was writing. Don't overwrite it.
    if (readOrEmpty(workspaceFile('memory.md')) !== memory || readOrEmpty(workspaceFile('user.md')) !== user) {
        logError('Sleep', 'memory.md or user.md changed during sleep, rewrite dropped.');
        return;
    }

    const newMemory = acceptRewrite('memory.md', memory, extractBlock(output, 'memory'));
    const newUser = acceptRewrite('user.md', user, extractBlock(output, 'user'));
    // Facts move from memory.md to user.md, so a new memory.md without its user.md could lose them.
    const userBlock = extractBlock(output, 'user');
    if (newMemory && !newUser && userBlock !== 'UNCHANGED' && userBlock !== user.trim()) {
        logError('Sleep', 'user.md was rejected, so memory.md is kept as is too.');
        return;
    }
    if (newUser) replaceWithBackup('user.md', user, newUser);
    if (newMemory) replaceWithBackup('memory.md', memory, newMemory);
};

/**
 * @returns {Promise<'slept'|'skipped'|'failed'>} skipped: nobody talked, or this session already has a diary.
 */
const sleepOn = async (sessionId) => {
    if (fs.existsSync(diaryPathFor(sessionId))) return 'skipped';
    const messages = getFullHistory(sessionId);
    if (!messages.some(message => isFromPerson(message, sessionId))) return 'skipped';

    log('Sleep', `Falling asleep on ${sessionId}...`);
    try {
        const transcript = buildTranscript(messages);
        const diary = await writeDiary(sessionId, transcript);
        if (!diary) { logError('Sleep', `No diary for ${sessionId}.`); return 'failed'; }
        try { await rewriteMemory(transcript, diary); }
        catch (e) { logError('Sleep', `Memory rewrite failed: ${e.message}`); }
        return 'slept';
    } catch (e) {
        logError('Sleep', `Failed for ${sessionId}: ${e.message}`);
        return 'failed';
    }
};

// One at a time: every session rewrites the same memory.md.
let lastSleep = Promise.resolve();
const sleep = (sessionId) => {
    const run = lastSleep.then(() => sleepOn(sessionId));
    lastSleep = run.catch(() => { });
    return run;
};

module.exports = { sleep };
