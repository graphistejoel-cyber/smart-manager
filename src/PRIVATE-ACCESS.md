# SMART MANAGER — espace privé du personnel

## Principe d'accès

SMART MANAGER est une application professionnelle privée de FLO LA BOSS SHOP. La boutique publique et SMART MANAGER restent deux applications distinctes. Les clients ne reçoivent aucun compte SMART MANAGER et les données métier ne sont renvoyées qu'aux sessions authentifiées.

La connexion du personnel accepte :
- l'adresse e-mail enregistrée sur le compte, ou
- le numéro de téléphone enregistré sur le compte (format local de 8 à 15 chiffres ou format international avec `+`),
- dans les deux cas, le mot de passe individuel associé au compte.

Le numéro de téléphone n'est pas, dans cette version, un code SMS à usage unique. Il sert d'identifiant alternatif avec le mot de passe. L'envoi d'un OTP SMS n'est pas activé.

## Création du premier compte directeur

Dans le fichier `.env` du serveur, renseigner :

```env
ADMIN_NAME=Responsable FLO LA BOSS
ADMIN_EMAIL=adresse-privee@example.com
ADMIN_PHONE=+228XXXXXXXX
ADMIN_PASSWORD=un-mot-de-passe-long-et-unique
```

Au moins `ADMIN_EMAIL` ou `ADMIN_PHONE` doit être renseigné. Le mot de passe initial doit contenir au moins 12 caractères.

Puis exécuter :

```bash
npm run db:migrate
npm run db:admin
```

## Comptes de l'équipe

Depuis SMART MANAGER, un directeur peut créer un compte en renseignant au moins un identifiant (e-mail ou téléphone), un mot de passe temporaire d'au moins 12 caractères et le rôle correspondant. L'employé devra recevoir ses identifiants par un canal privé. Ne jamais publier ces identifiants dans la boutique ou dans un dépôt Git.

Les rôles disponibles restent `DIRECTOR`, `CASHIER`, `ORDERS` et `DELIVERY`. Les actions sensibles sont journalisées. Le compte du dernier directeur actif ne peut pas être désactivé ni rétrogradé.

## Publication privée

Utiliser une adresse dédiée telle que `manager.votredomaine.tld` pour l'interface privée, distincte de l'adresse publique de la boutique. Activer HTTPS, conserver l'API et PostgreSQL sur un hébergement serveur, limiter les origines CORS à l'interface et à la passerelle nécessaires, et ne jamais exposer `DATABASE_URL`, `JWT_SECRET` ou `SHOP_API_KEY` dans le navigateur.

La page de connexion peut être visible à une personne qui connaît l'URL ; cela ne lui donne aucun accès aux données. Toutes les routes métier restent protégées par le contrôle de session et les rôles côté serveur. Pour un verrouillage réseau supplémentaire, une couche d'accès privé peut être ajoutée lors du déploiement, en veillant à ne pas empêcher les employés autorisés à utiliser l'identifiant téléphonique.
