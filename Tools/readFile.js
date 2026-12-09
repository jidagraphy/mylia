const fs = require('fs');
const path = require('path');
const { resolveWorkspaceFile } = require('../Utility/workspaceSetup');

const handler = async ({ filePath }) => {
    if (typeof filePath !== 'string' || !filePath.trim()) return 'Error: filePath is required.';
    let resolved;
    try { resolved = resolveWorkspaceFile(filePath); } catch (error) { return `Error: ${error.message}`; }

    if (!fs.existsSync(resolved)) {
        return `Error: File not found: ${filePath}`;
    }

    try {
        const buffer = fs.readFileSync(resolved);

        // Detect binary files by checking for null bytes
        if (buffer.includes(0x00)) {
            return `Error: "${filePath}" appears to be a binary file and cannot be read as text.`;
        }

        const content = buffer.toString('utf8');
        if (!content.trim()) return `File "${filePath}" is empty.`;
        return content;
    } catch (error) {
        return `Error reading file: ${error.message}`;
    }
};

const declaration = {
    type: "function",
    function: {
        name: "read_file",
        description: "Reads the content of a file. Use this to check the current content of memory.md, soul.md, user.md, or any other file in the workspace before making changes. Relative paths resolve from the workspace root. Read before replacing text with edit_file, so oldText matches exactly.",
        parameters: {
            type: "object",
            properties: {
                filePath: {
                    type: "string",
                    description: "File path inside the workspace. Relative paths resolve from the workspace root (e.g., 'memory.md'). Paths outside the workspace are refused."
                }
            },
            required: ["filePath"]
        }
    }
};

module.exports = { handler, declaration };
