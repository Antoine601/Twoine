#!/usr/bin/env node

/**
 * Serveur Web pour la gestion des projets
 * Interface Web alternative à la CLI
 */

import express from 'express';
import { fileURLToPath } from 'url';
import path from 'path';
import apiRouter from './api.js';
import projects from '../modules/projects.js';
import logger from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.WEB_PORT || 3847;

// Sans ça, Express renvoie 304 sans corps. Le navigateur relance alors la requête.
app.disable('etag');

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// L'interface est un seul fichier HTML : il doit toujours être relu après une modification.
app.use((req, res, next) => {
    if (req.path === '/' || req.path.endsWith('.html')) {
        res.set('Cache-Control', 'no-store');
    }
    next();
});

// Servir les fichiers statiques du frontend
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
app.use('/api', apiRouter);

// SPA fallback - toutes les routes non-API renvoient index.html
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
    logger.error(err?.message || String(err));
    if (res.headersSent) return next(err);
    res.status(500).json({ success: false, error: err?.message || 'Erreur interne du serveur' });
});

/**
 * Démarrage du serveur
 */
async function start() {
    try {
        // Initialiser la configuration
        projects.initConfigDir();
        logger.initLogDir();

        app.listen(PORT, () => {
            console.log(`\n🌐 Interface Web démarrée sur http://localhost:${PORT}\n`);
            logger.info(`Serveur Web démarré sur le port ${PORT}`);
        });
    } catch (error) {
        console.error(`Erreur fatale: ${error.message}`);
        process.exit(1);
    }
}

start();
