import './styles/index.css';
import './styles/themes.css';

import { createRoot } from 'react-dom/client';

import { App } from './App';

const root = document.querySelector('#root');
if (!root) throw new Error('index.html has no #root element');
createRoot(root).render(<App />);
