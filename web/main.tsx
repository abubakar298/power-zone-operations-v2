import {WorkflowToast} from './components/WorkflowToast.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {installBackSteps} from './navigation/back-steps.js';
import {installReleaseReload} from './navigation/release-reload.js';
installBackSteps();
installReleaseReload();
import './styles.css';
import './ui/list-pagination.css';
import './ui/design-tokens.css';
import './ui/product.css';

const root = document.getElementById('root')!;
void import('./App.js').then(({ App }) => {
  createRoot(root).render(<StrictMode><App /><WorkflowToast/></StrictMode>);
}).catch((error: unknown) => {
  root.setAttribute('role', 'alert');
  root.style.padding = '32px';
  root.textContent = `Unable to open the workspace: ${error instanceof Error ? error.message : String(error)}. Please reload or contact the administrator.`;
});

import './ui/accounts.css';

import './components/staff-sidebar.css';

// Loaded last: responsive safety net for every screen.
import './ui/loader.css';
import './ui/buttons.css';
import './ui/delete-button.css';
import './ui/upload-button.css';
import './ui/search-input.css';
import './components/quotation-document.css';
import './ui/responsive.css';
