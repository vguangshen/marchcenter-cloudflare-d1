import React from 'react';

// Element UI's full-screen v-loading of the original arena: no card, no text.
// src/browser-check.js draws the same markup before the app has started.
export default function RaceSpinner({ label = '正在进入' }) {
    return <div className="sim-race-loading" role="status" aria-label={label}>
        <svg viewBox="25 25 50 50" aria-hidden="true"><circle cx="50" cy="50" r="20" fill="none"/></svg>
    </div>;
}
