import React, { useState } from 'react';
import { introElapsed } from './layeredScene';

// Light streaks that run along the default skyline's lines, from the edges of
// the scene in toward the stadium. Coordinates are the scene's own 1600×900
// artwork space, so every streak sits exactly on the line it follows.
//
// Order is outside → in: side rails, ground arcs, track edges, then the five
// lanes; when they arrive the stadium roof catches a sweep of light and the
// building blooms. Afterwards only a faint ambient streak runs now and then.

const RAILS = [
    'M26 827c124-44 212-55 320-65',
    'M1600 682C1513 702 1439 702 1331 686'
];
const GROUND = [
    'M0 751C204 679 435 710 603 697C760 685 866 671 925 657',
    'M1600 709C1546 725 1496 732 1447 734C1289 742 1186 687 1043 695'
];
const EDGES = [
    'M331 900c146-145 346-169 547-218 83-20 144-45 180-65',
    'M770 900C770 860 799 830 859 791C966 730 1062 672 1089 622'
];
const LANES = [
    'M405 901c146-133 350-166 543-230 44-14 86-31 115-52',
    'M485 901c118-115 311-159 491-230 42-16 74-34 92-51',
    'M565 901c93-97 263-146 433-226 36-17 60-35 76-54',
    'M645 901c74-81 220-142 375-222 29-16 50-34 61-57',
    'M721 901c38-68 166-136 316-221 24-14 42-37 48-59'
];
const ROOF_CREST = 'M767 551q125-55 274-60 140-5 270 37';
const ROOF_RIM = 'M769 552q132 26 274 4 147-39 253-26';
const LIGHT_STRIP = 'M841 610q219 4 400-8';

// When the flow starts relative to the scene intro: just as the track matte
// finishes revealing the lanes.
const FLOW_AFTER_INTRO_MS = 1900;
const FLOW_MIN_DELAY_MS = 250;

const INTRO_TOTAL_MS = 8200;

// The intro sequence plays once per page load. A remount part-way through
// (the background swaps while the page settles, or login → dashboard) resumes
// it at the same point through negative delays; later remounts go straight to
// the quiet ambient loop.
let flowStartAt = null;

function planFlow(sceneKey) {
    const now = performance.now();
    if (flowStartAt === null) {
        const elapsed = introElapsed(sceneKey);
        const start = elapsed === null || elapsed === Infinity
            ? FLOW_MIN_DELAY_MS
            : Math.max(FLOW_MIN_DELAY_MS, FLOW_AFTER_INTRO_MS - elapsed);
        flowStartAt = now + start;
        return { start, intro: true };
    }
    const start = flowStartAt - now;
    return start > -INTRO_TOTAL_MS ? { start, intro: true } : { start: 0, intro: false };
}

function Streak({ d, delay, duration, kind = 'lane' }) {
    return (
        <g className={`scene-flow__streak scene-flow__streak--${kind}`}
            style={{ '--flow-delay': `${delay}ms`, '--flow-duration': `${duration}ms` }}>
            <path className="scene-flow__tail" d={d} pathLength="1" />
            <path className="scene-flow__glow" d={d} pathLength="1" />
            <path className="scene-flow__core" d={d} pathLength="1" />
        </g>
    );
}

function AmbientStreak({ d, late = false }) {
    return (
        <g className={`scene-flow__streak scene-flow__streak--ambient${late ? ' scene-flow__streak--late' : ''}`}>
            <path className="scene-flow__tail" d={d} pathLength="1" />
            <path className="scene-flow__glow" d={d} pathLength="1" />
            <path className="scene-flow__core" d={d} pathLength="1" />
        </g>
    );
}

export default function CompetitionFlowLight({ sceneKey, variant }) {
    const [plan] = useState(() => planFlow(sceneKey));

    const at = ms => Math.round(plan.start + ms);
    // The ambient loop begins after the intro has fully settled.
    const ambientStart = plan.intro ? at(INTRO_TOTAL_MS) : 0;

    return (
        <div className="scene-flow" data-flow-variant={variant} aria-hidden="true"
            style={{ '--flow-ambient-delay': `${ambientStart}ms` }}>
            <svg viewBox="0 0 1600 900" className="scene-flow__canvas" focusable="false">
                <defs>
                    <radialGradient id="scene-flow-bloom">
                        <stop offset="0" className="scene-flow__bloom-stop" />
                        <stop offset="1" className="scene-flow__bloom-stop" stopOpacity="0" />
                    </radialGradient>
                </defs>
                {plan.intro && (
                    <g className="scene-flow__intro">
                        <ellipse className="scene-flow__bloom" cx="1040" cy="568" rx="300" ry="86" fill="url(#scene-flow-bloom)"
                            style={{ '--flow-delay': `${at(4300)}ms` }} />
                        {RAILS.map(d => <Streak key={d} d={d} kind="rail" delay={at(0)} duration={3400} />)}
                        {GROUND.map(d => <Streak key={d} d={d} kind="ground" delay={at(350)} duration={4000} />)}
                        {EDGES.map(d => <Streak key={d} d={d} kind="edge" delay={at(800)} duration={3800} />)}
                        {LANES.map((d, index) => <Streak key={d} d={d} delay={at(1100 + index * 200)} duration={3800} />)}
                        <Streak d={ROOF_CREST} kind="crest" delay={at(4500)} duration={2600} />
                        <path className="scene-flow__rim" d={ROOF_RIM} style={{ '--flow-delay': `${at(4700)}ms` }} />
                        <path className="scene-flow__strip" d={LIGHT_STRIP} style={{ '--flow-delay': `${at(4600)}ms` }} />
                    </g>
                )}

                {/* Two quiet streaks half a cycle apart, each followed by a faint
                    glow on the stadium; timing lives in the CSS loop. */}
                <g className="scene-flow__ambient">
                    <ellipse className="scene-flow__bloom scene-flow__bloom--ambient" cx="1040" cy="568" rx="260" ry="72" fill="url(#scene-flow-bloom)" />
                    <AmbientStreak d={LANES[1]} />
                    <AmbientStreak d={LANES[3]} late />
                </g>
            </svg>
        </div>
    );
}
