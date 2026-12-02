# ADR 0002: Design system, polices OFL auto-hébergées et composant SplitFlap

- **Status:** Accepted (J1a)
- **Context:** Flaps vise une esthétique « cockpit de nuit / carte d'embarquement papier mate / tableau split-flap » en mode Operate, sans dépendance réseau externe (CSP `'self'`) et avec une empreinte JS/Docker minimale.
- **Decision:**
  - Tokens CSS natifs (`src/web/styles/tokens.css`) avec accent unique Cyan avionique PFD (`#34C0D2` sombre / `#0B6B79` clair), contrastes WCAG AA ≥ 4.76:1, grille 4 px, rayons imbriqués (`12/8/4/999 px`).
  - Polices SIL OFL 1.1 installées en `devDependencies` (`@fontsource/b612-mono`, `@fontsource-variable/ibm-plex-sans`) avec import sélectif de 4 fichiers `.woff2` (`latin`/`latin-ext`) copiés par Vite dans `dist/web/assets/`.
  - Composant `SplitFlap` adossé à une logique pure testée (`src/shared/splitFlap.ts`), animé en `transform`/`opacity` uniquement, instantané sous `prefers-reduced-motion: reduce`.
  - Navigation mobile-first par routeur hash (`#/flights`, `#/globe`, `#/passport`, `#/settings`) et `TabBar` basse à 4 SVG inline maison.
- **Consequences:** Zéro appel réseau tiers, zéro coût runtime dans `node_modules` de production (`npm ci --omit=dev`), conformité licence SIL OFL 1.1 (`docs/licenses/OFL-1.1.txt` + `THIRD_PARTY.md`), cohérence visuelle testable par captures Playwright (`npm run shots`).
