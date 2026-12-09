const fs = require('fs');
const path = require('path');
const { resolveWorkspaceFile } = require('../Utility/workspaceSetup');

const EXT_TO_MIME = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.heic': 'image/heic',
};

const MAX_BYTES = 8 * 1024 * 1024; // 8MB

const handler = async ({ filePath }) => {
    if (typeof filePath !== 'string' || !filePath.trim()) {
        return 'Error: filePath is required and must be a string.';
    }
    let resolved;
    try { resolved = resolveWorkspaceFile(filePath); } catch (error) { return `Error: ${error.message}`; }

    if (!fs.existsSync(resolved)) {
        return `Error: Image not found: ${filePath}`;
    }

    const ext = path.extname(resolved).toLowerCase();
    const mimeType = EXT_TO_MIME[ext];
    if (!mimeType) {
        return `Error: Unsupported image extension "${ext}". Supported: ${Object.keys(EXT_TO_MIME).join(', ')}`;
    }

    try {
        const stat = fs.statSync(resolved);
        if (stat.size > MAX_BYTES) {
            return `Error: Image too large (${(stat.size / 1024 / 1024).toFixed(1)}MB). Max ${MAX_BYTES / 1024 / 1024}MB.`;
        }
        const buffer = fs.readFileSync(resolved);
        return {
            _image: { data: buffer.toString('base64'), mimeType },
            text: `Image loaded from ${resolved} (${mimeType}, ${(stat.size / 1024).toFixed(1)}KB). It is attached to the next turn for you to view.`
        };
    } catch (error) {
        return `Error reading image: ${error.message}`;
    }
};

const declaration = {
    type: "function",
    function: {
        name: "view_image",
        description: "Loads an image file from disk so you can visually inspect it on the next turn. Use this when the user references an image in the workspace. Supported formats: png, jpg, jpeg, gif, webp, bmp, heic. Only images inside the workspace can be loaded; relative paths resolve from the workspace root.",
        parameters: {
            type: "object",
            properties: {
                filePath: {
                    type: "string",
                    description: "Path to the image file, inside the workspace (relative to the workspace root, or absolute)."
                }
            },
            required: ["filePath"]
        }
    }
};

module.exports = { handler, declaration };
