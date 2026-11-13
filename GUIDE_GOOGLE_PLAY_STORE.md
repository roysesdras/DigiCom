# 🚀 Guide Pas à Pas : Publication de DigiCom sur Google Play Store (TWA / PWABuilder)

Ce document récapitule **toutes les étapes obligatoires**, de la validation du compte développeur jusqu'à la mise en ligne finale sur le Google Play Store.

---

## 📌 Vue d'ensemble de l'architecture
* **Application mobile encapsulée (TWA) :** `https://chat.digiroys.com`
* **Site web officiel / Vitrine :** `https://digicom.digiroys.com`
* **Digital Asset Links :** `https://chat.digiroys.com/.well-known/assetlinks.json`
* **Package ID Android :** `com.digiroys.digicom`

---

## 🔹 Étape 1 : Finaliser la validation du compte Google Play Console
1. **Validation d'identité :**
   * Fournir le document officiel demandé par Google (Pièce d'identité / Passeport + Justificatif de domicile).
   * Si compte organisation : numéro D-U-N-S et extrait d'immatriculation.
2. **Attendre l'approbation :**
   * Le délai moyen de validation par Google est de **24 à 48 heures**.

---

## 🔹 Étape 2 : Générer le Bundle Android (.aab) avec PWABuilder
1. Rendez-vous sur **[https://www.pwabuilder.com/](https://www.pwabuilder.com/)**.
2. Entrez l'URL exacte : `https://chat.digiroys.com`.
3. Cliquez sur **« Start »** pour lancer l'audit PWA (le score doit être vert).
4. Cliquez sur **« Package for Stores »** puis choisissez **« Android »**.
5. Dans le panneau de configuration Android :
   * **Package ID :** `com.digiroys.digicom`
   * **App Name :** `DigiCom`
   * **Short Name :** `DigiCom`
   * **Version Name :** `1.0.0`
   * **Version Code :** `1`
   * **Host :** `chat.digiroys.com`
   * **Start URL :** `/`
   * **Theme Color :** `#0b1216`
   * **Background Color :** `#070b0e`
   * **Splash screen / Icon :** Utiliser `/img/icon-512.png`.
6. **Clé de signature (Signing Key) :**
   * Choisissez **« Generate a new key »** (ou fournissez votre Keystore existant).
   * ⚠️ **TRÈS IMPORTANT :** Téléchargez et conservez précieusement le fichier `.keystore` et les mots de passe générés. Sans eux, impossible de publier de futures mises à jour !
7. Cliquez sur **« Generate Package »** et téléchargez le fichier ZIP.
   * Ce ZIP contient le fichier **`.aab`** (Android App Bundle) à téléverser sur Google Play Console.
   * Il contient également l'empreinte **SHA-256 Fingerprint**.

---

## 🔹 Étape 3 : Activer les Digital Asset Links (assetlinks.json)
Le fichier `assetlinks.json` prouve à Google que vous possédez le site `chat.digiroys.com`. Cela supprime automatiquement la barre d'adresse de Chrome sur le téléphone.

1. Récupérez l'empreinte SHA-256 fournie dans le rapport PWABuilder.
2. Mettez-la à jour dans le fichier sur le serveur :
   * Fichier : `/root/gestion-vps/digicom/public/.well-known/assetlinks.json`
   ```json
   [{
     "relation": ["delegate_permission/common.handle_all_urls"],
     "target": {
       "namespace": "android_app",
       "package_name": "com.digiroys.digicom",
       "sha256_cert_fingerprints": [
         "2D:E4:24:FE:4F:38:A3:30:C0:2F:84:E1:64:37:DC:58:E6:9B:59:EE:58:A9:43:FD:3A:0C:7A:CC:4C:6C:0A:19",
         "52:55:0F:94:32:F5:20:D0:63:A2:19:EB:E0:5F:A9:F4:FD:71:77:74:99:64:5D:E0:3B:58:E0:52:58:16:42:4C",
         "8C:9A:4E:A4:CB:D1:3F:B2:3C:C2:16:CE:D7:20:AC:51:95:27:4F:4B:FE:05:4C:38:6C:DC:09:72:B6:C4:B7:FC"
       ]
     }
   }]
   ```
3. *(Optionnel Google Play App Signing)* : Lorsque Google Play signera l'application, il attribuera également sa propre clé SHA-256 (visible dans : *Play Console > Configuration > Intégrité de l'application*). Il suffira d'ajouter cette 2e empreinte dans la liste des empreintes.
4. **Vérification :** Testez avec l'outil officiel Google :
   * [Google Asset Links Tool](https://developers.google.com/digital-asset-links/tools/generator)

---

## 🔹 Étape 4 : Préparer les visuels pour la fiche Play Store
Google impose des dimensions strictes pour les images de présentation :

| Élément | Dimensions obligatoires | Format | Emplacement généré |
| :--- | :--- | :--- | :--- |
| **Icône de l'application** | 512 x 512 px | PNG 32 bits (fond sombre opaque `#070b0e`, sans alpha) | Prêt dans : [`/public/img/playstore-icon-512.png`](file:///root/gestion-vps/digicom/public/img/playstore-icon-512.png) |
| **Graphique de fonctionnalité (Bannière)** | 1024 x 500 px | JPG ou PNG (24 bits sans alpha) | À fournir ou générer (bannière 1024x500) |
| **Captures d'écran Smartphone** | Min. 2 captures (4 à 8 recommandées), min. 1080 px | Format 16:9 ou 9:16 (ex. 1080 x 2400 px) | Prêt dans : `/public/img/screen1.jpg`, `screen2.jpg` |
| **Captures Tablette 7" & 10"** | Optionnel mais valorisant pour le référencement | PNG / JPG | Optionnel |

---

## 🔹 Étape 5 : Compléter la fiche sur Google Play Console

### 1. Informations de base
* **Nom de l'application :** `DigiCom - Messagerie Privée` (max 30 car.)
* **Description courte :** `Messagerie souveraine, chiffrée et instantanée. Échangez en toute confidentialité.` (max 80 car.)
* **Description complète :** Reprenez les arguments de la landing page (chiffrement, zéro publicité, salons d'équipe, notes vocales, souveraineté).

### 2. Coordonnées & Liens obligatoires
* **Site web officiel :** `https://digicom.digiroys.com`
* **Email de contact :** `contact@digiroys.com` (ou votre email pro)
* **Conditions d'utilisation (CGU) :** `https://digicom.digiroys.com/conditions-utilisation`
* **Politique de confidentialité (URL) :** `https://digicom.digiroys.com/politique-confidentialite`

### 3. Questionnaire relatif au contenu (IARC)
* Catégorie : **Communication / Messagerie**.
* Partage de position physique : Non.
* Achats numériques : Non.
* Contenu généré par les utilisateurs : Oui (messages entre membres).
* Résultat attendu : Classification PEGI 3 ou 12+.

### 4. Sécurité des données (Data Safety Section)
* L'application collecte-t-elle des données ? Oui (Identifiants : nom d'utilisateur, numéro/email de compte, messages et médias pour le fonctionnement du service).
* Les données sont-elles partagées avec des tiers ? **NON**.
* Les données sont-elles chiffrées en transit ? **OUI (HTTPS/TLS)**.
* L'utilisateur peut-il demander la suppression de ses données ? **OUI** (indiquer l'URL ou la procédure).

### 5. URL de suppression de compte (Obligation Google Play 2024)
Google impose une URL où un utilisateur peut demander la suppression de son compte sans forcément avoir l'app installée.
* **URL officielle conforme :** `https://digicom.digiroys.com/suppression-compte`

---

## 🔹 Étape 6 : La Phase de Test Fermé (Règle Google Play)
> ⚠️ **Important pour les comptes développeurs personnels créés après nov. 2023 :**  
> Google impose que toute nouvelle application passe par une phase de **test fermé** :
> * Minimum **20 testeurs** (ou 12 selon les dernières règles régionales).
> * Les testeurs doivent avoir l'application installée pendant **14 jours consécutifs**.
> * Après ces 14 jours, le bouton **« Demander l'accès à la production »** se débloque.

---

## 🔹 Étape 7 : Lancement en Production & Validation
1. Créez la version dans **Production**.
2. Téléversez le fichier `.aab` validé.
3. Rédigez les notes de version :  
   * *« Version 1.0.0 initiale de DigiCom : messagerie instantanée souveraine et chiffrée. »*
4. Cliquez sur **« Examiner et déployer »**.
5. Examen par les équipes de Google (généralement **2 à 5 jours ouvrés**).
6. Félicitations, **DigiCom est officiellement en ligne sur Google Play** ! 🎉
