# Smart Scan · Le Vibetelier 2.2.1

Tab enregistre directement les prix reconnus. En cas de doute, le bandeau et l’historique affichent « À vérifier ». Clique sur la coche ou le point d’exclamation pour annuler le dernier scan. Un prix illisible ou plusieurs montants contradictoires sans majorité sont ignorés.

Dans Dofus au premier plan, survole une fiche ou ouvre l’HDV, puis appuie brièvement sur Tab sans modificateur. Le raccourci reste transmis au jeu. Si le jeu l’utilise déjà, choisis F1 à F11. La vérification des conflits détecte les réservations Windows, pas les raccourcis internes du jeu. « Tester dans 3 s » laisse le temps de revenir dans Dofus et de survoler une fiche sans enregistrer.

- Une fiche d’équipement renseigne un formulaire vide et affiche sa moyenne séparément du coût de craft.
- Une fenêtre d’achat a priorité sur une infobulle voisine. Les offres et les moyennes sont conservées séparément. Pour les ingrédients de la calculatrice ouverte, sélectionne la taille du lot voulu. Les prix scannés remplacent aussi les prix saisis dans les champs correspondants.
- Les listes d’achat utilisent les moyennes visibles. Une annonce en vente ne compte jamais comme un encaissement. Le scan fonctionne également depuis l’Historique, sans recette ouverte. Les coûts des recettes en cours sont actualisés pour les lots compatibles.
- En recette, le titre peut sélectionner l’équipement dans une fiche vide. Les quantités viennent du service de recettes existant. Survole un ingrédient pour lire sa moyenne.
- Scanne uniquement les bilans de concassage pour un seul exemplaire. Le coefficient et la valeur estimée des runes remplissent les champs vides compatibles. Vérifie les frais avant d’enregistrer le brisage. Les icônes de runes obtenues ne sont pas décodées.


Le scan utilise l’OCR local Windows. Les images du jeu restent en mémoire uniquement pendant la lecture. Le profil WebView2 local conserve les préférences et l’historique Smart Scan, séparément des sauvegardes de sessions. Les fonctions existantes de recherche, recettes et icônes peuvent accéder à Dofusdu.de.

Cette version cible l’interface française illustrée par les captures Dofus 3.8. Un affichage différent, une fenêtre masquée, une police ou une échelle différente peuvent dégrader la lecture. 

## Validation du 19 décembre 2026

Sur les 23 fichiers fournis, 18 fichiers ont des empreintes distinctes. Les scènes sont répétées et se répartissent en 9 cas. Ces exemples ont servi au réglage et aux tests de régression. Ils ne mesurent pas la précision sur de nouvelles scènes.

Le scanner cherche des libellés à plusieurs échelles dans la zone cliente visible de Dofus.exe puis regroupe les zones de texte pour trois lectures Windows OCR. Le canal bleu atténue les symboles jaunes, dont la présence est contrôlée séparément. Le gras du titre, les chiffres blancs sur fond sombre, les libellés gris et les espaces de milliers guident la segmentation. Les lignes HDV de ces captures sont espacées d’environ 76 px en achat, 56 px en vente et 41 px dans la fenêtre de lots. Le scanner limite les listes aux huit premières lignes en achat et dix en vente.

| Cas | Valeurs attendues en K |
|---|---|
| Ceinture de Grouillot, avec et sans recette | 10 919 |
| Relique d’Incarnam, Bottes de l’Aventurier | 125, lot estimé de 3 à 375 |
| Rune Age, avec infobulle Rune Cri à côté | Moyenne 124, offres 107 / 1 197 / 12 288 / 129 990 |
| Avoine | Moyenne 11, offres 98 / 177 / 1 858 / 10 842 |
| Liste de runes | 124 / 128 / 3 049 / 1 738 / 1 675 / 2 015 / 1 648 / 1 669 |
| Ressources, dont un nom sur deux lignes | 1 173 / 531 / 251 / 11 / 9 168 / 1 335 / 2 986 / 64 |
| Annonces | 998 / 142 / 142 |
| Concassage | 159 %, objets 10 919 et runes 15 335 |

Les 10 tests Rust et les 70 comparaisons de montants avec nom et taille de lot passent. Temps mesurés sur images déjà décodées avec moteur initialisé, environ 42 à 156 ms par image lors du dernier essai. La détection du raccourci, la copie écran et le rendu sont exclus. Le cas Rune Age déplacé et redimensionné artificiellement à 90 %, 125 % et 150 % vérifie le nom, la moyenne, l’offre unitaire et le dernier montant. À 90 %, certaines quantités sont moins lisibles. Un écran noir et une fiche sans symbole de monnaie sont rejetés.

Le test WebView2 isolé vérifie le calcul de 36 K pour deux Avoines à 177 K les dix, le passage à 40 K depuis l’Historique puis l’annulation. Le bilan reste à 36 K quand la reprise passe à 43 K. Les menus, la poignée et les débordements horizontaux ont été testés à 325 × 300, 360 × 565, 420 × 440 et 560 × 720. Les quatre sons ont été rendus hors ligne à 48 kHz. La capture par Tab en jeu et l’écoute dans le mix de Dofus restent à tester.

## Reproduction

Depuis le dossier du projet Rust sous Windows avec PowerShell 7, Windows OCR français et Node.js, exécuter dans l’ordre les commandes suivantes. Le premier test prépare les pixels dans le dossier de travail. Les images de référence locales ne sont pas incluses dans l’archive utilisateur.

~~~powershell
../../work/build.ps1 -Arguments test,--release,--offline
node tests/scan.cjs
../../work/build.ps1 -Arguments build,--release,--offline
node ../../work/polish-test.cjs
~~~

Les modèles de libellés peuvent être régénérés après préparation avec node tests/templates.cjs. Les noms et les identifiants des 3 552 ressources et runes proviennent du catalogue public Dofusdu.de, chemin /dofus3/v1/fr/items/resources/all. Les noms absents du catalogue et validés manuellement utilisent un identifiant local.




