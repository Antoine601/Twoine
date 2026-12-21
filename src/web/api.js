/**
 * API REST pour la gestion des projets
 */

import { Router } from 'express';
import projects from '../modules/projects.js';
import services from '../modules/services.js';
import scriptsModule from '../modules/scripts.js';
import sftp from '../modules/sftp.js';
import shell from '../utils/shell.js';
import logger from '../utils/logger.js';
import users from '../modules/users.js';
import fileManager from '../modules/fileManager.js';
import databases from '../modules/databases.js';
import portRanges from '../modules/portRanges.js';
import aiModels from '../modules/aiModels.js';
import apiKeys from '../modules/apiKeys.js';
import nginx from '../modules/nginx.js';
import ssl from '../modules/ssl.js';
import layout from '../modules/layout.js';
import multer from 'multer';
import path from 'path';
import os from 'os';
import https from 'https';
import http from 'http';
import fs from 'fs';
import mysql from 'mysql2/promise';
import { MongoClient } from 'mongodb';
import pg from 'pg';

const { Pool } = pg;

const router = Router();
const uploadDir = path.join(os.tmpdir(), 'twoine-uploads');
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;

const upload = multer({
    storage: multer.diskStorage({
        destination(req, file, cb) {
            fs.mkdir(uploadDir, { recursive: true }, (err) => cb(err, uploadDir));
        },
        filename(req, file, cb) {
            const ext = path.extname(file.originalname || '').replace(/[^.a-zA-Z0-9]/g, '').slice(0, 16);
            cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`);
        }
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES }
});

function receiveUpload(req, res, next) {
    upload.array('files', 100)(req, res, (err) => {
        if (!err) return next();
        const message = err.code === 'LIMIT_FILE_SIZE'
            ? 'Le fichier dépasse la taille maximale de 5 Go'
            : (err.message || 'Réception du fichier impossible');
        logger.error(`Upload: ${message}`);
        if (!res.headersSent) {
            res.status(400).json({ success: false, error: message });
        }
    });
}

function getRequestUser(req) {
    const userId = req.headers['x-twoine-user-id'] || req.headers['x-user-id'];
    if (userId && typeof userId === 'string') {
        const byId = users.getUserById(userId);
        if (byId) return byId;
    }
    const username = req.headers['x-twoine-username'] || req.headers['x-username'];
    if (username && typeof username === 'string') {
        const byUsername = users.getUserByUsername(username);
        if (byUsername) return byUsername;
    }
    return null;
}

function userCanAccessProject(user, projectName) {
    if (!projectName) return false;
    if (!user) return false;
    if (user.role === 'admin') return true;
    return Array.isArray(user.projects) && user.projects.includes(projectName);
}

function ensureProjectAccess(user, projectName) {
    if (!userCanAccessProject(user, projectName)) {
        throw new Error("Accès refusé à ce projet");
    }
}

function nginxOptionsFromBody(body = {}, existing = {}) {
    const value = (key, fallback) => Object.prototype.hasOwnProperty.call(body, key) ? body[key] : fallback;
    return {
        secondaryDomains: value('secondaryDomains', existing.secondaryDomains || []),
        listenHttp: value('listenHttp', existing.listenHttp),
        listenHttps: value('listenHttps', existing.listenHttps),
        hostingType: value('hostingType', existing.hostingType),
        root: value('root', existing.root),
        index: value('index', existing.index),
        useSSL: value('useSSL', existing.useSSL || false),
        sslCertPath: value('sslCertPath', existing.sslCertPath || ''),
        sslKeyPath: value('sslKeyPath', existing.sslKeyPath || ''),
        sslCertId: value('sslCertId', existing.sslCertId || ''),
        redirectHTTP: value('redirectHTTP', existing.redirectHTTP || false),
        sslProtocols: value('sslProtocols', existing.sslProtocols),
        securityHeaders: value('securityHeaders', existing.securityHeaders),
        siteStatus: value('siteStatus', existing.siteStatus),
        bannerEnabled: value('bannerEnabled', existing.bannerEnabled),
        bannerMessage: value('bannerMessage', existing.bannerMessage),
        bannerColor: value('bannerColor', existing.bannerColor),
        bannerStyle: value('bannerStyle', existing.bannerStyle),
        maintenanceTitle: value('maintenanceTitle', existing.maintenanceTitle),
        maintenanceMessage: value('maintenanceMessage', existing.maintenanceMessage),
        targetHost: value('targetHost', existing.targetHost || 'localhost'),
        targetProtocol: value('targetProtocol', existing.targetProtocol || 'http'),
        pathRoutes: value('pathRoutes', existing.pathRoutes || []),
        proxyHeaders: value('proxyHeaders', existing.proxyHeaders),
        websocket: value('websocket', existing.websocket),
        proxyReadTimeout: value('proxyReadTimeout', existing.proxyReadTimeout),
        proxyConnectTimeout: value('proxyConnectTimeout', existing.proxyConnectTimeout),
        proxySendTimeout: value('proxySendTimeout', existing.proxySendTimeout),
        clientMaxBodySize: value('clientMaxBodySize', existing.clientMaxBodySize),
        gzip: value('gzip', existing.gzip),
        expires: value('expires', existing.expires),
        limitReqEnabled: value('limitReqEnabled', existing.limitReqEnabled),
        limitReqRate: value('limitReqRate', existing.limitReqRate),
        limitReqBurst: value('limitReqBurst', existing.limitReqBurst),
        clientBodyTimeout: value('clientBodyTimeout', existing.clientBodyTimeout),
        sendTimeout: value('sendTimeout', existing.sendTimeout),
        linkedProject: Object.prototype.hasOwnProperty.call(body, 'linkedProject')
            ? String(body.linkedProject || '').trim()
            : (existing.linkedProject || ''),
        linkedService: Object.prototype.hasOwnProperty.call(body, 'linkedService')
            ? String(body.linkedService || '').trim()
            : (existing.linkedService || '')
    };
}

// ============================================
// PROJETS
// ============================================

function searchMatches(query, ...values) {
    return values.some(value => String(value || '').toLowerCase().includes(query));
}

/**
 * GET /api/search - Recherche globale
 */
router.get('/search', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser) {
            return res.status(401).json({ success: false, error: 'Utilisateur requis' });
        }
        const query = String(req.query.q || '').trim().toLowerCase();
        const scope = String(req.query.scope || 'all');
        if (query.length < 1) {
            return res.json({ success: true, data: [] });
        }

        const isAdmin = requestUser.role === 'admin';
        const results = [];
        const wants = (name) => scope === 'all' || scope === name;
        const canSeeProject = (projectName) => isAdmin || userCanAccessProject(requestUser, projectName);

        if (wants('projects') || wants('services')) {
            for (const project of projects.loadProjects()) {
                if (!canSeeProject(project.name)) continue;
                if (wants('projects') && searchMatches(query, project.name, project.description)) {
                    results.push({ type: 'project', label: project.name, detail: project.description || 'Projet', page: 'project-detail', param: project.name });
                }
                if (wants('services')) {
                    const config = projects.loadProjectConfig(project.name);
                    for (const service of config.services || []) {
                        if (searchMatches(query, service.name, service.command, service.directory, service.port, project.name)) {
                            results.push({
                                type: 'service',
                                label: service.name,
                                detail: `${project.name}${service.port ? ` · port ${service.port}` : ''}`,
                                page: 'project-detail',
                                param: project.name
                            });
                        }
                    }
                }
            }
        }

        if (wants('nginx')) {
            let configs = nginx.listNginxConfigs();
            if (!isAdmin) configs = configs.filter(config => userCanAccessProject(requestUser, config.linkedProject));
            for (const config of configs) {
                const routeText = (config.pathRoutes || []).map(route => `${route.path} ${route.targetHost} ${route.port}`).join(' ');
                if (searchMatches(query, config.domain, config.description, config.linkedProject, config.linkedService, config.port, config.targetHost, routeText)) {
                    results.push({ type: 'nginx', label: config.domain || config.id, detail: config.linkedProject || 'Config Nginx', page: 'nginx' });
                }
            }
        }

        if (wants('ssl')) {
            let certificates = ssl.getAllCertificates();
            if (!isAdmin) certificates = certificates.filter(cert => userCanAccessProject(requestUser, cert.linkedProject));
            for (const cert of certificates) {
                if (searchMatches(query, cert.domain, cert.name, cert.linkedProject, ...(cert.domains || []))) {
                    results.push({ type: 'ssl', label: cert.domain || cert.name || cert.id, detail: cert.linkedProject || 'Certificat SSL', page: 'ssl' });
                }
            }
        }

        if (wants('databases')) {
            const list = await databases.listDatabasesWithDiscovery(null);
            for (const database of list) {
                const projectName = database.projectName || database.linkedProject;
                if (!isAdmin && !userCanAccessProject(requestUser, projectName)) continue;
                if (searchMatches(query, database.name, database.type, projectName, database.username)) {
                    results.push({ type: 'database', label: database.name, detail: `${database.type || 'base'}${projectName ? ` · ${projectName}` : ''}`, page: 'databases' });
                }
            }
        }

        if (wants('api-keys')) {
            let keys = apiKeys.getAllApiKeys(null);
            if (!isAdmin) keys = keys.filter(key => userCanAccessProject(requestUser, key.projectName || key.linkedProject));
            for (const key of keys) {
                if (searchMatches(query, key.name, key.projectName, key.linkedProject, key.description)) {
                    results.push({ type: 'api-key', label: key.name || key.id, detail: key.projectName || key.linkedProject || 'Clé API', page: 'api-keys' });
                }
            }
        }

        if (isAdmin && wants('users')) {
            for (const user of users.listUsers()) {
                if (searchMatches(query, user.username, user.email, user.role, ...(user.projects || []))) {
                    results.push({ type: 'user', label: user.username, detail: user.role || 'Utilisateur', page: 'users' });
                }
            }
        }

        if (isAdmin && wants('ai-models')) {
            try {
                const models = await aiModels.listInstalledModels();
                for (const model of models) {
                    if (searchMatches(query, model.name, model.id)) {
                        results.push({ type: 'ai-model', label: model.name, detail: model.size || 'Modèle IA', page: 'ai-models' });
                    }
                }
            } catch {
                // Ollama indisponible.
            }
        }

        if (isAdmin && wants('pm2')) {
            try {
                const { stdout } = await shell.execCommand('pm2 jlist');
                const processes = JSON.parse(stdout || '[]');
                for (const proc of Array.isArray(processes) ? processes : []) {
                    if (searchMatches(query, proc.name, proc.pm2_env?.status, proc.pm2_env?.pm_cwd)) {
                        results.push({ type: 'pm2', label: proc.name, detail: proc.pm2_env?.status || 'PM2', page: 'pm2' });
                    }
                }
            } catch {
                // PM2 indisponible.
            }
        }

        res.json({ success: true, data: results.slice(0, 30) });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/projects - Liste tous les projets avec statut
 */
router.get('/projects', async (req, res) => {
    try {
        const projectsWithStatus = await projects.listProjectsWithStatus();
        res.json({ success: true, data: projectsWithStatus });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/projects/:name - Détails d'un projet
 */
router.get('/projects/:name', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }
        const config = projects.loadProjectConfig(req.params.name);
        const servicesStatus = await services.getAllServicesStatus(req.params.name);
        const scriptPaths = scriptsModule.getScriptsPaths(req.params.name);

        res.json({
            success: true,
            data: {
                ...project,
                config,
                services: servicesStatus,
                scripts: scriptPaths
            }
        });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects - Créer un projet
 */
router.post('/projects', async (req, res) => {
    try {
        const { name, password } = req.body;
        if (!name || !password) {
            return res.status(400).json({ success: false, error: 'Nom et mot de passe requis' });
        }
        if (password.length < 8) {
            return res.status(400).json({ success: false, error: 'Le mot de passe doit contenir au moins 8 caractères' });
        }

        const result = await projects.createProject(name, password);
        scriptsModule.generateScripts(name);

        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/projects/:name - Supprimer un projet
 */
router.delete('/projects/:name', async (req, res) => {
    try {
        const deleteFiles = req.query.deleteFiles === 'true';
        await projects.deleteProject(req.params.name, deleteFiles);
        res.json({ success: true, message: `Projet ${req.params.name} supprimé` });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/projects/:name/rename - Renommer un projet
 */
router.put('/projects/:name/rename', async (req, res) => {
    try {
        const { newName } = req.body;
        if (!newName) {
            return res.status(400).json({ success: false, error: 'Le nouveau nom est requis' });
        }

        await projects.renameProject(req.params.name, newName);
        layout.renameItem('projects', req.params.name, newName);
        layout.renameScope(`services:${req.params.name}`, `services:${newName}`);
        res.json({ 
            success: true, 
            message: `Projet renommé: ${req.params.name} → ${newName}`,
            data: { oldName: req.params.name, newName }
        });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// SERVICES
// ============================================

/**
 * GET /api/projects/:name/services - Liste les services d'un projet
 */
router.get('/projects/:name/services', async (req, res) => {
    try {
        const servicesStatus = await services.getAllServicesStatus(req.params.name);
        res.json({ success: true, data: servicesStatus });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services - Ajouter un service
 */
router.post('/projects/:name/services', (req, res) => {
    try {
        const { name, directory, command, description, setupCommands, buildCommand, runtime, port, devCommand, prodCommand, startMode, forcePort } = req.body;
        if (!name) {
            return res.status(400).json({ success: false, error: 'Nom du service requis' });
        }

        const service = services.addService(req.params.name, {
            name,
            directory: directory || name,
            command,
            description: description || '',
            setupCommands: setupCommands || [],
            buildCommand: buildCommand || '',
            runtime: runtime || 'nodejs',
            port,
            devCommand,
            prodCommand,
            startMode,
            forcePort
        });

        scriptsModule.generateScripts(req.params.name);
        res.json({ success: true, data: service });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/projects/:name/services/:serviceName - Modifier un service
 */
router.put('/projects/:name/services/:serviceName', (req, res) => {
    try {
        const { directory, command, description, setupCommands, buildCommand, runtime, port, devCommand, prodCommand, startMode, forcePort } = req.body;
        const updated = services.updateService(req.params.name, req.params.serviceName, {
            directory,
            command,
            description,
            setupCommands,
            buildCommand,
            runtime,
            port,
            devCommand,
            prodCommand,
            startMode,
            forcePort
        });

        scriptsModule.generateScripts(req.params.name);
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/projects/:name/services/:serviceName - Supprimer un service
 */
router.delete('/projects/:name/services/:serviceName', async (req, res) => {
    try {
        await services.removeService(req.params.name, req.params.serviceName);
        scriptsModule.generateScripts(req.params.name);
        res.json({ success: true, message: 'Service supprimé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// ACTIONS SUR LES SERVICES
// ============================================

/**
 * POST /api/projects/:name/services/detect - Détecte setup, build et démarrage
 */
router.post('/projects/:name/services/detect', (req, res) => {
    try {
        const detected = services.detectServiceCommands(req.params.name, req.body || {});
        res.json({ success: true, data: detected });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/force-port
 */
router.post('/projects/:name/services/:serviceName/force-port', async (req, res) => {
    try {
        const updated = await services.setForcePort(
            req.params.name,
            req.params.serviceName,
            req.body.forcePort,
            req.body.port
        );
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/start-mode
 */
router.post('/projects/:name/services/:serviceName/start-mode', async (req, res) => {
    try {
        const updated = await services.setStartMode(req.params.name, req.params.serviceName, req.body.startMode);
        scriptsModule.generateScripts(req.params.name);
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/start
 */
router.post('/projects/:name/services/:serviceName/start', async (req, res) => {
    try {
        const runSetup = req.body.runSetup !== false;
        await services.startService(req.params.name, req.params.serviceName, runSetup);
        res.json({ success: true, message: 'Service démarré' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/stop
 */
router.post('/projects/:name/services/:serviceName/stop', async (req, res) => {
    try {
        await services.stopService(req.params.name, req.params.serviceName);
        res.json({ success: true, message: 'Service arrêté' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/restart
 */
router.post('/projects/:name/services/:serviceName/restart', async (req, res) => {
    try {
        await services.restartService(req.params.name, req.params.serviceName);
        res.json({ success: true, message: 'Service redémarré' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/projects/:name/services/:serviceName/logs
 */
router.get('/projects/:name/services/:serviceName/logs', async (req, res) => {
    try {
        const lines = parseInt(req.query.lines) || 100;
        const type = String(req.query.type || 'process');
        const logs = await services.getServiceLogs(req.params.name, req.params.serviceName, lines, type);
        res.json({ success: true, data: logs });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/reset-logs - Reset les logs
 */
router.post('/projects/:name/services/:serviceName/reset-logs', async (req, res) => {
    try {
        await services.resetServiceLogs(req.params.name, req.params.serviceName, String(req.body?.type || req.query.type || 'process'));
        res.json({ success: true, message: 'Logs réinitialisés' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/build - Lancer uniquement le build
 */
router.post('/projects/:name/services/:serviceName/build', async (req, res) => {
    try {
        await services.runBuildOnly(req.params.name, req.params.serviceName);
        res.json({ success: true, message: 'Build terminé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/setup - Lancer uniquement le setup
 */
router.post('/projects/:name/services/:serviceName/setup', async (req, res) => {
    try {
        await services.runSetupOnly(req.params.name, req.params.serviceName);
        res.json({ success: true, message: 'Setup exécuté' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/:serviceName/start-only - Lancer uniquement le service (sans setup)
 */
router.post('/projects/:name/services/:serviceName/start-only', async (req, res) => {
    try {
        await services.startService(req.params.name, req.params.serviceName, false);
        res.json({ success: true, message: 'Service démarré (sans setup)' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/start-all
 */
router.post('/projects/:name/services-start-all', async (req, res) => {
    try {
        const runSetup = req.body.runSetup !== false;
        await services.startAllServices(req.params.name, runSetup);
        res.json({ success: true, message: 'Tous les services démarrés' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/services/stop-all
 */
router.post('/projects/:name/services-stop-all', async (req, res) => {
    try {
        await services.stopAllServices(req.params.name);
        res.json({ success: true, message: 'Tous les services arrêtés' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// SFTP
// ============================================

/**
 * POST /api/projects/:name/sftp/change-password
 */
router.post('/projects/:name/sftp/change-password', async (req, res) => {
    try {
        const { password } = req.body;
        if (!password || password.length < 8) {
            return res.status(400).json({ success: false, error: 'Mot de passe minimum 8 caractères' });
        }
        await sftp.changeSftpPassword(req.params.name, password);
        res.json({ success: true, message: 'Mot de passe changé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// SCRIPTS
// ============================================

/**
 * POST /api/projects/:name/regenerate-scripts
 */
router.post('/projects/:name/regenerate-scripts', (req, res) => {
    try {
        scriptsModule.generateScripts(req.params.name);
        res.json({ success: true, message: 'Scripts régénérés' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/regenerate-all-scripts
 */
router.post('/regenerate-all-scripts', (req, res) => {
    try {
        scriptsModule.regenerateAllScripts();
        res.json({ success: true, message: 'Tous les scripts régénérés' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// PM2 GLOBAL
// ============================================

/**
 * GET /api/pm2/status
 */
router.get('/pm2/status', async (req, res) => {
    try {
        const { stdout } = await shell.execCommand('pm2 jlist');
        const processes = JSON.parse(stdout || '[]');
        let byPid = {};
        let children = {};
        try {
            const [rawByPid, processChildren] = await Promise.all([
                shell.getListeningPortsByPid(),
                shell.getProcessChildren()
            ]);
            children = processChildren;
            byPid = shell.enrichListeningPorts(rawByPid, children);
        } catch {
            byPid = {};
            children = {};
        }
        const owners = [];
        for (const project of projects.loadProjects()) {
            const config = projects.loadProjectConfig(project.name);
            for (const service of config.services || []) {
                owners.push({
                    projectName: project.name,
                    serviceName: service.name,
                    pm2Name: service.pm2Name || `${project.name}-${service.name}`,
                    configuredPort: service.port || null,
                    forcePort: !!service.forcePort
                });
            }
        }
        const projectNames = projects.loadProjects().map(project => project.name).sort((a, b) => b.length - a.length);
        const processPorts = portRanges.listProcessPorts();
        const data = (Array.isArray(processes) ? processes : []).map(proc => {
            let listenPorts = shell.portsForPid(proc.pid, byPid, children);
            if (!listenPorts.length && proc.pm2_env?.pm_cwd) {
                listenPorts = shell.portsForDirectory(proc.pm2_env.pm_cwd, byPid, children);
            }
            if (!listenPorts.length && proc.pm2_env?.status === 'online') {
                const envPort = shell.portFromProcessTree(proc.pid, children);
                if (envPort) listenPorts = [envPort];
            }
            if (!listenPorts.length && proc.pm2_env?.status === 'online') {
                const args = Array.isArray(proc.pm2_env?.args) ? proc.pm2_env.args.join(' ') : '';
                listenPorts = shell.portsFromCommand(`${proc.pm2_env?.pm_exec_path || ''} ${args}`);
            }
            const owner = owners.find(item => item.pm2Name === proc.name);
            let projectName = owner?.projectName || null;
            let serviceName = owner?.serviceName || null;
            if (!projectName) {
                const matched = projectNames.find(name => proc.name === name || String(proc.name || '').startsWith(`${name}-`));
                if (matched) {
                    projectName = matched;
                    serviceName = proc.name === matched ? null : String(proc.name).slice(matched.length + 1);
                }
            }
            const definedPort = owner?.configuredPort || processPorts[proc.name] || null;
            const status = proc.pm2_env?.status || 'unknown';
            return {
                ...proc,
                listenPorts,
                projectName,
                serviceName,
                definedPort,
                forcePort: !!owner?.forcePort,
                managedByTwoine: !!owner,
                errored: status === 'errored' || services.isCrashLoop(proc),
                crashLoop: services.isCrashLoop(proc),
                exitCode: proc.pm2_env?.exit_code ?? null,
                unstableRestarts: proc.pm2_env?.unstable_restarts || 0,
                createdAt: proc.pm2_env?.created_at || null,
                script: proc.pm2_env?.pm_exec_path || '',
                args: Array.isArray(proc.pm2_env?.args) ? proc.pm2_env.args.join(' ') : (proc.pm2_env?.args || ''),
                cwd: proc.pm2_env?.pm_cwd || ''
            };
        });
        res.json({ success: true, data });
    } catch (error) {
        res.json({ success: true, data: [] });
    }
});

/**
 * PUT /api/pm2/processes/:name/port
 */
router.put('/pm2/processes/:name/port', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Réservé aux administrateurs' });
        }
        const processName = decodeURIComponent(req.params.name);
        const port = req.body.port;
        let matched = null;
        for (const project of projects.loadProjects()) {
            const config = projects.loadProjectConfig(project.name);
            const service = (config.services || []).find(item => (item.pm2Name || `${project.name}-${item.name}`) === processName);
            if (service) {
                matched = { projectName: project.name, service };
                break;
            }
        }
        const auto = req.body.auto === true || req.body.auto === 'true' || port === null || port === '';
        if (matched) {
            await services.setForcePort(matched.projectName, matched.service.name, !auto, auto ? matched.service.port : port);
            return res.json({ success: true, data: { processName, port: auto ? null : Number(port), forcePort: !auto } });
        }
        const saved = portRanges.setProcessPort(processName, auto ? null : port);
        res.json({ success: true, data: { processName, port: saved, restarted: false } });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/port-ranges
 */
router.get('/port-ranges', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Réservé aux administrateurs' });
        }
        res.json({ success: true, data: portRanges.listPortRanges() });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/port-ranges/:projectName
 */
router.put('/port-ranges/:projectName', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Réservé aux administrateurs' });
        }
        const ranges = portRanges.saveProjectRanges(req.params.projectName, req.body.ranges || []);
        res.json({ success: true, data: ranges });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/port-ranges - Appliquer une plage à tous les projets
 */
router.put('/port-ranges', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Réservé aux administrateurs' });
        }
        const { label, start, end } = req.body || {};
        const saved = [];
        for (const project of projects.loadProjects()) {
            const current = portRanges.getProjectRanges(project.name);
            const already = current.some(range => Number(range.start) === Number(start) && Number(range.end) === Number(end) && String(range.label || '') === String(label || ''));
            const next = already ? current : [...current, { label, start, end }];
            saved.push({ projectName: project.name, ranges: portRanges.saveProjectRanges(project.name, next) });
        }
        res.json({ success: true, data: saved });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// AUTHENTIFICATION
// ============================================

/**
 * POST /api/auth/login - Authentification
 */
router.post('/auth/login', (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) {
            return res.status(400).json({ success: false, error: 'Identifiants requis' });
        }

        const result = users.authenticate(username, password);
        if (!result.success) {
            return res.status(401).json(result);
        }

        res.json(result);
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/auth/verify-password - Vérifier le mot de passe de l'utilisateur connecté
 */
router.post('/auth/verify-password', (req, res) => {
    try {
        const { password } = req.body;
        const currentUser = req.session?.user;

        if (!currentUser) {
            return res.status(401).json({ success: false, error: 'Non authentifié' });
        }

        if (!password) {
            return res.status(400).json({ success: false, error: 'Mot de passe requis' });
        }

        const result = users.authenticate(currentUser.username, password);
        if (!result.success) {
            return res.status(401).json({ success: false, error: 'Mot de passe incorrect' });
        }

        res.json({ success: true });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// GESTION DES UTILISATEURS
// ============================================

/**
 * GET /api/users - Liste tous les utilisateurs
 */
router.get('/users', (req, res) => {
    try {
        const usersList = users.listUsers();
        res.json({ success: true, data: usersList });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/users/:userId - Détails d'un utilisateur
 */
router.get('/users/:userId', (req, res) => {
    try {
        const user = users.getUserById(req.params.userId);
        if (!user) {
            return res.status(404).json({ success: false, error: 'Utilisateur non trouvé' });
        }
        res.json({ success: true, data: user });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/users - Créer un utilisateur
 */
router.post('/users', (req, res) => {
    try {
        const { username, password, role, mustChangePassword, firstName, lastName } = req.body;
        if (!username || !password) {
            return res.status(400).json({ success: false, error: 'Nom d\'utilisateur et mot de passe requis' });
        }

        const user = users.createUser(username, password, role || 'user', !!mustChangePassword, firstName || '', lastName || '');
        res.json({ success: true, data: user });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/users/:userId - Supprimer un utilisateur
 */
router.delete('/users/:userId', (req, res) => {
    try {
        users.deleteUser(req.params.userId);
        res.json({ success: true, message: 'Utilisateur supprimé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/users/:userId - Mettre à jour un utilisateur
 */
router.put('/users/:userId', (req, res) => {
    try {
        const { firstName, lastName, username, mustChangePassword } = req.body;
        const updated = users.updateUser(req.params.userId, { firstName, lastName, username, mustChangePassword });
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/users/:userId/password - Changer le mot de passe
 */
router.put('/users/:userId/password', (req, res) => {
    try {
        const { password } = req.body;
        if (!password) {
            return res.status(400).json({ success: false, error: 'Mot de passe requis' });
        }

        users.changePassword(req.params.userId, password);
        res.json({ success: true, message: 'Mot de passe changé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/users/:userId/role - Changer le rôle
 */
router.put('/users/:userId/role', (req, res) => {
    try {
        const { role } = req.body;
        if (!role) {
            return res.status(400).json({ success: false, error: 'Rôle requis' });
        }

        users.changeUserRole(req.params.userId, role);
        res.json({ success: true, message: 'Rôle modifié' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/users/:userId/projects/:projectName - Associer un projet
 */
router.post('/users/:userId/projects/:projectName', (req, res) => {
    try {
        users.assignProjectToUser(req.params.userId, req.params.projectName);
        res.json({ success: true, message: 'Projet associé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/users/:userId/projects/:projectName - Retirer un projet
 */
router.delete('/users/:userId/projects/:projectName', (req, res) => {
    try {
        users.removeProjectFromUser(req.params.userId, req.params.projectName);
        res.json({ success: true, message: 'Projet retiré' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/users/:userId/projects - Projets d'un utilisateur
 */
router.get('/users/:userId/projects', (req, res) => {
    try {
        const projectsList = users.getUserProjects(req.params.userId);
        res.json({ success: true, data: projectsList });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// GESTION DES FICHIERS SFTP
// ============================================

/**
 * GET /api/projects/:name/files - Liste les fichiers d'un projet
 */
router.get('/projects/:name/files', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const relativePath = req.query.path || '';
        const projectPath = `/var/www/${req.params.name}/sites`;
        const files = await fileManager.listFiles(projectPath, relativePath);
        
        res.json({ success: true, data: files, currentPath: relativePath });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/files/mkdir - Créer un dossier
 */
router.post('/projects/:name/files/mkdir', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const { path: relativePath, name } = req.body;
        if (!name) {
            return res.status(400).json({ success: false, error: 'Nom du dossier requis' });
        }

        const projectPath = `/var/www/${req.params.name}/sites`;
        const result = await fileManager.createDirectory(projectPath, relativePath || '', name);
        
        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/projects/:name/files - Supprimer un fichier ou dossier
 */
router.delete('/projects/:name/files', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const { path: relativePath } = req.query;
        if (!relativePath) {
            return res.status(400).json({ success: false, error: 'Chemin requis' });
        }

        const projectPath = `/var/www/${req.params.name}/sites`;
        const fullTargetPath = `${projectPath}/${relativePath}`.replace(/\/+/g, '/');

        // Sécurité : vérifier que le chemin reste dans le dossier du projet
        if (!fullTargetPath.startsWith(projectPath + '/') || fullTargetPath === projectPath) {
            return res.status(400).json({ success: false, error: 'Chemin invalide' });
        }

        // Arrêter les services PM2 dont le répertoire est dans le chemin à supprimer
        try {
            const projectConfig = projects.loadProjectConfig(req.params.name);
            for (const service of projectConfig.services || []) {
                if (service.directory && service.directory.startsWith(fullTargetPath)) {
                    const pm2Name = service.pm2Name || `${req.params.name}-${service.name}`;
                    try {
                        await shell.pm2Command(`stop ${pm2Name}`);
                        await shell.pm2Command(`delete ${pm2Name}`);
                        logger.info(`Service PM2 arrêté avant suppression: ${pm2Name}`);
                    } catch {
                        // Ignorer si le processus n'existe pas
                    }
                }
            }
        } catch (error) {
            logger.warn(`Impossible de vérifier les services PM2: ${error.message}`);
        }

        await shell.execCommand(`rm -rf "${fullTargetPath}"`);
        
        res.json({ success: true, data: { success: true } });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/files/copy - Copier un fichier ou dossier
 */
router.post('/projects/:name/files/copy', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const { sourcePath, destPath } = req.body;
        if (!sourcePath || !destPath) {
            return res.status(400).json({ success: false, error: 'Chemin source et destination requis' });
        }

        const projectPath = `/var/www/${req.params.name}/sites`;
        const result = await fileManager.copyItem(projectPath, sourcePath, destPath);

        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/projects/:name/files/rename - Renommer un fichier ou dossier
 */
router.put('/projects/:name/files/rename', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const { path: oldPath, newName } = req.body;
        if (!oldPath || !newName) {
            return res.status(400).json({ success: false, error: 'Chemin et nouveau nom requis' });
        }

        const projectPath = `/var/www/${req.params.name}/sites`;
        const result = await fileManager.renameItem(projectPath, oldPath, newName);
        
        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/projects/:name/files/download - Télécharger un fichier
 */
router.get('/projects/:name/files/download', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const { path: relativePath } = req.query;
        if (!relativePath) {
            return res.status(400).json({ success: false, error: 'Chemin requis' });
        }

        const projectPath = `/var/www/${req.params.name}/sites`;
        const fileStream = fileManager.readFile(projectPath, relativePath);
        const fileName = path.basename(relativePath);
        
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        fileStream.pipe(res);
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/projects/:name/files/upload - Upload un ou plusieurs fichiers
 */
router.post('/projects/:name/files/upload', receiveUpload, async (req, res) => {
    const received = Array.isArray(req.files) ? req.files : [];
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        if (received.length === 0) {
            return res.status(400).json({ success: false, error: 'Aucun fichier fourni' });
        }

        const relativePath = req.body.path || '';
        const projectPath = `/var/www/${req.params.name}/sites`;
        await fs.promises.mkdir(projectPath, { recursive: true });

        const uploadedFiles = [];
        const errors = [];

        if (req.body.archive === '1') {
            const archive = received[0];
            try {
                const extracted = await fileManager.extractZipArchive(projectPath, relativePath, archive.path);
                if (extracted === 0 && !req.body.folderName) {
                    throw new Error('Le dossier ne contient aucun fichier');
                }
                uploadedFiles.push(req.body.folderName || archive.originalname);
            } catch (error) {
                errors.push({ file: archive.originalname, error: error.message });
            } finally {
                fs.promises.unlink(archive.path).catch(() => {});
            }
        }

        for (let i = 0; i < received.length && req.body.archive !== '1'; i++) {
            const file = received[i];
            try {
                const fileRelativePath = req.body[`relativePath_${i}`] || file.originalname;
                const targetPath = [relativePath, fileRelativePath].filter(Boolean).join('/');
                await fileManager.saveUploadedFile(projectPath, targetPath, file.path);
                uploadedFiles.push(targetPath);
            } catch (error) {
                errors.push({ file: file.originalname, error: error.message });
            } finally {
                fs.promises.unlink(file.path).catch(() => {});
            }
        }

        if (errors.length > 0 && uploadedFiles.length === 0) {
            return res.status(400).json({
                success: false,
                error: errors[0].error || 'Échec de l\'upload',
                details: errors
            });
        }

        res.json({
            success: true,
            message: `${uploadedFiles.length} fichier(s) uploadé(s)`,
            uploaded: uploadedFiles,
            errors: errors.length > 0 ? errors : undefined
        });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        if (!res.headersSent) {
            res.status(400).json({ success: false, error: error.message });
        }
    }
});

/**
 * GET /api/projects/:name/files/info - Informations sur un fichier
 */
router.get('/projects/:name/files/info', async (req, res) => {
    try {
        const project = projects.getProject(req.params.name);
        if (!project) {
            return res.status(404).json({ success: false, error: 'Projet non trouvé' });
        }

        const { path: relativePath } = req.query;
        if (!relativePath) {
            return res.status(400).json({ success: false, error: 'Chemin requis' });
        }

        const projectPath = `/var/www/${req.params.name}/sites`;
        const info = await fileManager.getFileInfo(projectPath, relativePath);
        
        res.json({ success: true, data: info });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// BASES DE DONNÉES
// ============================================

/**
 * GET /api/databases - Liste toutes les bases de données
 */
router.get('/databases', async (req, res) => {
    try {
        const { projectName } = req.query;
        const allDatabases = await databases.listDatabasesWithDiscovery(projectName || null);
        res.json({ success: true, data: allDatabases });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/databases/:id - Détails d'une base de données
 */
router.get('/databases/:id', async (req, res) => {
    try {
        let database = databases.getDatabaseById(req.params.id);
        if (!database && String(req.params.id).startsWith('scan_')) {
            await databases.discoverServerDatabases();
            database = databases.getDatabaseById(req.params.id);
        }
        if (!database) {
            return res.status(404).json({ success: false, error: 'Base de données non trouvée' });
        }
        res.json({ success: true, data: database });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/mysql - Créer une base de données MySQL
 */
router.post('/databases/mysql', async (req, res) => {
    try {
        const { name, host, port, username, password, projectName } = req.body;
        if (!name || !host || !username || !password) {
            return res.status(400).json({ success: false, error: 'Tous les champs sont requis' });
        }

        const database = await databases.createMySQLDatabase({
            name, host, port, username, password, projectName
        });

        res.json({ success: true, data: database });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/mongodb - Créer une base de données MongoDB
 */
router.post('/databases/mongodb', async (req, res) => {
    try {
        const { name, host, port, username, password, authDatabase, projectName } = req.body;
        if (!name || !host) {
            return res.status(400).json({ success: false, error: 'Le nom et l\'hôte sont requis' });
        }

        const database = await databases.createMongoDatabase({
            name, host, port, username, password, authDatabase, projectName
        });

        res.json({ success: true, data: database });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/postgresql - Créer une base de données PostgreSQL
 */
router.post('/databases/postgresql', async (req, res) => {
    try {
        const { name, host, port, username, password, projectName, autoCreate } = req.body;
        if (!name || !host || !username || !password) {
            return res.status(400).json({ success: false, error: 'Tous les champs sont requis' });
        }

        // Si autoCreate est activé et que c'est localhost, créer l'utilisateur et la base
        if (autoCreate && (host === 'localhost' || host === '127.0.0.1')) {
            try {
                await databases.autoCreatePostgreSQLDatabase(name, username, password);
                logger.info(`Utilisateur et base PostgreSQL créés automatiquement: ${name}`);
            } catch (error) {
                logger.warn(`Impossible de créer automatiquement la base: ${error.message}`);
                // Continue quand même pour enregistrer la configuration
            }
        }

        const database = await databases.createPostgreSQLDatabase({
            name, host, port, username, password, projectName
        });

        res.json({ success: true, data: database });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/databases/:id - Mettre à jour une base de données
 */
router.put('/databases/:id', async (req, res) => {
    try {
        const updates = req.body;
        if (String(req.params.id).startsWith('scan_') && !databases.getDatabaseById(req.params.id)) {
            await databases.discoverServerDatabases();
        }
        const updated = databases.updateDatabase(req.params.id, updates);
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/databases/:id - Supprimer une base de données
 */
router.delete('/databases/:id', async (req, res) => {
    try {
        await databases.deleteDatabase(req.params.id);
        res.json({ success: true, message: 'Base de données supprimée' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/:id/assign - Assigner une BDD à un projet
 */
router.post('/databases/:id/assign', async (req, res) => {
    try {
        const { projectName } = req.body;
        if (!projectName) {
            return res.status(400).json({ success: false, error: 'Nom du projet requis' });
        }

        if (String(req.params.id).startsWith('scan_') && !databases.getDatabaseById(req.params.id)) {
            await databases.discoverServerDatabases();
        }
        const updated = databases.assignDatabaseToProject(req.params.id, projectName);
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/:id/unassign - Retirer l'assignation d'une BDD
 */
router.post('/databases/:id/unassign', async (req, res) => {
    try {
        const updated = databases.unassignDatabaseFromProject(req.params.id);
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/databases/:id/connection-string - Obtenir la chaîne de connexion
 */
router.get('/databases/:id/connection-string', async (req, res) => {
    try {
        const connectionString = databases.getConnectionString(req.params.id);
        res.json({ success: true, data: { connectionString } });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/test-mysql - Tester une connexion MySQL
 */
router.post('/databases/test-mysql', async (req, res) => {
    try {
        const result = await databases.testMySQLConnection(req.body);
        res.json({ success: result, message: result ? 'Connexion réussie' : 'Connexion échouée' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/test-mongodb - Tester une connexion MongoDB
 */
router.post('/databases/test-mongodb', async (req, res) => {
    try {
        const result = await databases.testMongoConnection(req.body);
        res.json({ success: result, message: result ? 'Connexion réussie' : 'Connexion échouée' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/test-postgresql - Tester une connexion PostgreSQL
 */
router.post('/databases/test-postgresql', async (req, res) => {
    try {
        const result = await databases.testPostgreSQLConnection(req.body);
        res.json({ success: result, message: result ? 'Connexion réussie' : 'Connexion échouée' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// ÉDITEUR DE BASE DE DONNÉES
// ============================================

/**
 * POST /api/databases/:id/query - Exécuter une requête SQL (MySQL ou PostgreSQL)
 */
router.post('/databases/:id/query', async (req, res) => {
    try {
        const { query, params } = req.body;
        if (!query) {
            return res.status(400).json({ success: false, error: 'Requête SQL requise' });
        }

        const database = databases.getDatabaseById(req.params.id);
        if (!database) {
            return res.status(404).json({ success: false, error: 'Base de données non trouvée' });
        }

        let result;
        if (database.type === 'mysql') {
            result = await databases.executeMySQLQuery(req.params.id, query);
        } else if (database.type === 'postgresql') {
            result = await databases.executePostgreSQLQuery(req.params.id, query, params || []);
        } else {
            return res.status(400).json({ success: false, error: 'Type de base de données non supporté pour cette opération' });
        }

        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/databases/:id/tables - Liste les tables (MySQL ou PostgreSQL)
 */
router.get('/databases/:id/tables', async (req, res) => {
    try {
        const database = databases.getDatabaseById(req.params.id);
        if (!database) {
            return res.status(404).json({ success: false, error: 'Base de données non trouvée' });
        }

        let tables;
        if (database.type === 'mysql') {
            tables = await databases.getMySQLTables(req.params.id);
        } else if (database.type === 'postgresql') {
            tables = await databases.getPostgreSQLTables(req.params.id);
        } else {
            return res.status(400).json({ success: false, error: 'Type de base de données non supporté pour cette opération' });
        }

        res.json({ success: true, data: tables });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/databases/:id/tables/:tableName/structure - Structure d'une table (MySQL ou PostgreSQL)
 */
router.get('/databases/:id/tables/:tableName/structure', async (req, res) => {
    try {
        const database = databases.getDatabaseById(req.params.id);
        if (!database) {
            return res.status(404).json({ success: false, error: 'Base de données non trouvée' });
        }

        let structure;
        if (database.type === 'mysql') {
            structure = await databases.getMySQLTableStructure(req.params.id, req.params.tableName);
        } else if (database.type === 'postgresql') {
            structure = await databases.getPostgreSQLTableStructure(req.params.id, req.params.tableName);
        } else {
            return res.status(400).json({ success: false, error: 'Type de base de données non supporté pour cette opération' });
        }

        res.json({ success: true, data: structure });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/databases/:id/tables/:tableName/data - Données d'une table (MySQL ou PostgreSQL)
 */
router.get('/databases/:id/tables/:tableName/data', async (req, res) => {
    try {
        const database = databases.getDatabaseById(req.params.id);
        if (!database) {
            return res.status(404).json({ success: false, error: 'Base de données non trouvée' });
        }

        const limit = parseInt(req.query.limit) || 100;
        const offset = parseInt(req.query.offset) || 0;
        
        let data;
        if (database.type === 'mysql') {
            data = await databases.getMySQLTableData(req.params.id, req.params.tableName, limit, offset);
        } else if (database.type === 'postgresql') {
            data = await databases.getPostgreSQLTableData(req.params.id, req.params.tableName, limit, offset);
        } else {
            return res.status(400).json({ success: false, error: 'Type de base de données non supporté pour cette opération' });
        }

        res.json({ success: true, data });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/databases/:id/collections - Liste les collections MongoDB
 */
router.get('/databases/:id/collections', async (req, res) => {
    try {
        const collections = await databases.getMongoCollections(req.params.id);
        res.json({ success: true, data: collections });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/:id/collections/:collectionName/query - Requête MongoDB
 */
router.post('/databases/:id/collections/:collectionName/query', async (req, res) => {
    try {
        const { operation, query, options } = req.body;
        if (!operation) {
            return res.status(400).json({ success: false, error: 'Opération requise' });
        }

        const result = await databases.executeMongoOperation(
            req.params.id,
            req.params.collectionName,
            operation,
            query || {},
            options || {}
        );
        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/databases/:id/import-bson - Importer un fichier BSON dans MongoDB
 */
router.post('/databases/:id/import-bson', upload.single('bsonFile'), async (req, res) => {
    try {
        const database = databases.getDatabaseById(req.params.id);
        if (!database) {
            return res.status(404).json({ success: false, error: 'Base de données non trouvée' });
        }

        if (database.type !== 'mongodb') {
            return res.status(400).json({ success: false, error: 'Cette fonctionnalité est uniquement disponible pour MongoDB' });
        }

        if (!req.file) {
            return res.status(400).json({ success: false, error: 'Aucun fichier BSON fourni' });
        }

        const { collection } = req.body;
        if (!collection) {
            return res.status(400).json({ success: false, error: 'Nom de la collection requis' });
        }

        const fs = await import('fs');
        const bsonBuffer = fs.readFileSync(req.file.path);
        
        const result = await databases.importBSONToMongo(req.params.id, collection, bsonBuffer);
        
        // Supprimer le fichier temporaire
        fs.unlinkSync(req.file.path);
        
        res.json({ 
            success: true, 
            message: `${result.insertedCount} document(s) importé(s) avec succès`,
            data: result 
        });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        // Nettoyer le fichier temporaire en cas d'erreur
        if (req.file) {
            try {
                const fs = await import('fs');
                fs.unlinkSync(req.file.path);
            } catch {}
        }
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// MODÈLES IA (ADMIN UNIQUEMENT)
// ============================================

/**
 * GET /api/admin/ai-models - Liste les modèles IA installés
 */
router.get('/admin/ai-models', async (req, res) => {
    try {
        const models = await aiModels.listInstalledModels();
        res.json({ success: true, data: models });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/admin/ai-models/available - Liste les modèles disponibles
 */
router.get('/admin/ai-models/available', async (req, res) => {
    try {
        const models = await aiModels.getAvailableModels();
        res.json({ success: true, data: models });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/admin/ai-models/status - Vérifie le statut d'Ollama
 */
router.get('/admin/ai-models/status', async (req, res) => {
    try {
        const isRunning = await aiModels.checkOllamaStatus();
        res.json({ success: true, data: { running: isRunning } });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/admin/ai-models/:modelName - Détails d'un modèle
 */
router.get('/admin/ai-models/:modelName', async (req, res) => {
    try {
        const details = await aiModels.getModelDetails(req.params.modelName);
        res.json({ success: true, data: details });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/admin/ai-models/install - Installer un modèle
 */
router.post('/admin/ai-models/install', async (req, res) => {
    try {
        const { modelName } = req.body;
        if (!modelName) {
            return res.status(400).json({ success: false, error: 'Nom du modèle requis' });
        }

        const result = await aiModels.installModel(modelName);
        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/admin/ai-models/chat - Chat avec un modèle (admin uniquement)
 */
router.post('/admin/ai-models/chat', async (req, res) => {
    try {
        const { model, messages, stream } = req.body;
        
        if (!model || !messages) {
            return res.status(400).json({ success: false, error: 'Modèle et messages requis' });
        }

        const ollamaRequest = { model, messages, stream: stream || false };

        const ollamaOptions = {
            hostname: 'localhost',
            port: 11434,
            path: '/api/chat',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            }
        };

        const proxyReq = http.request(ollamaOptions, (proxyRes) => {
            res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'application/json');
            proxyRes.pipe(res);
        });

        proxyReq.on('error', (error) => {
            logger.error(`Erreur proxy Ollama: ${error.message}`);
            res.status(500).json({ success: false, error: 'Erreur de communication avec Ollama' });
        });

        proxyReq.write(JSON.stringify(ollamaRequest));
        proxyReq.end();

    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/admin/ai-models/:modelName - Supprimer un modèle
 */
router.delete('/admin/ai-models/:modelName', async (req, res) => {
    try {
        const result = await aiModels.deleteModel(req.params.modelName);
        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// CLÉS API
// ============================================

/**
 * GET /api/api-keys - Liste les clés API
 * Admin: toutes les clés
 * User: seulement les clés de leurs projets
 */
router.get('/api-keys', async (req, res) => {
    try {
        const { projectName } = req.query;
        const keys = apiKeys.getAllApiKeys(projectName || null);
        
        // Masquer la valeur complète de la clé (sauf les 8 derniers caractères)
        const sanitizedKeys = keys.map(key => ({
            ...key,
            key: `${key.key.substring(0, 8)}...${key.key.substring(key.key.length - 8)}`
        }));
        
        res.json({ success: true, data: sanitizedKeys });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/api-keys/:id - Détails d'une clé API
 */
router.get('/api-keys/:id', async (req, res) => {
    try {
        const key = apiKeys.getApiKeyById(req.params.id);
        if (!key) {
            return res.status(404).json({ success: false, error: 'Clé API non trouvée' });
        }

        // Masquer la valeur complète de la clé
        const sanitizedKey = {
            ...key,
            key: `${key.key.substring(0, 8)}...${key.key.substring(key.key.length - 8)}`
        };

        res.json({ success: true, data: sanitizedKey });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/api-keys - Créer une clé API
 */
router.post('/api-keys', async (req, res) => {
    try {
        const { name, modelName, projects, requestsPerMinute, createdBy } = req.body;
        
        if (!name || !modelName) {
            return res.status(400).json({ success: false, error: 'Nom et modèle requis' });
        }

        const key = apiKeys.createApiKey({
            name,
            modelName,
            projects: projects || [],
            requestsPerMinute: requestsPerMinute || 10,
            createdBy: createdBy || 'admin'
        });

        res.json({ success: true, data: key });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/api-keys/:id - Mettre à jour une clé API
 */
router.put('/api-keys/:id', async (req, res) => {
    try {
        const updates = req.body;
        const updated = apiKeys.updateApiKey(req.params.id, updates);

        // Masquer la valeur complète de la clé
        const sanitizedKey = {
            ...updated,
            key: `${updated.key.substring(0, 8)}...${updated.key.substring(updated.key.length - 8)}`
        };

        res.json({ success: true, data: sanitizedKey });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/api-keys/:id - Supprimer une clé API
 */
router.delete('/api-keys/:id', async (req, res) => {
    try {
        apiKeys.deleteApiKey(req.params.id);
        res.json({ success: true, message: 'Clé API supprimée' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/api-keys/:id/regenerate - Régénérer une clé API
 */
router.post('/api-keys/:id/regenerate', async (req, res) => {
    try {
        const key = apiKeys.regenerateApiKey(req.params.id);
        res.json({ success: true, data: key });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/api-keys/:id/usage - Historique d'utilisation
 */
router.get('/api-keys/:id/usage', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100;
        const usage = apiKeys.getUsageHistory(req.params.id, limit);
        res.json({ success: true, data: usage });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// PROXY IA (AUTHENTIFICATION PAR CLÉ API)
// ============================================

/**
 * POST /api/ai/chat - Proxy vers Ollama avec authentification
 */
router.post('/ai/chat', async (req, res) => {
    try {
        const apiKey = req.headers['x-api-key'] || req.headers['authorization']?.replace('Bearer ', '');
        
        if (!apiKey) {
            return res.status(401).json({ success: false, error: 'Clé API requise' });
        }

        const keyData = apiKeys.getApiKeyByValue(apiKey);
        
        if (!keyData) {
            return res.status(401).json({ success: false, error: 'Clé API invalide' });
        }

        if (keyData.status !== 'active') {
            return res.status(403).json({ success: false, error: 'Clé API désactivée' });
        }

        // Vérifier le rate limit
        if (!apiKeys.checkRateLimit(apiKey)) {
            return res.status(429).json({ 
                success: false, 
                error: `Limite de ${keyData.limits.requestsPerMinute} requêtes par minute atteinte` 
            });
        }

        const { messages, stream } = req.body;

        if (!messages || !Array.isArray(messages)) {
            return res.status(400).json({ success: false, error: 'Messages requis' });
        }

        // Préparer la requête pour Ollama
        const ollamaRequest = {
            model: keyData.modelName,
            messages: messages,
            stream: stream || false
        };

        // Proxy vers Ollama
        const ollamaOptions = {
            hostname: 'localhost',
            port: 11434,
            path: '/api/chat',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            }
        };

        const proxyReq = http.request(ollamaOptions, (proxyRes) => {
            let responseData = '';
            
            res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'application/json');
            
            proxyRes.on('data', (chunk) => {
                responseData += chunk.toString();
                res.write(chunk);
            });

            proxyRes.on('end', () => {
                res.end();
                
                // Enregistrer l'utilisation avec requête et réponse complètes
                try {
                    const parsedResponse = JSON.parse(responseData);
                    apiKeys.recordUsage(apiKey, {
                        endpoint: '/api/ai/chat',
                        model: keyData.modelName,
                        request: {
                            messages: messages,
                            stream: stream || false
                        },
                        response: parsedResponse,
                        messagesCount: messages.length
                    });
                } catch (e) {
                    // Si parsing échoue, enregistrer quand même
                    apiKeys.recordUsage(apiKey, {
                        endpoint: '/api/ai/chat',
                        model: keyData.modelName,
                        request: {
                            messages: messages,
                            stream: stream || false
                        },
                        messagesCount: messages.length
                    });
                }
            });
        });

        proxyReq.on('error', (error) => {
            logger.error(`Erreur proxy Ollama: ${error.message}`);
            res.status(500).json({ success: false, error: 'Erreur de communication avec Ollama' });
        });

        proxyReq.write(JSON.stringify(ollamaRequest));
        proxyReq.end();

    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/ai/generate - Génération de texte simple
 */
router.post('/ai/generate', async (req, res) => {
    try {
        const apiKey = req.headers['x-api-key'] || req.headers['authorization']?.replace('Bearer ', '');
        
        if (!apiKey) {
            return res.status(401).json({ success: false, error: 'Clé API requise' });
        }

        const keyData = apiKeys.getApiKeyByValue(apiKey);
        
        if (!keyData) {
            return res.status(401).json({ success: false, error: 'Clé API invalide' });
        }

        if (keyData.status !== 'active') {
            return res.status(403).json({ success: false, error: 'Clé API désactivée' });
        }

        // Vérifier le rate limit
        if (!apiKeys.checkRateLimit(apiKey)) {
            return res.status(429).json({ 
                success: false, 
                error: `Limite de ${keyData.limits.requestsPerMinute} requêtes par minute atteinte` 
            });
        }

        const { prompt, stream } = req.body;

        if (!prompt) {
            return res.status(400).json({ success: false, error: 'Prompt requis' });
        }

        // Préparer la requête pour Ollama
        const ollamaRequest = {
            model: keyData.modelName,
            prompt: prompt,
            stream: stream || false
        };

        // Proxy vers Ollama et enregistrer l'utilisation
        const ollamaOptions2 = {
            hostname: 'localhost',
            port: 11434,
            path: '/api/generate',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            }
        };

        const proxyReq2 = http.request(ollamaOptions2, (proxyRes) => {
            let responseData = '';
            
            res.setHeader('Content-Type', proxyRes.headers['content-type'] || 'application/json');
            
            proxyRes.on('data', (chunk) => {
                responseData += chunk.toString();
                res.write(chunk);
            });

            proxyRes.on('end', () => {
                res.end();
                
                // Enregistrer l'utilisation avec requête et réponse complètes
                try {
                    const parsedResponse = JSON.parse(responseData);
                    apiKeys.recordUsage(apiKey, {
                        endpoint: '/api/ai/generate',
                        model: keyData.modelName,
                        request: {
                            prompt: prompt,
                            stream: stream || false
                        },
                        response: parsedResponse
                    });
                } catch (e) {
                    apiKeys.recordUsage(apiKey, {
                        endpoint: '/api/ai/generate',
                        model: keyData.modelName,
                        request: {
                            prompt: prompt,
                            stream: stream || false
                        }
                    });
                }
            });
        });

        proxyReq2.on('error', (error) => {
            logger.error(`Erreur proxy Ollama: ${error.message}`);
            res.status(500).json({ success: false, error: 'Erreur de communication avec Ollama' });
        });

        proxyReq2.write(JSON.stringify(ollamaRequest));
        proxyReq2.end();

    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// IMPORT/EXPORT
// ============================================

/**
 * POST /api/export - Exporter les données sélectionnées avec fichiers et données de BDD
 */
router.post('/export', async (req, res) => {
    try {
        // Augmenter le timeout à 10 minutes pour les gros exports
        req.setTimeout(600000);
        res.setTimeout(600000);

        const { projects: exportProjects, databases: exportDatabases, apiKeys: exportApiKeys, users: exportUsers, includeProjectFiles, nginxConfigs: exportNginxConfigs, sslCertificates: exportSslCertificates } = req.body;
        const exportData = {};

        // Exporter les projets avec leurs fichiers
        if (exportProjects) {
            const projectsList = await projects.listProjectsWithStatus();
            exportData.projects = [];
            
            for (const project of projectsList) {
                logger.info(`Export: Traitement du projet ${project.name}...`);
                const config = projects.loadProjectConfig(project.name);
                const projectData = {
                    name: project.name,
                    sftpUser: project.sftpUser,
                    createdAt: project.createdAt,
                    config: config,
                    files: null,
                    filesSkipped: false
                };

                // Lire les fichiers du projet (sites/) seulement si demandé
                if (includeProjectFiles) {
                    try {
                        const projectPath = `/var/www/${project.name}/sites`;
                        if (fs.existsSync(projectPath)) {
                            // Vérifier la taille du dossier avant compression
                            const { execSync } = await import('child_process');
                            const sizeOutput = execSync(`du -sb ${projectPath} 2>/dev/null || echo "0"`, { encoding: 'utf8' });
                            const sizeBytes = parseInt(sizeOutput.split('\t')[0]) || 0;
                            const sizeMB = sizeBytes / (1024 * 1024);
                            
                            logger.info(`Export: Taille du projet ${project.name}: ${sizeMB.toFixed(2)} MB`);
                            
                            // Limiter à 100MB par projet pour éviter les timeouts
                            if (sizeMB > 100) {
                                logger.warn(`Export: Projet ${project.name} trop volumineux (${sizeMB.toFixed(2)} MB), fichiers ignorés`);
                                projectData.filesSkipped = true;
                                projectData.filesSkippedReason = `Projet trop volumineux (${sizeMB.toFixed(2)} MB > 100 MB)`;
                            } else {
                                // Créer une archive tar.gz en base64
                                const archivePath = `/tmp/twoine-export-${project.name}-${Date.now()}.tar.gz`;
                                logger.info(`Export: Compression du projet ${project.name}...`);
                                execSync(`tar -czf ${archivePath} -C ${projectPath} .`, { timeout: 120000 }); // 2 min max par archive
                                const archiveBuffer = fs.readFileSync(archivePath);
                                projectData.files = archiveBuffer.toString('base64');
                                fs.unlinkSync(archivePath); // Nettoyer
                                logger.info(`Export: Projet ${project.name} compressé avec succès`);
                            }
                        }
                    } catch (error) {
                        logger.error(`Erreur export fichiers projet ${project.name}: ${error.message}`);
                        projectData.filesSkipped = true;
                        projectData.filesSkippedReason = error.message;
                    }
                } else {
                    logger.info(`Export: Fichiers du projet ${project.name} ignorés (includeProjectFiles=false)`);
                }

                exportData.projects.push(projectData);
            }
        }

        // Exporter les bases de données avec leurs données
        if (exportDatabases) {
            const allDatabases = databases.getAllDatabases();
            exportData.databases = [];

            for (const db of allDatabases) {
                logger.info(`Export: Traitement de la base de données ${db.name} (${db.type})...`);
                
                const dbData = {
                    id: db.id,
                    name: db.name,
                    type: db.type,
                    config: null,
                    assignedProjects: db.assignedProjects || [],
                    data: null
                };

                // Construire l'objet config selon le type de BDD
                if (db.type === 'mysql') {
                    dbData.config = {
                        host: db.host,
                        port: db.port,
                        user: db.username,
                        password: db.password,
                        database: db.name
                    };
                } else if (db.type === 'mongodb') {
                    // Construire l'URI MongoDB
                    const auth = db.username && db.password 
                        ? `${db.username}:${encodeURIComponent(db.password)}@` 
                        : '';
                    const authDb = db.authDatabase ? `?authSource=${db.authDatabase}` : '';
                    dbData.config = {
                        uri: `mongodb://${auth}${db.host}:${db.port}/${db.name}${authDb}`,
                        host: db.host,
                        port: db.port,
                        username: db.username,
                        password: db.password,
                        authDatabase: db.authDatabase
                    };
                } else if (db.type === 'postgresql') {
                    dbData.config = {
                        host: db.host,
                        port: db.port,
                        user: db.username,
                        password: db.password,
                        database: db.name
                    };
                }

                // Exporter les données selon le type
                try {
                    if (db.type === 'mysql' && db.host) {
                        logger.info(`Export: Connexion à MySQL ${db.name}...`);
                        const connection = await mysql.createConnection({
                            host: db.host,
                            port: db.port,
                            user: db.username,
                            password: db.password,
                            database: db.name
                        });

                        // Obtenir toutes les tables
                        const [tables] = await connection.query('SHOW TABLES');
                        const tableData = {};

                        for (const tableRow of tables) {
                            const tableName = Object.values(tableRow)[0];
                            logger.info(`Export: Lecture de la table ${tableName}...`);
                            const [rows] = await connection.query(`SELECT * FROM \`${tableName}\``);
                            tableData[tableName] = rows;
                        }

                        dbData.data = tableData;
                        await connection.end();
                        logger.success(`Export: Base MySQL ${db.name} exportée (${Object.keys(tableData).length} tables)`);
                    } else if (db.type === 'mongodb' && db.host) {
                        logger.info(`Export: Connexion à MongoDB ${db.name}...`);
                        const auth = db.username && db.password 
                            ? `${db.username}:${encodeURIComponent(db.password)}@` 
                            : '';
                        const authDb = db.authDatabase ? `?authSource=${db.authDatabase}` : '';
                        const uri = `mongodb://${auth}${db.host}:${db.port}/${db.name}${authDb}`;
                        
                        const client = new MongoClient(uri);
                        await client.connect();
                        const database = client.db(db.name);
                        const collections = await database.listCollections().toArray();
                        const collectionData = {};

                        for (const coll of collections) {
                            logger.info(`Export: Lecture de la collection ${coll.name}...`);
                            const data = await database.collection(coll.name).find({}).toArray();
                            collectionData[coll.name] = data;
                        }

                        dbData.data = collectionData;
                        await client.close();
                        logger.success(`Export: Base MongoDB ${db.name} exportée (${Object.keys(collectionData).length} collections)`);
                    } else if (db.type === 'postgresql' && db.host) {
                        logger.info(`Export: Connexion à PostgreSQL ${db.name}...`);
                        const pool = new Pool({
                            host: db.host,
                            port: db.port,
                            user: db.username,
                            password: db.password,
                            database: db.name
                        });

                        // Obtenir toutes les tables
                        const tablesResult = await pool.query(`
                            SELECT table_name 
                            FROM information_schema.tables 
                            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
                        `);
                        const tableData = {};

                        for (const row of tablesResult.rows) {
                            const tableName = row.table_name;
                            logger.info(`Export: Lecture de la table ${tableName}...`);
                            const dataResult = await pool.query(`SELECT * FROM "${tableName}"`);
                            tableData[tableName] = dataResult.rows;
                        }

                        dbData.data = tableData;
                        await pool.end();
                        logger.success(`Export: Base PostgreSQL ${db.name} exportée (${Object.keys(tableData).length} tables)`);
                    }
                } catch (error) {
                    logger.error(`Erreur export données BDD ${db.name}: ${error.message}`);
                    dbData.dataError = error.message;
                }

                exportData.databases.push(dbData);
            }
        }

        // Exporter les clés API
        if (exportApiKeys) {
            const allKeys = apiKeys.getAllApiKeys();
            exportData.apiKeys = allKeys;
        }

        // Exporter les utilisateurs (admin seulement)
        if (exportUsers) {
            const allUsers = users.listUsers();
            exportData.users = allUsers;
        }

        // Exporter les configurations Nginx
        if (exportNginxConfigs) {
            const nginxConfigList = nginx.listNginxConfigs();
            exportData.nginxConfigs = [];
            
            for (const config of nginxConfigList) {
                const configData = {
                    ...config,
                    content: null
                };
                
                // Lire le contenu du fichier de configuration
                try {
                    const configPath = `/etc/nginx/sites-available/${config.fileName}`;
                    if (fs.existsSync(configPath)) {
                        configData.content = fs.readFileSync(configPath, 'utf8');
                    }
                } catch (error) {
                    logger.error(`Erreur lecture config Nginx ${config.domain}: ${error.message}`);
                    configData.contentError = error.message;
                }
                
                exportData.nginxConfigs.push(configData);
            }
            logger.success(`Export: ${nginxConfigList.length} configurations Nginx exportées`);
        }

        // Exporter les certificats SSL
        if (exportSslCertificates) {
            const sslCerts = ssl.getAllCertificates();
            exportData.sslCertificates = [];
            
            for (const cert of sslCerts) {
                const certData = {
                    ...cert,
                    certContent: null,
                    keyContent: null
                };
                
                // Lire le contenu du certificat et de la clé
                try {
                    if (cert.certPath && fs.existsSync(cert.certPath)) {
                        certData.certContent = fs.readFileSync(cert.certPath, 'utf8');
                    }
                    if (cert.keyPath && fs.existsSync(cert.keyPath)) {
                        certData.keyContent = fs.readFileSync(cert.keyPath, 'utf8');
                    }
                } catch (error) {
                    logger.error(`Erreur lecture certificat SSL ${cert.domain}: ${error.message}`);
                    certData.readError = error.message;
                }
                
                exportData.sslCertificates.push(certData);
            }
            logger.success(`Export: ${sslCerts.length} certificats SSL exportés`);
        }

        res.json({ success: true, data: exportData });
    } catch (error) {
        logger.error(`API Export: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/import - Importer des données depuis un export
 */
router.post('/import', async (req, res) => {
    try {
        const importData = req.body;
        const results = {
            projects: { success: 0, failed: 0, errors: [] },
            databases: { success: 0, failed: 0, errors: [] },
            apiKeys: { success: 0, failed: 0, errors: [] },
            users: { success: 0, failed: 0, errors: [] },
            nginxConfigs: { success: 0, failed: 0, errors: [] },
            sslCertificates: { success: 0, failed: 0, errors: [] }
        };

        // Importer les projets
        if (importData.projects && Array.isArray(importData.projects)) {
            for (const project of importData.projects) {
                try {
                    // Vérifier si le projet existe déjà
                    if (!projects.projectExists(project.name)) {
                        // Créer le projet avec un mot de passe par défaut (l'utilisateur devra le changer)
                        const defaultPassword = 'changeme123';
                        await projects.createProject(project.name, defaultPassword);
                        scriptsModule.generateScripts(project.name);
                        
                        // Importer les services si présents
                        if (project.config && project.config.services) {
                            for (const service of project.config.services) {
                                try {
                                    services.addService(project.name, service);
                                } catch (e) {
                                    logger.error(`Erreur import service ${service.name}: ${e.message}`);
                                }
                            }
                            scriptsModule.generateScripts(project.name);
                        }
                        
                        // Restaurer les fichiers si présents
                        if (project.files) {
                            try {
                                const projectPath = `/var/www/${project.name}/sites`;
                                const archivePath = `/tmp/twoine-import-${project.name}-${Date.now()}.tar.gz`;
                                
                                // Décoder le base64 et écrire l'archive
                                const archiveBuffer = Buffer.from(project.files, 'base64');
                                fs.writeFileSync(archivePath, archiveBuffer);
                                
                                // Extraire l'archive
                                const { execSync } = await import('child_process');
                                execSync(`tar -xzf ${archivePath} -C ${projectPath}`);
                                
                                // Nettoyer
                                fs.unlinkSync(archivePath);
                                
                                // Changer les permissions
                                execSync(`chown -R sftp_${project.name}:sftp_${project.name} ${projectPath}`);
                            } catch (error) {
                                logger.error(`Erreur import fichiers projet ${project.name}: ${error.message}`);
                            }
                        }
                        
                        results.projects.success++;
                    } else {
                        results.projects.failed++;
                        results.projects.errors.push(`Projet "${project.name}" existe déjà`);
                    }
                } catch (error) {
                    results.projects.failed++;
                    results.projects.errors.push(`${project.name}: ${error.message}`);
                }
            }
        }

        // Importer les bases de données
        if (importData.databases && Array.isArray(importData.databases)) {
            for (const db of importData.databases) {
                try {
                    // Vérifier si la base existe déjà
                    const existing = databases.getDatabaseById(db.id);
                    if (!existing) {
                        // Créer la base de données selon le type
                        let newDb;
                        if (db.type === 'mysql' && db.config) {
                            newDb = await databases.createMySQLDatabase({
                                name: db.name,
                                host: db.config.host,
                                port: db.config.port,
                                username: db.config.user,
                                password: db.config.password,
                                projectName: null
                            });
                        } else if (db.type === 'mongodb' && db.config) {
                            newDb = await databases.createMongoDatabase({
                                name: db.name,
                                host: db.config.host,
                                port: db.config.port,
                                username: db.config.username || '',
                                password: db.config.password || '',
                                authDatabase: db.config.authDatabase || 'admin',
                                projectName: null
                            });
                        } else if (db.type === 'postgresql' && db.config) {
                            newDb = await databases.createPostgreSQLDatabase({
                                name: db.name,
                                host: db.config.host,
                                port: db.config.port,
                                username: db.config.user,
                                password: db.config.password,
                                projectName: null
                            });
                        }
                        
                        // Restaurer les données si présentes
                        if (db.data) {
                            try {
                                if (db.type === 'mysql') {
                                    const connection = await mysql.createConnection({
                                        host: db.config.host,
                                        port: db.config.port,
                                        user: db.config.user,
                                        password: db.config.password,
                                        database: db.config.database
                                    });

                                    for (const [tableName, rows] of Object.entries(db.data)) {
                                        if (rows.length > 0) {
                                            const columns = Object.keys(rows[0]);
                                            const placeholders = columns.map(() => '?').join(',');
                                            const insertQuery = `INSERT INTO \`${tableName}\` (${columns.map(c => `\`${c}\``).join(',')}) VALUES (${placeholders})`;
                                            
                                            for (const row of rows) {
                                                const values = columns.map(col => row[col]);
                                                await connection.query(insertQuery, values);
                                            }
                                        }
                                    }

                                    await connection.end();
                                } else if (db.type === 'mongodb') {
                                    const client = new MongoClient(db.config.uri);
                                    await client.connect();
                                    const database = client.db();

                                    for (const [collectionName, documents] of Object.entries(db.data)) {
                                        if (documents.length > 0) {
                                            await database.collection(collectionName).insertMany(documents);
                                        }
                                    }

                                    await client.close();
                                } else if (db.type === 'postgresql') {
                                    const pool = new Pool({
                                        host: db.config.host,
                                        port: db.config.port,
                                        user: db.config.user,
                                        password: db.config.password,
                                        database: db.config.database
                                    });

                                    for (const [tableName, rows] of Object.entries(db.data)) {
                                        if (rows.length > 0) {
                                            const columns = Object.keys(rows[0]);
                                            const placeholders = columns.map((_, i) => `$${i + 1}`).join(',');
                                            const insertQuery = `INSERT INTO "${tableName}" (${columns.map(c => `"${c}"`).join(',')}) VALUES (${placeholders})`;
                                            
                                            for (const row of rows) {
                                                const values = columns.map(col => row[col]);
                                                await pool.query(insertQuery, values);
                                            }
                                        }
                                    }

                                    await pool.end();
                                }
                            } catch (error) {
                                logger.error(`Erreur import données BDD ${db.name}: ${error.message}`);
                            }
                        }
                        
                        // Assigner aux projets si nécessaire
                        if (newDb && db.assignedProjects && Array.isArray(db.assignedProjects)) {
                            for (const projectName of db.assignedProjects) {
                                try {
                                    if (projects.projectExists(projectName)) {
                                        databases.assignDatabaseToProject(newDb.id, projectName);
                                    } else {
                                        logger.warn(`Projet ${projectName} n'existe pas, assignation ignorée`);
                                    }
                                } catch (e) {
                                    logger.error(`Erreur assignation BDD ${db.name} au projet ${projectName}: ${e.message}`);
                                }
                            }
                        }
                        
                        results.databases.success++;
                    } else {
                        results.databases.failed++;
                        results.databases.errors.push(`Base de données "${db.name}" existe déjà`);
                    }
                } catch (error) {
                    results.databases.failed++;
                    results.databases.errors.push(`${db.name}: ${error.message}`);
                }
            }
        }

        // Importer les clés API
        if (importData.apiKeys && Array.isArray(importData.apiKeys)) {
            for (const key of importData.apiKeys) {
                try {
                    // Créer une nouvelle clé (ne pas réutiliser l'ancienne clé pour des raisons de sécurité)
                    apiKeys.createApiKey({
                        name: key.name,
                        modelName: key.modelName,
                        projects: key.projects || [],
                        requestsPerMinute: key.rateLimit || key.limits?.requestsPerMinute || 10,
                        createdBy: 'import'
                    });
                    results.apiKeys.success++;
                } catch (error) {
                    results.apiKeys.failed++;
                    results.apiKeys.errors.push(`${key.name}: ${error.message}`);
                }
            }
        }

        // Importer les utilisateurs (admin seulement)
        if (importData.users && Array.isArray(importData.users)) {
            for (const user of importData.users) {
                try {
                    // Ne pas importer l'utilisateur admin par défaut
                    if (user.username === 'admin') {
                        results.users.failed++;
                        results.users.errors.push('Impossible d\'importer l\'utilisateur admin');
                        continue;
                    }
                    
                    // Vérifier si l'utilisateur existe déjà
                    const allUsers = users.listUsers();
                    const existing = allUsers.find(u => u.username === user.username);
                    
                    if (!existing) {
                        // Créer avec un mot de passe par défaut
                        const newUser = users.createUser(
                            user.username,
                            'changeme123',
                            user.role || 'user',
                            true, // mustChangePassword
                            user.firstName || '',
                            user.lastName || ''
                        );
                        
                        // Assigner les projets
                        if (user.projects && Array.isArray(user.projects)) {
                            for (const projectName of user.projects) {
                                try {
                                    if (projects.projectExists(projectName)) {
                                        users.assignProjectToUser(newUser.id, projectName);
                                    } else {
                                        logger.warn(`Projet ${projectName} n'existe pas, assignation ignorée`);
                                    }
                                } catch (e) {
                                    logger.error(`Erreur assignation projet ${projectName} à ${user.username}: ${e.message}`);
                                }
                            }
                        }
                        
                        results.users.success++;
                    } else {
                        results.users.failed++;
                        results.users.errors.push(`Utilisateur "${user.username}" existe déjà`);
                    }
                } catch (error) {
                    results.users.failed++;
                    results.users.errors.push(`${user.username}: ${error.message}`);
                }
            }
        }

        // Importer les configurations Nginx
        if (importData.nginxConfigs && Array.isArray(importData.nginxConfigs)) {
            for (const config of importData.nginxConfigs) {
                try {
                    // Vérifier si la config existe déjà par domaine
                    const existingConfigs = nginx.listNginxConfigs();
                    const existing = existingConfigs.find(c => c.domain === config.domain);
                    
                    if (!existing) {
                        // Créer la configuration
                        const newConfig = await nginx.createNginxConfig(
                            config.domain,
                            config.port,
                            config.description || '',
                            {
                                useSSL: config.useSSL || false,
                                sslCertPath: config.sslCertPath || '',
                                sslKeyPath: config.sslKeyPath || '',
                                redirectHTTP: config.redirectHTTP || false,
                                targetHost: config.targetHost || 'localhost',
                                targetProtocol: config.targetProtocol || 'http',
                                linkedProject: config.linkedProject || '',
                                linkedService: config.linkedService || ''
                            }
                        );
                        
                        // Restaurer le contenu brut si présent et différent
                        if (config.content && newConfig) {
                            try {
                                const configPath = `/etc/nginx/sites-available/${newConfig.fileName}`;
                                fs.writeFileSync(configPath, config.content);
                            } catch (e) {
                                logger.error(`Erreur restauration contenu Nginx ${config.domain}: ${e.message}`);
                            }
                        }
                        
                        results.nginxConfigs.success++;
                    } else {
                        results.nginxConfigs.failed++;
                        results.nginxConfigs.errors.push(`Configuration "${config.domain}" existe déjà`);
                    }
                } catch (error) {
                    results.nginxConfigs.failed++;
                    results.nginxConfigs.errors.push(`${config.domain}: ${error.message}`);
                }
            }
        }

        // Importer les certificats SSL
        if (importData.sslCertificates && Array.isArray(importData.sslCertificates)) {
            for (const cert of importData.sslCertificates) {
                try {
                    // Vérifier si le certificat existe déjà par domaine
                    const existingCerts = ssl.getAllCertificates();
                    const existing = existingCerts.find(c => c.domain === cert.domain);
                    
                    if (!existing && cert.certContent && cert.keyContent) {
                        // Créer les répertoires si nécessaires
                        const certDir = path.dirname(cert.certPath || `/etc/ssl/certs/${cert.domain}`);
                        const keyDir = path.dirname(cert.keyPath || `/etc/ssl/private/${cert.domain}`);
                        
                        if (!fs.existsSync(certDir)) {
                            fs.mkdirSync(certDir, { recursive: true });
                        }
                        if (!fs.existsSync(keyDir)) {
                            fs.mkdirSync(keyDir, { recursive: true });
                        }
                        
                        // Écrire les fichiers
                        const certPath = cert.certPath || `/etc/ssl/certs/${cert.domain}.crt`;
                        const keyPath = cert.keyPath || `/etc/ssl/private/${cert.domain}.key`;
                        
                        fs.writeFileSync(certPath, cert.certContent);
                        fs.writeFileSync(keyPath, cert.keyContent);
                        
                        // Enregistrer dans l'index
                        ssl.registerCertificate({
                            domain: cert.domain,
                            certPath,
                            keyPath,
                            linkedProject: cert.linkedProject || '',
                            createdAt: cert.createdAt || new Date().toISOString(),
                            expiresAt: cert.expiresAt || null
                        });
                        
                        results.sslCertificates.success++;
                    } else if (existing) {
                        results.sslCertificates.failed++;
                        results.sslCertificates.errors.push(`Certificat "${cert.domain}" existe déjà`);
                    } else {
                        results.sslCertificates.failed++;
                        results.sslCertificates.errors.push(`Certificat "${cert.domain}": contenu manquant`);
                    }
                } catch (error) {
                    results.sslCertificates.failed++;
                    results.sslCertificates.errors.push(`${cert.domain}: ${error.message}`);
                }
            }
        }

        // Construire le message de résultat
        const totalSuccess = results.projects.success + results.databases.success + 
                           results.apiKeys.success + results.users.success +
                           results.nginxConfigs.success + results.sslCertificates.success;
        const totalFailed = results.projects.failed + results.databases.failed + 
                          results.apiKeys.failed + results.users.failed +
                          results.nginxConfigs.failed + results.sslCertificates.failed;

        res.json({
            success: true,
            message: `Import terminé: ${totalSuccess} réussi(s), ${totalFailed} échoué(s)`,
            results
        });
    } catch (error) {
        logger.error(`API Import: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// NGINX
// ============================================

/**
 * GET /api/nginx/configs - Liste toutes les configurations Nginx
 */
router.get('/nginx/configs', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        let configs = nginx.listNginxConfigs();
        if (requestUser && requestUser.role !== 'admin') {
            configs = configs.filter(config => userCanAccessProject(requestUser, config.linkedProject));
        }
        res.json({ success: true, data: configs });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/nginx/configs/:id - Détails d'une configuration
 */
router.get('/nginx/configs/:id', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const config = nginx.getNginxConfig(req.params.id);
        if (!config) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, config.linkedProject);
        }
        res.json({ success: true, data: config });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/nginx/configs/:id/content - Lire le contenu d'une configuration
 */
router.get('/nginx/configs/:id/content', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const config = nginx.getNginxConfig(req.params.id);
        if (!config) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, config.linkedProject);
        }
        const content = nginx.readNginxConfigFile(req.params.id);
        res.json({ success: true, data: content });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/nginx/configs - Créer une configuration Nginx
 */
router.post('/nginx/configs', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const { domain, port, description, linkedProject } = req.body;
        const hostingType = req.body.hostingType === 'static' ? 'static' : 'proxy';
        
        if (!domain || (hostingType !== 'static' && (port === undefined || port === null || port === ''))) {
            return res.status(400).json({ success: false, error: 'Domaine et port requis' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            if (!linkedProject) {
                return res.status(400).json({ success: false, error: 'Projet lié requis' });
            }
            ensureProjectAccess(requestUser, linkedProject);
        }

        const config = await nginx.createNginxConfig(domain, port, description, nginxOptionsFromBody(req.body));
        res.json({ success: true, data: config, warnings: config.warnings || [] });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/nginx/configs/:id/content - Mettre à jour le contenu d'une configuration
 */
router.put('/nginx/configs/:id/content', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const existing = nginx.getNginxConfig(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, existing.linkedProject);
        }
        const { content } = req.body;
        if (!content) {
            return res.status(400).json({ success: false, error: 'Contenu requis' });
        }

        await nginx.updateNginxConfigFile(req.params.id, content);
        res.json({ success: true, message: 'Configuration mise à jour' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/nginx/configs/:id - Supprimer une configuration
 */
router.delete('/nginx/configs/:id', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const existing = nginx.getNginxConfig(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, existing.linkedProject);
        }
        await nginx.deleteNginxConfig(req.params.id);
        res.json({ success: true, message: 'Configuration supprimée' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/nginx/configs/:id/toggle - Activer/Désactiver une configuration
 */
router.put('/nginx/configs/:id/toggle', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const existing = nginx.getNginxConfig(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, existing.linkedProject);
        }
        const { enabled } = req.body;
        const config = await nginx.toggleNginxConfig(req.params.id, enabled);
        res.json({ success: true, data: config });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/nginx/reload - Recharger Nginx
 */
router.post('/nginx/reload', async (req, res) => {
    try {
        await nginx.reloadNginx();
        res.json({ success: true, message: 'Nginx rechargé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/nginx/status - Statut de Nginx
 */
router.get('/nginx/status', async (req, res) => {
    try {
        const status = await nginx.getNginxStatus();
        res.json({ success: true, data: status });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

router.post('/nginx/test', async (req, res) => {
    try {
        const result = await nginx.testNginxConfig();
        if (!result.ok) {
            return res.status(400).json({ success: false, error: result.output || 'nginx -t a échoué', data: result });
        }
        res.json({ success: true, data: result });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.get('/nginx/configs/:id/logs', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const config = nginx.getNginxConfig(req.params.id);
        if (!config) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, config.linkedProject);
        }
        const data = nginx.readSiteLog(req.params.id, req.query.type || 'access', req.query.lines || 200);
        res.json({ success: true, data });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.post('/nginx/configs/:id/restore', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const existing = nginx.getNginxConfig(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, existing.linkedProject);
        }
        const config = await nginx.restoreNginxConfig(req.params.id);
        res.json({ success: true, data: config });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/nginx/global-config - Lire le fichier nginx.conf global
 */
router.get('/nginx/global-config', (req, res) => {
    try {
        const content = nginx.readGlobalConfig();
        res.json({ success: true, data: content });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/nginx/global-config - Mettre à jour le fichier nginx.conf global
 */
router.put('/nginx/global-config', async (req, res) => {
    try {
        const { content } = req.body;
        if (!content) {
            return res.status(400).json({ success: false, error: 'Contenu requis' });
        }
        
        await nginx.updateGlobalConfig(content);
        res.json({ success: true, message: 'Configuration globale mise à jour' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.post('/nginx/global-config/restore', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Accès refusé' });
        }
        await nginx.restoreGlobalConfig();
        res.json({ success: true, message: 'nginx.conf restauré' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/nginx/configs/:id - Mettre à jour une configuration Nginx
 */
router.put('/nginx/configs/:id', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const existing = nginx.getNginxConfig(req.params.id);
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Configuration non trouvée' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, existing.linkedProject);
        }
        const { domain, port, description, linkedProject } = req.body;
        const hostingType = req.body.hostingType || existing.hostingType || 'proxy';
        if (!domain || (hostingType !== 'static' && (port === undefined || port === null || port === ''))) {
            return res.status(400).json({ success: false, error: 'Domaine et port requis' });
        }
        const targetLinkedProject = Object.prototype.hasOwnProperty.call(req.body, 'linkedProject')
            ? String(linkedProject || '').trim()
            : (existing.linkedProject || '');
        if (requestUser && requestUser.role !== 'admin') {
            if (!targetLinkedProject) {
                return res.status(400).json({ success: false, error: 'Projet lié requis' });
            }
            ensureProjectAccess(requestUser, targetLinkedProject);
        }

        const config = await nginx.updateNginxConfig(
            req.params.id,
            domain,
            port,
            description,
            nginxOptionsFromBody(req.body, existing)
        );
        res.json({ success: true, data: config, warnings: config.warnings || [] });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// NGINX ERROR PAGES
// ============================================

/**
 * GET /api/nginx/error-pages - Liste toutes les pages d'erreur
 */
router.get('/nginx/error-pages', (req, res) => {
    try {
        const errorPages = nginx.listErrorPages();
        res.json({ success: true, data: errorPages });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/nginx/error-pages/:code - Obtenir une page d'erreur
 */
router.get('/nginx/error-pages/:code', (req, res) => {
    try {
        const code = parseInt(req.params.code);
        const content = nginx.readErrorPage(code);
        const defaultContent = nginx.getDefaultErrorPage(code);
        
        res.json({ 
            success: true, 
            data: {
                code,
                hasCustomPage: content !== null,
                content: content || defaultContent,
                isDefault: content === null
            }
        });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * PUT /api/nginx/error-pages/:code - Créer/modifier une page d'erreur
 */
router.put('/nginx/error-pages/:code', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Accès refusé' });
        }
        
        const code = parseInt(req.params.code);
        const { content } = req.body;
        
        if (!content) {
            return res.status(400).json({ success: false, error: 'Contenu requis' });
        }
        
        await nginx.setErrorPage(code, content);
        res.json({ success: true, message: `Page d'erreur ${code} mise à jour` });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/nginx/error-pages/:code - Supprimer une page d'erreur personnalisée
 */
router.delete('/nginx/error-pages/:code', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Accès refusé' });
        }
        
        const code = parseInt(req.params.code);
        await nginx.deleteErrorPage(code);
        res.json({ success: true, message: `Page d'erreur ${code} supprimée` });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/nginx/error-pages/:code/default - Obtenir le template par défaut
 */
router.get('/nginx/error-pages/:code/default', (req, res) => {
    try {
        const code = parseInt(req.params.code);
        const defaultContent = nginx.getDefaultErrorPage(code);
        
        if (!defaultContent) {
            return res.status(404).json({ success: false, error: 'Code d\'erreur non supporté' });
        }
        
        res.json({ success: true, data: defaultContent });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================
// SSL
// ============================================

/**
 * GET /api/ssl/certificates - Liste tous les certificats SSL
 */
router.get('/ssl/certificates', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        let certificates = ssl.getAllCertificates();
        if (requestUser && requestUser.role !== 'admin') {
            certificates = certificates.filter(cert => userCanAccessProject(requestUser, cert.linkedProject));
        }
        res.json({ success: true, data: certificates });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/ssl/certificates/:id - Détails d'un certificat
 */
router.get('/ssl/certificates/:id', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        res.json({ success: true, data: certificate });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/ssl/certificates/:id/details - Détails complets d'un certificat avec contenu
 */
router.get('/ssl/certificates/:id/details', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        const details = ssl.getCertificateDetails(req.params.id);
        res.json({ success: true, data: details });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/ssl/certificates/:id/download - Télécharger un certificat ou une clé
 */
router.get('/ssl/certificates/:id/download', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const { type } = req.query;
        if (!type || !['cert', 'key'].includes(type)) {
            return res.status(400).json({ success: false, error: 'Type invalide (cert ou key)' });
        }
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        if (type === 'key' && (!requestUser || requestUser.role !== 'admin')) {
            return res.status(403).json({ success: false, error: 'Le téléchargement de la clé privée est réservé aux administrateurs' });
        }

        const content = ssl.downloadCertificate(req.params.id, type);
        res.json({ success: true, data: content });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/ssl/certificates - Créer un certificat SSL Let's Encrypt
 */
router.post('/ssl/certificates', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const {
            domain,
            country,
            state,
            city,
            organization,
            organizationalUnit,
            email,
            validityDays,
            linkedProject,
            altDomains
        } = req.body;

        if (!domain) {
            return res.status(400).json({ success: false, error: 'Domaine requis' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            if (!linkedProject) {
                return res.status(400).json({ success: false, error: 'Projet lié requis' });
            }
            ensureProjectAccess(requestUser, linkedProject);
        }

        const certificate = ssl.createCertificate({
            domain,
            altDomains,
            country,
            state,
            city,
            organization,
            organizationalUnit,
            email,
            validityDays,
            linkedProject
        });

        res.json({ success: true, data: certificate });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/ssl/certificates/:id - Supprimer un certificat SSL
 */
router.post('/ssl/certificates/:id/renew', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        const data = await ssl.renewCertificate(req.params.id, { force: req.body?.force === true });
        res.json({ success: true, data });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.post('/ssl/certificates/:id/check', async (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        const data = await ssl.checkRenewal(req.params.id);
        res.json({ success: true, data });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.get('/ssl/certificates/:id/logs', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        res.json({ success: true, data: ssl.readRenewalLog(req.params.id) });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.get('/ssl/renewal', (req, res) => {
    try {
        res.json({ success: true, data: ssl.getRenewalServiceStatus() });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.put('/ssl/renewal', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        if (!requestUser || requestUser.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Accès refusé' });
        }
        const data = ssl.setAutoRenew(req.body?.enabled === true);
        res.json({ success: true, data });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

router.delete('/ssl/certificates/:id', (req, res) => {
    try {
        const requestUser = getRequestUser(req);
        const certificate = ssl.getCertificateById(req.params.id);
        if (!certificate) {
            return res.status(404).json({ success: false, error: 'Certificat non trouvé' });
        }
        if (requestUser && requestUser.role !== 'admin') {
            ensureProjectAccess(requestUser, certificate.linkedProject);
        }
        ssl.deleteCertificate(req.params.id);
        res.json({ success: true, message: 'Certificat supprimé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// SSL TEMPLATES
// ============================================

/**
 * GET /api/ssl/templates - Liste tous les templates SSL
 */
router.get('/ssl/templates', (req, res) => {
    try {
        const templates = ssl.getAllTemplates();
        res.json({ success: true, data: templates });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/ssl/templates/:id - Détails d'un template
 */
router.get('/ssl/templates/:id', (req, res) => {
    try {
        const template = ssl.getTemplateById(req.params.id);
        if (!template) {
            return res.status(404).json({ success: false, error: 'Template non trouvé' });
        }
        res.json({ success: true, data: template });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * POST /api/ssl/templates - Créer un template SSL
 */
router.post('/ssl/templates', (req, res) => {
    try {
        const {
            name,
            country,
            state,
            city,
            organization,
            organizationalUnit,
            email,
            validityDays
        } = req.body;

        if (!name) {
            return res.status(400).json({ success: false, error: 'Nom du template requis' });
        }

        const template = ssl.createTemplate({
            name,
            country,
            state,
            city,
            organization,
            organizationalUnit,
            email,
            validityDays
        });

        res.json({ success: true, data: template });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

/**
 * DELETE /api/ssl/templates/:id - Supprimer un template SSL
 */
router.delete('/ssl/templates/:id', (req, res) => {
    try {
        ssl.deleteTemplate(req.params.id);
        res.json({ success: true, message: 'Template supprimé' });
    } catch (error) {
        logger.error(`API: ${error.message}`);
        res.status(400).json({ success: false, error: error.message });
    }
});

// ============================================
// RANGEMENT (ordre et dossiers de l'interface)
// ============================================

router.get('/layout/:scope', (req, res) => {
    try {
        res.json({ success: true, data: layout.getLayout(req.params.scope) });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

router.put('/layout/:scope', (req, res) => {
    try {
        res.json({ success: true, data: layout.saveLayout(req.params.scope, req.body || {}) });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

export default router;
