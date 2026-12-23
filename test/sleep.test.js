// Run: npm test. Checks what sleep writes, and that a bad rewrite can't cost the agent its memory.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Fake home before anything reads os.homedir().
const fakeHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mylia-sleep-')));
process.env.HOME = fakeHome;
process.env.USERPROFILE = fakeHome;

const OWNER = '111';
const sessionsDir = path.join(fakeHome, '.mylia', 'Sessions');
const workspace = path.join(fakeHome, 'ws');
fs.mkdirSync(sessionsDir, { recursive: true });
fs.mkdirSync(workspace, { recursive: true });
fs.writeFileSync(path.join(fakeHome, '.mylia', 'config.json'), JSON.stringify({ WORKSPACE: '~/ws', OWNER_IDS: [OWNER], AI_PROVIDER: 'fake' }));

// Fake model: answers come from this queue, prompts are recorded.
let answers = [];
let calls = [];
const providerPath = require.resolve('../Clients/provider');
require.cache[providerPath] = {
    id: providerPath, filename: providerPath, loaded: true,
    exports: { chat: async () => ({}), complete: async (prompt, system) => { calls.push({ prompt, system }); return answers.shift() ?? ''; } },
};

const { sleep } = require('../Utility/sleep');
const { getIdleContextKeys } = require('../Utility/sessionManager');
const { sleepIdleSessions } = require('../Utility/agentRunner');

const OLD_MEMORY = `# Agent Memory\n${'- something I remember (2026-01-01)\n'.repeat(30)}`;
const file = (name) => path.join(workspace, name);
const read = (name) => fs.readFileSync(file(name), 'utf8');
const writeSession = (id, messages, hoursAgo = 0) => {
    const logPath = path.join(sessionsDir, `${id}.jsonl`);
    fs.writeFileSync(logPath, messages.map(m => JSON.stringify(m)).join('\n') + '\n');
    const time = new Date(Date.now() - hoursAgo * 3600_000);
    fs.utimesSync(logPath, time, time);
};
const today = new Date().toISOString().slice(0, 10);

test.beforeEach(() => {
    answers = [];
    calls = [];
    for (const dir of [sessionsDir, path.join(workspace, 'Memory')]) fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(file('soul.md'), 'I am Test Persona.');
    fs.writeFileSync(file('memory.md'), OLD_MEMORY);
    fs.writeFileSync(file('user.md'), '- Name: J');
});

const chat = [{ role: 'user', content: 'hello', trigger: 'message' }, { role: 'assistant', content: 'hey' }];

test('writes the diary as the persona, rewrites both files, keeps the old ones, leaves soul.md alone', async () => {
    const id = `${today}_001_c1`;
    writeSession(id, chat);
    const newMemory = OLD_MEMORY.trim() + '\n- he said hello, that was nice';
    answers = ['- J said hello', `<memory>\n${newMemory}\n</memory>\n<user>\n- Name: J\n- Says hello\n</user>`];

    assert.equal(await sleep(id), 'slept');
    assert.match(calls[0].system, /Test Persona/);
    assert.equal(read(`Memory/${id}.md`), '- J said hello\n');
    assert.equal(read('memory.md'), newMemory + '\n');
    assert.equal(read('user.md'), '- Name: J\n- Says hello\n');
    assert.equal(read('soul.md'), 'I am Test Persona.');
    const backups = fs.readdirSync(file('Memory/Backups'));
    assert.equal(backups.length, 2);
    assert.equal(read(`Memory/Backups/${backups.find(f => f.startsWith('memory-'))}`), OLD_MEMORY);

    assert.equal(await sleep(id), 'skipped', 'only once per session');
});

test('keeps both files when the rewrite is too short, broken, or loses user.md', async () => {
    const badOutputs = [
        '<memory>\n- oops\n</memory>\n<user>\nUNCHANGED\n</user>',
        '<memory></memory><user>UNCHANGED</user>',
        'Sure! Here is your memory.',
        '',
        `<memory>\n${OLD_MEMORY.trim()}\n- new\n</memory>`, // no user block: moved facts would be lost
    ];
    for (const [index, output] of badOutputs.entries()) {
        const id = `${today}_00${index + 1}_c2`;
        writeSession(id, chat);
        answers = ['- diary', output];
        assert.equal(await sleep(id), 'slept');
        assert.equal(read('memory.md'), OLD_MEMORY);
        assert.equal(read('user.md'), '- Name: J');
    }
});

test('drops the rewrite if memory.md changed meanwhile', async () => {
    const id = `${today}_001_c3`;
    writeSession(id, chat);
    const provider = require('../Clients/provider');
    const original = provider.complete;
    answers = ['- diary'];
    const { sleep: freshSleep } = (() => {
        delete require.cache[require.resolve('../Utility/sleep')];
        provider.complete = async (prompt, system) => {
            if (answers.length) return original(prompt, system);
            fs.appendFileSync(file('memory.md'), '- saved by another channel\n');
            return `<memory>\n${OLD_MEMORY}\n</memory>\n<user>UNCHANGED</user>`;
        };
        return require('../Utility/sleep');
    })();
    await freshSleep(id);
    provider.complete = original;
    assert.match(read('memory.md'), /saved by another channel/);
});

test('cron-only sessions cost nothing; cron turns stay out of a mixed transcript', async () => {
    writeSession(`${today}_001_c4`, [{ role: 'user', content: 'briefing', trigger: 'cron' }, { role: 'assistant', content: 'news' }]);
    assert.equal(await sleep(`${today}_001_c4`), 'skipped');
    writeSession(`${today}_002_c4`, [{ role: 'user', content: 'old briefing' }, { role: 'assistant', content: 'news' }]); // log without triggers, not a DM
    assert.equal(await sleep(`${today}_002_c4`), 'skipped');
    assert.equal(calls.length, 0);

    writeSession(`${today}_003_c4`, [{ role: 'user', content: 'BRIEFING', trigger: 'cron' }, { role: 'assistant', content: 'NEWS' }, ...chat]);
    answers = ['- diary'];
    await sleep(`${today}_003_c4`);
    assert.doesNotMatch(calls[0].prompt, /BRIEFING|NEWS/);
    assert.match(calls[0].prompt, /hello/);
});

test('old DM logs without triggers count as a conversation', async () => {
    writeSession(`${today}_001_${OWNER}`, [{ role: 'user', content: 'hi' }]);
    answers = ['- diary'];
    assert.equal(await sleep(`${today}_001_${OWNER}`), 'slept');
});

test('timer: sleeps on quiet sessions once, retries later after a failure, ignores recent and ancient ones', async () => {
    writeSession(`${today}_001_quiet`, chat, 9);
    writeSession(`${today}_001_recent`, chat, 1);
    writeSession('2026-01-01_001_ancient', chat, 24 * 30);
    assert.deepEqual(getIdleContextKeys(), ['quiet']);

    await sleepIdleSessions(); // model returns nothing
    assert.equal(fs.existsSync(file(`Memory/${today}_001_quiet.md`)), false);
    assert.deepEqual(getIdleContextKeys(), ['quiet'], 'session is kept for a retry');
    const callsAfterFailure = calls.length;
    await sleepIdleSessions();
    assert.equal(calls.length, callsAfterFailure, 'not retried right away');

    writeSession(`${today}_001_quiet2`, chat, 9);
    answers = ['- diary'];
    await sleepIdleSessions();
    assert.equal(read(`Memory/${today}_001_quiet2.md`), '- diary\n');
    assert.deepEqual(getIdleContextKeys(), ['quiet']);
});
