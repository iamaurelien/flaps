# DESIGN.md — Flaps

## 1. Direction en cinq lignes
1. **Produit** : compagnon de vol personnel auto-hébergé qui suit l'avion sur un globe et archive chaque trajet.
2. **Caractère** : calme, exact, tactile — un instrument de lecture immédiate, jamais un site marketing.
3. **Monde** : instrumentation de cockpit de nuit (sombre) et carte d'embarquement papier mate (clair), associés au tableau mécanique split-flap.
4. **Moments** : le globe (J3) et le passeport (J7) porteront le delight ; toute la coque reste neutre et précise.
5. **Signature** : codes IATA, heures, portes et bandeaux en `B612 Mono` (chiffres tabulaires) avec composant `SplitFlap` mécanique.

## 2. Palette et contrastes (WCAG AA)
Accent unique : **Cyan avionique PFD assagi** (`#48B0C2` sombre, réservé à l'état actif et aux contrôles interactifs / `#0B6B79` clair), issu des écrans Airbus PFD (origine de B612 Mono). Tous les couples texte/statut/accent sur `--bg`, `--surface` et `--elevated` dépassent 5.0:1 en sombre et 4.76:1 en clair.

| Rôle CSS | Sombre « Obsidienne » (`[data-theme="dark"]`) | Clair « Carte d'embarquement » (`[data-theme="light"]`) |
|---|---|---|
| `--bg` / `--surface` / `--elevated` | `#050507` / `#111216` / `#181A20` | `#F4F3EE` / `#FFFFFF` / `#E9E7DF` |
| `--flap-bg` / `--flap-fg` | `#0B0C0F` / `#F2F4F7` | `#171B21` / `#F2F4F7` |
| `--text-primary` / `--text-secondary` / `--text-muted` | `#F2F4F7` / `#A1A6B2` / `#848B99` | `#15171A` / `#4B4A45` / `#615E56` |
| `--border` / `--border-strong` | `rgb(255 255 255 / 0.08)` / `rgb(255 255 255 / 0.14)` | `#D5D2C8` / `#9E9A8E` |
| `--accent` / `--accent-ink` | `#48B0C2` / `#050E11` | `#0B6B79` / `#FFFFFF` |
| `--status-ontime` / `--status-delayed` / `--status-cancelled` | `#32CC6E` / `#F0AD32` / `#F5625B` | `#147249` / `#8A5500` / `#BE2B25` |
| `--globe-land` / `--globe-ocean` / `--globe-ice` / `--globe-boundary` | `#4E5D6D` / `#172B3A` / `#697A8C` / `#7E90A3` | `#F7F5EF` / `#95ADB9` / `#FFFFFF` / `#878378` |
| `--globe-arc-upcoming` / `--globe-arc-past` / `--globe-arc-active` / `--globe-arc-selected` | `--accent` / `--text-muted` / `--accent` / `--text-primary` | `--accent` / `--text-muted` / `--accent` / `--text-primary` |

Thème par défaut via `prefers-color-scheme`, surcharge `data-theme` sur `<html>` persistée dans `localStorage('flaps:theme')` (`system` | `dark` | `light`), `color-scheme` et `<meta name="theme-color">` synchronisés en JS (zéro script inline, CSP `'self'`).

## 3. Typographie et grille
- **Polices auto-hébergées (SIL OFL 1.1)** : `IBM Plex Sans Variable` (`latin` + `latin-ext`, `400 700`) pour le texte ; `B612 Mono` (`latin`, `400` et `700`) pour codes IATA, heures, portes et volets mécaniques.
- **Échelle (mode Operate)** : `--text-xs: 0.75rem/1.33`, `--text-sm: 0.875rem/1.43`, `--text-base: 1rem/1.5`, `--text-lg: 1.125rem/1.35`, `--text-xl: 1.375rem/1.25` (`text-wrap: balance`). Chiffres tabulaires (`font-variant-numeric: tabular-nums`) sur `.mono` et les données.
- **Grille 4 px** : `--space-1` (4 px) à `--space-8` (32 px), gouttière `16px`, largeur max `480px` centrée sur desktop, plein écran mobile 375–390 px.
- **Rayons imbriqués** : `--radius-card: 12px`, `--radius-control: 8px`, `--radius-cell: 4px`, `--radius-pill: 999px` (badges statut uniquement).
- **Ombres neutres uniquement** : `--shadow-sm` et `--shadow-flap` ; aucune ombre colorée.

## 4. Mouvement, tactile et accessibilité
- **Courbes** : `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)` ; durées `--dur-press: 120ms`, `--dur-ui: 180ms`, `--dur-flap: 90ms`, `--dur-sheet: 240ms` (feuille basse, `--ease-out`, instantanée sous reduced-motion).
- **Règles** : uniquement `transform` et `opacity`, jamais `transition: all` ni `ease-in`, `:active { transform: scale(0.97) }` sur boutons, hovers protégés par `@media (hover: hover) and (pointer: fine)`, `:focus-visible` à `2px solid var(--accent)`, `prefers-reduced-motion: reduce` respecté partout (SplitFlap instantané).
- **Mobile iOS standalone** : `viewport-fit=cover`, safe areas, `min-height: 100dvh`, cibles ≥ 44 px, inputs ≥ 16 px, `touch-action: manipulation`, navigation hash `#/...`.

## 5. Interdits
Dégradés violet/bleu, bleu/vert Tailwind par défaut, ombres colorées, glassmorphism décoratif sur le contenu (exception ADR 0011 : `backdrop-filter: blur` autorisé uniquement sur les chromes flottants persistants `TabBar` et `BottomSheet`, avec repli opaque via `@supports` et `prefers-reduced-transparency: reduce`), émojis comme icônes, cartes identiques sans hiérarchie, texte marketing creux, haptique en V1.

## 6. Passeport (moment « delight » n°2)
- **Palette fixe `--pp-*`** (`src/web/styles/passport.css`), identique en thème clair et sombre : papier `#0D1620`, encre `#EDF1F5` / `#B4BFCC` / `#93A2B4` (≥ 4,5:1), or `#D9B866`, turquoise `#34C0D2`, violet `#9A8CF0` (guilloche seulement, jamais en aplat ni en dégradé).
- **Couverture** : cuir sombre, liseré or, emblème globe + avion en SVG. Rotation `rotateY` ~640 ms (`cubic-bezier(0.32, 0.72, 0, 1)`), `transform`/`opacity` seulement ; `prefers-reduced-motion` : fondu 120 ms.
- **Page** : décor généré (`src/shared/passportDecor.ts`), police B612 Mono pour le numéro, la date et la MRZ ; stats en IBM Plex Sans 700 (chiffres) et 400 (unités).
- **Carte** : continents `--pp-land` + liseré `--pp-coast` (≥ 3:1 sur la mer), arcs en dégradé turquoise avec halo, étiquettes IATA sans chevauchement.

