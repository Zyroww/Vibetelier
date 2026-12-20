# Le Vibetelier

Overlay Windows x64 pour suivre tes crafts et brisages dans Dofus 3. Ouvre **Le Vibetelier.exe** pour démarrer.

**Tab** dans Dofus enregistre le prix même sans recette ouverte. Voir [Smart Scan](SMART-SCAN.md).

1. Cherche l’équipement par son nom, puis sélectionne-le dans la liste. Tu peux aussi saisir un nom manuellement.
2. Saisis le coût total ou ouvre **Calculer avec les ingrédients**. La calculatrice charge la recette et propose tes derniers prix. Indique le nombre d’items, le prix HDV et la taille de chaque lot. **Référence** permet de saisir ou de reprendre un brisage comparable pour tester plusieurs coefficients et voir le bénéfice estimé et le seuil rentable.
3. Après le concasseur, saisis le coefficient observé et la valeur nette estimée des runes obtenues. **Noter le brisage** enregistre ce résultat avec les prix que tu as utilisés. Si tu as appliqué une projection depuis le craft, la fiche conserve aussi cette prévision.
4. Dans **Historique**, survole un point ou utilise les flèches du graphique pour consulter le résultat. Ouvre son bilan pour comparer à la prévision ou reprendre le craft.


- Les brisages des anciennes versions qui suivaient les ventes conservent leurs données. Leurs encaissements restent consultables sous **Ventes suivies**.
- Les lots HDV sont proposés par **×1**, **×10**, **×100**, **×1 000** ou **Autre**. Le coût correspond à la part du lot consommée, arrondie au kama supérieur pour chaque ressource. Les prix mémorisés sont propres au serveur indiqué.
- Dans **Réglages → Données**, exporte l’historique et les prix en JSON. La restauration ajoute les brisages manquants et conserve les entrées présentes. Les bilans individuels permettent de supprimer un seul brisage.

**Ctrl + K** place le curseur dans la recherche. **Ctrl + 1** ouvre Brisage et **Ctrl + 2** ouvre Historique. Dans l’historique, ouvre une ligne pour voir son bilan avant de la modifier.

Fais glisser le titre pour déplacer l’overlay ou le coin inférieur droit pour le redimensionner. Tu peux aussi sélectionner le coin au clavier et utiliser les flèches. L’application reprend la taille à la prochaine ouverture après une fermeture normale. Le chevron replie l’overlay et **Ctrl + Alt + B** le masque ou le réaffiche. Le menu ⚙ permet de régler l’opacité. La croix **×** quitte l’application. Les sessions restent sur ce PC dans `%LOCALAPPDATA%\AtelierBrisage\sessions.json`. Le brouillon est conservé dans le profil WebView2 du même dossier.

Dans **Réglages**, choisis un thème, règle l’opacité du fond ou désactive les effets de validation. Ces préférences sont conservées sur ce PC.

Le catalogue des noms et les icônes d’items proviennent de [DofusDude](https://docs.dofusdu.de/dofus3/v1/). La recherche utilise un catalogue embarqué et consulte l’API si nécessaire. Les icônes déjà téléchargées sont conservées sur le PC.

## Compiler les sources

Depuis une invite **x64 Native Tools Command Prompt for Visual Studio** avec le SDK Windows et Rust installés, lance `cargo build --release --locked` dans ce dossier. L’exécutable se trouve dans `target\release\vibetelier.exe`. Microsoft Edge WebView2 est utilisé pour l’interface.
