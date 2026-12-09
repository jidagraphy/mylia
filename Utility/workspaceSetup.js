const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT_DIR = path.join(__dirname, '..');

const { MYLIA_HOME, getConfig } = require('./config');

const ensureDirectory = (directory, label) => {
    if (!fs.existsSync(directory)) {
        fs.mkdirSync(directory, { recursive: true });
        console.log(`[mylia] Created ${label}: ${directory}`);
    }

    try {
        fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK);
    } catch {
        console.error(`[mylia] No read/write permission for ${label}: ${directory}`);
        process.exit(1);
    }

    return directory;
};

const expandHome = (filePath) => filePath.replace(/^~(?=$|[\\/])/, os.homedir());

// mylia's own files: config, .pid, .log, Sessions, crons. Not for the agent.
const getMyliaHome = () => ensureDirectory(MYLIA_HOME, 'mylia home');

// The agent's files: persona, memory, skills, and the working directory for shell / Claude Code.
// ponytail: no WORKSPACE in config = the pre-2026.12 layout, where the workspace is mylia home itself.
const getWorkspacePath = () => ensureDirectory(path.resolve(expandHome(getConfig()?.WORKSPACE || MYLIA_HOME)), 'workspace');

// mylia's own entries in mylia home. Matters for the old layout, where the workspace IS mylia home.
// Prefix match also covers backups like config.json.bak-20261112.
const MYLIA_PRIVATE_ENTRIES = ['config.json', 'Sessions', 'crons.json', 'claude_sessions.json', '.pid', '.log', '.latest_context'];

// Like realpath, but the file itself (or trailing folders) may not exist yet, e.g. a file edit_file will create.
// A dangling symlink throws, so it can't be used to create a file outside the workspace.
const realpathAllowingMissing = (target) => {
    const missingParts = [];
    let existing = target;
    for (;;) {
        try { fs.lstatSync(existing); break; }
        catch { missingParts.unshift(path.basename(existing)); existing = path.dirname(existing); }
    }
    return path.join(fs.realpathSync(existing), ...missingParts);
};

const isInside = (base, target) => {
    const relative = path.relative(base, target);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

// The one path check for mylia's file tools (read_file, edit_file, send_attachment, view_image).
// Allows only paths inside the workspace, never mylia's own files. Symlinks are resolved first,
// so a link inside the workspace can't reach outside it. Throws with a message meant for the model.
const resolveWorkspaceFile = (filePath) => {
    const workspacePath = fs.realpathSync(getWorkspacePath());
    let resolved;
    try {
        resolved = realpathAllowingMissing(path.resolve(workspacePath, expandHome(filePath)));
    } catch {
        throw new Error(`"${filePath}" is a broken link.`);
    }

    if (!isInside(workspacePath, resolved)) {
        throw new Error(`"${filePath}" is outside the workspace (${workspacePath}). File tools only work inside the workspace.`);
    }

    const myliaHome = realpathAllowingMissing(MYLIA_HOME);
    if (isInside(myliaHome, resolved)) {
        const firstPart = path.relative(myliaHome, resolved).split(path.sep)[0];
        const isPrivate = workspacePath !== myliaHome
            || MYLIA_PRIVATE_ENTRIES.some(entry => firstPart === entry || firstPart.startsWith(`${entry}.`));
        if (isPrivate) throw new Error(`"${filePath}" is one of mylia's own files (config, chat logs, crons). File tools can't access it.`);
    }

    return resolved;
};

// default file buildup logic
// when called, creates workspace directory, copies files from WorkspaceTemplate if not present.
// called by app.js on startup.
function setupWorkspaceEnvironment() {
    const templateDir = path.join(ROOT_DIR, 'WorkspaceTemplate');

    const copyTemplateFiles = (files, targetDir) => {
        for (const file of files) {
            const sourcePath = path.join(templateDir, file);
            const targetPath = path.join(targetDir, file);

            if (!fs.existsSync(targetPath)) {
                if (fs.existsSync(sourcePath)) {
                    fs.copyFileSync(sourcePath, targetPath);
                } else {
                    console.warn(`[Setup] Template file ${file} not found.`);
                }
            }
        }
    };

    // Config first: it says where the workspace is.
    const myliaHome = getMyliaHome();
    copyTemplateFiles(['config.json'], myliaHome);
    fs.mkdirSync(path.join(myliaHome, 'Sessions'), { recursive: true });

    const workspacePath = getWorkspacePath();
    for (const dir of ['Memory', 'Skills']) {
        fs.mkdirSync(path.join(workspacePath, dir), { recursive: true });
    }
    copyTemplateFiles(['agent.md', 'agent-claudecode.md', 'memory.md', 'soul.md', 'user.md'], workspacePath);

    // Copy default skills from template if not already present
    const templateSkillsDir = path.join(templateDir, 'Skills');
    const workspaceSkillsDir = path.join(workspacePath, 'Skills');
    if (fs.existsSync(templateSkillsDir)) {
        const skillFolders = fs.readdirSync(templateSkillsDir, { withFileTypes: true })
            .filter(entry => entry.isDirectory());

        for (const folder of skillFolders) {
            const targetSkillDir = path.join(workspaceSkillsDir, folder.name);
            const targetSkillFile = path.join(targetSkillDir, 'SKILL.md');

            if (!fs.existsSync(targetSkillFile)) {
                const sourceSkillFile = path.join(templateSkillsDir, folder.name, 'SKILL.md');
                if (fs.existsSync(sourceSkillFile)) {
                    if (!fs.existsSync(targetSkillDir)) {
                        fs.mkdirSync(targetSkillDir, { recursive: true });
                    }
                    fs.copyFileSync(sourceSkillFile, targetSkillFile);
                }
            }
        }
    }
}

module.exports = { getMyliaHome, getWorkspacePath, resolveWorkspaceFile, setupWorkspaceEnvironment };
