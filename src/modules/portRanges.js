/**
 * Plages de ports par projet et ports forcés des processus PM2.
 */

import fs from 'fs';
import path from 'path';
import { TOOL_CONFIG_PATH } from '../config/constants.js';
import projects from './projects.js';

const PORT_RANGES_FILE = path.join(TOOL_CONFIG_PATH, 'port-ranges.json');

function emptyConfig() {
    return { projects: {}, processPorts: {} };
}

function ensureConfig() {
    if (!fs.existsSync(TOOL_CONFIG_PATH)) {
        fs.mkdirSync(TOOL_CONFIG_PATH, { recursive: true });
    }
    if (!fs.existsSync(PORT_RANGES_FILE)) {
        fs.writeFileSync(PORT_RANGES_FILE, JSON.stringify(emptyConfig(), null, 2));
    }
}

function loadConfig() {
    try {
        ensureConfig();
        const parsed = JSON.parse(fs.readFileSync(PORT_RANGES_FILE, 'utf8'));
        return {
            projects: parsed.projects && typeof parsed.projects === 'object' ? parsed.projects : {},
            processPorts: parsed.processPorts && typeof parsed.processPorts === 'object' ? parsed.processPorts : {}
        };
    } catch {
        return emptyConfig();
    }
}

function saveConfig(config) {
    ensureConfig();
    fs.writeFileSync(PORT_RANGES_FILE, JSON.stringify(config, null, 2));
}

function normalizePort(value) {
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Port invalide');
    }
    return port;
}

function normalizeRange(range, index) {
    const start = normalizePort(range.start);
    const end = normalizePort(range.end);
    if (start > end) {
        throw new Error('Le début de la plage doit être inférieur ou égal à la fin');
    }
    const label = String(range.label || '').trim() || `Plage ${index + 1}`;
    return {
        id: String(range.id || `range_${Date.now()}_${index}`),
        label,
        start,
        end
    };
}

export function listPortRanges() {
    const config = loadConfig();
    const names = projects.loadProjects().map(project => project.name);
    return names.map(name => ({
        projectName: name,
        ranges: Array.isArray(config.projects[name]) ? config.projects[name] : []
    }));
}

export function getProjectRanges(projectName) {
    const config = loadConfig();
    return Array.isArray(config.projects[projectName]) ? config.projects[projectName] : [];
}

export function saveProjectRanges(projectName, ranges) {
    if (!projects.projectExists(projectName)) {
        throw new Error(`Le projet ${projectName} n'existe pas`);
    }
    if (!Array.isArray(ranges)) {
        throw new Error('Les plages doivent être une liste');
    }
    const normalized = ranges.map((range, index) => normalizeRange(range, index));
    const config = loadConfig();
    config.projects[projectName] = normalized;
    saveConfig(config);
    return normalized;
}

export function assertPortAllowed(projectName, port) {
    const ranges = getProjectRanges(projectName);
    if (!ranges.length) return;
    const value = normalizePort(port);
    const allowed = ranges.some(range => value >= range.start && value <= range.end);
    if (!allowed) {
        const labels = ranges.map(range => `${range.label} ${range.start}-${range.end}`).join(', ');
        throw new Error(`Le port ${value} est hors des plages du projet ${projectName} (${labels})`);
    }
}

export function getProcessPort(processName) {
    const config = loadConfig();
    const port = Number(config.processPorts[processName]);
    return Number.isInteger(port) ? port : null;
}

export function setProcessPort(processName, port) {
    const name = String(processName || '').trim();
    if (!name) throw new Error('Nom du processus requis');
    const config = loadConfig();
    if (port === null || port === undefined || port === '') {
        delete config.processPorts[name];
    } else {
        config.processPorts[name] = normalizePort(port);
    }
    saveConfig(config);
    return config.processPorts[name] || null;
}

export function listProcessPorts() {
    return loadConfig().processPorts;
}

export default {
    listPortRanges,
    getProjectRanges,
    saveProjectRanges,
    assertPortAllowed,
    getProcessPort,
    setProcessPort,
    listProcessPorts
};
