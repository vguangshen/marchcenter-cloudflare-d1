import React, { useEffect, useRef } from 'react';
import { introElapsed } from './layeredScene';

// Long, slow streaks of light that run along the default skyline's own lines.
// Coordinates are the artwork's 1600×900 space, so every streak sits exactly
// on the line it follows. Everything about them is random: how many run, how
// fast, how long they are and how often they come.
//
// Front routes (rails, ground arcs, track edges, lanes) run outside → in and
// end at the stadium, which blooms when one arrives. Back routes (mountain
// ridges, hill lines, sky wisps) drift either way behind the stadium; a mask
// cut from the stadium's silhouette keeps them behind it.

const FRONT_ROUTES = [
    { kind: 'rail', d: 'M26 827c124-44 212-55 320-65' },
    { kind: 'rail', d: 'M1600 682C1513 702 1439 702 1331 686' },
    { kind: 'ground', d: 'M0 751C204 679 435 710 603 697C760 685 866 671 925 657' },
    { kind: 'ground', d: 'M1600 709C1546 725 1496 732 1447 734C1289 742 1186 687 1043 695' },
    { kind: 'edge', d: 'M331 900c146-145 346-169 547-218 83-20 144-45 180-65' },
    { kind: 'edge', d: 'M770 900C770 860 799 830 859 791C966 730 1062 672 1089 622' },
    { kind: 'lane', d: 'M405 901c146-133 350-166 543-230 44-14 86-31 115-52' },
    { kind: 'lane', d: 'M485 901c118-115 311-159 491-230 42-16 74-34 92-51' },
    { kind: 'lane', d: 'M565 901c93-97 263-146 433-226 36-17 60-35 76-54' },
    { kind: 'lane', d: 'M645 901c74-81 220-142 375-222 29-16 50-34 61-57' },
    { kind: 'lane', d: 'M721 901c38-68 166-136 316-221 24-14 42-37 48-59' }
].map((route, index) => ({ ...route, id: `front-${index}`, inward: true }));

const BACK_ROUTES = [
    // Far mountain silhouette and its sunlit ridge line.
    { kind: 'ridge', d: 'M0 522c147-43 246-81 326-81 85 0 126 29 191 44 70 15 124-8 180-31 103-43 183-39 279-14 53 14 105 20 160 6 72-19 100-48 174-43 71 5 165 46 290 78' },
    { kind: 'ridge', d: 'M0 550c170-14 225-41 327-40 93 1 167 43 252 45 85 3 122-25 192-46 64-20 120-21 200-4 49 11 122 26 204 7 87-20 103-43 179-43 76 0 169 28 246 46' },
    // Rolling hills in front of the mountains.
    { kind: 'hill', d: 'M0 603c125-19 215-25 317-12 75 10 149 22 230 12 116-14 206-26 301-25 104 1 199 23 295 20 160-6 273-43 380-44h77' },
    { kind: 'hill', d: 'M0 622c139-15 251-10 371 7 68 10 159 13 239 4 135-15 215-33 302-25 136 11 240 18 350 3 133-18 244-39 338-39' },
    { kind: 'hill', d: 'M0 647c275-28 426 24 640 7 194-16 333-45 477-36 195 11 360-28 483-18' },
    // Thin wisps in the sky.
    { kind: 'sky', d: 'M-30 367c235 30 389 18 550-21 93-23 169-25 255-19' },
    { kind: 'sky', d: 'M57 382c187 16 333 5 474-30 61-15 118-21 168-20' },
    { kind: 'sky', d: 'M1090 301c165-31 353-11 530 28' },
    { kind: 'sky', d: 'M1180 310c138-12 261 1 359 19' }
].map((route, index) => ({ ...route, id: `back-${index}`, inward: false }));

// Everything that stands in front of the back routes: the stadium complex,
// its towers and trees, and the track that runs up to it.
const STADIUM_SILHOUETTE = [
    'M707 615q158-28 357-24 168 3 308 29l-6 19H711z',
    'M960 591h243v24H960z',
    'M826 550h430v57q-180 13-430 7z',
    'M768 554q111-48 269-54 130-5 266 32l-10 13q-165 32-490 24z',
    'M767 551q125-55 274-60 140-5 270 37-157-9-267 29-156 24-277-6Z',
    'M730 607l27-33l64 4v34z',
    'M725 596l35-25l66 5l-5 6l-58-2z',
    'M331 900c146-145 346-169 547-218 83-20 144-45 180-65l31 5c-27 50-123 108-230 169-60 39-89 69-89 109Z'
];
const TOWERS = ['translate(1297 509)', 'translate(1354 526) scale(.84)'];
const CYPRESSES = [
    'translate(786 587) scale(.83)', 'translate(803 594) scale(.66)', 'translate(1270 582) scale(.78)',
    'translate(1285 588) scale(.63)', 'translate(1404 575) scale(.84)', 'translate(1430 587) scale(.58)'
];

const ROOF_CREST = 'M767 551q125-55 274-60 140-5 270 37';

// How each kind of route looks and moves: duration (ms), streak length as a
// share of its route, and peak opacity, each as a [min, max] range.
const STYLE = {
    rail: { duration: [3000, 4400], length: [.5, .72], intensity: [.7, .95] },
    ground: { duration: [3600, 5200], length: [.38, .58], intensity: [.7, .95] },
    edge: { duration: [3400, 4800], length: [.45, .66], intensity: [.75, 1] },
    lane: { duration: [3200, 5400], length: [.42, .7], intensity: [.75, 1] },
    ridge: { duration: [6500, 10000], length: [.16, .3], intensity: [.65, .95] },
    hill: { duration: [5500, 9000], length: [.18, .32], intensity: [.6, .9] },
    sky: { duration: [4500, 7500], length: [.28, .45], intensity: [.45, .7] },
    crest: { duration: [2400, 2800], length: [.6, .7], intensity: [.9, 1] }
};
const EASE_INWARD = 'cubic-bezier(.22, .55, .35, 1)';
const EASE_DRIFT = 'cubic-bezier(.42, 0, .35, 1)';

// Ambient rhythm: a wave of 1–3 streaks every 1.8–6.5s, drawn from these
// route kinds by weight, with no more than five on screen.
const AMBIENT_GAP = [1800, 6500];
const AMBIENT_WAVE = [[1, .6], [2, .3], [3, .1]];
const AMBIENT_KINDS = [['lane', .28], ['edge', .08], ['ground', .1], ['rail', .06], ['ridge', .18], ['hill', .2], ['sky', .1]];
const MAX_ACTIVE = 5;

// When the flow starts relative to the scene intro: just as the track matte
// finishes revealing the lanes.
const FLOW_AFTER_INTRO_MS = 1900;
const FLOW_MIN_DELAY_MS = 250;

const rand = (min, max) => min + Math.random() * (max - min);
const pick = range => rand(range[0], range[1]);
const chance = probability => Math.random() < probability;
function weighted(entries) {
    let roll = Math.random() * entries.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [value, weight] of entries) {
        roll -= weight;
        if (roll <= 0) return value;
    }
    return entries[entries.length - 1][0];
}
function shuffle(items) {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
        const other = Math.floor(Math.random() * (index + 1));
        [copy[index], copy[other]] = [copy[other], copy[index]];
    }
    return copy;
}

function svgElement(name, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
}

// Back routes may run either way; the reverse is traced once by sampling the
// forward path, which is smooth enough at this scale.
const reversedPaths = new Map();
function reversePath(svg, d) {
    if (reversedPaths.has(d)) return reversedPaths.get(d);
    const probe = svgElement('path', { d, visibility: 'hidden' });
    svg.appendChild(probe);
    const total = probe.getTotalLength();
    const points = [];
    for (let step = 120; step >= 0; step -= 1) {
        const point = probe.getPointAtLength((total * step) / 120);
        points.push(`${point.x.toFixed(1)} ${point.y.toFixed(1)}`);
    }
    probe.remove();
    const reversed = `M${points.join('L')}`;
    reversedPaths.set(d, reversed);
    return reversed;
}

function makeStreak(route, delay, overrides = {}) {
    const style = STYLE[route.kind];
    return {
        routeId: route.id,
        kind: route.kind,
        d: route.d,
        back: !route.inward && route.kind !== 'crest',
        reverse: !route.inward && route.kind !== 'crest' && chance(.5),
        inward: route.inward,
        delay,
        duration: pick(style.duration),
        length: pick(style.length),
        intensity: pick(style.intensity) * (overrides.dim ?? 1)
    };
}

// The intro: one random outside → in pass, then the roof catches the light.
// Times are relative to the flow's start.
function planIntro() {
    const streaks = [];
    for (const route of FRONT_ROUTES.filter(item => item.kind === 'rail')) {
        if (chance(.85)) streaks.push(makeStreak(route, rand(0, 350)));
    }
    for (const route of FRONT_ROUTES.filter(item => item.kind === 'ground')) {
        if (chance(.8)) streaks.push(makeStreak(route, rand(300, 800)));
    }
    for (const route of FRONT_ROUTES.filter(item => item.kind === 'edge')) {
        streaks.push(makeStreak(route, rand(650, 1050)));
    }
    const lanes = FRONT_ROUTES.filter(item => item.kind === 'lane');
    const laneCount = 3 + Math.floor(Math.random() * 3);
    const chosen = shuffle(lanes).slice(0, laneCount).sort((a, b) => lanes.indexOf(a) - lanes.indexOf(b));
    let laneDelay = rand(950, 1250);
    for (const route of chosen) {
        streaks.push(makeStreak(route, laneDelay));
        laneDelay += rand(140, 360);
    }
    for (const route of shuffle(BACK_ROUTES.filter(item => item.kind !== 'sky')).slice(0, 1 + Math.floor(Math.random() * 2))) {
        streaks.push(makeStreak(route, rand(0, 1800)));
    }

    const arrival = Math.max(...streaks.filter(item => item.inward).map(item => item.delay + item.duration * .78));
    streaks.push(makeStreak({ id: 'crest', kind: 'crest', d: ROOF_CREST, inward: false }, arrival + 150));
    const end = Math.max(...streaks.map(item => item.delay + item.duration));
    return { streaks, finale: arrival, end };
}

// The intro plays once per page load. A remount part-way through (the
// background swaps while the page settles, or login → dashboard) replays the
// same plan from where it had got to; later remounts only run the ambient loop.
let introRun = null;

export default function CompetitionFlowLight({ sceneKey, variant }) {
    const svgRef = useRef(null);
    const frontRef = useRef(null);
    const backRef = useRef(null);
    const bloomRef = useRef(null);
    const rimRef = useRef(null);
    const stripRef = useRef(null);

    useEffect(() => {
        const svg = svgRef.current;
        const front = frontRef.current;
        const back = backRef.current;
        const bloom = bloomRef.current;
        const rim = rimRef.current;
        const strip = stripRef.current;
        const timers = new Set();
        const busy = new Map();
        let active = 0;
        let disposed = false;

        const later = (callback, ms) => {
            const timer = window.setTimeout(() => {
                timers.delete(timer);
                if (!disposed) callback();
            }, ms);
            timers.add(timer);
        };

        const glow = (node, peak, duration, delay) => node.animate(
            [{ opacity: 0 }, { opacity: peak, offset: .3 }, { opacity: 0 }],
            { duration, delay, easing: 'ease-out', composite: 'add' }
        );

        const launch = (streak, delay) => {
            const group = svgElement('g', { class: `scene-flow__streak scene-flow__streak--${streak.kind}` });
            const d = streak.reverse ? reversePath(svg, streak.d) : streak.d;
            const parts = [['tail', streak.length], ['glow', streak.length * .5], ['core', Math.max(.025, streak.length * .13)]];
            const travel = 1 + streak.length;
            let last = null;
            for (const [name, length] of parts) {
                const path = svgElement('path', { d, pathLength: '1', class: `scene-flow__${name}` });
                path.style.strokeDasharray = `${length} 3`;
                group.appendChild(path);
                last = path.animate([
                    { strokeDashoffset: length, opacity: 0 },
                    { opacity: streak.intensity, offset: .12 },
                    { opacity: streak.intensity, offset: .74 },
                    { strokeDashoffset: length - travel, opacity: 0 }
                ], {
                    duration: streak.duration,
                    delay,
                    easing: streak.inward || streak.kind === 'crest' ? EASE_INWARD : EASE_DRIFT,
                    fill: 'both'
                });
            }
            (streak.back ? back : front).appendChild(group);
            active += 1;
            busy.set(streak.routeId, (busy.get(streak.routeId) || 0) + 1);
            const release = () => {
                group.remove();
                active -= 1;
                busy.set(streak.routeId, busy.get(streak.routeId) - 1);
            };
            last.finished.then(release, release);
            if (streak.inward) {
                // Each arrival lights the stadium a little.
                const arrival = delay + streak.duration * .78;
                glow(bloom, rand(.22, .4) * streak.intensity, 2600, arrival);
                glow(strip, rand(.3, .55) * streak.intensity, 2400, arrival);
            }
        };

        const ambientWave = () => {
            if (!document.hidden) {
                const count = weighted(AMBIENT_WAVE);
                let delay = 0;
                for (let index = 0; index < count && active < MAX_ACTIVE; index += 1) {
                    const kind = weighted(AMBIENT_KINDS);
                    const free = [...FRONT_ROUTES, ...BACK_ROUTES].filter(route => route.kind === kind && !busy.get(route.id));
                    if (!free.length) continue;
                    const route = free[Math.floor(Math.random() * free.length)];
                    launch(makeStreak(route, 0, { dim: rand(.7, .92) }), delay);
                    delay += rand(250, 1100);
                }
            }
            later(ambientWave, pick(AMBIENT_GAP));
        };

        // Start (or resume) the intro, then hand over to the ambient loop.
        const now = performance.now();
        if (!introRun) {
            const elapsed = introElapsed(sceneKey);
            const start = elapsed === null || elapsed === Infinity
                ? FLOW_MIN_DELAY_MS
                : Math.max(FLOW_MIN_DELAY_MS, FLOW_AFTER_INTRO_MS - elapsed);
            introRun = { startAt: now + start, plan: planIntro() };
        }
        const offset = now - introRun.startAt;
        const { plan } = introRun;
        if (offset < plan.end) {
            for (const streak of plan.streaks) {
                if (streak.delay + streak.duration > offset) launch(streak, streak.delay - offset);
            }
            const finale = plan.finale - offset;
            if (finale > -3000) {
                glow(bloom, .85, 3200, finale);
                glow(rim, 1, 2400, finale + 200);
                glow(strip, 1, 3000, finale + 100);
            }
            later(ambientWave, Math.max(0, plan.end - offset) + pick(AMBIENT_GAP));
        } else {
            later(ambientWave, pick([600, 2400]));
        }

        return () => {
            disposed = true;
            for (const timer of timers) window.clearTimeout(timer);
            for (const layer of [front, back, bloom, rim, strip]) {
                for (const animation of layer.getAnimations({ subtree: true })) animation.cancel();
            }
            front.replaceChildren();
            back.replaceChildren();
        };
    }, [sceneKey]);

    return (
        <div className="scene-flow" data-flow-variant={variant} aria-hidden="true">
            <svg ref={svgRef} viewBox="0 0 1600 900" className="scene-flow__canvas" focusable="false">
                <defs>
                    <radialGradient id="scene-flow-bloom">
                        <stop offset="0" className="scene-flow__bloom-stop" />
                        <stop offset="1" className="scene-flow__bloom-stop" stopOpacity="0" />
                    </radialGradient>
                    <mask id="scene-flow-behind-stadium" maskUnits="userSpaceOnUse" x="0" y="0" width="1600" height="900">
                        <rect width="1600" height="900" fill="#fff" />
                        <g fill="#000">
                            {STADIUM_SILHOUETTE.map(d => <path key={d} d={d} />)}
                            {TOWERS.map(transform => (
                                <g key={transform} transform={transform}>
                                    <path d="M0 87 9 26h15l9 61Z" />
                                    <path d="M-4 27 3 9h28l6 18Z" />
                                    <path d="M14 9h4V-7h-4z" />
                                </g>
                            ))}
                            {CYPRESSES.map(transform => (
                                <path key={transform} transform={transform} d="M0 0c-5 7-8 17-7 27a8 8 0 0 0 15 0C8 17 5 7 0 0Z" />
                            ))}
                        </g>
                    </mask>
                </defs>
                <g ref={backRef} className="scene-flow__back" mask="url(#scene-flow-behind-stadium)" />
                <ellipse ref={bloomRef} className="scene-flow__bloom" cx="1040" cy="568" rx="300" ry="86" fill="url(#scene-flow-bloom)" />
                <path ref={rimRef} className="scene-flow__rim" d="M769 552q132 26 274 4 147-39 253-26" />
                <path ref={stripRef} className="scene-flow__strip" d="M841 610q219 4 400-8" />
                <g ref={frontRef} className="scene-flow__front" />
            </svg>
        </div>
    );
}
