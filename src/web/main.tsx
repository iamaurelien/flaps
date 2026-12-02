import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import { render } from 'preact';
import { App } from './App.tsx';
import { initTheme } from './theme.ts';

initTheme();

const root = document.getElementById('app');
if (root) render(<App />, root);
