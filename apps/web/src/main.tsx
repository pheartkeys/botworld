import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';

const rootElement = document.getElementById('root');

if (rootElement) {
  document.body.style.margin = '0';
  document.body.style.backgroundColor = '#020617';
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
