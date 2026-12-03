/**
 * Module d'exécution de commandes shell
 */

import { exec, execSync, spawn } from 'child_process';
import { promisify } from 'util';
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
    portsFromCommand
};
