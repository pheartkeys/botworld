import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';

const rootElement = document.getElementById('root');

if (rootElement) {
  document.body.style.margin = '0';
  document.body.style.backgroundColor = '#020617';

  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const defaultWsUrl = `${wsProtocol}//${window.location.host}/ws/world`;
  const sessionOccupantId = `human-founder-${Math.random().toString(36).slice(2, 8)}`;

  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App
        wsUrl={defaultWsUrl}
        preferredShardId="hq:ws-acme:0"
        localOccupantId={sessionOccupantId}
      />
    </React.StrictMode>,
  );
}
