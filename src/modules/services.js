/**
 * Module de gestion des services
 */

import fs from 'fs';
import path from 'path';
import { BASE_PATH, PROJECT_STRUCTURE, TOOL_CONFIG_PATH } from '../config/constants.js';
import projects from './projects.js';
import portRanges from './portRanges.js';
import shell from '../utils/shell.js';
import logger from '../utils/logger.js';
import { logFilePaths } from './nginxSite.js';

const SERVICE_RUNTIMES = ['nodejs', 'python', 'php', 'html'];

function commandList(value) {
    if (Array.isArray(value)) {
        return value.flatMap(item => commandList(item));
    }
    return String(value || '')
        .split(';')
        .map(item => item.trim())
        .filter(Boolean);
}

function normalizePort(value, fallback = null) {
    if (value === undefined || value === null || value === '') return fallback;
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Port invalide');
    }
    return port;
}

function assertRuntime(runtime) {
    if (!SERVICE_RUNTIMES.includes(runtime)) {
        throw new Error(`Runtime invalide. Choisissez parmi: ${SERVICE_RUNTIMES.join(', ')}`);
    }
}

function resolveServiceDirectory(projectName, directory) {
    const projectRoot = path.resolve(BASE_PATH, projectName);
    const sitesRoot = path.join(projectRoot, PROJECT_STRUCTURE.sites);
    const raw = String(directory || '').trim();
    if (!raw) return { directory: '', exists: false };

    const target = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(sitesRoot, raw);
    const relative = path.relative(projectRoot, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('Le dossier doit rester dans le projet');
    }
    return { directory: target, exists: fs.existsSync(target) };
}

function readTextFile(filePath, maxBytes = 200000) {
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size > maxBytes) return '';
        return fs.readFileSync(filePath, 'utf8');
    } catch {
        return '';
    }
}

function readJsonFile(filePath) {
    const text = readTextFile(filePath, 1000000);
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

function fileExists(directory, name) {
    if (!directory) return false;
    return fs.existsSync(path.join(directory, name));
}

function packageManager(directory) {
    if (fileExists(directory, 'pnpm-lock.yaml') && shell.commandExists('pnpm')) return 'pnpm';
    if (fileExists(directory, 'yarn.lock') && shell.commandExists('yarn')) return 'yarn';
    if ((fileExists(directory, 'bun.lock') || fileExists(directory, 'bun.lockb')) && shell.commandExists('bun')) return 'bun';
    return 'npm';
}

function prepareServiceCommand(command, directory) {
    let next = String(command || '').trim();
    next = next.replace(/\s+--prefix(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/g, (match, quoted, single, plain) => {
        const prefix = String(quoted || single || plain || '').replace(/\/+$/, '');
        if (!prefix || prefix === '.' || prefix === './') return '';
        const nested = path.resolve(directory, prefix);
        if (fs.existsSync(path.join(directory, 'package.json')) && !fs.existsSync(path.join(nested, 'package.json'))) {
            return '';
        }
        return match;
    });

    const missing = (tool) => new RegExp(`\\b${tool}\\b`).test(next) && !shell.commandExists(tool);
    if (missing('pnpm') || missing('bun')) {
        next = next.replace(/\b(?:pnpm|bun) run\b/g, 'npm run');
        next = next.replace(/\b(?:pnpm|bun) install\b/g, 'npm install');
        next = next.replace(/\b(?:pnpm|bun) start\b/g, 'npm start');
        next = next.replace(/\b(?:pnpm|bun)\b/g, 'npm');
    }
    if (missing('yarn')) {
        next = next.replace(/\byarn install\b/g, 'npm install');
        next = next.replace(/\byarn start\b/g, 'npm start');
        next = next.replace(/\byarn run\b/g, 'npm run');
        next = next.replace(/\byarn\b/g, 'npm run');
    }
    return next.replace(/\s{2,}/g, ' ').trim();
}

async function ensureExecutableBins(directory) {
    if (process.platform === 'win32') return;
    const bin = path.join(directory, 'node_modules', '.bin');
    if (!fs.existsSync(bin)) return;
    try {
        await shell.execCommand(`chmod -R a+rx ${shellQuote(bin)}`);
    } catch (error) {
        logger.warn(`Droits des binaires non corrigés dans ${bin}: ${error.message}`);
    }
}

function safeLogName(value) {
    return String(value || '').replace(/[^A-Za-z0-9._-]/g, '_');
}

function serviceLogPath(projectName, serviceName, kind) {
    return path.join(BASE_PATH, projectName, PROJECT_STRUCTURE.scripts, 'logs', `${safeLogName(serviceName)}-${kind}.log`);
}

function serviceLogFile(projectName, serviceName, kind) {
    const file = serviceLogPath(projectName, serviceName, kind);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
}

function appendServiceLog(projectName, serviceName, kind, text) {
    if (!projectName || !serviceName || !text) return;
    fs.appendFileSync(serviceLogFile(projectName, serviceName, kind), text.endsWith('\n') ? text : `${text}\n`);
}

function readLogTail(filePath, lines) {
    try {
        if (!fs.existsSync(filePath)) return '';
        const text = fs.readFileSync(filePath, 'utf8');
        return text.split('\n').slice(-Math.max(1, lines)).join('\n').trim();
    } catch (error) {
        return `Lecture impossible: ${error.message}`;
    }
}

function loadNginxConfigsSafe() {
    try {
        const file = path.join(TOOL_CONFIG_PATH, 'nginx', 'configs.json');
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
        if (Array.isArray(parsed.configs)) return parsed.configs;
        return [];
    } catch {
        return [];
    }
}

function publicationForService(projectName, service) {
    const directory = service.directory ? path.resolve(service.directory) : '';
    const matches = loadNginxConfigsSafe().filter(config => {
        if (config.linkedProject === projectName && config.linkedService === service.name) return true;
        if (directory && config.root) {
            const root = path.resolve(config.root);
            if (root === directory || root.startsWith(directory + path.sep)) return true;
        }
        if (config.linkedProject === projectName && !config.linkedService && config.hostingType !== 'static') {
            const configured = Number(service.port);
            if (configured && Number(config.port) === configured) return true;
        }
        return false;
    });
    if (!matches.length) return null;
    const config = matches.find(item => item.enabled !== false) || matches[0];
    const staticSite = config.hostingType === 'static';
    return {
        domain: config.domain || '',
        hostingType: staticSite ? 'static' : 'proxy',
        root: config.root || '',
        port: config.port || null,
        enabled: config.enabled !== false,
        fileName: config.fileName || String(config.domain || '').replace(/[^a-zA-Z0-9.-]/g, '_'),
        summary: staticSite
            ? `Nginx sert ${config.domain} depuis ${config.root || 'le dossier du site'}. Le processus peut rester arrêté.`
            : `Nginx publie ${config.domain} vers le port ${config.port || service.port || '?'}.`
    };
}

async function runPreparedCommands(projectName, service, kind, commands) {
    await ensureExecutableBins(service.directory);
    for (const cmd of commands) {
        const prepared = prepareServiceCommand(cmd, service.directory);
        const header = `\n[${new Date().toISOString()}] ${prepared}\n`;
        appendServiceLog(projectName, service.name, kind, header);
        logger.info(`  → ${prepared}`);
        try {
            const result = await shell.execCommand(prepared, { cwd: service.directory, maxBuffer: 20 * 1024 * 1024 });
            appendServiceLog(projectName, service.name, kind, `${result.stdout || ''}\n${result.stderr || ''}\n✓ ${prepared}\n`);
            logger.success(`  ✓ ${prepared}`);
        } catch (error) {
            appendServiceLog(projectName, service.name, kind, `${error.stdout || ''}\n${error.stderr || error.message}\n✗ ${prepared}\n`);
            throw new Error(`Erreur lors de l'exécution de "${prepared}": ${error.message}`);
        }
    }
}

function installCommand(manager) {
    if (manager === 'yarn') return 'yarn install';
    if (manager === 'pnpm') return 'pnpm install';
    if (manager === 'bun') return 'bun install';
    return 'npm install';
}

function runScript(manager, script) {
    if (manager === 'yarn') return `yarn ${script}`;
    if (manager === 'pnpm') return script === 'start' ? 'pnpm start' : `pnpm run ${script}`;
    if (manager === 'bun') return `bun run ${script}`;
    return script === 'start' ? 'npm start' : `npm run ${script}`;
}

function portFromText(text) {
    const found = shell.portsFromCommand(text);
    return found.length ? found[0] : null;
}

function validPort(value) {
    const port = Number(value);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function readEnvPort(directory) {
    for (const name of ['.env', '.env.local', '.env.production', '.env.development']) {
        const text = readTextFile(path.join(directory, name), 50000);
        const match = text.match(/^\s*(?:PORT|VITE_PORT|NEXT_PORT)\s*=\s*["']?(\d{2,5})["']?\s*$/m);
        const port = match ? validPort(match[1]) : null;
        if (port) return port;
    }
    return null;
}

function detectPortFromDirectory(directory) {
    const envPort = readEnvPort(directory);
    if (envPort) return envPort;

    const pkg = readJsonFile(path.join(directory, 'package.json'));
    const scripts = pkg?.scripts || {};
    const scriptPort = portFromText(`${scripts.start || ''} ${scripts.dev || ''} ${scripts.preview || ''} ${scripts.serve || ''}`);
    if (scriptPort) return scriptPort;

    const files = [
        'vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'vite.config.cjs',
        'next.config.js', 'next.config.mjs', 'next.config.ts',
        'server.js', 'app.js', 'index.js', 'server.ts', 'app.ts',
        'ecosystem.config.js', 'ecosystem.config.cjs',
        'manage.py', 'app.py', 'main.py'
    ];
    const patterns = [
        /(?:server|preview)\s*:\s*\{[\s\S]{0,240}?\bport\s*:\s*(\d{2,5})/,
        /\bport\s*[:=]\s*["']?(\d{2,5})/,
        /\.listen\(\s*(\d{2,5})/,
        /\b(?:PORT|port)\s*(?:\|\||\?\?)\s*(\d{2,5})/,
        /(?:--port|--listen|-p)\s+(\d{2,5})/,
        /--port=(\d{2,5})/,
        /0\.0\.0\.0:(\d{2,5})/
    ];
    for (const name of files) {
        const text = readTextFile(path.join(directory, name), 40000);
        if (!text) continue;
        for (const pattern of patterns) {
            const match = text.match(pattern);
            const port = match ? validPort(match[1]) : null;
            if (port) return port;
        }
    }
    return null;
}

function hasDependency(pkg, name) {
    return !!(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);
}

function firstFile(directory, names) {
    return names.find(name => fileExists(directory, name)) || '';
}

function detectionResult(runtime, fields, directoryExists, note) {
    const prodCommand = fields.prodCommand || fields.startCommand || '';
    const devCommand = fields.devCommand || '';
    const hasStartModes = !!(devCommand && prodCommand && devCommand !== prodCommand);
    return {
        runtime,
        directoryExists,
        setupCommand: fields.setupCommand || '',
        buildCommand: fields.buildCommand || '',
        startCommand: prodCommand || devCommand,
        devCommand: hasStartModes ? devCommand : '',
        prodCommand: hasStartModes ? prodCommand : (prodCommand || devCommand),
        hasStartModes,
        port: fields.port,
        portDetected: !!fields.portDetected,
        note: fields.port ? `${note} Port ${fields.port}.` : note
    };
}

function shellQuote(value) {
    return `"${String(value).replace(/"/g, '\\"')}"`;
}

function applyPortToCommand(command, port) {
    let next = String(command || '');
    next = next.replace(/(--port(?:=|\s+))\d+/g, `$1${port}`);
    next = next.replace(/(\s-p\s+)\d+/g, `$1${port}`);
    next = next.replace(/(0\.0\.0\.0:)\d+/g, `$1${port}`);
    next = next.replace(/(http\.server\s+)\d+/g, `$1${port}`);
    next = next.replace(/(runserver\s+\S+:)\d+/g, `$1${port}`);
    return next;
}

function commandForStart(service) {
    if (service.startMode === 'dev' && service.devCommand) return service.devCommand;
    if (service.startMode === 'prod' && service.prodCommand) return service.prodCommand;
    return service.command;
}

export function pm2StartOptions(command) {
    const text = String(command || '');
    const finishes = /\b(build|preview|tsc|compile|test)\b/.test(text);
    if (finishes) return '--no-autorestart';
    return '--stop-exit-codes 0 --max-restarts 8 --exp-backoff-restart-delay 200';
}

export function writeServiceEcosystem(projectName, service, options = {}) {
    const command = String(options.command || service.command || '').trim();
    const pm2Name = options.pm2Name || service.pm2Name || `${projectName}-${service.name}`;
    const finishes = /\b(build|preview|tsc|compile|test)\b/.test(command);
    const app = {
        name: pm2Name,
        script: '/bin/bash',
        args: ['-c', command],
        interpreter: 'none',
        cwd: service.directory,
        autorestart: !finishes
    };
    if (!finishes) {
        // min_uptime n'existe pas en ligne de commande PM2, seulement dans un fichier ecosystem.
        app.stop_exit_codes = [0];
        app.min_uptime = 10000;
        app.max_restarts = 8;
        app.exp_backoff_restart_delay = 200;
    }
    if (options.port) app.env = { PORT: String(options.port) };

    const dir = path.join(BASE_PATH, projectName, PROJECT_STRUCTURE.scripts);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${safeLogName(service.name)}.ecosystem.json`);
    fs.writeFileSync(file, JSON.stringify({ apps: [app] }, null, 2));
    return file;
}

export function isCrashLoop(pm2Status) {
    if (!pm2Status || pm2Status.pm2_env?.status !== 'online') return false;
    const restarts = pm2Status.pm2_env?.restart_time || 0;
    const exitCode = pm2Status.pm2_env?.exit_code;
    const startedAt = pm2Status.pm2_env?.pm_uptime;
    if (restarts < 3 || exitCode == null || exitCode === 0 || !startedAt) return false;
    return (Date.now() - startedAt) < 15000;
}

function serviceHasStartModes(service) {
    return !!(service?.devCommand && service?.prodCommand && service.devCommand !== service.prodCommand);
}

function ensureStartModes(projectName, service) {
    if (serviceHasStartModes(service) || !service?.directory) return service;
    try {
        const detected = detectServiceCommands(projectName, {
            runtime: service.runtime || 'nodejs',
            directory: service.directory,
            port: service.port,
            variant: 'auto'
        });
        if (!detected.hasStartModes) return service;

        const projectConfig = projects.loadProjectConfig(projectName);
        const stored = (projectConfig.services || []).find(item => item.name === service.name);
        if (!stored) return service;

        stored.devCommand = detected.devCommand;
        if (stored.command && stored.command === detected.devCommand) {
            stored.startMode = 'dev';
            stored.prodCommand = detected.prodCommand;
        } else {
            stored.startMode = stored.startMode === 'dev' ? 'dev' : 'prod';
            stored.prodCommand = stored.command && stored.command !== detected.devCommand
                ? stored.command
                : detected.prodCommand;
        }
        if (!serviceHasStartModes(stored)) return service;
        projects.saveProjectConfig(projectName, projectConfig);
        return { ...service, ...stored };
    } catch (error) {
        logger.warn(`Modes de démarrage non détectés pour ${service.name}: ${error.message}`);
        return service;
    }
}

function findWsgiTarget(directory) {
    try {
        const entries = fs.readdirSync(directory, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory() && fileExists(directory, path.join(entry.name, 'wsgi.py'))) {
                return `${entry.name}.wsgi:application`;
            }
        }
    } catch {
        return '';
    }
    return '';
}

function detectNode(directory, variant, portHint, directoryExists) {
    const pkg = directoryExists ? readJsonFile(path.join(directory, 'package.json')) : null;
    const manager = packageManager(directory);
    const hasPackage = directoryExists && fileExists(directory, 'package.json');
    const scripts = pkg?.scripts || {};
    let kind = variant === 'auto' ? 'npm' : variant;
    if (variant === 'auto' && directoryExists) {
        if (hasDependency(pkg, 'next') || fileExists(directory, 'next.config.js') || fileExists(directory, 'next.config.mjs')) {
            kind = 'next';
        } else if (hasDependency(pkg, 'vite') || fileExists(directory, 'vite.config.js') || fileExists(directory, 'vite.config.ts') || fileExists(directory, 'vite.config.mjs')) {
            kind = 'vite';
        } else if (fileExists(directory, 'server.js') || fileExists(directory, 'app.js') || fileExists(directory, 'index.js')) {
            kind = 'express';
        }
    }

    const filePort = directoryExists ? detectPortFromDirectory(directory) : null;
    const scriptPort = portFromText(`${scripts.start || ''} ${scripts.dev || ''} ${scripts.preview || ''}`);
    let port = filePort || scriptPort || portHint || (kind === 'vite' ? 5173 : 3000);
    const setupCommand = hasPackage ? installCommand(manager) : '';
    let buildCommand = scripts.build ? runScript(manager, 'build') : '';
    let startCommand = 'npm start';

    if (kind === 'next') {
        startCommand = scripts.start ? runScript(manager, 'start') : 'npx next start';
        if (!buildCommand && hasPackage) buildCommand = 'npx next build';
        port = filePort || scriptPort || portHint || 3000;
    } else if (kind === 'vite') {
        if (scripts.dev) startCommand = runScript(manager, 'dev');
        else if (scripts.preview) startCommand = runScript(manager, 'preview');
        else startCommand = `npx vite --host 0.0.0.0 --port ${port}`;
        port = filePort || scriptPort || portHint || 5173;
    } else if (kind === 'express') {
        if (scripts.start) startCommand = runScript(manager, 'start');
        else if (directoryExists && fileExists(directory, 'server.js')) startCommand = 'node server.js';
        else if (directoryExists && fileExists(directory, 'app.js')) startCommand = 'node app.js';
        else if (directoryExists && fileExists(directory, 'index.js')) startCommand = 'node index.js';
    } else if (scripts.start) {
        startCommand = runScript(manager, 'start');
    } else if (scripts.dev) {
        startCommand = runScript(manager, 'dev');
    } else if (directoryExists && fileExists(directory, 'server.js')) {
        startCommand = 'node server.js';
    } else if (directoryExists && fileExists(directory, 'index.js')) {
        startCommand = 'node index.js';
    }

    let prodCommand = startCommand;
    let devCommand = scripts.dev ? runScript(manager, 'dev') : '';
    if (kind === 'next') {
        prodCommand = scripts.start ? runScript(manager, 'start') : 'npx next start';
        devCommand = scripts.dev ? runScript(manager, 'dev') : 'npx next dev --hostname 0.0.0.0';
    } else if (kind === 'vite') {
        prodCommand = scripts.preview ? runScript(manager, 'preview') : `npx vite preview --host 0.0.0.0 --port ${port}`;
        devCommand = scripts.dev ? runScript(manager, 'dev') : `npx vite --host 0.0.0.0 --port ${port}`;
    } else if (kind === 'express') {
        prodCommand = scripts.start ? runScript(manager, 'start') : startCommand;
        devCommand = scripts.dev ? runScript(manager, 'dev') : '';
    } else if (scripts.start) {
        prodCommand = runScript(manager, 'start');
    }

    const labels = { next: 'Next.js', vite: 'Vite', express: 'Express', npm: 'application npm' };
    const note = directoryExists
        ? (hasPackage
            ? `${labels[kind] || 'Node.js'} détecté${scripts.build ? ', avec un script de build' : ''}${devCommand && prodCommand && devCommand !== prodCommand ? ', avec une commande de développement et une de production' : ''}.`
            : 'Aucun package.json trouvé. Commande Node.js proposée par défaut.')
        : 'Dossier introuvable. Commandes Node.js proposées par défaut.';
    return detectionResult('nodejs', { setupCommand, buildCommand, startCommand: prodCommand, prodCommand, devCommand, port, portDetected: !!(filePort || scriptPort) }, directoryExists, note);
}

function detectPython(directory, variant, portHint, directoryExists) {
    const detectedPort = directoryExists ? detectPortFromDirectory(directory) : null;
    const port = detectedPort || portHint || 8000;
    let setupCommand = '';
    if (directoryExists && fileExists(directory, 'requirements.txt')) {
        setupCommand = 'python3 -m pip install -r requirements.txt';
    } else if (directoryExists && fileExists(directory, 'pyproject.toml')) {
        setupCommand = 'python3 -m pip install .';
    }

    const entry = directoryExists ? firstFile(directory, ['app.py', 'main.py', 'server.py', 'wsgi.py']) : '';
    const source = entry ? readTextFile(path.join(directory, entry), 30000) : '';
    let kind = variant === 'auto' ? 'script' : variant;
    if (variant === 'auto' && directoryExists) {
        if (fileExists(directory, 'manage.py')) kind = 'django';
        else if (/FastAPI\s*\(/.test(source)) kind = 'fastapi';
        else if (/Flask\s*\(/.test(source)) kind = 'flask';
    }

    const moduleName = (entry || 'app.py').replace(/\.py$/, '');
    let startCommand = entry ? `python3 ${entry}` : 'python3 app.py';
    if (kind === 'django') startCommand = `python3 manage.py runserver 0.0.0.0:${port}`;
    else if (kind === 'fastapi') startCommand = `python3 -m uvicorn ${moduleName}:app --host 0.0.0.0 --port ${port}`;
    else if (kind === 'flask') startCommand = `python3 -m flask --app ${moduleName} run --host 0.0.0.0 --port ${port}`;

    let devCommand = startCommand;
    let prodCommand = startCommand;
    if (kind === 'django') {
        devCommand = `python3 manage.py runserver 0.0.0.0:${port}`;
        const wsgi = directoryExists ? findWsgiTarget(directory) : '';
        prodCommand = wsgi ? `python3 -m gunicorn ${wsgi} --bind 0.0.0.0:${port}` : devCommand;
    } else if (kind === 'fastapi') {
        devCommand = `python3 -m uvicorn ${moduleName}:app --host 0.0.0.0 --port ${port} --reload`;
        prodCommand = `python3 -m uvicorn ${moduleName}:app --host 0.0.0.0 --port ${port}`;
    } else if (kind === 'flask') {
        devCommand = `python3 -m flask --app ${moduleName} run --host 0.0.0.0 --port ${port}`;
        prodCommand = `python3 -m gunicorn ${moduleName}:app --bind 0.0.0.0:${port}`;
    }
    startCommand = prodCommand;

    const labels = { django: 'Django', fastapi: 'FastAPI', flask: 'Flask', script: 'script Python' };
    const note = directoryExists
        ? `${labels[kind] || 'Python'} détecté${setupCommand ? ', avec des dépendances à installer' : ''}${devCommand !== prodCommand ? ', avec une commande de développement et une de production' : ''}.`
        : 'Dossier introuvable. Commandes Python proposées par défaut.';
    return detectionResult('python', { setupCommand, buildCommand: '', startCommand, devCommand, prodCommand, port, portDetected: !!detectedPort }, directoryExists, note);
}

function detectPhp(directory, variant, portHint, directoryExists) {
    const detectedPort = directoryExists ? detectPortFromDirectory(directory) : null;
    const port = detectedPort || portHint || 8000;
    const composer = directoryExists && fileExists(directory, 'composer.json');
    const artisan = directoryExists && fileExists(directory, 'artisan');
    const publicIndex = directoryExists && fileExists(directory, path.join('public', 'index.php'));
    let kind = variant === 'auto' ? 'builtin' : variant;
    if (variant === 'auto' && directoryExists) {
        if (artisan) kind = 'laravel';
        else if (fileExists(directory, path.join('bin', 'console'))) kind = 'symfony';
    }

    let startCommand = publicIndex ? `php -S 0.0.0.0:${port} -t public` : `php -S 0.0.0.0:${port}`;
    if (kind === 'laravel') startCommand = `php artisan serve --host=0.0.0.0 --port=${port}`;
    const labels = { laravel: 'Laravel', symfony: 'Symfony', builtin: 'PHP' };
    const note = directoryExists
        ? `${labels[kind] || 'PHP'} détecté${composer ? ', avec Composer' : ''}. En production, PHP est en général servi par Nginx : une seule commande de démarrage est proposée.`
        : 'Dossier introuvable. Serveur PHP proposé par défaut.';
    return detectionResult('php', {
        setupCommand: composer ? 'composer install --no-interaction' : '',
        buildCommand: '',
        startCommand,
        port,
        portDetected: !!detectedPort
    }, directoryExists, note);
}

function detectHtml(directory, portHint, directoryExists) {
    const detectedPort = directoryExists ? detectPortFromDirectory(directory) : null;
    const port = detectedPort || portHint || 8080;
    const hasIndex = directoryExists && fileExists(directory, 'index.html');
    return detectionResult('html', {
        setupCommand: '',
        buildCommand: '',
        startCommand: `python3 -m http.server ${port}`,
        port,
        portDetected: !!detectedPort
    }, directoryExists, hasIndex
        ? 'index.html trouvé. Serveur statique proposé.'
        : 'Site statique. Le serveur Python sert le dossier du service.');
}

/**
 * Ajoute un service à un projet
 * @param {string} projectName - Nom du projet
 * @param {object} serviceConfig - Configuration du service
 * @returns {object} - Service créé
 */
export function addService(projectName, serviceConfig) {
    const { name, directory, command, description, setupCommands, buildCommand, runtime, port, devCommand, prodCommand, startMode, forcePort } = serviceConfig;

    // Valider le nom du service
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) {
        throw new Error('Le nom du service doit commencer par une lettre et ne contenir que des lettres, chiffres, tirets et underscores');
    }

    const selectedRuntime = runtime || 'nodejs';
    assertRuntime(selectedRuntime);
    const selectedPort = normalizePort(port);
    const shouldForcePort = forcePort === true || forcePort === 'true';
    if (selectedPort) portRanges.assertPortAllowed(projectName, selectedPort);
    if (shouldForcePort && !selectedPort) {
        throw new Error('Indiquez le port à forcer');
    }
    const mode = startMode === 'dev' ? 'dev' : 'prod';
    const selectedDev = String(devCommand || '').trim();
    const selectedProd = String(prodCommand || command || '').trim();

    // Charger la configuration du projet
    const projectConfig = projects.loadProjectConfig(projectName);

    // Vérifier si le service existe déjà
    if (projectConfig.services.some(s => s.name === name)) {
        throw new Error(`Le service ${name} existe déjà dans ce projet`);
    }

    // Construire le chemin complet du service
    const servicePath = directory.startsWith('/')
        ? directory
        : path.join(BASE_PATH, projectName, PROJECT_STRUCTURE.sites, directory);

    // Vérifier si le dossier du service existe
    if (!fs.existsSync(servicePath)) {
        // Créer le dossier s'il n'existe pas
        fs.mkdirSync(servicePath, { recursive: true });
        logger.info(`Dossier du service créé: ${servicePath}`);
    }

    // Déterminer la commande par défaut selon le runtime
    let defaultCommand = 'npm start';
    if (selectedRuntime === 'python') {
        defaultCommand = 'python3 app.py';
    } else if (selectedRuntime === 'php') {
        defaultCommand = 'php -S 0.0.0.0:8000';
    } else if (selectedRuntime === 'html') {
        defaultCommand = 'python3 -m http.server 8000';
    }

    // Créer le service
    const service = {
        name,
        directory: servicePath,
        runtime: selectedRuntime,
        setupCommands: commandList(setupCommands),
        buildCommands: commandList(buildCommand),
        command: (mode === 'dev' && selectedDev) ? selectedDev : (selectedProd || command || defaultCommand),
        description: description || '',
        pm2Name: `${projectName}-${name}`,
        createdAt: new Date().toISOString(),
        startMode: mode,
        forcePort: shouldForcePort
    };
    if (selectedDev) service.devCommand = selectedDev;
    if (selectedProd) service.prodCommand = selectedProd;
    if (selectedPort) service.port = selectedPort;

    // Ajouter le service à la configuration
    projectConfig.services.push(service);
    projects.saveProjectConfig(projectName, projectConfig);

    logger.success(`Service ${name} (${selectedRuntime}) ajouté au projet ${projectName}`);
    return service;
}

/**
 * Supprime un service d'un projet
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {Promise<void>}
 */
export async function removeService(projectName, serviceName) {
    const projectConfig = projects.loadProjectConfig(projectName);
    const serviceIndex = projectConfig.services.findIndex(s => s.name === serviceName);

    if (serviceIndex === -1) {
        throw new Error(`Le service ${serviceName} n'existe pas dans ce projet`);
    }

    const service = projectConfig.services[serviceIndex];

    // Arrêter le service s'il est en cours
    try {
        await stopService(projectName, serviceName);
    } catch {
        // Ignorer si le service n'est pas en cours
    }

    // Supprimer de PM2
    try {
        await shell.pm2Command(`delete ${service.pm2Name}`);
    } catch {
        // Ignorer si le processus n'existe pas
    }

    // Retirer de la configuration
    projectConfig.services.splice(serviceIndex, 1);
    projects.saveProjectConfig(projectName, projectConfig);

    logger.success(`Service ${serviceName} supprimé du projet ${projectName}`);
}

/**
 * Met à jour un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @param {object} updates - Mises à jour à appliquer
 * @returns {object}
 */
export function updateService(projectName, serviceName, updates) {
    const projectConfig = projects.loadProjectConfig(projectName);
    const serviceIndex = projectConfig.services.findIndex(s => s.name === serviceName);

    if (serviceIndex === -1) {
        throw new Error(`Le service ${serviceName} n'existe pas dans ce projet`);
    }

    // Appliquer les mises à jour
    const service = projectConfig.services[serviceIndex];
    
    if (updates.directory) {
        service.directory = updates.directory.startsWith('/')
            ? updates.directory
            : path.join(BASE_PATH, projectName, PROJECT_STRUCTURE.sites, updates.directory);
    }
    
    if (updates.command) {
        service.command = updates.command;
    }

    if (updates.setupCommands !== undefined) {
        service.setupCommands = commandList(updates.setupCommands);
    }

    if (updates.buildCommand !== undefined) {
        service.buildCommands = commandList(updates.buildCommand);
    }

    if (updates.port !== undefined) {
        const selectedPort = normalizePort(updates.port);
        if (selectedPort) service.port = selectedPort;
        else delete service.port;
    }

    if (updates.forcePort !== undefined) {
        service.forcePort = updates.forcePort === true || updates.forcePort === 'true';
    }

    if (service.port) {
        portRanges.assertPortAllowed(projectName, service.port);
    }
    if (service.forcePort && !service.port) {
        throw new Error('Indiquez le port à forcer');
    }

    if (updates.devCommand !== undefined) {
        service.devCommand = String(updates.devCommand || '').trim();
    }
    if (updates.prodCommand !== undefined) {
        service.prodCommand = String(updates.prodCommand || '').trim();
    }
    if (updates.startMode !== undefined) {
        service.startMode = updates.startMode === 'dev' ? 'dev' : 'prod';
    }
    if (updates.startMode !== undefined || updates.devCommand !== undefined || updates.prodCommand !== undefined) {
        if (service.startMode === 'dev' && service.devCommand) {
            service.command = service.devCommand;
        } else if (service.prodCommand) {
            service.command = service.prodCommand;
        }
    }
    
    if (updates.description !== undefined) {
        service.description = updates.description;
    }

    if (updates.runtime !== undefined) {
        assertRuntime(updates.runtime);
        service.runtime = updates.runtime;
    }

    service.updatedAt = new Date().toISOString();

    projects.saveProjectConfig(projectName, projectConfig);
    logger.success(`Service ${serviceName} mis à jour`);

    return service;
}

export async function setStartMode(projectName, serviceName, startMode) {
    const mode = startMode === 'dev' ? 'dev' : 'prod';
    const service = ensureStartModes(projectName, getService(projectName, serviceName));
    if (!service) throw new Error(`Le service ${serviceName} n'existe pas dans ce projet`);
    if (mode === 'dev' && !service.devCommand) {
        throw new Error('Ce service n\'a pas de commande de développement');
    }
    if (mode === 'prod' && !service.prodCommand && !service.command) {
        throw new Error('Ce service n\'a pas de commande de production');
    }
    const updated = updateService(projectName, serviceName, { startMode: mode });
    const status = await getServiceStatus(projectName, serviceName);
    if (status && (status.status === 'online' || status.status === 'errored')) {
        await startService(projectName, serviceName);
    }
    return updated;
}

export async function setForcePort(projectName, serviceName, forcePort, port) {
    const updates = { forcePort: forcePort === true || forcePort === 'true' };
    if (port !== undefined && port !== null && port !== '') updates.port = port;
    const updated = updateService(projectName, serviceName, updates);
    const status = await getServiceStatus(projectName, serviceName);
    if (status && (status.status === 'online' || status.status === 'errored')) {
        await startService(projectName, serviceName, false);
    }
    return updated;
}

/**
 * Récupère un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {object|null}
 */
export function getService(projectName, serviceName) {
    const projectConfig = projects.loadProjectConfig(projectName);
    return projectConfig.services.find(s => s.name === serviceName) || null;
}

/**
 * Liste tous les services d'un projet
 * @param {string} projectName - Nom du projet
 * @returns {Array}
 */
export function listServices(projectName) {
    const projectConfig = projects.loadProjectConfig(projectName);
    return projectConfig.services || [];
}

/**
 * Propose setup, build et démarrage à partir des fichiers du dossier.
 */
export function detectServiceCommands(projectName, options = {}) {
    const runtime = options.runtime || 'nodejs';
    assertRuntime(runtime);
    const variant = String(options.variant || 'auto');
    const fallbackPort = runtime === 'nodejs' ? 3000 : runtime === 'html' ? 8080 : 8000;
    const portHint = normalizePort(options.port, fallbackPort);
    const located = resolveServiceDirectory(projectName, options.directory);

    if (!located.directory) {
        const detected = runtime === 'python'
            ? detectPython('', variant, portHint, false)
            : runtime === 'php'
                ? detectPhp('', variant, portHint, false)
                : runtime === 'html'
                    ? detectHtml('', portHint, false)
                    : detectNode('', variant, portHint, false);
        detected.note = 'Indiquez le dossier du service pour détecter les commandes dans ses fichiers.';
        return detected;
    }

    if (runtime === 'python') return detectPython(located.directory, variant, portHint, located.exists);
    if (runtime === 'php') return detectPhp(located.directory, variant, portHint, located.exists);
    if (runtime === 'html') return detectHtml(located.directory, portHint, located.exists);
    return detectNode(located.directory, variant, portHint, located.exists);
}

async function listeningPortContext() {
    try {
        const [rawByPid, children] = await Promise.all([
            shell.getListeningPortsByPid(),
            shell.getProcessChildren()
        ]);
        const byPid = shell.enrichListeningPorts(rawByPid, children);
        return { byPid, children };
    } catch {
        return { byPid: {}, children: {} };
    }
}

function portsForService(service, status, context) {
    const live = shell.portsForPid(status.pid, context.byPid, context.children);
    if (live.length) return live;
    const fromDirectory = shell.portsForDirectory(service.directory, context.byPid, context.children);
    if (fromDirectory.length) return fromDirectory;
    if (status.status !== 'online') return [];
    const fromEnv = shell.portFromProcessTree(status.pid, context.children);
    if (fromEnv) return [fromEnv];
    const fromCommand = shell.portsFromCommand(service.command);
    if (fromCommand.length) return fromCommand;
    const configured = Number(service.port);
    if (Number.isInteger(configured) && configured >= 1 && configured <= 65535) return [configured];
    return [];
}

/**
 * Exécute les commandes de setup d'un service
 * @param {object} service - Service
 * @returns {Promise<void>}
 */
function buildCommandList(service) {
    const stored = commandList(service.buildCommands);
    return stored.length ? stored : commandList(service.buildCommand);
}

async function runSetupCommands(projectName, service) {
    const setupCommands = commandList(service.setupCommands);
    if (setupCommands.length === 0) return;
    logger.info(`Exécution des commandes de setup pour ${service.name}...`);
    await runPreparedCommands(projectName, service, 'setup', setupCommands);
}

async function runBuildCommands(projectName, service) {
    const commands = buildCommandList(service);
    if (commands.length === 0) {
        throw new Error('Aucune commande de build pour ce service');
    }
    logger.info(`Build de ${service.name}...`);
    await runPreparedCommands(projectName, service, 'build', commands);
}

/**
 * Démarre un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @param {boolean} runSetup - Exécuter les commandes de setup (défaut: true)
 * @returns {Promise<void>}
 */
export async function startService(projectName, serviceName, runSetup = true) {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    // Vérifier si le dossier existe
    if (!fs.existsSync(service.directory)) {
        throw new Error(`Le dossier du service n'existe pas: ${service.directory}`);
    }

    // Exécuter les commandes de setup si demandé
    if (runSetup) {
        await runSetupCommands(projectName, service);
        if (buildCommandList(service).length) {
            await runBuildCommands(projectName, service);
        }
    }

    logger.info(`Démarrage du service ${serviceName}...`);

    // Démarrer avec PM2
    const pm2Name = service.pm2Name || `${projectName}-${serviceName}`;
    
    try {
        // Vérifier si le processus existe déjà
        const status = await shell.getPm2ProcessStatus(pm2Name);
        
        if (status) {
            // Supprimer et recréer pour prendre en compte les changements de commande
            await shell.pm2Command(`delete ${pm2Name}`);
        }
        
        // Créer un nouveau processus (ou recréer après suppression)
        const launchCommand = prepareServiceCommand(commandForStart(service), service.directory);
        if (launchCommand && launchCommand !== commandForStart(service)) {
            const stored = service.startMode === 'dev' ? { devCommand: launchCommand } : { prodCommand: launchCommand };
            updateService(projectName, serviceName, { ...stored, command: launchCommand });
        }
        await ensureExecutableBins(service.directory);
        const forcedPort = service.forcePort ? normalizePort(service.port) : null;
        if (forcedPort) portRanges.assertPortAllowed(projectName, forcedPort);
        const command = forcedPort ? applyPortToCommand(launchCommand, forcedPort) : launchCommand;
        const ecosystemFile = writeServiceEcosystem(projectName, service, {
            command,
            pm2Name,
            port: forcedPort
        });
        await shell.execCommand(
            `pm2 start ${shellQuote(ecosystemFile)}`,
            forcedPort ? { env: { ...process.env, PORT: String(forcedPort) } } : {}
        );

        // Sauvegarder la configuration PM2
        await shell.pm2Command('save');
        
        logger.success(`Service ${serviceName} démarré (${pm2Name})`);
    } catch (error) {
        throw new Error(`Erreur lors du démarrage: ${error.message}`);
    }
}

/**
 * Arrête un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {Promise<void>}
 */
export async function stopService(projectName, serviceName) {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    const pm2Name = service.pm2Name || `${projectName}-${serviceName}`;

    logger.info(`Arrêt du service ${serviceName}...`);

    try {
        await shell.pm2Command(`stop ${pm2Name}`);
        await shell.pm2Command('save');
        logger.success(`Service ${serviceName} arrêté`);
    } catch (error) {
        throw new Error(`Erreur lors de l'arrêt: ${error.message}`);
    }
}

/**
 * Redémarre un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {Promise<void>}
 */
export async function restartService(projectName, serviceName) {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    logger.info(`Redémarrage du service ${serviceName}...`);

    try {
        await startService(projectName, serviceName, false);
    } catch (error) {
        throw new Error(`Erreur lors du redémarrage: ${error.message}`);
    }
}

/**
 * Récupère le statut d'un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {Promise<object>}
 */
export async function getServiceStatus(projectName, serviceName) {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    const pm2Name = service.pm2Name || `${projectName}-${serviceName}`;
    const pm2Status = await shell.getPm2ProcessStatus(pm2Name);

    if (!pm2Status) {
        return {
            name: serviceName,
            pm2Name,
            status: 'stopped',
            pid: null,
            uptime: null,
            restarts: 0,
            memory: null,
            cpu: null,
            crashLoop: false
        };
    }

    return {
        name: serviceName,
        pm2Name,
        status: pm2Status.pm2_env?.status || 'unknown',
        exitCode: pm2Status.pm2_env?.exit_code ?? null,
        pid: pm2Status.pid || null,
        uptime: pm2Status.pm2_env?.pm_uptime || null,
        restarts: pm2Status.pm2_env?.restart_time || 0,
        memory: pm2Status.monit?.memory || null,
        cpu: pm2Status.monit?.cpu || null,
        crashLoop: isCrashLoop(pm2Status)
    };
}

/**
 * Récupère le statut de tous les services d'un projet
 * @param {string} projectName - Nom du projet
 * @returns {Promise<Array>}
 */
export async function getAllServicesStatus(projectName) {
    const services = listServices(projectName);
    const result = [];
    const context = await listeningPortContext();

    for (const rawService of services) {
        const service = ensureStartModes(projectName, rawService);
        const status = await getServiceStatus(projectName, service.name);
        result.push({
            ...service,
            ...status,
            ports: portsForService(service, status, context),
            hasStartModes: serviceHasStartModes(service),
            publication: publicationForService(projectName, service)
        });
    }

    return result;
}

/**
 * Récupère les logs d'un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @param {number} lines - Nombre de lignes
 * @returns {Promise<string>}
 */
export async function getServiceLogs(projectName, serviceName, lines = 50, type = 'process') {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    if (type === 'setup' || type === 'build') {
        const text = readLogTail(serviceLogPath(projectName, serviceName, type), lines);
        return text || (type === 'setup'
            ? 'Aucun log d\'installation enregistré. Relancez l\'installation pour le conserver ici.'
            : 'Aucun log de build enregistré. Relancez le build pour le conserver ici.');
    }

    if (type === 'nginx') {
        const publication = publicationForService(projectName, service);
        if (!publication) return 'Aucune configuration Nginx ne publie ce service.';
        const logs = logFilePaths(publication.fileName);
        const access = readLogTail(logs.access, lines);
        const error = readLogTail(logs.error, lines);
        return [
            publication.summary,
            '',
            '--- Accès ---',
            access || 'Aucun journal d\'accès lisible.',
            '',
            '--- Erreurs ---',
            error || 'Aucun journal d\'erreur lisible.'
        ].join('\n');
    }

    const pm2Name = service.pm2Name || `${projectName}-${serviceName}`;
    
    try {
        return await shell.getPm2Logs(pm2Name, lines);
    } catch (error) {
        throw new Error(`Erreur lors de la récupération des logs: ${error.message}`);
    }
}

/**
 * Réinitialise les logs d'un service
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {Promise<void>}
 */
export async function resetServiceLogs(projectName, serviceName, type = 'process') {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    if (type === 'setup' || type === 'build') {
        const file = serviceLogPath(projectName, serviceName, type);
        if (fs.existsSync(file)) fs.writeFileSync(file, '');
        logger.success(`Logs ${type} du service ${serviceName} réinitialisés`);
        return;
    }
    if (type === 'nginx') {
        throw new Error('Les journaux Nginx se consultent ici et ne sont pas effacés depuis ce service');
    }

    const pm2Name = service.pm2Name || `${projectName}-${serviceName}`;
    
    try {
        await shell.pm2Command(`flush ${pm2Name}`);
        logger.success(`Logs du service ${serviceName} réinitialisés`);
    } catch (error) {
        throw new Error(`Erreur lors de la réinitialisation des logs: ${error.message}`);
    }
}

/**
 * Exécute uniquement le setup d'un service (sans le démarrer)
 * @param {string} projectName - Nom du projet
 * @param {string} serviceName - Nom du service
 * @returns {Promise<void>}
 */
export async function runBuildOnly(projectName, serviceName) {
    const service = getService(projectName, serviceName);
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }
    if (!fs.existsSync(service.directory)) {
        throw new Error(`Le dossier du service n'existe pas: ${service.directory}`);
    }
    await runBuildCommands(projectName, service);
    logger.success(`Build du service ${serviceName} terminé`);
}

export async function runSetupOnly(projectName, serviceName) {
    const service = getService(projectName, serviceName);
    
    if (!service) {
        throw new Error(`Le service ${serviceName} n'existe pas`);
    }

    // Vérifier si le dossier existe
    if (!fs.existsSync(service.directory)) {
        throw new Error(`Le dossier du service n'existe pas: ${service.directory}`);
    }

    logger.info(`Exécution du setup pour ${serviceName}...`);
    await runSetupCommands(projectName, service);
    logger.success(`Setup du service ${serviceName} terminé`);
}

/**
 * Démarre tous les services d'un projet
 * @param {string} projectName - Nom du projet
 * @param {boolean} runSetup - Exécuter les commandes de setup (défaut: true)
 * @returns {Promise<void>}
 */
export async function startAllServices(projectName, runSetup = true) {
    const services = listServices(projectName);
    
    if (services.length === 0) {
        throw new Error('Aucun service configuré pour ce projet');
    }

    logger.info(`Démarrage de tous les services de ${projectName}...`);

    for (const service of services) {
        try {
            await startService(projectName, service.name, runSetup);
        } catch (error) {
            logger.error(`Erreur pour ${service.name}: ${error.message}`);
        }
    }

    logger.success('Tous les services ont été traités');
}

/**
 * Arrête tous les services d'un projet
 * @param {string} projectName - Nom du projet
 * @returns {Promise<void>}
 */
export async function stopAllServices(projectName) {
    const services = listServices(projectName);
    
    if (services.length === 0) {
        return;
    }

    logger.info(`Arrêt de tous les services de ${projectName}...`);

    for (const service of services) {
        try {
            await stopService(projectName, service.name);
        } catch (error) {
            logger.error(`Erreur pour ${service.name}: ${error.message}`);
        }
    }

    logger.success('Tous les services ont été arrêtés');
}

export default {
    addService,
    removeService,
    updateService,
    setStartMode,
    setForcePort,
    getService,
    listServices,
    detectServiceCommands,
    startService,
    pm2StartOptions,
    writeServiceEcosystem,
    isCrashLoop,
    stopService,
    restartService,
    getServiceStatus,
    getAllServicesStatus,
    getServiceLogs,
    resetServiceLogs,
    runSetupOnly,
    runBuildOnly,
    startAllServices,
    stopAllServices
};
