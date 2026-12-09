// Run: npm test. Checks that file tools can't leave the workspace or reach mylia's own files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Fake home before anything reads os.homedir().
const fakeHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mylia-test-')));
process.env.HOME = fakeHome;
process.env.USERPROFILE = fakeHome;

const myliaHome = path.join(fakeHome, '.mylia');
const workspace = path.join(fakeHome, 'ws');
fs.mkdirSync(path.join(myliaHome, 'Sessions'), { recursive: true });
fs.mkdirSync(workspace, { recursive: true });
fs.writeFileSync(path.join(myliaHome, 'config.json.bak-1'), '{}');
fs.writeFileSync(path.join(workspace, 'memory.md'), 'hi');
fs.symlinkSync(myliaHome, path.join(workspace, 'link-to-mylia-home'));
fs.symlinkSync(path.join(fakeHome, 'nowhere', 'file'), path.join(workspace, 'dangling'));

const setWorkspace = (value) => fs.writeFileSync(path.join(myliaHome, 'config.json'), JSON.stringify(value ? { WORKSPACE: value } : {}));
const { resolveWorkspaceFile } = require('../Utility/workspaceSetup');
const allowed = (filePath) => assert.doesNotThrow(() => resolveWorkspaceFile(filePath), filePath);
const blocked = (filePath) => assert.throws(() => resolveWorkspaceFile(filePath), undefined, filePath);

test('new layout: only the workspace', () => {
    setWorkspace('~/ws');
    allowed('memory.md');
    allowed('Skills/new-skill/SKILL.md');
    allowed('~/ws/memory.md');
    allowed(path.join(workspace, 'memory.md'));
    blocked('../.mylia/config.json');
    blocked('~/.mylia/config.json');
    blocked('/etc/hosts');
    blocked('link-to-mylia-home/config.json');
    blocked('dangling');
});

test('workspace containing mylia home: mylia home stays blocked', () => {
    setWorkspace('~');
    allowed('notes.md');
    blocked('.mylia/config.json');
    blocked('.mylia/anything.md');
});

test('old layout (no WORKSPACE): mylia home minus its own files', () => {
    setWorkspace(null);
    allowed('memory.md');
    allowed('Skills/x/SKILL.md');
    blocked('config.json');
    blocked('config.json.bak-1');
    blocked('Sessions/2026-01-01_001_1.jsonl');
    blocked('crons.json');
    blocked('.log');
});

test('read_file returns an error instead of the config', async () => {
    setWorkspace('~/ws');
    const { handler } = require('../Tools/readFile');
    assert.match(await handler({ filePath: '~/.mylia/config.json' }), /^Error: .*outside the workspace/);
});
