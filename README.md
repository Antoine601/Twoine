# Twoine

Twoine est un gestionnaire de projets pour un serveur **Ubuntu 22.04**. Il réunit, dans une interface web et une interface en ligne de commande, la création de projets isolés, le dépôt de fichiers en SFTP, le lancement des services avec PM2, la publication Nginx, les certificats SSL, les bases de données et le suivi des ports.

L’interface web tourne sur le port **3847**. Une instance de production est disponible sur [twoine.vitagroup.fr](https://twoine.vitagroup.fr).

Les captures ci-dessous viennent de cette instance. Le nom du compte connecté, les identifiants de bases et les adresses internes ont été masqués.

## À quoi sert Twoine

Sur un serveur qui héberge plusieurs applications, Twoine donne un cadre commun :

- chaque projet vit dans `/var/www/<projet>` avec un utilisateur SFTP dédié ;
- chaque service est un processus PM2, avec commande de démarrage, port et journaux ;
- chaque site public passe par une configuration Nginx, éventuellement en HTTPS ;
- les bases MySQL, MongoDB et PostgreSQL se découvrent, se testent et s’assignent à un projet ;
- les plages de ports évitent que deux services se marchent dessus.

L’interface se rafraîchit automatiquement toutes les 15 secondes. Une recherche globale, avec un filtre de portée, retrouve un projet, un service, une configuration Nginx, un certificat, une base, une clé API, un utilisateur, un processus PM2 ou un modèle IA.

## Tableau de bord

Le tableau de bord résume le serveur : nombre de projets, nombre de services, services en ligne et services arrêtés. Les projets récents sont groupés en dossiers, avec le compte SFTP, le nombre de services actifs et l’état du projet. Depuis cette page, on crée un projet ou on régénère tous les scripts.

![Tableau de bord Twoine](docs/screenshots/tableau-de-bord.png)

## Projets et accès SFTP

La page Projets liste les environnements du serveur. Un projet peut être rangé dans un dossier, renommé ou supprimé. La création prépare le dossier du projet, l’utilisateur SFTP en chroot et les scripts de gestion.

![Liste des projets](docs/screenshots/projets.png)

Chaque projet a cette structure :

```
/var/www/nom-projet/
├── sites/              # Fichiers accessibles en SFTP
│   ├── service1/
│   └── service2/
├── scripts/            # Scripts générés : start, stop, restart, status
└── project.json        # Configuration du projet
```

L’utilisateur SFTP s’appelle `sftp_<projet>`. Il est limité à son projet, sans shell (`nologin`). Le mot de passe se change depuis la fiche du projet. Un gestionnaire de fichiers web permet aussi de parcourir l’arborescence, de créer des dossiers, de renommer, de télécharger et d’envoyer plusieurs fichiers avec une barre de progression.

## Services, ports et publication

La fiche d’un projet montre ses services, leur état, le mode de démarrage développement ou production, le port écouté et le domaine publié par Nginx. On peut tout démarrer ou tout arrêter, ajouter un service, lancer un build, consulter les journaux et forcer un port.

![Services du projet GOI](docs/screenshots/projet-goi.png)

À la création d’un service, Twoine propose une pile : Node.js, PHP, HTML ou Python, avec détection automatique du type d’application. La commande de démarrage peut différer entre développement et production. Le port est détecté automatiquement ; on peut aussi le forcer. Si la commande de production n’écoute pas le port prévu, l’interface le signale.

Un service publié affiche le domaine Nginx. Si le site est servi en statique depuis un dossier `dist` alors que le processus PM2 est arrêté, Twoine l’indique : la page reste joignable grâce à Nginx. Les journaux sont séparés en onglets Processus, Installation, Build et Nginx.

Les commandes finies, comme un build, démarrent sans redémarrage automatique. Les services longs sont suivis par PM2. Un processus qui redémarre en boucle est signalé dans l’interface.

## Statut PM2

La page Statut PM2 regroupe les processus par projet. Pour chacun, elle affiche l’état, le port détecté, le port défini, le PID, le CPU, la mémoire, le nombre de redémarrages et la commande. Un port forcé se distingue du mode automatique.

![Statut PM2 groupé par projet](docs/screenshots/statut-pm2.png)

## Bases de données

Twoine détecte les bases présentes sur le serveur. MySQL, MongoDB et PostgreSQL sont pris en charge. Chaque base peut être testée, assignée à un projet, ouverte dans l’éditeur intégré, ou retirée d’un projet.

![Bases de données détectées](docs/screenshots/bases-de-donnees.png)

L’éditeur permet de parcourir les tables MySQL ou PostgreSQL, de lire leur structure et leurs données page par page, et d’exécuter une requête. Pour MongoDB, on parcourt les collections, on lance une opération JSON et on importe un fichier BSON par glisser-déposer.

Les administrateurs voient toutes les bases. Un utilisateur standard ne voit que les bases des projets qui lui sont assignés. La chaîne de connexion se copie depuis la fiche de la base ; elle n’apparaît pas dans les captures de ce README.

## Nginx

La page Nginx liste les sites, reverse proxies et publications statiques. On crée une configuration, on l’active ou on la désactive, on l’édite en formulaire ou en fichier brut, on lit les journaux d’accès et d’erreurs, on restaure la version précédente, on teste la configuration et on recharge Nginx.

![Configurations Nginx](docs/screenshots/nginx.png)

Une configuration peut viser un port local, un autre hôte du réseau, ou un dossier statique. Les redirections de chemin, par exemple `/atmos` vers un autre service, se règlent dans la même fiche. Les sites se rangent dans des dossiers. La taille maximale d’envoi, les pages d’erreur et la configuration globale de Nginx se modifient aussi depuis cette page.

## Certificats SSL

La page SSL obtient, installe et renouvelle des certificats Let’s Encrypt. Chaque certificat affiche le domaine, la validité, les dates d’émission et d’expiration, et les chemins des fichiers. On peut consulter les détails, renouveler, vérifier, télécharger le certificat et gérer le renouvellement automatique via `certbot.timer`. Des modèles accélèrent la création.

![Certificats SSL](docs/screenshots/ssl.png)

## Plages de ports

Chaque projet peut recevoir une ou plusieurs plages de ports, avec un libellé. Un projet sans plage accepte tous les ports. On peut appliquer la même plage à tous les projets, filtrer la liste, puis ouvrir une ligne pour modifier les plages d’un projet.

![Plages de ports par projet](docs/screenshots/plages-de-ports.png)

## Comptes, clés API et modèles IA

L’interface web a une authentification multi-utilisateurs. Un administrateur gère les comptes, les rôles et les projets assignés. Les clés API servent aux appels programmatiques : création, régénération et suivi d’usage. La page Modèles IA permet d’installer des modèles locaux, de voir leur état et de les interroger depuis Twoine.

Ces écrans contiennent des secrets. Ils ne sont pas illustrés ici.

## Export et import

Depuis la barre latérale, un administrateur peut exporter la configuration Twoine et la réimporter. Cela sert à sauvegarder ou à déplacer la description des projets, sans remplacer une sauvegarde des fichiers applicatifs eux-mêmes.

## Interface en ligne de commande

La CLI reste disponible pour créer un projet, gérer les services et lancer les menus interactifs.

```bash
sudo npm start
sudo npm run dev
```

## Prérequis

- Ubuntu 22.04 LTS
- Node.js 20 ou plus
- PM2 installé globalement : `npm install -g pm2`
- Nginx, pour la publication des sites
- Certbot, pour les certificats Let’s Encrypt
- MySQL, MongoDB ou PostgreSQL, selon les bases à gérer
- Accès root (`sudo`)

## Installation

```bash
git clone https://github.com/Antoine601/Twoine.git
cd Twoine
npm install
```

Lancer l’interface web :

```bash
sudo npm run web
```

En développement, avec rechargement automatique :

```bash
sudo npm run web:dev
```

L’interface est alors accessible sur [http://localhost:3847](http://localhost:3847).

## Mise à jour

```bash
npm run update
```

Cette commande récupère `origin/main`, réinstalle les dépendances, puis il faut redémarrer le processus Twoine.

## Parcours courant

1. Se connecter à l’interface web.
2. Créer un projet et noter l’utilisateur SFTP.
3. Envoyer les fichiers dans `sites/`, par SFTP ou avec le gestionnaire de fichiers.
4. Ajouter chaque service, choisir la pile, vérifier le port et la commande de démarrage.
5. Démarrer le service, puis lire les journaux si le démarrage échoue.
6. Créer la configuration Nginx, puis le certificat SSL si le site doit être en HTTPS.
7. Assigner la base de données au projet si l’application en a besoin.

Connexion SFTP :

```bash
sftp sftp_nom-projet@votre-serveur
```

## API REST

L’interface web s’appuie sur une API REST. Les appels authentifiés envoient les en-têtes de session. Les principaux groupes :

### Projets et services

- `GET /api/projects` — liste des projets
- `GET /api/projects/:name` — détail d’un projet
- `POST /api/projects` — créer un projet
- `PUT /api/projects/:name/rename` — renommer un projet
- `DELETE /api/projects/:name` — supprimer un projet
- `GET /api/projects/:name/services` — liste des services
- `POST /api/projects/:name/services` — ajouter un service
- `PUT /api/projects/:name/services/:serviceName` — modifier un service
- `POST /api/projects/:name/services/:serviceName/start` — démarrer
- `POST /api/projects/:name/services/:serviceName/stop` — arrêter
- `POST /api/projects/:name/services/:serviceName/restart` — redémarrer
- `POST /api/projects/:name/services/:serviceName/build` — lancer le build
- `GET /api/projects/:name/services/:serviceName/logs` — journaux
- `POST /api/projects/:name/services/:serviceName/force-port` — forcer le port
- `POST /api/projects/:name/services/:serviceName/start-mode` — mode développement ou production

### Fichiers

- `GET /api/projects/:name/files` — lister un dossier
- `POST /api/projects/:name/files/upload` — envoyer des fichiers
- `GET /api/projects/:name/files/download` — télécharger un fichier
- `POST /api/projects/:name/files/mkdir` — créer un dossier
- `PUT /api/projects/:name/files/rename` — renommer
- `DELETE /api/projects/:name/files` — supprimer

### Bases de données

- `GET /api/databases` — liste des bases
- `POST /api/databases/mysql` — créer une base MySQL
- `POST /api/databases/mongodb` — créer une base MongoDB
- `POST /api/databases/postgresql` — créer une base PostgreSQL
- `POST /api/databases/:id/assign` — assigner une base à un projet
- `GET /api/databases/:id/connection-string` — chaîne de connexion
- `POST /api/databases/:id/query` — exécuter une requête
- `POST /api/databases/:id/import-bson` — importer un fichier BSON

### Nginx, SSL et ports

- `GET /api/nginx/configs` — configurations Nginx
- `POST /api/nginx/configs` — créer une configuration
- `POST /api/nginx/reload` — recharger Nginx
- `POST /api/nginx/test` — tester la configuration
- `GET /api/ssl/certificates` — certificats
- `POST /api/ssl/certificates` — obtenir un certificat
- `POST /api/ssl/certificates/:id/renew` — renouveler
- `GET /api/port-ranges` — plages de ports
- `PUT /api/port-ranges/:projectName` — modifier les plages d’un projet
- `GET /api/pm2/status` — statut PM2
- `GET /api/search` — recherche globale

### Comptes et administration

- `POST /api/auth/login` — connexion
- `GET /api/users` — utilisateurs
- `GET /api/api-keys` — clés API
- `GET /api/admin/ai-models` — modèles IA
- `POST /api/export` — exporter la configuration
- `POST /api/import` — importer la configuration

## Architecture

```
src/
├── config/
│   └── constants.js
├── modules/
│   ├── projects.js         # Projets
│   ├── services.js         # Services PM2
│   ├── scripts.js          # Scripts bash
│   ├── databases.js        # MySQL, MongoDB, PostgreSQL
│   ├── sftp.js             # Utilisateurs SFTP
│   ├── fileManager.js      # Gestionnaire de fichiers
│   ├── nginx.js            # Configurations Nginx
│   ├── nginxSite.js        # Génération des sites Nginx
│   ├── ssl.js              # Certificats Let’s Encrypt
│   ├── portRanges.js       # Plages de ports
│   ├── users.js            # Comptes et permissions
│   ├── apiKeys.js          # Clés API
│   ├── aiModels.js         # Modèles IA
│   └── layout.js           # Dossiers de l’interface
├── ui/
│   └── menu.js             # Menus CLI
├── utils/
│   ├── logger.js
│   └── shell.js
├── web/
│   ├── server.js           # Serveur Express
│   ├── api.js              # Routes REST
│   └── public/
│       └── index.html      # Interface React
└── index.js                # Point d’entrée CLI
```

## Technologies

**Serveur**

- Node.js 20+
- Express
- PM2
- Nginx
- Certbot
- mysql2, mongodb, pg

**Interface**

- React 18
- Tailwind CSS
- Lucide
- Un seul fichier HTML, sans étape de build

**CLI**

- Inquirer
- Chalk, Boxen, Figlet

## Sécurité

- Chaque projet a son utilisateur SFTP, en chroot, sans shell.
- Les mots de passe, clés API et chaînes de connexion ne doivent pas être publiés.
- Twoine s’exécute avec les droits root, car il gère les utilisateurs système, SSH, Nginx, Certbot et PM2.
- Sauvegardez `/etc/ssh/sshd_config` et les configurations Nginx avant une modification importante.
- Les journaux sont dans `/var/log/nodejs-project-manager/`.
- La configuration est dans `/etc/nodejs-project-manager/`.

## Contribution

1. Fork du dépôt
2. Branche : `git checkout -b feature/ma-fonctionnalite`
3. Commit
4. Push
5. Pull request

## Licence

Le fichier `package.json` déclare la licence MIT. Aucun fichier `LICENSE` n’est présent dans le dépôt.

## Auteur

**Antoine601**

- GitHub : [@Antoine601](https://github.com/Antoine601)
- Dépôt : [Twoine](https://github.com/Antoine601/Twoine)
- Suivi : [Issues](https://github.com/Antoine601/Twoine/issues)
