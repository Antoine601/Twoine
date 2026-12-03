/**
 * Module de gestion des fichiers via le système de fichiers
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';

const readdir = promisify(fs.readdir);
const stat = promisify(fs.stat);
const unlink = promisify(fs.unlink);
const rename = promisify(fs.rename);
const mkdir = promisify(fs.mkdir);
const rmdir = promisify(fs.rmdir);

/**
 * Liste les fichiers et dossiers d'un répertoire
 */
async function listFiles(projectPath, relativePath = '') {
    const fullPath = path.join(projectPath, relativePath);
    
    // Vérifier que le chemin est bien dans le projet
    if (!fullPath.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (!fs.existsSync(fullPath)) {
        throw new Error('Répertoire non trouvé');
    }

    const items = await readdir(fullPath);
    const files = [];

    for (const item of items) {
        try {
            const itemPath = path.join(fullPath, item);
            const stats = await stat(itemPath);
            
            files.push({
                name: item,
                path: path.join(relativePath, item).replace(/\\/g, '/'),
                type: stats.isDirectory() ? 'directory' : 'file',
                size: stats.size,
                modified: stats.mtime,
                permissions: stats.mode
            });
        } catch (err) {
            // Ignorer les fichiers inaccessibles
        }
    }

    return files.sort((a, b) => {
        // Dossiers en premier
        if (a.type !== b.type) {
            return a.type === 'directory' ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
    });
}

/**
 * Crée un nouveau dossier
 */
async function createDirectory(projectPath, relativePath, dirName) {
    const fullPath = path.join(projectPath, relativePath, dirName);
    
    if (!fullPath.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (fs.existsSync(fullPath)) {
        throw new Error('Un dossier avec ce nom existe déjà');
    }

    await mkdir(fullPath, { recursive: true });
    return { success: true, path: path.join(relativePath, dirName).replace(/\\/g, '/') };
}

/**
 * Supprime un fichier ou dossier
 */
async function deleteItem(projectPath, relativePath) {
    const fullPath = path.join(projectPath, relativePath);
    
    if (!fullPath.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (!fs.existsSync(fullPath)) {
        throw new Error('Fichier ou dossier non trouvé');
    }

    const stats = await stat(fullPath);
    
    if (stats.isDirectory()) {
        // Supprimer récursivement
        await fs.promises.rm(fullPath, { recursive: true, force: true });
    } else {
        await unlink(fullPath);
    }

    return { success: true };
}

/**
 * Renomme un fichier ou dossier
 */
async function renameItem(projectPath, oldRelativePath, newName) {
    const oldFullPath = path.join(projectPath, oldRelativePath);
    const directory = path.dirname(oldFullPath);
    const newFullPath = path.join(directory, newName);
    
    if (!oldFullPath.startsWith(projectPath) || !newFullPath.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (!fs.existsSync(oldFullPath)) {
        throw new Error('Fichier ou dossier non trouvé');
    }

    if (fs.existsSync(newFullPath)) {
        throw new Error('Un fichier ou dossier avec ce nom existe déjà');
    }

    await rename(oldFullPath, newFullPath);
    
    const newRelativePath = path.relative(projectPath, newFullPath).replace(/\\/g, '/');
    return { success: true, newPath: newRelativePath };
}

/**
 * Lit le contenu d'un fichier
 */
function readFile(projectPath, relativePath) {
    const fullPath = path.join(projectPath, relativePath);
    
    if (!fullPath.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (!fs.existsSync(fullPath)) {
        throw new Error('Fichier non trouvé');
    }

    return fs.createReadStream(fullPath);
}

function resolveInsideProject(projectPath, relativePath) {
    const root = path.resolve(projectPath);
    const parts = String(relativePath || '')
        .replace(/\\/g, '/')
        .split('/')
        .filter(part => part && part !== '.' && part !== '..');

    if (parts.length === 0) {
        throw new Error('Nom de fichier invalide');
    }

    const fullPath = path.resolve(root, ...parts);
    if (fullPath !== root && !fullPath.startsWith(root + path.sep)) {
        throw new Error('Accès refusé : chemin invalide');
    }
    return fullPath;
}

/**
 * Copie un fichier déjà reçu sur le disque dans le projet.
 * La copie remonte l'erreur (droits, disque plein) au lieu de laisser un flux planter.
 */
async function saveUploadedFile(projectPath, relativePath, tempFilePath) {
    const fullPath = resolveInsideProject(projectPath, relativePath);
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.promises.copyFile(tempFilePath, fullPath);
    return { success: true };
}

function resolveDirectory(projectPath, relativePath) {
    const root = path.resolve(projectPath);
    const parts = String(relativePath || '')
        .replace(/\\/g, '/')
        .split('/')
        .filter(part => part && part !== '.' && part !== '..');
    const fullPath = parts.length ? path.resolve(root, ...parts) : root;
    if (fullPath !== root && !fullPath.startsWith(root + path.sep)) {
        throw new Error('Accès refusé : chemin invalide');
    }
    return fullPath;
}

async function readExact(fh, position, length) {
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
        const { bytesRead } = await fh.read(buffer, offset, length - offset, position + offset);
        if (bytesRead === 0) throw new Error('Archive zip tronquée');
        offset += bytesRead;
    }
    return buffer;
}

/**
 * Extrait une archive zip (stockée ou déflatée) dans un dossier du projet.
 * Une seule archive recrée le dossier, au lieu d'un envoi par fichier.
 */
async function extractZipArchive(projectPath, destinationRelative, zipPath) {
    const destination = resolveDirectory(projectPath, destinationRelative);
    await fs.promises.mkdir(destination, { recursive: true });
    const fh = await fs.promises.open(zipPath, 'r');
    try {
        const stat = await fh.stat();
        if (stat.size < 22) throw new Error('Archive zip invalide');
        const tailSize = Math.min(stat.size, 22 + 65535);
        const tail = await readExact(fh, stat.size - tailSize, tailSize);
        let eocd = -1;
        for (let i = tail.length - 22; i >= 0; i--) {
            if (tail.readUInt32LE(i) === 0x06054b50) {
                eocd = i;
                break;
            }
        }
        if (eocd < 0) throw new Error('Archive zip invalide');
        const entryCount = tail.readUInt16LE(eocd + 10);
        const centralSize = tail.readUInt32LE(eocd + 12);
        const centralOffset = tail.readUInt32LE(eocd + 16);
        if (entryCount === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
            throw new Error('Cette archive dépasse 4 Go');
        }
        const central = await readExact(fh, centralOffset, centralSize);
        let cursor = 0;
        let extracted = 0;
        for (let index = 0; index < entryCount; index++) {
            if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== 0x02014b50) {
                throw new Error('Archive zip invalide');
            }
            const method = central.readUInt16LE(cursor + 10);
            const compressedSize = central.readUInt32LE(cursor + 20);
            const nameLength = central.readUInt16LE(cursor + 28);
            const extraLength = central.readUInt16LE(cursor + 30);
            const commentLength = central.readUInt16LE(cursor + 32);
            const localOffset = central.readUInt32LE(cursor + 42);
            const name = central.slice(cursor + 46, cursor + 46 + nameLength).toString('utf8');
            cursor += 46 + nameLength + extraLength + commentLength;
            const isDirectory = name.endsWith('/');
            const parts = name.replace(/\\/g, '/').split('/').filter(part => part && part !== '.' && part !== '..');
            if (parts.length === 0) continue;
            const outPath = path.resolve(destination, ...parts);
            if (outPath !== destination && !outPath.startsWith(destination + path.sep)) {
                throw new Error('Accès refusé : chemin invalide dans l\'archive');
            }
            if (isDirectory) {
                await fs.promises.mkdir(outPath, { recursive: true });
                continue;
            }
            const localHead = await readExact(fh, localOffset, 30);
            if (localHead.readUInt32LE(0) !== 0x04034b50) throw new Error('Archive zip invalide');
            const dataOffset = localOffset + 30 + localHead.readUInt16LE(26) + localHead.readUInt16LE(28);
            await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
            if (method === 0) {
                const out = await fs.promises.open(outPath, 'w');
                try {
                    let remaining = compressedSize;
                    let position = dataOffset;
                    const chunk = Buffer.alloc(1024 * 1024);
                    while (remaining > 0) {
                        const size = Math.min(chunk.length, remaining);
                        const { bytesRead } = await fh.read(chunk, 0, size, position);
                        if (bytesRead === 0) throw new Error('Archive zip tronquée');
                        await out.write(chunk, 0, bytesRead);
                        remaining -= bytesRead;
                        position += bytesRead;
                    }
                } finally {
                    await out.close();
                }
            } else if (method === 8) {
                const compressed = await readExact(fh, dataOffset, compressedSize);
                await fs.promises.writeFile(outPath, zlib.inflateRawSync(compressed));
            } else {
                throw new Error('Compression de l\'archive non prise en charge');
            }
            extracted += 1;
        }
        return extracted;
    } finally {
        await fh.close();
    }
}

/**
 * Écrit un fichier
 */
async function writeFile(projectPath, relativePath, fileStream) {
    const fullPath = resolveInsideProject(projectPath, relativePath);
    await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
    await pipeline(fileStream, fs.createWriteStream(fullPath));
    return { success: true };
}

/**
 * Obtient les informations d'un fichier
 */
async function getFileInfo(projectPath, relativePath) {
    const fullPath = path.join(projectPath, relativePath);
    
    if (!fullPath.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (!fs.existsSync(fullPath)) {
        throw new Error('Fichier non trouvé');
    }

    const stats = await stat(fullPath);
    
    return {
        name: path.basename(fullPath),
        path: relativePath,
        type: stats.isDirectory() ? 'directory' : 'file',
        size: stats.size,
        modified: stats.mtime,
        created: stats.birthtime,
        permissions: stats.mode
    };
}

/**
 * Copie un fichier ou dossier
 */
async function copyItem(projectPath, sourcePath, destPath) {
    const fullSource = path.join(projectPath, sourcePath);
    const fullDest = path.join(projectPath, destPath);

    if (!fullSource.startsWith(projectPath) || !fullDest.startsWith(projectPath)) {
        throw new Error('Accès refusé : chemin invalide');
    }

    if (!fs.existsSync(fullSource)) {
        throw new Error('Source non trouvée');
    }

    if (fs.existsSync(fullDest)) {
        throw new Error('La destination existe déjà');
    }

    const destDir = path.dirname(fullDest);
    if (!fs.existsSync(destDir)) {
        await mkdir(destDir, { recursive: true });
    }

    await fs.promises.cp(fullSource, fullDest, { recursive: true });
    return { success: true };
}

export default {
    listFiles,
    createDirectory,
    deleteItem,
    copyItem,
    renameItem,
    readFile,
    writeFile,
    saveUploadedFile,
    extractZipArchive,
    getFileInfo
};
