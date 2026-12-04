import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/passport.css';
import { render } from 'preact';
import { App } from './App.tsx';
import { initLocale } from './locale.ts';
import { initTheme } from './theme.ts';

initLocale();
initTheme();

const root = document.getElementById('app');
if (root) render(<App />, root);
