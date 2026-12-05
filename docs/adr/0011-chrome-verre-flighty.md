# ADR 0011 : Chrome translucide ciblé (direction Flighty)

- **Statut** : accepté (branche `feat/flighty-redesign`).
- **Contexte** : la refonte inspirée de Flighty iOS passe le thème sombre en obsidienne avec filets hairline et demande une profondeur native sur les chromes flottants, alors que `DESIGN.md §5` interdisait tout glassmorphism.
- **Décision** :
  1. Autoriser `backdrop-filter: blur(18px) saturate(180%)` **uniquement** sur les deux chromes flottants persistants : `TabBar` (`.tabbar`) et `BottomSheet` (`.bottom-sheet`).
  2. Maintenir l'interdiction du glassmorphism décoratif sur le contenu (cartes, listes, formulaires, modales secondaires).
  3. Garantir un repli opaque (`--chrome-bg`) hors support CSS (`@supports`) et sous `@media (prefers-reduced-transparency: reduce)`, avec rayon de flou ≤ 20 px pour préserver le 60 fps sur WebKit iOS.
- **Conséquences** : amendement de `DESIGN.md §5` ; zéro nouvelle dépendance ; aucune dégradation d'accessibilité ni de contraste en mode transparence réduite.
