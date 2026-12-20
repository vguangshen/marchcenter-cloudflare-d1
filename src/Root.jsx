import React, { lazy, Suspense, useState } from 'react';
import App from './App.jsx';
import RaceSpinner from './components/competition-events/RaceSpinner';
import { legacyRaceUrl, readRaceRoute } from './utils/raceRoute';

// The race arena is a separate page: it loads its own small chunk and never
// the workbench (Dashboard), its background or its data.
const RacePage = lazy(() => import('./components/competition-events/RacePage.jsx'));

function resolveRoute() {
    const url = new URL(window.location.href);
    // A product opened before the arena had its own address returns to /?simulation=<id>.
    const legacy = legacyRaceUrl(url);
    if (legacy) {
        window.history.replaceState(null, '', legacy);
        return readRaceRoute(new URL(legacy, url));
    }
    return readRaceRoute(url);
}

export default function Root() {
    const [race] = useState(resolveRoute);
    if (!race) return <App />;
    return <Suspense fallback={<RaceSpinner />}>
        <RacePage raceId={race.raceId} moduleId={race.moduleId} />
    </Suspense>;
}
