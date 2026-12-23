<p align="center">
  <img src="docs/logo.png" alt="Twoine" width="420" />
</p>

<p align="center">
  <strong>Gérez vos sites et vos applications sur un serveur Ubuntu, depuis une seule interface.</strong>
</p>

<p align="center">
  <img src="https://readme-typing-svg.herokuapp.com?font=Outfit&weight=600&size=22&pause=1200&color=216CF3&center=true&vCenter=true&width=640&lines=D%C3%A9posez+vos+fichiers;D%C3%A9marrez+vos+services;Publiez+vos+sites+en+HTTPS;Suivez+ce+qui+tourne" alt="Twoine en une phrase" />
</p>

<p align="center">
  <a href="https://github.com/Antoine601/Twoine"><img src="https://img.shields.io/github/stars/Antoine601/Twoine?style=for-the-badge&logo=github&color=216CF3&labelColor=000415" alt="Stars" /></a>
  <a href="https://github.com/Antoine601/Twoine/releases"><img src="https://img.shields.io/github/v/release/Antoine601/Twoine?style=for-the-badge&color=2393F4&labelColor=000415" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Ubuntu-22.04-E95420?style=for-the-badge&logo=ubuntu&logoColor=white" alt="Ubuntu 22.04" />
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Licence-MIT-216CF3?style=for-the-badge&labelColor=000415" alt="Licence MIT" />
</p>

<p align="center">
  <a href="#a-quoi-ca-sert">À quoi ça sert</a> ·
  <a href="#en-4-gestes">En 4 gestes</a> ·
  <a href="#captures">Captures</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#api">API</a>
</p>

<p align="center">
  <img src="https://skillicons.dev/icons?i=nodejs,express,react,nginx,ubuntu,mysql,mongodb,postgres" alt="Technologies Twoine" />
</p>

---

## À quoi ça sert

Twoine est le tableau de bord de votre serveur.

Vous créez un projet, vous y déposez vos fichiers, vous démarrez le site, puis vous le publiez avec Nginx et HTTPS. Les bases de données, les ports et l’état des services restent visibles au même endroit.

L’interface web écoute le port **3847**. Une instance est en ligne sur [twoine.vitagroup.fr](https://twoine.vitagroup.fr).

> Les captures viennent de cette instance. Le compte, les ports et les noms SFTP sont floutés.

## En 4 gestes

| 1. Créer | 2. Déposer | 3. Démarrer | 4. Publier |
| :---: | :---: | :---: | :---: |
| Un projet, un dossier, un accès SFTP | Les fichiers du site, par SFTP ou depuis le navigateur | Le service tourne, les journaux sont lisibles | Nginx, domaine et certificat HTTPS |

## Captures

### Vue d’ensemble

Le tableau de bord montre combien de projets et de services sont en ligne.

![Tableau de bord Twoine](docs/screenshots/tableau-de-bord.png)

### Projets

Chaque projet a son espace. On le range, on l’ouvre, on voit s’il tourne.

![Liste des projets](docs/screenshots/projets.png)

### Services

Sur un projet, on démarre, on arrête, on lit les journaux et on voit le domaine publié.

![Services d’un projet](docs/screenshots/projet-goi.png)

### Le reste du serveur

| Bases de données | Nginx | HTTPS |
| :---: | :---: | :---: |
| ![Bases de données](docs/screenshots/bases-de-donnees.png) | ![Nginx](docs/screenshots/nginx.png) | ![SSL](docs/screenshots/ssl.png) |

| Ports | PM2 |
| :---: | :---: |
| ![Plages de ports](docs/screenshots/plages-de-ports.png) | ![Statut PM2](docs/screenshots/statut-pm2.png) |

## Ce que vous pouvez faire

- Créer un projet isolé, avec un utilisateur SFTP limité à ce projet
- Envoyer plusieurs fichiers, parcourir les dossiers, télécharger
- Ajouter un service Node.js, PHP, HTML ou Python
- Démarrer, arrêter, builder et lire les journaux
- Voir si le site est publié, même si le processus est arrêté
- Détecter les bases MySQL, MongoDB et PostgreSQL, puis les ouvrir
- Créer une configuration Nginx et un certificat Let’s Encrypt
- Réserver des plages de ports par projet
- Chercher un projet, un service, un domaine ou un processus

## Installation

**Prérequis :** Ubuntu 22.04 et un accès `sudo`. Le script `install.sh` est le fichier à publier dans la release GitHub.

Depuis une release :

```bash
curl -fsSL https://github.com/Antoine601/Twoine/releases/latest/download/install.sh | sudo bash
```

Depuis le dépôt :

```bash
git clone https://github.com/Antoine601/Twoine.git
cd Twoine
sudo bash install.sh
```

Ouvrez ensuite [http://localhost:3847](http://localhost:3847).

Pour la ligne de commande :

```bash
sudo npm start
```

Mise à jour :

```bash
npm run update
```

## Premier parcours

1. Connectez-vous à l’interface.
2. Créez un projet.
3. Déposez les fichiers dans le projet.
4. Ajoutez le service et démarrez-le.
5. Publiez le domaine, puis activez HTTPS.

## API

<details>
<summary>Voir les routes principales</summary>

**Projets et services**

- `GET /api/projects`
- `POST /api/projects`
- `POST /api/projects/:name/services`
- `POST /api/projects/:name/services/:serviceName/start`
- `POST /api/projects/:name/services/:serviceName/stop`
- `GET /api/projects/:name/services/:serviceName/logs`

**Fichiers, bases, Nginx, SSL**

- `GET /api/projects/:name/files`
- `POST /api/projects/:name/files/upload`
- `GET /api/databases`
- `GET /api/nginx/configs`
- `GET /api/ssl/certificates`
- `GET /api/pm2/status`
- `GET /api/search`

</details>

## Dépôt

<p align="center">
  <img src="https://github-readme-stats.vercel.app/api/pin/?username=Antoine601&repo=Twoine&hide_border=true&bg_color=000415&title_color=2393F4&text_color=FFFFFF&icon_color=216CF3" alt="Carte du dépôt Twoine" />
</p>

## Licence

Le `package.json` déclare la licence MIT. Aucun fichier `LICENSE` n’est présent dans le dépôt.

## Auteur

**Antoine601** · [GitHub](https://github.com/Antoine601) · [Issues](https://github.com/Antoine601/Twoine/issues)
