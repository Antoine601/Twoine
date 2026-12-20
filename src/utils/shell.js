/**
 * Module d'exécution de commandes shell
 */

import { exec, execSync, spawn } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import logger from './logger.js';

const execAsync = promisify(exec);

/**
 * Exécute une commande shell de manière synchrone
 * @param {string} command - Commande à exécuter
 * @param {object} options - Options d'exécution
 * @returns {string} - Sortie de la commande
 */
export function execSyncSafe(command, options = {}) {
    try {
        logger.debug(`Executing: ${command}`);
        const result = execSync(command, {
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            ...options
        });
        return result.trim();
    } catch (error) {
        logger.debug(`Command failed: ${command} - ${error.message}`);
        throw error;
    }
}

/**
 * Exécute une commande shell de manière asynchrone
 * @param {string} command - Commande à exécuter
 * @param {object} options - Options d'exécution
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
export async function execCommand(command, options = {}) {
    try {
        logger.debug(`Executing async: ${command}`);
        const { stdout, stderr } = await execAsync(command, {
            encoding: 'utf8',
            ...options
        });
        return { stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (error) {
        logger.debug(`Async command failed: ${command} - ${error.message}`);
        throw error;
    }
}

/**
 * Vérifie si une commande existe dans le système
 * @param {string} command - Nom de la commande
 * @returns {boolean}
 */
export function commandExists(command) {
    try {
        execSyncSafe(`which ${command}`);
        return true;
    } catch {
        return false;
    }
}

/**
 * Vérifie si l'utilisateur est root
 * @returns {boolean}
 */
export function isRoot() {
    try {
        const uid = execSyncSafe('id -u');
        return uid === '0';
    } catch {
        return false;
    }
}

/**
 * Vérifie si un utilisateur Linux existe
 * @param {string} username - Nom d'utilisateur
 * @returns {boolean}
 */
export function userExists(username) {
    try {
        execSyncSafe(`id ${username}`);
        return true;
    } catch {
        return false;
    }
}

/**
 * Vérifie si un groupe Linux existe
 * @param {string} groupname - Nom du groupe
 * @returns {boolean}
 */
export function groupExists(groupname) {
    try {
        execSyncSafe(`getent group ${groupname}`);
        return true;
    } catch {
        return false;
    }
}

/**
 * Redémarre le service SSH
 * @returns {Promise<void>}
 */
export async function restartSSH() {
    try {
        await execCommand('systemctl restart sshd');
        logger.success('Service SSH redémarré');
    } catch (error) {
        // Essayer avec ssh au lieu de sshd sur certains systèmes
        try {
            await execCommand('systemctl restart ssh');
            logger.success('Service SSH redémarré');
        } catch (e) {
            throw new Error(`Impossible de redémarrer SSH: ${e.message}`);
        }
    }
}

/**
 * Vérifie la configuration SSH
 * @returns {Promise<boolean>}
 */
export async function testSSHConfig() {
    try {
        await execCommand('sshd -t');
        return true;
    } catch (error) {
        logger.error(`Configuration SSH invalide: ${error.message}`);
        return false;
    }
}

/**
 * Exécute une commande PM2
 * @param {string} args - Arguments PM2
 * @returns {Promise<string>}
 */
export async function pm2Command(args) {
    try {
        const { stdout } = await execCommand(`pm2 ${args}`);
        return stdout;
    } catch (error) {
        throw new Error(`Erreur PM2: ${error.message}`);
    }
}

/**
 * Récupère le statut d'un processus PM2
 * @param {string} processName - Nom du processus
 * @returns {Promise<object|null>}
 */
export async function getPm2ProcessStatus(processName) {
    try {
        const { stdout } = await execCommand('pm2 jlist');
        const processes = JSON.parse(stdout);
        return processes.find(p => p.name === processName) || null;
    } catch {
        return null;
    }
}

/**
 * Récupère les logs d'un processus PM2
 * @param {string} processName - Nom du processus
 * @param {number} lines - Nombre de lignes
 * @returns {Promise<string>}
 */
export async function getPm2Logs(processName, lines = 50) {
    try {
        const { stdout } = await execCommand(`pm2 logs ${processName} --nostream --lines ${lines}`);
        return stdout;
    } catch (error) {
        throw new Error(`Impossible de récupérer les logs: ${error.message}`);
    }
}

function rememberPort(byPid, pid, port) {
    const key = String(pid);
    const value = Number(port);
    if (!key || !Number.isInteger(value) || value < 1 || value > 65535) return;
    if (!byPid[key]) byPid[key] = [];
    if (!byPid[key].includes(value)) byPid[key].push(value);
}

function parseLinuxListen(stdout) {
    const byPid = {};
    for (const line of String(stdout || '').split('\n')) {
        if (!/LISTEN/i.test(line)) continue;
        const beforeProcess = line.split(/users:/i)[0];
        const tokens = beforeProcess.trim().split(/\s+/);
        let port = null;
        for (const token of tokens) {
            const match = token.match(/:(\d+)$/);
            if (match) port = Number(match[1]);
        }
        if (!port) continue;
        const pids = [...line.matchAll(/pid=(\d+)/gi)].map(match => match[1]);
        const trailing = line.match(/(\d+)\/\S+\s*$/);
        if (trailing) pids.push(trailing[1]);
        for (const pid of pids) rememberPort(byPid, pid, port);
    }
    return byPid;
}

function parseWindowsListen(stdout) {
    const byPid = {};
    for (const line of String(stdout || '').split('\n')) {
        const match = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+(?:LISTENING|ÉCOUTE|ECOUTE|EN\s+ÉCOUTE|EN\s+ECOUTE)\s+(\d+)\s*$/i);
        if (match) rememberPort(byPid, match[2], match[1]);
    }
    return byPid;
}

/**
 * Ports TCP en écoute, indexés par PID.
 * @returns {Promise<Record<string, number[]>>}
 */
export async function getListeningPortsByPid() {
    if (process.platform === 'win32') {
        try {
            const { stdout } = await execCommand('netstat -ano -p tcp');
            return parseWindowsListen(stdout);
        } catch {
            return {};
        }
    }

    for (const command of ['ss -Hltnp', 'ss -ltnp', 'netstat -ltnp']) {
        try {
            const { stdout } = await execCommand(command);
            if (stdout && stdout.trim()) return parseLinuxListen(stdout);
        } catch {
            // Outil absent : essayer le suivant.
        }
    }
    return {};
}

/**
 * Enfants directs de chaque processus, indexés par PID parent.
 * @returns {Promise<Record<string, string[]>>}
 */
export async function getProcessChildren() {
    const children = {};
    const add = (pid, ppid) => {
        const parent = String(ppid);
        const child = String(pid);
        if (!parent || !child || parent === child) return;
        if (!children[parent]) children[parent] = [];
        if (!children[parent].includes(child)) children[parent].push(child);
    };

    try {
        if (process.platform === 'win32') {
            const { stdout } = await execCommand('powershell -NoProfile -Command "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Csv -NoTypeInformation -Delimiter \',\'"');
            for (const line of stdout.split('\n')) {
                const match = line.trim().match(/^"?(\d+)"?\s*[,;]\s*"?(\d+)"?$/);
                if (match) add(match[1], match[2]);
            }
            return children;
        }

        const { stdout } = await execCommand('ps -eo pid=,ppid=');
        for (const line of stdout.split('\n')) {
            const match = line.trim().match(/^(\d+)\s+(\d+)$/);
            if (match) add(match[1], match[2]);
        }
    } catch {
        return children;
    }
    return children;
}

/**
 * Ports en écoute du processus et de ses descendants.
 */
export function portsForPid(pid, byPid = {}, children = {}) {
    const found = new Set();
    const stack = [String(pid || '')];
    const seen = new Set();
    while (stack.length && seen.size < 40) {
        const current = stack.pop();
        if (!current || current === '0' || seen.has(current)) continue;
        seen.add(current);
        for (const port of byPid[current] || []) found.add(port);
        for (const child of children[current] || []) stack.push(String(child));
    }
    return [...found].sort((left, right) => left - right);
}

/**
 * Port mentionné dans une commande de démarrage, si aucun socket n'est visible.
 */
function readLinuxCwd(pid) {
    try {
        return fs.readlinkSync(`/proc/${pid}/cwd`);
    } catch {
        return '';
    }
}

function readLinuxPortEnv(pid) {
    try {
        const text = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
        const match = text.match(/(?:^|\0)PORT=(\d{2,5})(?:\0|$)/);
        const port = match ? Number(match[1]) : null;
        return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
    } catch {
        return null;
    }
}

function listeningInodes() {
    const portsByInode = {};
    for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
        let text = '';
        try {
            text = fs.readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        for (const line of text.split('\n').slice(1)) {
            const parts = line.trim().split(/\s+/);
            if (parts.length < 10 || parts[3] !== '0A') continue;
            const portHex = (parts[1] || '').split(':')[1];
            const port = Number.parseInt(portHex, 16);
            const inode = parts[9];
            if (inode && Number.isInteger(port) && port >= 1 && port <= 65535) {
                portsByInode[inode] = port;
            }
        }
    }
    return portsByInode;
}

function portsFromProc(pid, portsByInode) {
    const found = [];
    let entries = [];
    try {
        entries = fs.readdirSync(`/proc/${pid}/fd`);
    } catch {
        return found;
    }
    for (const entry of entries) {
        try {
            const target = fs.readlinkSync(`/proc/${pid}/fd/${entry}`);
            const match = String(target).match(/^socket:\[(\d+)\]$/);
            const port = match ? portsByInode[match[1]] : null;
            if (port && !found.includes(port)) found.push(port);
        } catch {
            // Descripteur inaccessible.
        }
    }
    return found;
}

function processTree(pid, children = {}) {
    const found = [];
    const stack = [String(pid || '')];
    const seen = new Set();
    while (stack.length && seen.size < 60) {
        const current = stack.pop();
        if (!current || current === '0' || seen.has(current)) continue;
        seen.add(current);
        found.push(current);
        for (const child of children[current] || []) stack.push(String(child));
    }
    return found;
}

/**
 * Complète les ports en écoute quand ss ou netstat ne montrent pas le PID.
 */
export function enrichListeningPorts(byPid = {}, children = {}) {
    if (process.platform === 'win32') return byPid;
    const portsByInode = listeningInodes();
    if (!Object.keys(portsByInode).length) return byPid;
    const pids = new Set(Object.keys(byPid));
    for (const [parent, list] of Object.entries(children)) {
        pids.add(String(parent));
        for (const child of list || []) pids.add(String(child));
    }
    if (!Object.keys(byPid).length) {
        try {
            for (const name of fs.readdirSync('/proc')) {
                if (/^\d+$/.test(name)) pids.add(name);
            }
        } catch {
            // /proc indisponible.
        }
    }
    for (const pid of pids) {
        for (const port of portsFromProc(pid, portsByInode)) rememberPort(byPid, pid, port);
    }
    return byPid;
}

export function portsForDirectory(directory, byPid = {}, children = {}) {
    if (!directory || process.platform === 'win32') return [];
    const wanted = path.resolve(directory);
    const found = new Set();
    const candidates = new Set([...Object.keys(byPid), ...Object.keys(children)]);
    for (const pid of candidates) {
        const cwd = readLinuxCwd(pid);
        if (!cwd) continue;
        const resolved = path.resolve(cwd);
        if (resolved !== wanted && !resolved.startsWith(wanted + path.sep)) continue;
        for (const port of portsForPid(pid, byPid, children)) found.add(port);
        const envPort = readLinuxPortEnv(pid);
        if (envPort) found.add(envPort);
    }
    return [...found].sort((left, right) => left - right);
}

export function portFromProcessTree(pid, children = {}) {
    if (process.platform === 'win32') return null;
    for (const current of processTree(pid, children)) {
        const port = readLinuxPortEnv(current);
        if (port) return port;
    }
    return null;
}

export function portsFromCommand(text) {
    const found = new Set();
    const source = String(text || '');
    const patterns = [
        /(?:--port|--listen|-p)\s+(\d{2,5})\b/gi,
        /--port=(\d{2,5})\b/gi,
        /\b(?:0\.0\.0\.0|127\.0\.0\.1|localhost|\*):(\d{2,5})\b/g,
        /\bPORT=(\d{2,5})\b/g,
        /\bhttp\.server\s+(\d{2,5})\b/g
    ];
    for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) {
            const port = Number(match[1]);
            if (port >= 1 && port <= 65535) found.add(port);
        }
    }
    return [...found].sort((left, right) => left - right);
}

export default {
    execSyncSafe,
    execCommand,
    commandExists,
    isRoot,
    userExists,
    groupExists,
    restartSSH,
    testSSHConfig,
    pm2Command,
    getPm2ProcessStatus,
    getPm2Logs,
    getListeningPortsByPid,
    getProcessChildren,
    portsForPid,
    enrichListeningPorts,
    portsForDirectory,
    portFromProcessTree,
    portsFromCommand
};
