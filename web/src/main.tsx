/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { initScrollbars } from './scrollbars'
import './style.css'
import './redesign.css'
import './lgmon.css'
import './controls.css'
import './uidiy.css'

initScrollbars()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
